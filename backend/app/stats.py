from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

from app.chess_utils import START_NORM_FEN, format_line_san, turn_color
from app.db import db_session
from app.repertoire import find_shortest_paths, load_graph_adjacency


def _to_datetime(value: Any) -> datetime | None:
    if value is None:
        return None
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    try:
        dt = datetime.fromisoformat(str(value))
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except Exception:
        return None


def _days_since(value: Any, now: datetime) -> float | None:
    dt = _to_datetime(value)
    if dt is None:
        return None
    return max(0.0, (now - dt).total_seconds() / 86400.0)


def classify_position_status(stat: dict[str, Any] | None, now: datetime) -> str:
    if not stat or int(stat.get("attempts", 0)) == 0:
        return "unseen"
    attempts = int(stat["attempts"])
    correct = int(stat["correct"])
    missed = int(stat["missed"])
    streak = int(stat["streak"])
    accuracy = correct / attempts if attempts > 0 else 0.0
    days = _days_since(stat.get("last_seen_at"), now)
    if missed > 0 and (streak == 0 or accuracy < 0.65):
        return "problematic"
    if days is not None and days > 10.0:
        return "rusty"
    if streak >= 2 and accuracy >= 0.8:
        return "mastered"
    return "learning"


def _compute_daily_streak(activity_dates: set[str], today: datetime) -> int:
    if not activity_dates:
        return 0
    current = today.date()
    if current.isoformat() not in activity_dates:
        yesterday = current - timedelta(days=1)
        if yesterday.isoformat() not in activity_dates:
            return 0
        current = yesterday
    streak = 0
    while current.isoformat() in activity_dates:
        streak += 1
        current -= timedelta(days=1)
    return streak


def _day_key(value: Any) -> str | None:
    dt = _to_datetime(value)
    return dt.date().isoformat() if dt is not None else None


def get_training_dashboard(user_id: str, color: str) -> dict[str, Any]:
    now = datetime.now(timezone.utc)
    adjacency = load_graph_adjacency(user_id, color)
    paths = find_shortest_paths(adjacency, START_NORM_FEN)
    all_user_fens = [fen for fen in adjacency if turn_color(fen) == color]
    # Compute coverage over positions actually reachable from the starting
    # position so custom-FEN chapters never make 100% coverage impossible.
    user_fens = [fen for fen in all_user_fens if fen in paths]
    unreachable_positions = len(all_user_fens) - len(user_fens)
    user_fen_set = set(all_user_fens)

    with db_session() as conn:
        stat_rows = conn.execute(
            "SELECT * FROM training_stats WHERE user_id = %s AND color = %s",
            (user_id, color),
        ).fetchall()
        stats_by_fen = {row["norm_fen"]: dict(row) for row in stat_rows}
        chapter_rows = conn.execute(
            """
            SELECT c.chapter_id, c.study_id, c.name AS chapter_name,
                   c.url AS chapter_url, c.chapter_order, c.first_moves_san,
                   s.name AS study_name
            FROM chapters c
            JOIN studies s ON s.user_id = c.user_id AND s.study_id = c.study_id
            WHERE c.user_id = %s AND c.color = %s AND s.enabled = TRUE
            ORDER BY s.created_at ASC, c.chapter_order ASC
            """,
            (user_id, color),
        ).fetchall()
        edge_rows = conn.execute(
            """
            SELECT DISTINCT chapter_id, from_fen
            FROM repertoire_edge_sources
            WHERE user_id = %s AND color = %s
            """,
            (user_id, color),
        ).fetchall()
        session_rows = conn.execute(
            """
            SELECT * FROM training_sessions
            WHERE user_id = %s AND color = %s
            ORDER BY finished_at DESC
            LIMIT 25
            """,
            (user_id, color),
        ).fetchall()
        all_stat_dates = conn.execute(
            """
            SELECT last_seen_at FROM training_stats
            WHERE user_id = %s AND last_seen_at IS NOT NULL
            """,
            (user_id,),
        ).fetchall()
        all_session_dates = conn.execute(
            """
            SELECT finished_at FROM training_sessions
            WHERE user_id = %s AND finished_at IS NOT NULL
            """,
            (user_id,),
        ).fetchall()
        chapter_sessions = conn.execute(
            """
            SELECT chapter_id, COUNT(*) AS rounds_played,
                   AVG(avg_oob_cpl) AS avg_oob_cpl,
                   MAX(finished_at) AS last_round_at
            FROM training_sessions
            WHERE user_id = %s AND color = %s AND chapter_id IS NOT NULL
            GROUP BY chapter_id
            """,
            (user_id, color),
        ).fetchall()

    chapter_session_map = {row["chapter_id"]: dict(row) for row in chapter_sessions}

    counts_by_day: dict[str, int] = {}
    for row in all_stat_dates:
        day = _day_key(row["last_seen_at"])
        if day:
            counts_by_day[day] = counts_by_day.get(day, 0) + 1
    for row in all_session_dates:
        day = _day_key(row["finished_at"])
        if day:
            counts_by_day[day] = counts_by_day.get(day, 0) + 1

    daily_streak = _compute_daily_streak(set(counts_by_day), now)
    activity_14d = [
        {
            "date": (now.date() - timedelta(days=offset)).isoformat(),
            "count": counts_by_day.get((now.date() - timedelta(days=offset)).isoformat(), 0),
        }
        for offset in range(13, -1, -1)
    ]

    tiers = {
        "mastered": 0,
        "learning": 0,
        "rusty": 0,
        "problematic": 0,
        "unseen": 0,
    }
    total_attempts = 0
    total_correct = 0
    mastery_points = 0.0
    for fen in user_fens:
        stat = stats_by_fen.get(fen)
        tier = classify_position_status(stat, now)
        tiers[tier] += 1
        if stat:
            total_attempts += int(stat["attempts"])
            total_correct += int(stat["correct"])
        mastery_points += {
            "mastered": 1.0,
            "learning": 0.55,
            "rusty": 0.35,
            "problematic": 0.15,
        }.get(tier, 0.0)
    total_positions = len(user_fens)
    mastery_pct = (
        round((mastery_points / total_positions) * 100.0, 1) if total_positions else 0.0
    )
    overall_accuracy = (
        round((total_correct / total_attempts) * 100.0, 1) if total_attempts else None
    )
    oob_values = [
        float(row["avg_oob_cpl"])
        for row in session_rows
        if row["avg_oob_cpl"] is not None
    ]
    avg_oob_cpl = round(sum(oob_values) / len(oob_values), 1) if oob_values else None

    fens_by_chapter: dict[str, set[str]] = {}
    for row in edge_rows:
        if row["from_fen"] in user_fen_set:
            fens_by_chapter.setdefault(row["chapter_id"], set()).add(row["from_fen"])

    chapters_stats: list[dict[str, Any]] = []
    for chapter in chapter_rows:
        chapter_id = chapter["chapter_id"]
        chapter_fens = fens_by_chapter.get(chapter_id, set())
        if not chapter_fens:
            continue
        c_mastered = c_learning = c_rusty = c_problematic = c_unseen = 0
        c_attempts = c_correct = c_missed = 0
        c_points = 0.0
        latest = None
        for fen in chapter_fens:
            stat = stats_by_fen.get(fen)
            tier = classify_position_status(stat, now)
            if tier == "mastered":
                c_mastered += 1
                c_points += 1.0
            elif tier == "learning":
                c_learning += 1
                c_points += 0.55
            elif tier == "rusty":
                c_rusty += 1
                c_points += 0.35
            elif tier == "problematic":
                c_problematic += 1
                c_points += 0.15
            else:
                c_unseen += 1
            if stat:
                c_attempts += int(stat["attempts"])
                c_correct += int(stat["correct"])
                c_missed += int(stat["missed"])
                seen = _to_datetime(stat.get("last_seen_at"))
                if seen and (latest is None or seen > latest):
                    latest = seen
        session_info = chapter_session_map.get(chapter_id)
        if session_info and session_info.get("last_round_at"):
            round_at = _to_datetime(session_info["last_round_at"])
            if round_at and (latest is None or round_at > latest):
                latest = round_at
        total = len(chapter_fens)
        seen = total - c_unseen
        chapter_mastery = round((c_points / total) * 100.0, 1) if total else 0.0
        chapter_accuracy = (
            round((c_correct / c_attempts) * 100.0, 1) if c_attempts else None
        )
        days = _days_since(latest, now)
        if c_problematic > 0:
            status = "needs_work"
        elif seen == 0:
            status = "unseen"
        elif c_mastered == total:
            status = "mastered"
        elif c_rusty > 0 or (days is not None and days > 10.0):
            status = "rusty"
        else:
            status = "learning"
        chapters_stats.append(
            {
                "study_id": chapter["study_id"],
                "study_name": chapter["study_name"],
                "chapter_id": chapter_id,
                "chapter_name": chapter["chapter_name"],
                "chapter_url": chapter["chapter_url"],
                "first_moves_san": chapter["first_moves_san"],
                "total_positions": total,
                "seen_positions": seen,
                "mastered_positions": c_mastered,
                "problematic_positions": c_problematic,
                "rusty_positions": c_rusty,
                "total_attempts": c_attempts,
                "accuracy_pct": chapter_accuracy,
                "mastery_pct": chapter_mastery,
                "rounds_played": (
                    int(session_info["rounds_played"]) if session_info else 0
                ),
                "avg_oob_cpl": (
                    round(float(session_info["avg_oob_cpl"]), 1)
                    if session_info and session_info.get("avg_oob_cpl") is not None
                    else None
                ),
                "last_seen_at": latest,
                "days_since": round(days, 1) if days is not None else None,
                "status": status,
            }
        )

    status_order = {"needs_work": 0, "rusty": 1, "unseen": 2, "learning": 3, "mastered": 4}
    chapters_stats.sort(
        key=lambda chapter: (
            status_order.get(chapter["status"], 9),
            -chapter["problematic_positions"],
            chapter["mastery_pct"],
            -(chapter["days_since"] if chapter["days_since"] is not None else 9999.0),
        )
    )

    trouble_spots: list[dict[str, Any]] = []
    for fen in user_fens:
        stat = stats_by_fen.get(fen)
        if not stat or int(stat["missed"]) <= 0:
            continue
        attempts = int(stat["attempts"])
        correct = int(stat["correct"])
        missed = int(stat["missed"])
        streak = int(stat["streak"])
        accuracy = round((correct / attempts) * 100.0, 1) if attempts else 0.0
        tier = classify_position_status(stat, now)
        if tier != "problematic" and streak >= 3:
            continue
        edges = adjacency.get(fen, [])
        if not edges:
            continue
        primary = edges[0]
        source = primary["sources"][0] if primary["sources"] else None
        path = paths.get(fen, [])
        drill_fen = path[-1]["from_fen"] if path else fen
        days = _days_since(stat.get("last_seen_at"), now)
        trouble_spots.append(
            {
                "norm_fen": fen,
                "drill_fen": drill_fen,
                "line_san": format_line_san([step["san"] for step in path])
                or "(Starting position)",
                "expected_move_san": primary["move_san"],
                "expected_move_uci": primary["move_uci"],
                "expected_moves_san": [edge["move_san"] for edge in edges],
                "comments": primary["comments"],
                "attempts": attempts,
                "correct": correct,
                "missed": missed,
                "streak": streak,
                "accuracy_pct": accuracy,
                "status": tier,
                "last_seen_at": stat.get("last_seen_at"),
                "days_since": round(days, 1) if days is not None else None,
                "study_id": source["study_id"] if source else None,
                "chapter_id": source["chapter_id"] if source else None,
                "chapter_name": source["chapter_name"] if source else None,
                "chapter_url": source["chapter_url"] if source else None,
            }
        )
    trouble_spots.sort(
        key=lambda spot: (
            spot["status"] != "problematic",
            spot["streak"],
            spot["accuracy_pct"],
            -spot["missed"],
        )
    )

    unseen_candidates = [
        fen
        for fen in user_fens
        if classify_position_status(stats_by_fen.get(fen), now) == "unseen"
    ]
    unseen_candidates.sort(key=lambda fen: len(paths.get(fen, [])))
    next_unseen: dict[str, Any] | None = None
    if unseen_candidates:
        target_fen = unseen_candidates[0]
        target_edges = adjacency.get(target_fen, [])
        target_path = paths.get(target_fen, [])
        source = target_edges[0]["sources"][0] if target_edges and target_edges[0]["sources"] else None
        drill_fen = target_path[-1]["from_fen"] if target_path else target_fen
        next_unseen = {
            "norm_fen": target_fen,
            "drill_fen": drill_fen,
            "line_san": format_line_san([step["san"] for step in target_path])
            or "(Starting position)",
            "study_id": source["study_id"] if source else None,
            "chapter_id": source["chapter_id"] if source else None,
            "chapter_name": source["chapter_name"] if source else None,
        }

    return {
        "color": color,
        "overview": {
            "total_positions": total_positions,
            "unreachable_positions": unreachable_positions,
            "next_unseen": next_unseen,
            "mastery_pct": mastery_pct,
            "mastered": tiers["mastered"],
            "learning": tiers["learning"],
            "rusty": tiers["rusty"],
            "problematic": tiers["problematic"],
            "unseen": tiers["unseen"],
            "total_attempts": total_attempts,
            "overall_accuracy_pct": overall_accuracy,
            "daily_streak": daily_streak,
            "rounds_played": len(session_rows),
            "avg_oob_cpl": avg_oob_cpl,
            "activity_14d": activity_14d,
        },
        "chapters": chapters_stats,
        "trouble_spots": trouble_spots[:30],
        "recent_sessions": [dict(row) for row in session_rows[:15]],
    }
