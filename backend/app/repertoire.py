from __future__ import annotations

import hashlib
import io
from collections import deque
from typing import Any

import chess
import chess.pgn
from psycopg.types.json import Jsonb

from app.chess_utils import (
    START_NORM_FEN,
    ensure_full_fen,
    extract_study_id,
    fen_to_lichess_analysis_url,
    format_line_san,
    normalize_fen,
    parse_lichess_comment,
    turn_color,
)
from app.db import db_session
from app.lichess import LichessClient


def parse_study_pgn(
    study_id: str,
    pgn_text: str,
    color_override: str | None = None,
) -> dict[str, Any]:
    """Parse a multi-chapter Lichess study PGN into chapter metadata and edges."""
    stream = io.StringIO(pgn_text)
    chapters: list[dict[str, Any]] = []
    edges: list[dict[str, Any]] = []
    study_name = ""

    order = 0
    while True:
        game = chess.pgn.read_game(stream)
        if game is None:
            break
        order += 1
        headers = game.headers

        if not study_name:
            study_name = headers.get("StudyName", "").strip()
            if not study_name:
                event = headers.get("Event", "").strip()
                study_name = event.split(":")[0].strip() if ":" in event else event

        chapter_name = headers.get("ChapterName", "").strip()
        if not chapter_name:
            event = headers.get("Event", "").strip()
            chapter_name = (
                event.split(":", 1)[1].strip() if ":" in event else f"Chapter {order}"
            )

        chapter_url = headers.get("ChapterURL", "").strip()
        if chapter_url:
            tail = chapter_url.rstrip("/").split("/")[-1]
            chapter_id = f"{study_id}:{tail}"
        else:
            suffix = hashlib.sha1(f"{study_id}:{order}:{chapter_name}".encode()).hexdigest()[:8]
            chapter_id = f"{study_id}:{suffix}"

        orientation = (headers.get("Orientation") or "").strip().lower()
        if color_override in ("white", "black"):
            color = color_override
        elif orientation in ("white", "black"):
            color = orientation
        else:
            title = f"{study_name} {chapter_name}".lower()
            color = "black" if "black" in title and "white" not in title else "white"

        root_board = game.board()
        start_fen = normalize_fen(root_board)

        preview_sans: list[str] = []
        node_iter = game
        preview_board = root_board.copy()
        while node_iter.variations and len(preview_sans) < 8:
            nxt = node_iter.variations[0]
            preview_sans.append(preview_board.san(nxt.move))
            preview_board.push(nxt.move)
            node_iter = nxt

        chapters.append(
            {
                "chapter_id": chapter_id,
                "study_id": study_id,
                "chapter_order": order,
                "name": chapter_name,
                "url": chapter_url or f"https://lichess.org/study/{study_id}",
                "color": color,
                "eco": headers.get("ECO", "").strip(),
                "opening": headers.get("Opening", "").strip(),
                "start_fen": start_fen,
                "first_moves_san": format_line_san(preview_sans),
            }
        )

        def walk(
            node: chess.pgn.GameNode,
            board: chess.Board,
            is_mainline: bool,
            ply: int,
        ) -> None:
            for idx, child in enumerate(node.variations):
                move = child.move
                if move not in board.legal_moves:
                    continue
                from_fen = normalize_fen(board)
                move_san = board.san(move)
                move_uci = move.uci()
                next_board = board.copy(stack=False)
                next_board.push(move)
                to_fen = normalize_fen(next_board)
                comment, shapes = parse_lichess_comment(child.comment or "")
                child_mainline = is_mainline and idx == 0
                edges.append(
                    {
                        "color": color,
                        "from_fen": from_fen,
                        "move_uci": move_uci,
                        "move_san": move_san,
                        "to_fen": to_fen,
                        "is_user_turn": turn_color(from_fen) == color,
                        "study_id": study_id,
                        "chapter_id": chapter_id,
                        "chapter_name": chapter_name,
                        "chapter_url": chapter_url
                        or f"https://lichess.org/study/{study_id}",
                        "is_mainline": child_mainline,
                        "comment": comment,
                        "arrows": shapes,
                        "ply": ply + 1,
                    }
                )
                walk(child, next_board, child_mainline, ply + 1)

        walk(game, root_board, True, 0)

    return {
        "study_id": study_id,
        "study_name": study_name or f"Study {study_id}",
        "chapters": chapters,
        "edges": edges,
    }


def rebuild_repertoire_graph(user_id: str) -> dict[str, Any]:
    """Rebuild only this user's merged repertoire graph from stored study PGNs."""
    with db_session() as conn:
        studies = conn.execute(
            """
            SELECT study_id, name, color_override, raw_pgn
            FROM studies
            WHERE user_id = %s AND enabled = TRUE
            ORDER BY created_at
            """,
            (user_id,),
        ).fetchall()

        conn.execute("DELETE FROM repertoire_edge_sources WHERE user_id = %s", (user_id,))
        conn.execute("DELETE FROM repertoire_moves WHERE user_id = %s", (user_id,))
        conn.execute("DELETE FROM chapters WHERE user_id = %s", (user_id,))

        total_chapters = 0
        total_edges = 0
        for study in studies:
            raw_pgn = study["raw_pgn"]
            if not raw_pgn:
                continue
            parsed = parse_study_pgn(
                study["study_id"], raw_pgn, study["color_override"]
            )
            for chapter in parsed["chapters"]:
                conn.execute(
                    """
                    INSERT INTO chapters
                        (user_id, chapter_id, study_id, chapter_order, name, url,
                         color, eco, opening, start_fen, first_moves_san)
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    """,
                    (
                        user_id,
                        chapter["chapter_id"],
                        chapter["study_id"],
                        chapter["chapter_order"],
                        chapter["name"],
                        chapter["url"],
                        chapter["color"],
                        chapter["eco"],
                        chapter["opening"],
                        chapter["start_fen"],
                        chapter["first_moves_san"],
                    ),
                )

            seen_positions: set[str] = set()
            for edge in parsed["edges"]:
                seen_positions.add(edge["from_fen"])
                seen_positions.add(edge["to_fen"])
                conn.execute(
                    """
                    INSERT INTO repertoire_moves
                        (user_id, color, from_fen, move_uci, move_san, to_fen, is_user_turn)
                    VALUES (%s, %s, %s, %s, %s, %s, %s)
                    ON CONFLICT (user_id, color, from_fen, move_uci) DO NOTHING
                    """,
                    (
                        user_id,
                        edge["color"],
                        edge["from_fen"],
                        edge["move_uci"],
                        edge["move_san"],
                        edge["to_fen"],
                        edge["is_user_turn"],
                    ),
                )
                conn.execute(
                    """
                    INSERT INTO repertoire_edge_sources
                        (user_id, color, from_fen, move_uci, study_id, chapter_id,
                         chapter_name, chapter_url, is_mainline, comment, arrows_json, ply)
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    """,
                    (
                        user_id,
                        edge["color"],
                        edge["from_fen"],
                        edge["move_uci"],
                        edge["study_id"],
                        edge["chapter_id"],
                        edge["chapter_name"],
                        edge["chapter_url"],
                        edge["is_mainline"],
                        edge["comment"],
                        Jsonb(edge["arrows"]),
                        edge["ply"],
                    ),
                )

            conn.execute(
                """
                UPDATE studies
                SET name = CASE WHEN %s <> '' THEN %s ELSE name END,
                    chapter_count = %s,
                    position_count = %s
                WHERE user_id = %s AND study_id = %s
                """,
                (
                    parsed["study_name"],
                    parsed["study_name"],
                    len(parsed["chapters"]),
                    len(seen_positions),
                    user_id,
                    study["study_id"],
                ),
            )
            total_chapters += len(parsed["chapters"])
            total_edges += len(parsed["edges"])

    return {"chapters": total_chapters, "edge_sources": total_edges}


def list_studies(user_id: str) -> list[dict[str, Any]]:
    with db_session() as conn:
        rows = conn.execute(
            """
            SELECT study_id, name, color_override, enabled, last_synced_at,
                   chapter_count, position_count, created_at
            FROM studies
            WHERE user_id = %s
            ORDER BY created_at ASC
            """,
            (user_id,),
        ).fetchall()
        studies: list[dict[str, Any]] = []
        for row in rows:
            item = dict(row)
            item["enabled"] = bool(item["enabled"])
            item["url"] = f"https://lichess.org/study/{item['study_id']}"
            chapters = conn.execute(
                """
                SELECT chapter_id, chapter_order, name, url, color, eco, opening,
                       start_fen, first_moves_san
                FROM chapters
                WHERE user_id = %s AND study_id = %s
                ORDER BY chapter_order ASC
                """,
                (user_id, item["study_id"]),
            ).fetchall()
            item["chapters"] = [dict(ch) for ch in chapters]
            studies.append(item)
    return studies


def add_study(
    user_id: str,
    raw_id_or_url: str,
    color_override: str | None = None,
) -> dict[str, Any]:
    study_id = extract_study_id(raw_id_or_url)
    if color_override not in (None, "", "white", "black"):
        raise ValueError("color_override must be 'white', 'black', or null")
    color_val = color_override if color_override in ("white", "black") else None
    with db_session() as conn:
        conn.execute(
            """
            INSERT INTO studies (user_id, study_id, name, color_override, enabled, created_at)
            VALUES (%s, %s, %s, %s, TRUE, now())
            ON CONFLICT (user_id, study_id) DO UPDATE SET
                color_override = EXCLUDED.color_override,
                enabled = TRUE
            """,
            (user_id, study_id, f"Study {study_id}", color_val),
        )
    return {"study_id": study_id, "color_override": color_val}


def study_exists(user_id: str, study_id: str) -> bool:
    with db_session() as conn:
        row = conn.execute(
            "SELECT 1 AS found FROM studies WHERE user_id = %s AND study_id = %s",
            (user_id, study_id),
        ).fetchone()
    return row is not None


def update_study(
    user_id: str,
    study_id: str,
    *,
    enabled: bool | None = None,
    color_override: str | None = "__unchanged__",
) -> None:
    with db_session() as conn:
        if enabled is not None:
            conn.execute(
                "UPDATE studies SET enabled = %s WHERE user_id = %s AND study_id = %s",
                (enabled, user_id, study_id),
            )
        if color_override != "__unchanged__":
            val = color_override if color_override in ("white", "black") else None
            conn.execute(
                "UPDATE studies SET color_override = %s WHERE user_id = %s AND study_id = %s",
                (val, user_id, study_id),
            )
    rebuild_repertoire_graph(user_id)


def delete_study(user_id: str, study_id: str) -> None:
    with db_session() as conn:
        conn.execute(
            "DELETE FROM studies WHERE user_id = %s AND study_id = %s", (user_id, study_id)
        )
    rebuild_repertoire_graph(user_id)


async def sync_studies(
    user_id: str,
    lichess: LichessClient,
    study_id: str | None = None,
    *,
    study_ids: list[str] | None = None,
) -> dict[str, Any]:
    with db_session() as conn:
        if study_ids is not None:
            rows = conn.execute(
                """
                SELECT study_id FROM studies
                WHERE user_id = %s AND study_id = ANY(%s)
                ORDER BY created_at
                """,
                (user_id, list(study_ids)),
            ).fetchall()
        elif study_id:
            rows = conn.execute(
                "SELECT study_id FROM studies WHERE user_id = %s AND study_id = %s",
                (user_id, study_id),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT study_id FROM studies WHERE user_id = %s AND enabled = TRUE",
                (user_id,),
            ).fetchall()
        target_ids = [row["study_id"] for row in rows]

    synced: list[str] = []
    errors: list[dict[str, str]] = []
    for sid in target_ids:
        try:
            pgn = await lichess.fetch_study_pgn(sid)
            with db_session() as conn:
                conn.execute(
                    """
                    UPDATE studies
                    SET raw_pgn = %s, last_synced_at = now()
                    WHERE user_id = %s AND study_id = %s
                    """,
                    (pgn, user_id, sid),
                )
            synced.append(sid)
        except Exception as exc:
            errors.append({"study_id": sid, "error": str(exc)})

    rebuilt = rebuild_repertoire_graph(user_id)
    return {
        "synced": synced,
        "errors": errors,
        "rebuilt": rebuilt,
        "summary": get_repertoire_summary(user_id),
    }


def load_graph_adjacency(
    user_id: str,
    color: str,
    *,
    study_id: str | None = None,
    chapter_id: str | None = None,
) -> dict[str, list[dict[str, Any]]]:
    # Parameters must follow SQL placeholder order: JOIN source filters first,
    # then WHERE user/color filters.
    params: list[Any] = []
    source_filter = [
        "s.user_id = m.user_id",
        "s.color = m.color",
        "s.from_fen = m.from_fen",
        "s.move_uci = m.move_uci",
    ]
    if study_id:
        source_filter.append("s.study_id = %s")
        params.append(study_id)
    if chapter_id:
        source_filter.append("s.chapter_id = %s")
        params.append(chapter_id)
    filters = ["m.user_id = %s", "m.color = %s"]
    params.extend([user_id, color])

    sql = f"""
        SELECT
            m.from_fen, m.move_uci, m.move_san, m.to_fen, m.is_user_turn,
            s.study_id, s.chapter_id, s.chapter_name, s.chapter_url,
            s.is_mainline, s.comment, s.arrows_json, s.ply
        FROM repertoire_moves m
        JOIN repertoire_edge_sources s ON {' AND '.join(source_filter)}
        WHERE {' AND '.join(filters)}
        ORDER BY s.is_mainline DESC, s.id ASC
    """
    with db_session() as conn:
        rows = conn.execute(sql, params).fetchall()

    adjacency: dict[str, dict[str, dict[str, Any]]] = {}
    for row in rows:
        from_fen = row["from_fen"]
        uci = row["move_uci"]
        bucket = adjacency.setdefault(from_fen, {})
        if uci not in bucket:
            bucket[uci] = {
                "from_fen": from_fen,
                "move_uci": uci,
                "move_san": row["move_san"],
                "to_fen": row["to_fen"],
                "is_user_turn": bool(row["is_user_turn"]),
                "is_mainline": bool(row["is_mainline"]),
                "comments": [],
                "arrows": [],
                "sources": [],
                "min_ply": int(row["ply"]),
            }
        edge = bucket[uci]
        edge["is_mainline"] = edge["is_mainline"] or bool(row["is_mainline"])
        edge["min_ply"] = min(edge["min_ply"], int(row["ply"]))
        comment = (row["comment"] or "").strip()
        if comment and comment not in edge["comments"]:
            edge["comments"].append(comment)
        shapes = row["arrows_json"] or []
        if isinstance(shapes, list):
            for shape in shapes:
                if shape not in edge["arrows"]:
                    edge["arrows"].append(shape)
        source = {
            "study_id": row["study_id"],
            "chapter_id": row["chapter_id"],
            "chapter_name": row["chapter_name"],
            "chapter_url": row["chapter_url"],
            "is_mainline": bool(row["is_mainline"]),
        }
        if not any(src["chapter_id"] == source["chapter_id"] for src in edge["sources"]):
            edge["sources"].append(source)

    result: dict[str, list[dict[str, Any]]] = {}
    for fen, moves_map in adjacency.items():
        moves = list(moves_map.values())
        moves.sort(key=lambda e: (not e["is_mainline"], -len(e["sources"]), e["move_san"]))
        result[fen] = moves
    return result


def find_shortest_paths(
    adjacency: dict[str, list[dict[str, Any]]],
    root_fen: str = START_NORM_FEN,
) -> dict[str, list[dict[str, str]]]:
    paths: dict[str, list[dict[str, str]]] = {root_fen: []}
    queue: deque[str] = deque([root_fen])
    while queue:
        fen = queue.popleft()
        current_path = paths[fen]
        for edge in adjacency.get(fen, []):
            nxt = edge["to_fen"]
            if nxt not in paths:
                paths[nxt] = current_path + [
                    {
                        "uci": edge["move_uci"],
                        "san": edge["move_san"],
                        "from_fen": fen,
                        "to_fen": nxt,
                    }
                ]
                queue.append(nxt)
    return paths


def load_dismissed_conflicts(user_id: str, color: str) -> set[str]:
    with db_session() as conn:
        rows = conn.execute(
            """
            SELECT norm_fen FROM dismissed_conflicts
            WHERE user_id = %s AND color = %s
            """,
            (user_id, color),
        ).fetchall()
    return {row["norm_fen"] for row in rows}


def dismiss_conflict(user_id: str, color: str, norm_fen: str) -> str:
    canonical = normalize_fen(norm_fen)
    with db_session() as conn:
        conn.execute(
            """
            INSERT INTO dismissed_conflicts (user_id, color, norm_fen)
            VALUES (%s, %s, %s)
            ON CONFLICT (user_id, color, norm_fen) DO NOTHING
            """,
            (user_id, color, canonical),
        )
    return canonical


def restore_conflict(user_id: str, color: str, norm_fen: str) -> str:
    canonical = normalize_fen(norm_fen)
    with db_session() as conn:
        conn.execute(
            """
            DELETE FROM dismissed_conflicts
            WHERE user_id = %s AND color = %s AND norm_fen = %s
            """,
            (user_id, color, canonical),
        )
    return canonical


def detect_conflicts(
    user_id: str,
    color: str,
    *,
    study_id: str | None = None,
) -> list[dict[str, Any]]:
    adjacency = load_graph_adjacency(
        user_id, color, study_id=study_id
    )
    dismissed = load_dismissed_conflicts(user_id, color)
    paths = find_shortest_paths(adjacency, START_NORM_FEN)
    conflicts: list[dict[str, Any]] = []
    for fen, edges in adjacency.items():
        if turn_color(fen) != color or len(edges) <= 1:
            continue
        path = paths.get(fen)
        line_san = (
            format_line_san([step["san"] for step in path])
            if path is not None
            else "(Unreachable from start)"
        )
        conflicts.append(
            {
                "norm_fen": fen,
                "full_fen": ensure_full_fen(fen),
                "line_san": line_san,
                "path": path or [],
                "lichess_url": fen_to_lichess_analysis_url(fen, color),
                "dismissed": fen in dismissed,
                "moves": [
                    {
                        "move_uci": edge["move_uci"],
                        "move_san": edge["move_san"],
                        "comments": edge["comments"],
                        "sources": edge["sources"],
                    }
                    for edge in edges
                ],
            }
        )
    conflicts.sort(key=lambda item: (item["dismissed"], len(item["path"]), item["line_san"]))
    return conflicts


def detect_scope_entry(
    user_id: str,
    color: str,
    *,
    study_id: str | None = None,
    chapter_id: str | None = None,
) -> dict[str, Any]:
    adjacency = load_graph_adjacency(
        user_id, color, study_id=study_id, chapter_id=chapter_id
    )
    start_fen = START_NORM_FEN
    if chapter_id:
        with db_session() as conn:
            row = conn.execute(
                "SELECT start_fen FROM chapters WHERE user_id = %s AND chapter_id = %s",
                (user_id, chapter_id),
            ).fetchone()
        if row:
            start_fen = row["start_fen"]
    if not study_id and not chapter_id:
        return {"root_fen": start_fen, "prefix_moves": [], "prefix_san": ""}

    current = start_fen
    prefix: list[dict[str, str]] = []
    visited = {current}
    while len(prefix) < 12:
        edges = adjacency.get(current, [])
        if len(edges) != 1:
            break
        edge = edges[0]
        if edge["to_fen"] in visited:
            break
        prefix.append(
            {
                "uci": edge["move_uci"],
                "san": edge["move_san"],
                "from_fen": current,
                "to_fen": edge["to_fen"],
            }
        )
        current = edge["to_fen"]
        visited.add(current)
    if chapter_id:
        return {"root_fen": start_fen, "prefix_moves": [], "prefix_san": ""}
    return {
        "root_fen": current,
        "prefix_moves": prefix,
        "prefix_san": format_line_san([step["san"] for step in prefix]),
    }


def get_repertoire_summary(user_id: str) -> dict[str, Any]:
    summary: dict[str, Any] = {}
    for color in ("white", "black"):
        adjacency = load_graph_adjacency(user_id, color)
        user_positions = sum(1 for fen in adjacency if turn_color(fen) == color)
        opponent_positions = sum(1 for fen in adjacency if turn_color(fen) != color)
        conflicts = detect_conflicts(user_id, color)
        active_conflicts = sum(1 for item in conflicts if not item["dismissed"])
        dismissed_conflicts = sum(1 for item in conflicts if item["dismissed"])
        incoming: dict[str, int] = {}
        for edges in adjacency.values():
            for edge in edges:
                incoming[edge["to_fen"]] = incoming.get(edge["to_fen"], 0) + 1
        transpositions = sum(1 for count in incoming.values() if count > 1)
        with db_session() as conn:
            row = conn.execute(
                "SELECT COUNT(*) AS count FROM chapters WHERE user_id = %s AND color = %s",
                (user_id, color),
            ).fetchone()
        summary[color] = {
            "chapters": int(row["count"] if row else 0),
            "user_positions": user_positions,
            "opponent_positions": opponent_positions,
            "total_edges": sum(len(edges) for edges in adjacency.values()),
            "conflicts": active_conflicts,
            "dismissed_conflicts": dismissed_conflicts,
            "transpositions": transpositions,
        }
    return summary


def get_position_detail(
    user_id: str,
    color: str,
    norm_fen: str,
    *,
    study_id: str | None = None,
    chapter_id: str | None = None,
) -> dict[str, Any]:
    norm_fen = normalize_fen(norm_fen)
    adjacency = load_graph_adjacency(
        user_id, color, study_id=study_id, chapter_id=chapter_id
    )
    edges = adjacency.get(norm_fen, [])
    incoming: list[dict[str, Any]] = []
    for from_fen, out_edges in adjacency.items():
        for edge in out_edges:
            if edge["to_fen"] == norm_fen:
                incoming.append(
                    {
                        "from_fen": from_fen,
                        "move_uci": edge["move_uci"],
                        "move_san": edge["move_san"],
                        "comments": edge["comments"],
                        "arrows": edge["arrows"],
                        "sources": edge["sources"],
                    }
                )
    is_user_turn = turn_color(norm_fen) == color
    is_conflict = is_user_turn and len(edges) > 1
    is_conflict_dismissed = (
        is_conflict and norm_fen in load_dismissed_conflicts(user_id, color)
    )
    arrival_comments: list[str] = []
    arrival_arrows: list[dict[str, str]] = []
    chapter_links: list[dict[str, str]] = []
    seen_chapters: set[str] = set()
    for inc in incoming:
        for comment in inc["comments"]:
            if comment not in arrival_comments:
                arrival_comments.append(comment)
        for arrow in inc["arrows"]:
            if arrow not in arrival_arrows:
                arrival_arrows.append(arrow)
        for source in inc["sources"]:
            if source["chapter_id"] not in seen_chapters:
                seen_chapters.add(source["chapter_id"])
                chapter_links.append(source)
    for edge in edges:
        for source in edge["sources"]:
            if source["chapter_id"] not in seen_chapters:
                seen_chapters.add(source["chapter_id"])
                chapter_links.append(source)
    return {
        "color": color,
        "norm_fen": norm_fen,
        "full_fen": ensure_full_fen(norm_fen),
        "turn": turn_color(norm_fen),
        "is_user_turn": is_user_turn,
        "is_conflict": is_conflict,
        "is_conflict_dismissed": is_conflict_dismissed,
        "in_repertoire": bool(edges or incoming),
        "moves": edges,
        "incoming": incoming,
        "arrival_comments": arrival_comments,
        "arrival_arrows": arrival_arrows,
        "chapters": chapter_links,
        "lichess_url": fen_to_lichess_analysis_url(norm_fen, color),
    }
