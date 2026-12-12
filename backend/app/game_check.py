from __future__ import annotations

import io
from typing import Any

import chess
import chess.pgn

from app.chess_utils import (
    ensure_full_fen,
    fen_to_lichess_analysis_url,
    format_line_san,
    normalize_fen,
    turn_color,
)
from app.db import load_settings
from app.repertoire import load_graph_adjacency


async def check_game_pgn(
    user_id: str,
    pgn_text: str,
    *,
    color: str | None = None,
    evaluate_deviation: bool = True,
) -> dict[str, Any]:
    """Find the exact first repertoire deviation in a single game PGN.

    Evaluation itself is Cloud-first and completed by the browser on a miss; this
    function intentionally never runs a server-side engine.
    """
    cleaned = pgn_text.strip()
    if not cleaned:
        raise ValueError("Please paste a PGN to check.")
    game = chess.pgn.read_game(io.StringIO(cleaned))
    if game is None:
        raise ValueError("Could not parse PGN. Make sure it contains valid chess moves.")

    headers = dict(game.headers)
    settings = load_settings(user_id)
    username = (settings.get("lichess_username") or "").strip().lower()
    resolved_color = color if color in ("white", "black") else None
    if not resolved_color and username:
        if headers.get("White", "").strip().lower() == username:
            resolved_color = "white"
        elif headers.get("Black", "").strip().lower() == username:
            resolved_color = "black"
    if not resolved_color:
        resolved_color = "white"

    adjacency = load_graph_adjacency(user_id, resolved_color)
    board = game.board()
    start_fen = normalize_fen(board)
    moves_list: list[dict[str, Any]] = []
    deviation: dict[str, Any] | None = None
    still_in_book = True
    ply = 0
    for node in game.mainline():
        move = node.move
        if move not in board.legal_moves:
            break
        ply += 1
        from_fen = normalize_fen(board)
        mover_color = turn_color(from_fen)
        san = board.san(move)
        uci = move.uci()
        board.push(move)
        to_fen = normalize_fen(board)
        rep_edges = adjacency.get(from_fen, [])
        matched = next((edge for edge in rep_edges if edge["move_uci"] == uci), None)
        move_in_book = False
        if still_in_book:
            if matched is not None:
                move_in_book = True
            else:
                still_in_book = False
                if not rep_edges:
                    deviated_by = "end_of_book"
                elif mover_color == resolved_color:
                    deviated_by = "user"
                else:
                    deviated_by = "opponent"
                expected_moves = [
                    {
                        "move_uci": edge["move_uci"],
                        "move_san": edge["move_san"],
                        "comments": edge["comments"],
                        "arrows": edge["arrows"],
                        "sources": edge["sources"],
                    }
                    for edge in rep_edges
                ]
                deviation = {
                    "ply": ply,
                    "move_number": (ply + 1) // 2,
                    "mover_color": mover_color,
                    "deviated_by": deviated_by,
                    "from_fen": from_fen,
                    "full_from_fen": ensure_full_fen(from_fen),
                    "to_fen": to_fen,
                    "full_to_fen": ensure_full_fen(to_fen),
                    "played_uci": uci,
                    "played_san": san,
                    "expected_moves": expected_moves,
                    "lichess_url": fen_to_lichess_analysis_url(from_fen, resolved_color),
                    "eval_before": None,
                    "eval_after_played": None,
                    "eval_after_expected": None,
                    "played_cpl": None,
                    "best_move_san": None,
                    "best_move_uci": None,
                    "eval_fens": [from_fen, to_fen],
                    "eval_pending": bool(evaluate_deviation),
                }
        moves_list.append(
            {
                "ply": ply,
                "move_number": (ply + 1) // 2,
                "mover_color": mover_color,
                "from_fen": from_fen,
                "to_fen": to_fen,
                "full_to_fen": ensure_full_fen(to_fen),
                "uci": uci,
                "san": san,
                "in_book": move_in_book,
                "is_deviation": deviation is not None and deviation["ply"] == ply,
                "comments": matched["comments"] if matched else [],
                "sources": matched["sources"] if matched else [],
            }
        )

    book_plies = sum(1 for move in moves_list if move["in_book"])
    return {
        "color": resolved_color,
        "headers": {
            "white": headers.get("White", "?"),
            "black": headers.get("Black", "?"),
            "event": headers.get("Event", ""),
            "date": headers.get("Date", ""),
            "result": headers.get("Result", "*"),
            "opening": headers.get("Opening", ""),
            "site": headers.get("Site", ""),
            "chapter_name": headers.get("ChapterName", ""),
        },
        "start_fen": start_fen,
        "full_start_fen": ensure_full_fen(start_fen),
        "total_plies": len(moves_list),
        "book_plies": book_plies,
        "deviation": deviation,
        "moves": moves_list,
    }


def _resolve_game_color(
    headers: dict[str, str],
    username: str,
    color_override: str | None = None,
) -> str:
    if color_override in ("white", "black"):
        return color_override
    user = username.strip().lower()
    white = headers.get("White", "").strip().lower()
    black = headers.get("Black", "").strip().lower()
    if user:
        if white == user:
            return "white"
        if black == user:
            return "black"
    orientation = headers.get("Orientation", "").strip().lower()
    if orientation in ("white", "black"):
        return orientation
    return "white"


def check_multi_game_pgn(
    user_id: str,
    pgn_text: str,
    *,
    color_override: str | None = None,
    source_label: str = "",
) -> dict[str, Any]:
    cleaned = pgn_text.strip()
    empty = {
        "source_label": source_label,
        "total_games": 0,
        "user_deviations": 0,
        "opponent_deviations": 0,
        "end_of_book_games": 0,
        "in_book_games": 0,
        "top_opponent_deviations": [],
        "top_user_deviations": [],
        "games": [],
    }
    if not cleaned:
        return empty
    settings = load_settings(user_id)
    username = (settings.get("lichess_username") or "").strip().lower()
    adjacencies = {
        "white": load_graph_adjacency(user_id, "white"),
        "black": load_graph_adjacency(user_id, "black"),
    }
    stream = io.StringIO(cleaned)
    games_summary: list[dict[str, Any]] = []
    opponent_aggregate: dict[tuple[str, str, str], dict[str, Any]] = {}
    user_aggregate: dict[tuple[str, str], dict[str, Any]] = {}
    user_dev_count = opponent_dev_count = end_of_book_count = in_book_count = 0
    index = 0
    while True:
        game = chess.pgn.read_game(stream)
        if game is None:
            break
        index += 1
        headers = dict(game.headers)
        color = _resolve_game_color(headers, username, color_override)
        adjacency = adjacencies[color]
        board = game.board()
        sans_up_to_deviation: list[str] = []
        deviation: dict[str, Any] | None = None
        total_plies = 0
        book_plies = 0
        still_in_book = True
        for node in game.mainline():
            move = node.move
            if move not in board.legal_moves:
                break
            total_plies += 1
            from_fen = normalize_fen(board)
            mover_color = turn_color(from_fen)
            san = board.san(move)
            uci = move.uci()
            board.push(move)
            if still_in_book:
                sans_up_to_deviation.append(san)
                rep_edges = adjacency.get(from_fen, [])
                matched = next(
                    (edge for edge in rep_edges if edge["move_uci"] == uci), None
                )
                if matched is not None:
                    book_plies += 1
                else:
                    still_in_book = False
                    if not rep_edges:
                        deviated_by = "end_of_book"
                    elif mover_color == color:
                        deviated_by = "user"
                    else:
                        deviated_by = "opponent"
                    expected_sans = [edge["move_san"] for edge in rep_edges]
                    chapter_url = (
                        rep_edges[0]["sources"][0]["chapter_url"]
                        if rep_edges and rep_edges[0]["sources"]
                        else None
                    )
                    chapter_name = (
                        rep_edges[0]["sources"][0]["chapter_name"]
                        if rep_edges and rep_edges[0]["sources"]
                        else None
                    )
                    line_san = format_line_san(sans_up_to_deviation)
                    deviation = {
                        "ply": total_plies,
                        "move_number": (total_plies + 1) // 2,
                        "deviated_by": deviated_by,
                        "played_san": san,
                        "played_uci": uci,
                        "from_fen": from_fen,
                        "expected_sans": expected_sans,
                        "line_san": line_san,
                        "chapter_name": chapter_name,
                        "chapter_url": chapter_url,
                        "lichess_url": fen_to_lichess_analysis_url(from_fen, color),
                    }
                    if deviated_by == "opponent":
                        opponent_dev_count += 1
                        key = (color, from_fen, uci)
                        entry = opponent_aggregate.get(key)
                        if entry:
                            entry["count"] += 1
                        else:
                            opponent_aggregate[key] = {
                                "color": color,
                                "move_number": deviation["move_number"],
                                "played_san": san,
                                "line_san": line_san,
                                "from_fen": from_fen,
                                "lichess_url": deviation["lichess_url"],
                                "chapter_name": chapter_name,
                                "chapter_url": chapter_url,
                                "count": 1,
                            }
                    elif deviated_by == "user":
                        user_dev_count += 1
                        key = (color, from_fen)
                        entry = user_aggregate.get(key)
                        if entry:
                            entry["count"] += 1
                            if san not in entry["played_sans"]:
                                entry["played_sans"].append(san)
                        else:
                            user_aggregate[key] = {
                                "color": color,
                                "move_number": deviation["move_number"],
                                "played_sans": [san],
                                "expected_sans": expected_sans,
                                "line_san": line_san,
                                "from_fen": from_fen,
                                "lichess_url": deviation["lichess_url"],
                                "chapter_name": chapter_name,
                                "chapter_url": chapter_url,
                                "count": 1,
                            }
                    else:
                        end_of_book_count += 1
        if deviation is None:
            in_book_count += 1
        if total_plies == 0:
            continue
        site = headers.get("Site", "")
        game_url = site if site.startswith("http") else headers.get("ChapterURL", "")
        games_summary.append(
            {
                "index": index,
                "color": color,
                "white": headers.get("White", "?"),
                "black": headers.get("Black", "?"),
                "result": headers.get("Result", "*"),
                "date": headers.get("Date", ""),
                "event": headers.get("Event", ""),
                "chapter_name": headers.get("ChapterName", ""),
                "opening": headers.get("Opening", ""),
                "url": game_url,
                "total_plies": total_plies,
                "book_plies": book_plies,
                "deviation": deviation,
                "pgn": str(game),
            }
        )
    top_opponent = sorted(
        opponent_aggregate.values(), key=lambda item: (-item["count"], item["move_number"])
    )[:10]
    top_user = sorted(
        user_aggregate.values(), key=lambda item: (-item["count"], item["move_number"])
    )[:10]
    return {
        "source_label": source_label,
        "total_games": len(games_summary),
        "user_deviations": user_dev_count,
        "opponent_deviations": opponent_dev_count,
        "end_of_book_games": end_of_book_count,
        "in_book_games": in_book_count,
        "top_opponent_deviations": top_opponent,
        "top_user_deviations": top_user,
        "games": games_summary,
    }
