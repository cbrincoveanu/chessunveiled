from __future__ import annotations

import math
import random
import uuid
from datetime import datetime, timezone
from typing import Any

import chess

from app.chess_utils import (
    START_NORM_FEN,
    board_legal_dests,
    compute_cpl,
    ensure_full_fen,
    format_line_san,
    game_result_status,
    normalize_fen,
    score_to_user_cp,
    turn_color,
)
from app.config import MIN_LOOKUP_EVAL_DEPTH
from app.db import db_session, load_settings
from app.eval_cache import get_cached_eval, lookup_batch, validate_review_eval
from app.lichess import LichessClient
from app.repertoire import detect_scope_entry, load_graph_adjacency


class MissingEvalsError(ValueError):
    def __init__(self, missing: list[str]) -> None:
        super().__init__(f"Missing evaluations for {len(missing)} positions")
        self.missing = missing


def record_training_outcome(
    user_id: str, color: str, norm_fen: str, *, is_correct: bool
) -> None:
    with db_session() as conn:
        row = conn.execute(
            """
            SELECT attempts, correct, missed, streak
            FROM training_stats
            WHERE user_id = %s AND color = %s AND norm_fen = %s
            """,
            (user_id, color, norm_fen),
        ).fetchone()
        if row:
            attempts = int(row["attempts"]) + 1
            correct = int(row["correct"]) + (1 if is_correct else 0)
            missed = int(row["missed"]) + (0 if is_correct else 1)
            streak = (int(row["streak"]) + 1) if is_correct else 0
            conn.execute(
                """
                UPDATE training_stats
                SET attempts = %s, correct = %s, missed = %s, streak = %s,
                    last_seen_at = now()
                WHERE user_id = %s AND color = %s AND norm_fen = %s
                """,
                (attempts, correct, missed, streak, user_id, color, norm_fen),
            )
        else:
            conn.execute(
                """
                INSERT INTO training_stats
                    (user_id, color, norm_fen, attempts, correct, missed, streak, last_seen_at)
                VALUES (%s, %s, %s, 1, %s, %s, %s, now())
                """,
                (
                    user_id,
                    color,
                    norm_fen,
                    1 if is_correct else 0,
                    0 if is_correct else 1,
                    1 if is_correct else 0,
                ),
            )


def load_training_stats(user_id: str, color: str) -> dict[str, dict[str, Any]]:
    with db_session() as conn:
        rows = conn.execute(
            "SELECT * FROM training_stats WHERE user_id = %s AND color = %s",
            (user_id, color),
        ).fetchall()
    return {row["norm_fen"]: dict(row) for row in rows}


def _rustiness_weight(stat: dict[str, Any] | None) -> float:
    if not stat or stat["attempts"] == 0:
        return 2.6
    attempts = int(stat["attempts"])
    missed = int(stat["missed"])
    streak = int(stat.get("streak", 0))
    miss_rate = (missed + 0.5) / (attempts + 1.0)
    days_since = 1.0
    if stat.get("last_seen_at"):
        try:
            value = stat["last_seen_at"]
            dt = value if isinstance(value, datetime) else datetime.fromisoformat(str(value))
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            days_since = max(0.1, (datetime.now(timezone.utc) - dt).total_seconds() / 86400.0)
        except Exception:
            pass
    streak_damp = 1.0 / (1.0 + 0.6 * streak)
    problem_boost = (
        1.6
        if (missed > 0 and (streak == 0 or (attempts - missed) / attempts < 0.65))
        else 1.0
    )
    raw = problem_boost * (1.0 + 3.0 * miss_rate) * math.log2(2.0 + days_since) * streak_damp
    # Cap per-node weight so one missed or transposed position never hijacks
    # move 1 for an entire opening tree.
    return max(0.25, min(5.5, raw))


def _subtree_rustiness_weight(
    fen: str,
    adj: dict[str, list[dict[str, Any]]],
    stats: dict[str, dict[str, Any]],
    color: str,
    memo: dict[str, float],
    visiting: set[str],
    depth: int = 0,
) -> float:
    if fen in memo:
        return memo[fen]
    if fen in visiting or depth > 24:
        return 0.5
    visiting.add(fen)
    own = _rustiness_weight(stats.get(fen)) if turn_color(fen) == color else 0.0
    child_scores = [
        _subtree_rustiness_weight(
            edge["to_fen"], adj, stats, color, memo, visiting, depth + 1
        )
        for edge in adj.get(fen, [])
    ]
    visiting.remove(fen)
    if child_scores:
        best_child = max(child_scores)
        avg_child = sum(child_scores) / len(child_scores)
        # Blend max and average more evenly and decay gently so deep unseen
        # sidelines stay reachable instead of losing to shallow repeats.
        descendant = 0.45 * best_child + 0.55 * avg_child
        score = max(own, 0.97 * descendant) if own > 0 else descendant
    else:
        score = own if own > 0 else 0.5
    memo[fen] = score
    return score


class TrainingManager:
    """Per-user interactive sparring sessions. Never shares mutable state."""

    def __init__(self) -> None:
        self._sessions: dict[str, dict[str, Any]] = {}
        self._recent_branches: dict[tuple[str, str], list[str]] = {}

    def _record_recent_branch(self, user_id: str, color: str, to_fen: str) -> None:
        key = (str(user_id), color)
        recent = self._recent_branches.setdefault(key, [])
        if to_fen in recent:
            recent.remove(to_fen)
        recent.append(to_fen)
        if len(recent) > 8:
            del recent[:-8]

    def _recent_branch_set(self, user_id: str, color: str) -> set[str]:
        return set(self._recent_branches.get((str(user_id), color), []))

    def get_session(self, session_id: str, user_id: str) -> dict[str, Any]:
        sess = self._sessions.get(session_id)
        if not sess or str(sess["user_id"]) != str(user_id):
            raise KeyError(f"Training session '{session_id}' not found")
        return sess

    def _prune_user_sessions(self, user_id: str) -> None:
        user_sessions = [
            sid
            for sid, sess in self._sessions.items()
            if str(sess["user_id"]) == str(user_id)
        ]
        while len(user_sessions) > 25:
            oldest = user_sessions.pop(0)
            self._sessions.pop(oldest, None)

    async def start_session(
        self,
        user_id: str,
        lichess: LichessClient,
        *,
        color: str,
        study_id: str | None = None,
        chapter_id: str | None = None,
        start_fen: str | None = None,
        opponent_mode: str = "realistic",
        include_gaps: bool = False,
        out_of_book_moves: int | None = None,
        sparring_elo: int | None = None,
    ) -> dict[str, Any]:
        settings = load_settings(user_id)
        oob_limit = int(
            out_of_book_moves
            if out_of_book_moves is not None
            else settings["out_of_book_moves"]
        )
        elo = int(sparring_elo if sparring_elo is not None else settings["sparring_elo"])

        adjacency = load_graph_adjacency(
            user_id, color, study_id=study_id, chapter_id=chapter_id
        )
        if not adjacency:
            raise ValueError(
                f"No repertoire moves found for {color} in the selected scope. "
                "Import and sync a Lichess study first."
            )

        if start_fen:
            current_fen = normalize_fen(start_fen)
        elif chapter_id:
            entry = detect_scope_entry(
                user_id, color, study_id=study_id, chapter_id=chapter_id
            )
            current_fen = entry["root_fen"]
        elif study_id:
            current_fen = START_NORM_FEN
            if current_fen not in adjacency:
                entry = detect_scope_entry(user_id, color, study_id=study_id)
                current_fen = entry["root_fen"]
        else:
            current_fen = START_NORM_FEN

        session_id = uuid.uuid4().hex[:12]
        session: dict[str, Any] = {
            "session_id": session_id,
            "user_id": user_id,
            "color": color,
            "study_id": study_id,
            "chapter_id": chapter_id,
            "opponent_mode": opponent_mode,
            "include_gaps": include_gaps,
            "out_of_book_limit": max(0, min(15, oob_limit)),
            "out_of_book_user_moves": 0,
            "sparring_elo": elo,
            "phase": "in_book",
            "current_fen": current_fen,
            "start_fen": current_fen,
            "adj": adjacency,
            "history": [],
            "book_correct": 0,
            "book_missed": 0,
            "missed_positions": set(),
            "last_feedback": None,
            "speeds": settings["explorer_speeds"],
            "ratings": settings["explorer_ratings"],
            "review": None,
            "awaiting_client_opponent_move": False,
        }
        self._sessions[session_id] = session
        self._prune_user_sessions(user_id)

        if turn_color(current_fen) != color:
            await self._play_opponent_turn(session, lichess)
        return self._serialize_state(session)

    async def _choose_in_book_opponent_move(
        self, sess: dict[str, Any], lichess: LichessClient
    ) -> dict[str, Any] | None:
        fen = sess["current_fen"]
        adjacency = sess["adj"]
        color = sess["color"]
        repertoire_edges = adjacency.get(fen, [])
        explorer, _ = await lichess.get_explorer(
            fen, sess["speeds"], sess["ratings"], allow_network=True
        )
        freq_by_uci = (
            {move["uci"]: float(move["freq"]) for move in explorer.get("moves", [])}
            if explorer
            else {}
        )
        if sess["include_gaps"] and explorer and explorer.get("total", 0) >= 30:
            top_moves = [m for m in explorer.get("moves", []) if m["freq"] >= 0.04]
            if top_moves:
                weights = [max(0.01, move["freq"]) for move in top_moves]
                picked = random.choices(top_moves, weights=weights, k=1)[0]
                match = next(
                    (edge for edge in repertoire_edges if edge["move_uci"] == picked["uci"]),
                    None,
                )
                if match:
                    return {
                        "uci": match["move_uci"],
                        "san": match["move_san"],
                        "to_fen": match["to_fen"],
                        "in_book": True,
                        "comments": match["comments"],
                        "arrows": match["arrows"],
                        "sources": match["sources"],
                        "explorer_freq": picked["freq"],
                    }
                board = chess.Board(ensure_full_fen(fen))
                move = chess.Move.from_uci(picked["uci"])
                if move in board.legal_moves:
                    board.push(move)
                    return {
                        "uci": picked["uci"],
                        "san": picked["san"],
                        "to_fen": normalize_fen(board),
                        "in_book": False,
                        "comments": [],
                        "arrows": [],
                        "sources": [],
                        "explorer_freq": picked["freq"],
                    }
        if not repertoire_edges:
            return None
        if sess["opponent_mode"] == "rusty":
            stats = load_training_stats(sess["user_id"], color)
            recent = self._recent_branch_set(sess["user_id"], color)
            memo: dict[str, float] = {}
            weights: list[float] = []
            for edge in repertoire_edges:
                weight = _subtree_rustiness_weight(
                    edge["to_fen"], adjacency, stats, color, memo, {fen}
                )
                exposure = freq_by_uci.get(edge["move_uci"], 0.05)
                cooldown = 0.35 if (edge["to_fen"] in recent and len(repertoire_edges) > 1) else 1.0
                weights.append(max(0.05, weight * (0.65 + exposure) * cooldown))
            chosen = random.choices(repertoire_edges, weights=weights, k=1)[0]
            self._record_recent_branch(sess["user_id"], color, chosen["to_fen"])
        else:
            weights = [
                max(0.01, freq_by_uci.get(edge["move_uci"], 0.03))
                for edge in repertoire_edges
            ]
            chosen = random.choices(repertoire_edges, weights=weights, k=1)[0]
        return {
            "uci": chosen["move_uci"],
            "san": chosen["move_san"],
            "to_fen": chosen["to_fen"],
            "in_book": True,
            "comments": chosen["comments"],
            "arrows": chosen["arrows"],
            "sources": chosen["sources"],
            "explorer_freq": freq_by_uci.get(chosen["move_uci"]),
        }

    async def _choose_out_of_book_opponent_move(
        self, sess: dict[str, Any], lichess: LichessClient
    ) -> dict[str, Any] | None:
        fen = sess["current_fen"]
        board = chess.Board(ensure_full_fen(fen))
        if board.is_game_over():
            return None
        explorer, _ = await lichess.get_explorer(
            fen, sess["speeds"], sess["ratings"], allow_network=True
        )
        if explorer and explorer.get("total", 0) >= 25 and explorer.get("moves"):
            candidates = [move for move in explorer["moves"] if move["total"] >= 5][:6]
            if candidates:
                weights = [max(0.01, move["freq"]) for move in candidates]
                picked = random.choices(candidates, weights=weights, k=1)[0]
                move = chess.Move.from_uci(picked["uci"])
                if move in board.legal_moves:
                    board.push(move)
                    return {
                        "uci": picked["uci"],
                        "san": picked["san"],
                        "to_fen": normalize_fen(board),
                        "in_book": False,
                        "source": "explorer",
                        "explorer_freq": picked["freq"],
                    }
        # The browser engine supplies this move; the server never runs Stockfish.
        return {"awaiting_client": True}

    async def _play_opponent_turn(
        self, sess: dict[str, Any], lichess: LichessClient
    ) -> None:
        if sess["phase"] == "finished":
            return
        board = chess.Board(ensure_full_fen(sess["current_fen"]))
        if board.is_game_over():
            sess["phase"] = "finished"
            return
        if sess["phase"] == "in_book":
            opponent = await self._choose_in_book_opponent_move(sess, lichess)
            if opponent is not None:
                from_fen = sess["current_fen"]
                sess["history"].append(
                    {
                        "ply": len(sess["history"]) + 1,
                        "actor": "opponent",
                        "from_fen": from_fen,
                        "to_fen": opponent["to_fen"],
                        "uci": opponent["uci"],
                        "san": opponent["san"],
                        "in_book": opponent["in_book"],
                        "comments": opponent.get("comments", []),
                        "arrows": opponent.get("arrows", []),
                        "sources": opponent.get("sources", []),
                        "explorer_freq": opponent.get("explorer_freq"),
                        "source": "repertoire" if opponent["in_book"] else "explorer_gap",
                    }
                )
                sess["current_fen"] = opponent["to_fen"]
                if not opponent["in_book"]:
                    sess["phase"] = (
                        "out_of_book" if sess["out_of_book_limit"] > 0 else "finished"
                    )
                elif sess["current_fen"] not in sess["adj"]:
                    sess["phase"] = (
                        "out_of_book" if sess["out_of_book_limit"] > 0 else "finished"
                    )
                return
            if sess["out_of_book_limit"] <= 0:
                sess["phase"] = "finished"
                return
            sess["phase"] = "out_of_book"
        if sess["phase"] == "out_of_book":
            opponent = await self._choose_out_of_book_opponent_move(sess, lichess)
            if opponent is None:
                sess["phase"] = "finished"
                return
            if opponent.get("awaiting_client"):
                sess["awaiting_client_opponent_move"] = True
                return
            from_fen = sess["current_fen"]
            sess["history"].append(
                {
                    "ply": len(sess["history"]) + 1,
                    "actor": "opponent",
                    "from_fen": from_fen,
                    "to_fen": opponent["to_fen"],
                    "uci": opponent["uci"],
                    "san": opponent["san"],
                    "in_book": False,
                    "comments": [],
                    "arrows": [],
                    "explorer_freq": opponent.get("explorer_freq"),
                    "source": opponent.get("source", "explorer"),
                }
            )
            sess["current_fen"] = opponent["to_fen"]
            if chess.Board(ensure_full_fen(sess["current_fen"])).is_game_over():
                sess["phase"] = "finished"

    async def submit_move(
        self,
        session_id: str,
        user_id: str,
        move_uci: str,
        lichess: LichessClient,
        *,
        force_out_of_book: bool = False,
    ) -> dict[str, Any]:
        sess = self.get_session(session_id, user_id)
        if sess["phase"] == "finished":
            return self._serialize_state(sess)
        fen = sess["current_fen"]
        board = chess.Board(ensure_full_fen(fen))
        if turn_color(fen) != sess["color"]:
            raise ValueError("It is not your turn.")
        try:
            move = chess.Move.from_uci(move_uci)
        except ValueError as exc:
            raise ValueError(f"Invalid UCI move: {move_uci}") from exc
        if move not in board.legal_moves:
            raise ValueError(f"Illegal move: {move_uci}")
        san = board.san(move)
        board.push(move)
        to_fen = normalize_fen(board)

        if sess["phase"] == "in_book":
            expected_edges = sess["adj"].get(fen, [])
            matched = next(
                (edge for edge in expected_edges if edge["move_uci"] == move_uci), None
            )
            if matched:
                first_try = fen not in sess["missed_positions"]
                if first_try:
                    sess["book_correct"] += 1
                    record_training_outcome(
                        user_id, sess["color"], fen, is_correct=True
                    )
                sess["history"].append(
                    {
                        "ply": len(sess["history"]) + 1,
                        "actor": "user",
                        "from_fen": fen,
                        "to_fen": to_fen,
                        "uci": move_uci,
                        "san": san,
                        "in_book": True,
                        "comments": matched["comments"],
                        "arrows": matched["arrows"],
                        "sources": matched["sources"],
                        "source": "repertoire",
                    }
                )
                sess["current_fen"] = to_fen
                sess["last_feedback"] = {
                    "kind": "correct",
                    "move_san": san,
                    "comments": matched["comments"],
                    "arrows": matched["arrows"],
                    "sources": matched["sources"],
                    "message": "Book move!",
                }
                if board.is_game_over():
                    sess["phase"] = "finished"
                elif to_fen not in sess["adj"]:
                    if sess["out_of_book_limit"] > 0:
                        sess["phase"] = "out_of_book"
                        sess["last_feedback"]["message"] = (
                            "End of book line! Now sparring out of book."
                        )
                        await self._play_opponent_turn(sess, lichess)
                    else:
                        sess["phase"] = "finished"
                        sess["last_feedback"]["message"] = "Line complete!"
                else:
                    await self._play_opponent_turn(sess, lichess)
                return self._serialize_state(sess)

            if not force_out_of_book and expected_edges:
                if fen not in sess["missed_positions"]:
                    sess["missed_positions"].add(fen)
                    sess["book_missed"] += 1
                    record_training_outcome(
                        user_id, sess["color"], fen, is_correct=False
                    )
                primary = expected_edges[0]
                expected_sans = [edge["move_san"] for edge in expected_edges]
                sess["last_feedback"] = {
                    "kind": "wrong",
                    "played_san": san,
                    "played_uci": move_uci,
                    "hint_piece_square": primary["move_uci"][:2],
                    "expected_san": primary["move_san"],
                    "expected_uci": primary["move_uci"],
                    "expected_sans": expected_sans,
                    "comments": primary["comments"],
                    "arrows": primary["arrows"],
                    "sources": primary["sources"],
                    "message": (
                        f"{san} isn't in your repertoire here. "
                        "Try again, or reveal/play on."
                        if len(expected_sans) > 1
                        else f"{san} isn't your repertoire move here. "
                        "Try again, or reveal/play on."
                    ),
                }
                return self._serialize_state(sess)
            sess["phase"] = "out_of_book"

        sess["out_of_book_user_moves"] += 1
        sess["history"].append(
            {
                "ply": len(sess["history"]) + 1,
                "actor": "user",
                "from_fen": fen,
                "to_fen": to_fen,
                "uci": move_uci,
                "san": san,
                "in_book": False,
                "comments": [],
                "arrows": [],
                "source": "out_of_book",
            }
        )
        sess["current_fen"] = to_fen
        sess["last_feedback"] = {
            "kind": "out_of_book",
            "move_san": san,
            "comments": [],
            "arrows": [],
            "message": (
                f"Out-of-book move {sess['out_of_book_user_moves']}/"
                f"{sess['out_of_book_limit']}"
            ),
        }
        if board.is_game_over() or sess["out_of_book_user_moves"] >= sess["out_of_book_limit"]:
            sess["phase"] = "finished"
        else:
            await self._play_opponent_turn(sess, lichess)
        return self._serialize_state(sess)

    async def submit_opponent_move(
        self, session_id: str, user_id: str, move_uci: str
    ) -> dict[str, Any]:
        sess = self.get_session(session_id, user_id)
        if not sess.get("awaiting_client_opponent_move"):
            raise ValueError("This session is not waiting for a browser engine move.")
        fen = sess["current_fen"]
        board = chess.Board(ensure_full_fen(fen))
        if turn_color(fen) == sess["color"]:
            raise ValueError("It is not the opponent's turn.")
        try:
            move = chess.Move.from_uci(move_uci)
        except ValueError as exc:
            raise ValueError(f"Invalid UCI move: {move_uci}") from exc
        if move not in board.legal_moves:
            raise ValueError(f"Illegal move: {move_uci}")
        san = board.san(move)
        board.push(move)
        sess["history"].append(
            {
                "ply": len(sess["history"]) + 1,
                "actor": "opponent",
                "from_fen": fen,
                "to_fen": normalize_fen(board),
                "uci": move_uci,
                "san": san,
                "in_book": False,
                "comments": [],
                "arrows": [],
                "explorer_freq": None,
                "source": "client_wasm",
            }
        )
        sess["current_fen"] = normalize_fen(board)
        sess["awaiting_client_opponent_move"] = False
        if board.is_game_over():
            sess["phase"] = "finished"
        return self._serialize_state(sess)

    def get_hint(self, session_id: str, user_id: str) -> dict[str, Any]:
        sess = self.get_session(session_id, user_id)
        fen = sess["current_fen"]
        edges = sess["adj"].get(fen, [])
        if not edges:
            return {"available": False}
        primary = edges[0]
        return {
            "available": True,
            "from_square": primary["move_uci"][:2],
            "move_uci": primary["move_uci"],
            "move_san": primary["move_san"],
            "expected_sans": [edge["move_san"] for edge in edges],
            "comments": primary["comments"],
            "arrows": primary["arrows"],
            "sources": primary["sources"],
        }

    async def prepare_review(
        self, session_id: str, user_id: str, lichess: LichessClient
    ) -> dict[str, Any]:
        sess = self.get_session(session_id, user_id)
        depth = MIN_LOOKUP_EVAL_DEPTH
        fens = [sess["start_fen"]] + [move["to_fen"] for move in sess["history"]]
        result = await lookup_batch(list(dict.fromkeys(fens)), lichess, min_depth=depth)
        result["depth"] = depth
        return result

    async def finish_and_review(
        self,
        session_id: str,
        user_id: str,
        fallback_evals: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        sess = self.get_session(session_id, user_id)
        sess["phase"] = "finished"
        sess["awaiting_client_opponent_move"] = False
        color = sess["color"]
        if not sess["history"]:
            review = {
                "summary": "No moves played yet.",
                "avg_oob_cpl": None,
                "avg_total_cpl": None,
                "book_correct": sess["book_correct"],
                "book_missed": sess["book_missed"],
                "moves": [],
            }
            sess["review"] = review
            return self._serialize_state(sess)

        transient: dict[str, dict[str, Any]] = {}
        for item in fallback_evals or []:
            checked = validate_review_eval(item)
            if checked is not None:
                transient[checked["norm_fen"]] = checked

        fens = [sess["start_fen"]] + [move["to_fen"] for move in sess["history"]]
        evals: dict[str, dict[str, Any]] = {}
        missing: list[str] = []
        for fen in dict.fromkeys(fens):
            cached = get_cached_eval(fen)
            if cached is not None:
                evals[fen] = cached
            elif fen in transient:
                evals[fen] = transient[fen]
            else:
                missing.append(fen)
        if missing:
            raise MissingEvalsError(missing)

        reviewed_moves: list[dict[str, Any]] = []
        oob_cpls: list[int] = []
        all_user_cpls: list[int] = []
        worst_user_move: dict[str, Any] | None = None
        for move in sess["history"]:
            before = evals[move["from_fen"]]
            after = evals[move["to_fen"]]
            mover_color = turn_color(move["from_fen"])
            cpl = compute_cpl(
                before["cp"], before["mate"], after["cp"], after["mate"], mover_color
            )
            if before.get("best_move_uci") == move["uci"]:
                cpl = 0
            tag = "good"
            if cpl >= 200:
                tag = "blunder"
            elif cpl >= 100:
                tag = "mistake"
            elif cpl >= 50:
                tag = "inaccuracy"
            item = {
                **move,
                "eval_before": before["label"],
                "eval_after": after["label"],
                "eval_cp_white": after["cp"],
                "eval_mate_white": after["mate"],
                "best_move_uci": before.get("best_move_uci"),
                "best_move_san": before.get("best_move_san"),
                "best_pv_san": before.get("pv_san", ""),
                "cpl": cpl,
                "tag": tag,
            }
            reviewed_moves.append(item)
            if move["actor"] == "user":
                all_user_cpls.append(cpl)
                if not move["in_book"]:
                    oob_cpls.append(cpl)
                if worst_user_move is None or cpl > worst_user_move["cpl"]:
                    worst_user_move = item

        final_eval = evals[sess["current_fen"]]
        final_user_cp = score_to_user_cp(
            final_eval["cp"], final_eval["mate"], color
        )
        avg_oob = round(sum(oob_cpls) / len(oob_cpls), 1) if oob_cpls else None
        avg_all = round(sum(all_user_cpls) / len(all_user_cpls), 1) if all_user_cpls else None
        if avg_oob is not None and avg_oob <= 25 and final_user_cp >= -50:
            verdict = "Strong opening and clean out-of-book play!"
        elif avg_oob is not None and avg_oob <= 60:
            verdict = "Solid round with a couple of small improvements available."
        elif avg_oob is not None:
            verdict = "Tricky out-of-book phase — review the key moment below."
        else:
            verdict = "Repertoire recall complete!"
        sess["review"] = {
            "verdict": verdict,
            "final_eval": final_eval["label"],
            "final_user_cp": final_user_cp,
            "avg_oob_cpl": avg_oob,
            "avg_total_cpl": avg_all,
            "book_correct": sess["book_correct"],
            "book_missed": sess["book_missed"],
            "worst_user_move": worst_user_move,
            "moves": reviewed_moves,
        }

        user_reviewed = [m for m in reviewed_moves if m["actor"] == "user"]
        good_cnt = sum(1 for move in user_reviewed if move["tag"] == "good")
        inacc_cnt = sum(1 for move in user_reviewed if move["tag"] == "inaccuracy")
        mist_cnt = sum(1 for move in user_reviewed if move["tag"] == "mistake")
        blund_cnt = sum(1 for move in user_reviewed if move["tag"] == "blunder")
        detail_study_id = sess["study_id"]
        detail_chapter_id = sess["chapter_id"]
        detail_chapter_name = None
        for history_move in reversed(sess["history"]):
            if history_move.get("in_book") and history_move.get("sources"):
                source = history_move["sources"][0]
                detail_study_id = detail_study_id or source.get("study_id")
                detail_chapter_id = detail_chapter_id or source.get("chapter_id")
                detail_chapter_name = source.get("chapter_name")
                break
        with db_session() as conn:
            conn.execute(
                """
                INSERT INTO training_sessions (
                    session_id, user_id, color, study_id, chapter_id, chapter_name,
                    line_san, book_correct, book_missed, oob_moves, avg_oob_cpl,
                    avg_total_cpl, good_count, inaccuracy_count, mistake_count,
                    blunder_count, final_eval, finished_at
                ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s,
                          %s, %s, %s, %s, %s, now())
                ON CONFLICT (session_id) DO UPDATE SET
                    line_san = EXCLUDED.line_san,
                    book_correct = EXCLUDED.book_correct,
                    book_missed = EXCLUDED.book_missed,
                    oob_moves = EXCLUDED.oob_moves,
                    avg_oob_cpl = EXCLUDED.avg_oob_cpl,
                    avg_total_cpl = EXCLUDED.avg_total_cpl,
                    good_count = EXCLUDED.good_count,
                    inaccuracy_count = EXCLUDED.inaccuracy_count,
                    mistake_count = EXCLUDED.mistake_count,
                    blunder_count = EXCLUDED.blunder_count,
                    final_eval = EXCLUDED.final_eval,
                    finished_at = now()
                """,
                (
                    sess["session_id"],
                    user_id,
                    color,
                    detail_study_id,
                    detail_chapter_id,
                    detail_chapter_name,
                    format_line_san([move["san"] for move in sess["history"]]),
                    sess["book_correct"],
                    sess["book_missed"],
                    len(oob_cpls),
                    avg_oob,
                    avg_all,
                    good_cnt,
                    inacc_cnt,
                    mist_cnt,
                    blund_cnt,
                    final_eval["label"],
                ),
            )
        return self._serialize_state(sess)

    def _serialize_state(self, sess: dict[str, Any]) -> dict[str, Any]:
        board = chess.Board(ensure_full_fen(sess["current_fen"]))
        last_move = sess["history"][-1] if sess["history"] else None
        status = game_result_status(board)
        return {
            "session_id": sess["session_id"],
            "color": sess["color"],
            "study_id": sess["study_id"],
            "chapter_id": sess["chapter_id"],
            "opponent_mode": sess["opponent_mode"],
            "include_gaps": sess["include_gaps"],
            "phase": sess["phase"],
            "current_fen": sess["current_fen"],
            "full_fen": ensure_full_fen(sess["current_fen"]),
            "start_fen": sess["start_fen"],
            "turn": turn_color(sess["current_fen"]),
            "legal_dests": (
                board_legal_dests(board) if sess["phase"] != "finished" else {}
            ),
            "in_check": board.is_check(),
            "game_over": status,
            "last_move": (
                {"from": last_move["uci"][:2], "to": last_move["uci"][2:4]}
                if last_move
                else None
            ),
            "out_of_book_user_moves": sess["out_of_book_user_moves"],
            "out_of_book_limit": sess["out_of_book_limit"],
            "sparring_elo": sess["sparring_elo"],
            "book_correct": sess["book_correct"],
            "book_missed": sess["book_missed"],
            "line_san": format_line_san([move["san"] for move in sess["history"]]),
            "history": sess["history"],
            "last_feedback": sess["last_feedback"],
            "review": sess["review"],
            "awaiting_client_opponent_move": bool(
                sess.get("awaiting_client_opponent_move")
            ),
        }
