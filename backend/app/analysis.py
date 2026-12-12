from __future__ import annotations

import heapq
from typing import Any, Callable

import chess
from psycopg.types.json import Jsonb

from app.chess_utils import (
    START_NORM_FEN,
    ensure_full_fen,
    fen_to_lichess_analysis_url,
    format_line_san,
    normalize_fen,
    turn_color,
)
from app.db import db_session, load_settings
from app.lichess import LichessClient
from app.repertoire import detect_scope_entry, load_graph_adjacency

ProgressCb = Callable[[int, int, str], None]


def save_analysis_snapshot(
    user_id: str,
    kind: str,
    color: str,
    scope_key: str,
    result: dict[str, Any],
) -> None:
    key = f"{kind}:{color}:{scope_key}"
    with db_session() as conn:
        conn.execute(
            """
            INSERT INTO analysis_snapshots
                (user_id, snapshot_key, kind, color, scope_key, result_json, created_at)
            VALUES (%s, %s, %s, %s, %s, %s, now())
            ON CONFLICT (user_id, snapshot_key) DO UPDATE SET
                result_json = EXCLUDED.result_json,
                created_at = now()
            """,
            (user_id, key, kind, color, scope_key, Jsonb(result)),
        )


def load_analysis_snapshot(
    user_id: str, kind: str, color: str, scope_key: str
) -> dict[str, Any] | None:
    key = f"{kind}:{color}:{scope_key}"
    with db_session() as conn:
        row = conn.execute(
            """
            SELECT result_json, created_at
            FROM analysis_snapshots
            WHERE user_id = %s AND snapshot_key = %s
            """,
            (user_id, key),
        ).fetchone()
    if not row:
        return None
    data = row["result_json"]
    if not isinstance(data, dict):
        return None
    data["cached_at"] = row["created_at"]
    return data


def _nearest_chapter_for_fen(
    adjacency: dict[str, list[dict[str, Any]]],
    path: list[dict[str, str]],
) -> dict[str, str] | None:
    for step in reversed(path):
        for edge in adjacency.get(step["from_fen"], []):
            if edge["move_uci"] == step["uci"] and edge["sources"]:
                return edge["sources"][0]
    return None


async def run_gap_finder(
    user_id: str,
    color: str,
    lichess: LichessClient,
    *,
    study_id: str | None = None,
    root_fen: str | None = None,
    min_reach_prob: float | None = None,
    max_ply: int | None = None,
    max_api_calls: int | None = None,
    min_games: int = 20,
    progress_cb: ProgressCb | None = None,
) -> dict[str, Any]:
    settings = load_settings(user_id)
    speeds: list[str] = settings["explorer_speeds"]
    ratings: list[int] = settings["explorer_ratings"]
    min_reach = float(
        min_reach_prob if min_reach_prob is not None else settings["gap_min_reach"]
    )
    ply_limit = int(max_ply if max_ply is not None else settings["gap_max_ply"])
    api_budget = int(
        max_api_calls if max_api_calls is not None else settings["gap_max_api_calls"]
    )
    adjacency = load_graph_adjacency(user_id, color, study_id=study_id)

    if root_fen:
        start_fen = normalize_fen(root_fen)
        prefix_moves: list[dict[str, str]] = []
    elif study_id:
        entry = detect_scope_entry(user_id, color, study_id=study_id)
        start_fen = entry["root_fen"]
        prefix_moves = entry["prefix_moves"]
    else:
        start_fen = START_NORM_FEN
        prefix_moves = []

    start_ply = len(prefix_moves)
    effective_max_ply = start_ply + ply_limit
    counter = 0
    heap: list[tuple[float, int, int, str, list[dict[str, str]]]] = []
    heapq.heappush(heap, (-1.0, start_ply, counter, start_fen, list(prefix_moves)))
    expanded_opponent: set[str] = set()
    expanded_user: set[str] = set()
    gaps_by_fen: dict[str, dict[str, Any]] = {}
    api_calls_made = 0
    cache_hits = 0
    positions_scanned = 0
    budget_exhausted = False

    while heap:
        neg_reach, ply, _, fen, path = heapq.heappop(heap)
        reach = -neg_reach
        if reach < min_reach or ply > effective_max_ply:
            continue
        positions_scanned += 1
        side = turn_color(fen)
        if side == color:
            user_edges = adjacency.get(fen, [])
            if not user_edges:
                if path:
                    last_step = path[-1]
                    chapter_source = _nearest_chapter_for_fen(adjacency, path[:-1])
                    existing = gaps_by_fen.get(fen)
                    if existing:
                        existing["reach_prob"] += reach
                        existing["transpositions"] += 1
                    else:
                        gaps_by_fen[fen] = {
                            "norm_fen": fen,
                            "full_fen": ensure_full_fen(fen),
                            "parent_fen": last_step["from_fen"],
                            "trigger_move_uci": last_step["uci"],
                            "trigger_move_san": last_step["san"],
                            "move_prob": last_step.get("move_prob", 0.0),
                            "games_at_move": last_step.get("move_games", 0),
                            "reach_prob": reach,
                            "ply": ply,
                            "line_san": format_line_san(
                                [step["san"] for step in path]
                            ),
                            "path": [
                                {
                                    "uci": step["uci"],
                                    "san": step["san"],
                                    "from_fen": step["from_fen"],
                                    "to_fen": step["to_fen"],
                                }
                                for step in path
                            ],
                            "transpositions": 1,
                            "chapter_name": (
                                chapter_source["chapter_name"]
                                if chapter_source
                                else None
                            ),
                            "chapter_url": (
                                chapter_source["chapter_url"]
                                if chapter_source
                                else None
                            ),
                            "lichess_url": fen_to_lichess_analysis_url(fen, color),
                        }
                else:
                    gaps_by_fen[fen] = {
                        "norm_fen": fen,
                        "full_fen": ensure_full_fen(fen),
                        "parent_fen": None,
                        "trigger_move_uci": None,
                        "trigger_move_san": None,
                        "move_prob": 1.0,
                        "games_at_move": 0,
                        "reach_prob": reach,
                        "ply": ply,
                        "line_san": "(Starting position)",
                        "path": [],
                        "transpositions": 1,
                        "chapter_name": None,
                        "chapter_url": None,
                        "lichess_url": fen_to_lichess_analysis_url(fen, color),
                    }
                continue
            if fen in expanded_user:
                continue
            expanded_user.add(fen)
            primary = user_edges[0]
            counter += 1
            next_path = path + [
                {
                    "uci": primary["move_uci"],
                    "san": primary["move_san"],
                    "from_fen": fen,
                    "to_fen": primary["to_fen"],
                    "move_prob": 1.0,
                }
            ]
            heapq.heappush(
                heap, (-reach, ply + 1, counter, primary["to_fen"], next_path)
            )
        else:
            if fen in expanded_opponent:
                continue
            expanded_opponent.add(fen)
            cached = lichess.get_cached_explorer(fen, speeds, ratings)
            if cached is not None:
                explorer = cached
                cache_hits += 1
            else:
                if api_calls_made >= api_budget:
                    budget_exhausted = True
                    continue
                explorer, from_cache = await lichess.get_explorer(fen, speeds, ratings)
                if from_cache:
                    cache_hits += 1
                else:
                    api_calls_made += 1
            if progress_cb:
                progress_cb(
                    api_calls_made + cache_hits,
                    max(api_budget, api_calls_made + cache_hits + len(heap)),
                    (
                        f"Scanning gaps ({len(gaps_by_fen)} found, "
                        f"{api_calls_made} API / {cache_hits} cached)"
                    ),
                )
            if not explorer or explorer.get("total", 0) < min_games:
                continue
            board = chess.Board(ensure_full_fen(fen))
            for move in explorer.get("moves", []):
                freq = float(move.get("freq", 0.0))
                child_reach = reach * freq
                if child_reach < min_reach:
                    continue
                try:
                    mv = chess.Move.from_uci(move["uci"])
                    if mv not in board.legal_moves:
                        continue
                    next_board = board.copy(stack=False)
                    next_board.push(mv)
                    next_fen = normalize_fen(next_board)
                except Exception:
                    continue
                counter += 1
                next_path = path + [
                    {
                        "uci": move["uci"],
                        "san": move["san"],
                        "from_fen": fen,
                        "to_fen": next_fen,
                        "move_prob": freq,
                        "move_games": int(move.get("total", 0)),
                    }
                ]
                heapq.heappush(
                    heap, (-child_reach, ply + 1, counter, next_fen, next_path)
                )

    gaps = sorted(gaps_by_fen.values(), key=lambda gap: -gap["reach_prob"])
    for gap in gaps:
        gap["reach_pct"] = round(gap["reach_prob"] * 100.0, 2)
        gap["move_pct"] = round(gap["move_prob"] * 100.0, 1)
    result = {
        "color": color,
        "study_id": study_id,
        "root_fen": start_fen,
        "root_line_san": format_line_san([step["san"] for step in prefix_moves]),
        "speeds": speeds,
        "ratings": ratings,
        "min_reach_pct": round(min_reach * 100.0, 2),
        "positions_scanned": positions_scanned,
        "api_calls_made": api_calls_made,
        "cache_hits": cache_hits,
        "budget_exhausted": budget_exhausted,
        "total_gaps": len(gaps),
        "gaps": gaps[:100],
    }
    save_analysis_snapshot(
        user_id, "gaps", color, f"{study_id or 'all'}:{start_fen}", result
    )
    return result
