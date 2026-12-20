from __future__ import annotations

import asyncio
import hashlib
import io
import json
import time
from typing import Any
from urllib.parse import quote

import chess
import chess.pgn
import httpx
from psycopg.types.json import Jsonb

from app.chess_utils import (
    ensure_full_fen,
    normalize_fen,
    parse_lichess_uci,
    pv_uci_to_san,
    turn_color,
)
from app.db import db_session

USER_AGENT = "ChessUnveiled/1.0 (+https://chessunveiled.com)"


class LichessRateLimitError(RuntimeError):
    def __init__(self, retry_after: int | None = None) -> None:
        self.retry_after = retry_after
        wait = f" Try again in about {retry_after} seconds." if retry_after else " Try again shortly."
        super().__init__(f"Lichess is rate-limiting puzzle requests.{wait}")
DIFFICULTY_BY_BUCKET = {
    "easiest": "easiest",
    "easier": "easier",
    "normal": "normal",
    "harder": "harder",
    "hardest": "hardest",
}


class LichessClient:
    """Async Lichess client using only the requesting user's bearer token."""

    _global_explorer_lock = asyncio.Lock()
    _last_global_explorer_call = 0.0
    _min_global_interval = 0.25
    _token_locks: dict[str, asyncio.Lock] = {}
    _token_last_calls: dict[str, float] = {}
    _min_token_interval = 0.4

    def __init__(self, token: str | None = None) -> None:
        self.token = (token or "").strip()

    def _auth_headers(self, accept: str | None = None) -> dict[str, str]:
        headers = {"User-Agent": USER_AGENT}
        if accept:
            headers["Accept"] = accept
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        return headers

    def _key_for_token(self) -> str:
        return hashlib.sha256(self.token.encode()).hexdigest()[:24] if self.token else "anonymous"

    async def _polite_explorer_wait(self) -> None:
        key = self._key_for_token()
        lock = self._token_locks.setdefault(key, asyncio.Lock())
        async with lock:
            elapsed = time.monotonic() - self._token_last_calls.get(key, 0.0)
            if elapsed < self._min_token_interval:
                await asyncio.sleep(self._min_token_interval - elapsed)
            self._token_last_calls[key] = time.monotonic()

    async def fetch_study_pgn(self, study_id: str) -> str:
        url = (
            f"https://lichess.org/api/study/{quote(study_id)}.pgn"
            "?clocks=false&comments=true&variations=true&source=true&orientation=true"
        )
        async with httpx.AsyncClient(timeout=30.0) as client:
            resp = await client.get(url, headers=self._auth_headers())
            if resp.status_code == 404:
                raise ValueError(f"Lichess study '{study_id}' not found (404).")
            if resp.status_code in (401, 403):
                raise PermissionError(
                    f"Cannot access Lichess study '{study_id}' (HTTP {resp.status_code}). "
                    "Check the study visibility and your Lichess connection."
                )
            resp.raise_for_status()
            return resp.text

    async def fetch_study_list(self, username: str) -> list[dict[str, Any]]:
        if not self.token:
            raise PermissionError("A Lichess OAuth token is required to list your studies.")
        url = f"https://lichess.org/api/study/by/{quote(username)}"
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.get(url, headers=self._auth_headers("application/x-ndjson"))
            resp.raise_for_status()
            text = resp.text.strip()
        if not text:
            return []
        try:
            parsed = json.loads(text)
        except json.JSONDecodeError:
            parsed = None
        if isinstance(parsed, list):
            raw_items = parsed
        elif isinstance(parsed, dict):
            raw_items = [parsed]
        else:
            raw_items = []
            for line in text.splitlines():
                line = line.strip()
                if not line:
                    continue
                try:
                    raw_items.append(json.loads(line))
                except json.JSONDecodeError:
                    continue
        studies: list[dict[str, Any]] = []
        for item in raw_items:
            sid = str(item.get("id") or "").strip()
            if not sid:
                continue
            studies.append(
                {
                    "study_id": sid,
                    "name": str(item.get("name") or f"Study {sid}"),
                    "created_at": item.get("createdAt"),
                }
            )
        return studies

    async def fetch_user_games_pgn(
        self,
        username: str,
        *,
        max_games: int = 20,
        perf_types: list[str] | None = None,
    ) -> str:
        user = username.strip()
        if not user:
            raise ValueError("Lichess username is required.")
        perfs = ",".join(perf_types or ["rapid", "classical"])
        clamped = max(1, min(50, int(max_games)))
        url = (
            f"https://lichess.org/api/games/user/{quote(user)}"
            f"?max={clamped}&perfType={quote(perfs)}&clocks=false&evals=false&opening=true&moves=true"
        )
        async with httpx.AsyncClient(timeout=35.0) as client:
            resp = await client.get(url, headers=self._auth_headers("application/x-chess-pgn"))
            if resp.status_code == 404:
                raise ValueError(f"Lichess user '{user}' not found.")
            resp.raise_for_status()
            return resp.text

    @staticmethod
    def _explorer_cache_key(
        norm_fen: str, speeds: list[str], ratings: list[int]
    ) -> tuple[str, str, str]:
        sp = ",".join(sorted({s.strip().lower() for s in speeds if s.strip()}))
        rt = ",".join(str(r) for r in sorted({int(r) for r in ratings}))
        return f"{norm_fen}|{sp}|{rt}", sp, rt

    def get_cached_explorer(
        self, norm_fen: str, speeds: list[str], ratings: list[int]
    ) -> dict[str, Any] | None:
        key, _, _ = self._explorer_cache_key(norm_fen, speeds, ratings)
        with db_session() as conn:
            row = conn.execute(
                "SELECT response_json FROM explorer_cache WHERE cache_key = %s", (key,)
            ).fetchone()
        if not row:
            return None
        data = row["response_json"]
        return data if isinstance(data, dict) else None

    async def get_explorer(
        self,
        norm_fen: str,
        speeds: list[str],
        ratings: list[int],
        *,
        allow_network: bool = True,
    ) -> tuple[dict[str, Any] | None, bool]:
        norm_fen = normalize_fen(norm_fen)
        cached = self.get_cached_explorer(norm_fen, speeds, ratings)
        if cached is not None:
            return cached, True
        if not allow_network:
            return None, False

        key, sp, rt = self._explorer_cache_key(norm_fen, speeds, ratings)
        full_fen = ensure_full_fen(norm_fen)
        url = (
            "https://explorer.lichess.ovh/lichess"
            f"?variant=standard&speeds={quote(sp)}&ratings={quote(rt)}"
            f"&moves=16&topGames=0&recentGames=0&fen={quote(full_fen)}"
        )

        # Hold the global lock only long enough to re-check the cache and reserve
        # a polite request slot; network I/O and 429 retry sleeps run unlocked so
        # one rate-limited user never blocks Explorer calls for everyone else.
        async with self._global_explorer_lock:
            cached = self.get_cached_explorer(norm_fen, speeds, ratings)
            if cached is not None:
                return cached, True
            now = time.monotonic()
            scheduled = max(
                now,
                type(self)._last_global_explorer_call + self._min_global_interval,
            )
            type(self)._last_global_explorer_call = scheduled
            wait_seconds = scheduled - now
        if wait_seconds > 0:
            await asyncio.sleep(wait_seconds)
        await self._polite_explorer_wait()

        data: dict[str, Any] | None = None
        async with httpx.AsyncClient(timeout=20.0) as client:
            for attempt in range(3):
                resp = await client.get(url, headers=self._auth_headers("application/json"))
                if resp.status_code == 200:
                    data = self._compact_explorer_payload(resp.json(), norm_fen)
                    break
                if resp.status_code == 429:
                    retry_after = float(resp.headers.get("Retry-After", "2.0"))
                    await asyncio.sleep(min(max(retry_after, 1.5), 10.0) * (attempt + 1))
                    continue
                if resp.status_code in (401, 403):
                    raise PermissionError(
                        "Lichess Explorer returned Unauthorized. Reconnect your Lichess account."
                    )
                if resp.status_code >= 500:
                    await asyncio.sleep(1.5 * (attempt + 1))
                    continue
                resp.raise_for_status()

        if data is not None:
            with db_session() as conn:
                conn.execute(
                    """
                    INSERT INTO explorer_cache
                        (cache_key, norm_fen, speeds, ratings, response_json, fetched_at)
                    VALUES (%s, %s, %s, %s, %s, now())
                    ON CONFLICT (cache_key) DO UPDATE SET
                        response_json = EXCLUDED.response_json,
                        fetched_at = now()
                    """,
                    (key, norm_fen, sp, rt, Jsonb(data)),
                )
        return data, False

    @staticmethod
    def _compact_explorer_payload(
        raw: dict[str, Any], norm_fen: str | None = None
    ) -> dict[str, Any]:
        total_w = int(raw.get("white", 0))
        total_d = int(raw.get("draws", 0))
        total_b = int(raw.get("black", 0))
        total = total_w + total_d + total_b
        board: chess.Board | None = None
        if norm_fen:
            try:
                board = chess.Board(ensure_full_fen(norm_fen))
            except Exception:
                board = None
        moves: list[dict[str, Any]] = []
        for move in raw.get("moves", []):
            mw = int(move.get("white", 0))
            md = int(move.get("draws", 0))
            mb = int(move.get("black", 0))
            mtot = mw + md + mb
            uci = str(move.get("uci") or "")
            san = str(move.get("san") or "")
            if board is not None:
                try:
                    uci = board.parse_san(san).uci()
                except Exception:
                    pass
            moves.append(
                {
                    "uci": uci,
                    "san": san,
                    "white": mw,
                    "draws": md,
                    "black": mb,
                    "total": mtot,
                    "freq": (mtot / total) if total > 0 else 0.0,
                    "averageRating": move.get("averageRating"),
                }
            )
        opening = raw.get("opening")
        return {
            "white": total_w,
            "draws": total_d,
            "black": total_b,
            "total": total,
            "opening": opening if isinstance(opening, dict) else None,
            "moves": moves,
        }

    async def get_cloud_eval(self, norm_fen: str) -> dict[str, Any] | None:
        norm_fen = normalize_fen(norm_fen)
        url = f"https://lichess.org/api/cloud-eval?fen={quote(ensure_full_fen(norm_fen))}&multiPv=1"
        try:
            async with httpx.AsyncClient(timeout=10.0) as client:
                resp = await client.get(url, headers=self._auth_headers("application/json"))
                if resp.status_code != 200:
                    return None
                raw = resp.json()
        except Exception:
            return None
        pvs = raw.get("pvs") or []
        if not pvs:
            return None
        top = pvs[0]
        moves_uci = (top.get("moves") or "").split()
        best_uci = moves_uci[0] if moves_uci else None
        best_san = None
        if best_uci:
            board = chess.Board(ensure_full_fen(norm_fen))
            parsed = parse_lichess_uci(board, best_uci)
            if parsed is not None:
                best_uci = parsed.uci()
                best_san = board.san(parsed)
        return {
            "norm_fen": norm_fen,
            "cp": top.get("cp"),
            "mate": top.get("mate"),
            "best_move_uci": best_uci,
            "best_move_san": best_san,
            "pv_san": " ".join(pv_uci_to_san(norm_fen, moves_uci, max_moves=6)),
            "depth": int(raw.get("depth", 0)),
            "source": "cloud",
        }

    def _puzzle_from_item(
        self,
        item: dict[str, Any],
        *,
        angle: str,
        difficulty_bucket: str,
    ) -> dict[str, Any] | None:
        puzzle = item.get("puzzle") or {}
        game = item.get("game") or {}
        puzzle_id = str(puzzle.get("id") or "").strip()
        solution = puzzle.get("solution") or []
        if not puzzle_id or not solution:
            return None

        pre_fen: str | None = None
        trigger_uci: str | None = None
        start_fen: str | None = None

        fen_raw = puzzle.get("fen")
        if fen_raw:
            try:
                board = chess.Board(str(fen_raw))
                start_fen = normalize_fen(board)
                pre_fen = start_fen
                trigger_uci = puzzle.get("lastMove")
            except Exception:
                start_fen = None

        if start_fen is None:
            pgn_text = str(game.get("pgn") or "").strip()
            initial_ply = int(puzzle.get("initialPly") or 0)
            if pgn_text and initial_ply >= 0:
                try:
                    parsed_game = chess.pgn.read_game(io.StringIO(pgn_text))
                    if parsed_game is not None:
                        node = parsed_game
                        board = parsed_game.board()
                        plies: list[tuple[str, str, str]] = []
                        while node.variations and len(plies) <= initial_ply:
                            node = node.variations[0]
                            move = node.move
                            if move not in board.legal_moves:
                                break
                            before = normalize_fen(board)
                            uci = move.uci()
                            board.push(move)
                            plies.append((uci, before, normalize_fen(board)))
                        # Lichess `initialPly` is the zero-based index of the
                        # move immediately before the puzzle position.
                        if len(plies) > initial_ply:
                            trigger_uci, pre_fen, start_fen = plies[initial_ply]
                except Exception:
                    start_fen = None

        if start_fen is None:
            # Last-resort fallback: only accept a position that is not already over.
            try:
                board = chess.Board(str(fen_raw or chess.STARTING_FEN))
                if board.is_game_over():
                    return None
                start_fen = normalize_fen(board)
                pre_fen = start_fen
            except Exception:
                return None

        # Validate and normalize the full solution. This catches off-by-one
        # starts, illegal castling encodings, and malformed Lichess payloads
        # before they can enter the shared puzzle pool.
        board = chess.Board(ensure_full_fen(start_fen))
        normalized_solution: list[str] = []
        for raw_move in solution:
            move = parse_lichess_uci(board, str(raw_move))
            if move is None:
                return None
            normalized_solution.append(move.uci())
            board.push(move)
        solution = normalized_solution

        themes = [str(t) for t in (puzzle.get("themes") or [])]
        rating = int(puzzle.get("rating") or 0) or None
        return {
            "puzzle_id": puzzle_id,
            "pre_fen": pre_fen or start_fen,
            "trigger_uci": trigger_uci,
            "start_fen": start_fen,
            "user_color": turn_color(start_fen),
            "solution_json": [str(m) for m in solution],
            "rating": rating,
            "plays": int(puzzle.get("plays") or 0),
            "themes_json": themes,
            "angle": angle,
            "difficulty_bucket": difficulty_bucket,
            "game_id": str(game.get("id") or "") or None,
            "game_url": (
                f"https://lichess.org/{game['id']}" if game.get("id") else None
            ),
        }

    async def fetch_puzzle_batch(
        self,
        angle: str = "mix",
        difficulty_bucket: str = "normal",
        *,
        nb: int = 30,
    ) -> list[dict[str, Any]]:
        if not self.token:
            raise PermissionError("A Lichess OAuth token is required to fetch puzzles.")
        difficulty = DIFFICULTY_BY_BUCKET.get(difficulty_bucket, "normal")
        url = (
            f"https://lichess.org/api/puzzle/batch/{quote(angle)}"
            f"?nb={max(1, min(50, nb))}&difficulty={quote(difficulty)}"
        )
        async with httpx.AsyncClient(timeout=25.0) as client:
            resp = await client.get(url, headers=self._auth_headers("application/json"))
            if resp.status_code == 429:
                retry_after: int | None = None
                try:
                    retry_after = int(float(resp.headers.get("Retry-After", "")))
                except ValueError:
                    retry_after = None
                raise LichessRateLimitError(retry_after)
            if resp.status_code in (401, 403):
                raise PermissionError(
                    "Lichess rejected the puzzle request. Reconnect your Lichess account."
                )
            resp.raise_for_status()
            raw = resp.json()
        puzzles = []
        for item in raw.get("puzzles") or []:
            parsed = self._puzzle_from_item(
                item, angle=angle, difficulty_bucket=difficulty_bucket
            )
            if parsed is not None:
                puzzles.append(parsed)
        return puzzles

    async def report_puzzle_results(
        self, angle: str, results: list[dict[str, Any]]
    ) -> list[dict[str, Any]]:
        """Report rated first-sight results with the user's own token."""
        if not self.token or not results:
            return []
        url = f"https://lichess.org/api/puzzle/batch/{quote(angle)}"
        payload = {"solutions": results}
        async with httpx.AsyncClient(timeout=25.0) as client:
            resp = await client.post(
                url,
                json=payload,
                headers=self._auth_headers("application/json"),
            )
            if resp.status_code >= 400:
                return []
            try:
                data = resp.json()
            except Exception:
                return []
        rounds = data.get("rounds") or []
        return rounds if isinstance(rounds, list) else []
