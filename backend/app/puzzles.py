from __future__ import annotations

import math
import random
import secrets
import statistics
import time
from datetime import datetime, timedelta, timezone
from typing import Any

import chess
from psycopg.types.json import Jsonb

from app.chess_utils import (
    ensure_full_fen,
    normalize_fen,
    parse_lichess_uci,
    turn_color,
)
from app.db import db_session, load_settings, save_settings
from app.lichess import LichessClient, LichessRateLimitError

DEFAULT_BASE_MS = 8000
DEFAULT_PER_PLY_MS = 3000
FAST_MULTIPLIER = 1.25
RETRY_INTERVAL_DAYS = 2
FIRST_FAST_INTERVAL_DAYS = 4
CONFIRM_INTERVAL_DAYS = 12
MASTERED_INTERVAL_DAYS = 35
MAX_INTERVAL_DAYS = 3650
INTERLEAVE_REPEAT_RUN = 3
INTERLEAVE_MIN_DUE = 5
ACTIVE_ATTEMPTS: dict[str, dict[str, Any]] = {}
ATTEMPT_TTL_SECONDS = 7200

DIFFICULTY_LEVELS = ("easiest", "easier", "normal", "harder", "hardest")
# The shared pool stores puzzles fetched by users with very different ratings,
# so the Lichess bucket label alone cannot be trusted for cache selection.
# Selection is driven by absolute puzzle rating relative to the requesting
# user's puzzle rating instead.
# Equal-weight mix across all five difficulty levels relative to the requesting
# user's puzzle rating so each band fills evenly over time, while keeping the
# same +750 safety ceiling above the user's rating.
DIFFICULTY_TARGET_OFFSETS: dict[str, int] = {
    "easiest": -600,
    "easier": -300,
    "normal": -50,
    "harder": 250,
    "hardest": 500,
}
DIFFICULTY_RATING_BOUNDS: dict[str, tuple[int, int]] = {
    "easiest": (-900, -350),
    "easier": (-550, -100),
    "normal": (-250, 200),
    "harder": (50, 500),
    "hardest": (300, 700),
}
# Widened bands used only when Lichess rate-limits a fetch. They stay below the
# user's rating for easy requests and never exceed +750 above it.
DIFFICULTY_FALLBACK_BOUNDS: dict[str, tuple[int, int]] = {
    "easiest": (-950, -100),
    "easier": (-650, 100),
    "normal": (-350, 300),
    "harder": (-100, 550),
    "hardest": (-100, 750),
}
MIXED_WEIGHTS: dict[str, int] = {
    "easiest": 20,
    "easier": 20,
    "normal": 20,
    "harder": 20,
    "hardest": 20,
}
MIN_PUZZLE_RATING = 600
MAX_PUZZLE_RATING = 3200


def _user_moves(solution: list[str]) -> int:
    return max(1, math.ceil(len(solution) / 2))


def _fast_threshold_for_plies(plies: int) -> int:
    baseline = DEFAULT_BASE_MS + DEFAULT_PER_PLY_MS * max(1, int(plies))
    return int(round(baseline * FAST_MULTIPLIER))


def baseline_for(solution: list[str]) -> tuple[int, int, int]:
    plies = _user_moves(solution)
    baseline = DEFAULT_BASE_MS + DEFAULT_PER_PLY_MS * plies
    return plies, baseline, _fast_threshold_for_plies(plies)


def _puzzle_dict(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "puzzle_id": row["puzzle_id"],
        "pre_fen": row["pre_fen"],
        "trigger_uci": row["trigger_uci"],
        "start_fen": row["start_fen"],
        "user_color": row["user_color"],
        "solution": [str(move) for move in (row["solution_json"] or [])],
        "rating": row.get("rating"),
        "plays": row.get("plays") or 0,
        "themes": [str(theme) for theme in (row["themes_json"] or [])],
        "angle": row.get("angle") or "mix",
        "difficulty_bucket": row.get("difficulty_bucket") or "normal",
        "game_id": row.get("game_id"),
        "game_url": row.get("game_url"),
    }


def _solution_san(start_fen: str, solution: list[str]) -> list[str]:
    board = chess.Board(ensure_full_fen(start_fen))
    sans: list[str] = []
    for uci in solution:
        try:
            move = chess.Move.from_uci(uci)
        except ValueError:
            break
        if move not in board.legal_moves:
            break
        sans.append(board.san(move))
        board.push(move)
    return sans


def _enroll(
    conn, user_id: str, puzzle: dict[str, Any]
) -> dict[str, Any]:
    user_plies, baseline, fast_threshold = baseline_for(puzzle["solution"])
    conn.execute(
        """
        INSERT INTO puzzle_srs
            (user_id, puzzle_id, baseline_ms, target_ms, fast_threshold_ms, due_at)
        VALUES (%s, %s, %s, %s, %s, now())
        ON CONFLICT (user_id, puzzle_id) DO NOTHING
        """,
        (
            user_id,
            puzzle["puzzle_id"],
            baseline,
            baseline,
            fast_threshold,
        ),
    )
    return {
        **puzzle,
        "user_plies": user_plies,
        "baseline_ms": baseline,
        "target_ms": baseline,
        "fast_threshold_ms": fast_threshold,
    }


def _get_user_puzzle_rating(user_id: str) -> int:
    settings = load_settings(user_id)
    return int(settings.get("puzzle_rating") or 1500)


def _clamp_rating(rating: int) -> int:
    return max(MIN_PUZZLE_RATING, min(MAX_PUZZLE_RATING, int(rating)))


def _difficulty_band(
    user_rating: int, difficulty: str
) -> tuple[int, int, int]:
    """Return (low, high, target) puzzle ratings for a difficulty choice."""
    low_offset, high_offset = DIFFICULTY_RATING_BOUNDS[difficulty]
    low = _clamp_rating(user_rating + low_offset)
    high = _clamp_rating(user_rating + high_offset)
    if high < low:
        high = low
    target = _clamp_rating(user_rating + DIFFICULTY_TARGET_OFFSETS[difficulty])
    target = max(low, min(high, target))
    return low, high, target


def _fallback_band(
    user_rating: int, difficulty: str | None
) -> tuple[int, int, int]:
    """Safe widened band used only when Lichess is rate-limiting or fetched
    puzzles do not land inside the requested band."""
    if difficulty in DIFFICULTY_FALLBACK_BOUNDS:
        low_offset, high_offset = DIFFICULTY_FALLBACK_BOUNDS[difficulty]
        low = _clamp_rating(user_rating + low_offset)
        high = _clamp_rating(user_rating + high_offset)
        if high < low:
            high = low
        target = _clamp_rating(
            user_rating + DIFFICULTY_TARGET_OFFSETS[difficulty]
        )
        target = max(low, min(high, target))
        return low, high, target
    return (
        _clamp_rating(user_rating - 1100),
        _clamp_rating(user_rating + 750),
        _clamp_rating(user_rating),
    )


def _weighted_level_order() -> list[str]:
    remaining = list(DIFFICULTY_LEVELS)
    order: list[str] = []
    while remaining:
        picked = random.choices(
            remaining, weights=[MIXED_WEIGHTS[level] for level in remaining], k=1
        )[0]
        order.append(picked)
        remaining.remove(picked)
    return order


def _choose_mixed_level() -> str:
    return _weighted_level_order()[0]


def _select_pool_puzzle(
    user_id: str,
    user_rating: int,
    angle: str,
    difficulty_bucket: str | None,
    *,
    rating_bounds: tuple[int, int, int] | None = None,
) -> dict[str, Any] | None:
    if rating_bounds is None:
        if difficulty_bucket in DIFFICULTY_RATING_BOUNDS:
            rating_bounds = _difficulty_band(user_rating, difficulty_bucket)
        else:
            rating_bounds = _fallback_band(user_rating, difficulty_bucket)
    low, high, _target = rating_bounds
    with db_session() as conn:
        row = conn.execute(
            """
            SELECT p.*, s.attempts AS srs_attempts
            FROM puzzles p
            LEFT JOIN puzzle_srs s
              ON s.user_id = %s AND s.puzzle_id = p.puzzle_id
            WHERE s.puzzle_id IS NULL
              AND p.angle = %s
              AND p.rating IS NOT NULL
              AND p.rating BETWEEN %s AND %s
            ORDER BY random()
            LIMIT 1
            """,
            (user_id, angle, low, high),
        ).fetchone()
    if not row:
        return None
    return dict(row)


def _select_pool_puzzle_for_choice(
    user_id: str,
    user_rating: int,
    angle: str,
    difficulty_bucket: str,
) -> dict[str, Any] | None:
    if difficulty_bucket == "mixed":
        for level in _weighted_level_order():
            candidate = _select_pool_puzzle(user_id, user_rating, angle, level)
            if candidate is not None:
                return candidate
        return None
    return _select_pool_puzzle(user_id, user_rating, angle, difficulty_bucket)


def _select_fallback_pool_puzzle(
    user_id: str,
    user_rating: int,
    angle: str,
    difficulty_bucket: str,
) -> dict[str, Any] | None:
    """Pick a cached puzzle only inside the safe fallback band."""
    return _select_pool_puzzle(
        user_id,
        user_rating,
        angle,
        None,
        rating_bounds=_fallback_band(
            user_rating,
            None if difficulty_bucket == "mixed" else difficulty_bucket,
        ),
    )


def _is_playable_puzzle(puzzle: dict[str, Any]) -> bool:
    solution = puzzle.get("solution") or puzzle.get("solution_json") or []
    if not solution:
        return False
    try:
        board = chess.Board(ensure_full_fen(puzzle["start_fen"]))
        if turn_color(puzzle["start_fen"]) != puzzle["user_color"]:
            return False
        for raw_move in solution:
            move = parse_lichess_uci(board, str(raw_move))
            if move is None:
                return False
            board.push(move)
    except Exception:
        return False
    return True


def _purge_invalid_pool() -> None:
    """Remove puzzles ingested before the Lichess initialPly fix."""
    with db_session() as conn:
        rows = conn.execute(
            "SELECT puzzle_id, start_fen, user_color, solution_json FROM puzzles"
        ).fetchall()
        invalid = [
            row["puzzle_id"]
            for row in rows
            if not _is_playable_puzzle(
                {
                    "start_fen": row["start_fen"],
                    "user_color": row["user_color"],
                    "solution_json": row["solution_json"],
                }
            )
        ]
        for puzzle_id in invalid:
            conn.execute("DELETE FROM puzzles WHERE puzzle_id = %s", (puzzle_id,))


def _store_puzzles(puzzles: list[dict[str, Any]]) -> None:
    with db_session() as conn:
        for puzzle in puzzles:
            if not _is_playable_puzzle(puzzle):
                continue
            solution = puzzle.get("solution") or puzzle.get("solution_json") or []
            themes = puzzle.get("themes") or puzzle.get("themes_json") or []
            conn.execute(
                """
                INSERT INTO puzzles
                    (puzzle_id, pre_fen, trigger_uci, start_fen, user_color,
                     solution_json, rating, plays, themes_json, angle,
                     difficulty_bucket, game_id, game_url)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (puzzle_id) DO NOTHING
                """,
                (
                    puzzle["puzzle_id"],
                    puzzle["pre_fen"],
                    puzzle["trigger_uci"],
                    puzzle["start_fen"],
                    puzzle["user_color"],
                    Jsonb(solution),
                    puzzle.get("rating"),
                    puzzle.get("plays", 0),
                    Jsonb(themes),
                    puzzle.get("angle") or "mix",
                    puzzle.get("difficulty_bucket") or "normal",
                    puzzle.get("game_id"),
                    puzzle.get("game_url"),
                ),
            )


async def _ensure_pool(
    user_id: str,
    lichess: LichessClient,
    angle: str,
    difficulty_bucket: str,
) -> bool:
    """Enroll a global or freshly-fetched puzzle. Returns True when one is ready."""
    user_rating = _get_user_puzzle_rating(user_id)
    if difficulty_bucket == "mixed":
        # Pick the target level up front so an empty level triggers a Lichess
        # fetch for that level instead of silently draining whichever other
        # level happens to have cached puzzles left.
        chosen_level = _choose_mixed_level()
        candidate = _select_pool_puzzle(user_id, user_rating, angle, chosen_level)
        fetch_bucket = chosen_level
    else:
        candidate = _select_pool_puzzle_for_choice(
            user_id, user_rating, angle, difficulty_bucket
        )
        fetch_bucket = difficulty_bucket
    if candidate is not None:
        with db_session() as conn:
            _enroll(conn, user_id, _puzzle_dict(candidate))
        return True

    try:
        fetched = await lichess.fetch_puzzle_batch(angle, fetch_bucket, nb=30)
    except LichessRateLimitError:
        # Prefer a cached puzzle inside the safe rating band rather than
        # exposing the user to an unrelated high-rated puzzle or failing.
        fallback = _select_fallback_pool_puzzle(
            user_id, user_rating, angle, difficulty_bucket
        )
        if fallback is None:
            raise
        with db_session() as conn:
            _enroll(conn, user_id, _puzzle_dict(fallback))
        return True
    if not fetched:
        fallback = _select_fallback_pool_puzzle(
            user_id, user_rating, angle, difficulty_bucket
        )
        if fallback is None:
            return False
        with db_session() as conn:
            _enroll(conn, user_id, _puzzle_dict(fallback))
        return True
    _store_puzzles(fetched)
    # Prefer a freshly stored puzzle for the selected difficulty.
    if fetch_bucket != difficulty_bucket:
        candidate = _select_pool_puzzle(
            user_id, user_rating, angle, fetch_bucket
        )
    else:
        candidate = _select_pool_puzzle_for_choice(
            user_id, user_rating, angle, difficulty_bucket
        )
    if candidate is None:
        candidate = _select_pool_puzzle_for_choice(
            user_id, user_rating, angle, difficulty_bucket
        )
    if candidate is None:
        candidate = _select_fallback_pool_puzzle(
            user_id, user_rating, angle, difficulty_bucket
        )
    if candidate is None:
        return False
    with db_session() as conn:
        _enroll(conn, user_id, _puzzle_dict(candidate))
    return True


def _prune_active_attempts() -> None:
    cutoff = time.monotonic() - ATTEMPT_TTL_SECONDS
    expired = []
    for token, value in ACTIVE_ATTEMPTS.items():
        reference = value.get("started") or value.get("created") or 0
        if reference < cutoff:
            expired.append(token)
    for token in expired:
        ACTIVE_ATTEMPTS.pop(token, None)


def _ensure_started(attempt: dict[str, Any]) -> None:
    """Start the hidden clock only once the client shows the puzzle position."""
    if attempt.get("started") is None:
        attempt["started"] = time.monotonic()
        attempt["started_at"] = datetime.now(timezone.utc)


def _elapsed_ms(attempt: dict[str, Any]) -> int:
    started = attempt.get("started")
    if started is None:
        return 1
    return max(1, int((time.monotonic() - started) * 1000))


def _should_interleave_new_puzzle(user_id: str, selected_angle: str) -> bool:
    """Mix in one fresh puzzle after 3 repeats in a row when a backlog exists."""
    with db_session() as conn:
        due_row = conn.execute(
            """
            SELECT COUNT(*) AS n
            FROM puzzle_srs s
            JOIN puzzles p ON p.puzzle_id = s.puzzle_id
            WHERE s.user_id = %s AND s.due_at <= now()
              AND (%s = 'mix' OR p.angle = %s)
            """,
            (user_id, selected_angle, selected_angle),
        ).fetchone()
        if not due_row or int(due_row["n"] or 0) < INTERLEAVE_MIN_DUE:
            return False
        recent = conn.execute(
            """
            SELECT is_first_sight
            FROM puzzle_attempts
            WHERE user_id = %s
            ORDER BY created_at DESC, id DESC
            LIMIT %s
            """,
            (user_id, INTERLEAVE_REPEAT_RUN),
        ).fetchall()
    return len(recent) >= INTERLEAVE_REPEAT_RUN and not any(
        bool(row["is_first_sight"]) for row in recent
    )


async def start_attempt(
    user_id: str,
    lichess: LichessClient,
    *,
    angle: str | None = None,
    difficulty_bucket: str = "mixed",
) -> dict[str, Any]:
    _prune_active_attempts()
    settings = load_settings(user_id)
    selected_angle = angle or str(settings.get("puzzle_angle") or "mix")
    due = None
    if _should_interleave_new_puzzle(user_id, selected_angle):
        try:
            if await _ensure_pool(user_id, lichess, selected_angle, difficulty_bucket):
                with db_session() as conn:
                    due = conn.execute(
                        """
                        SELECT p.*, s.attempts AS srs_attempts, s.best_ms, s.target_ms,
                               s.fast_threshold_ms
                        FROM puzzle_srs s
                        JOIN puzzles p ON p.puzzle_id = s.puzzle_id
                        WHERE s.user_id = %s AND s.attempts = 0 AND s.due_at <= now()
                          AND (%s = 'mix' OR p.angle = %s)
                        ORDER BY s.due_at DESC
                        LIMIT 1
                        """,
                        (user_id, selected_angle, selected_angle),
                    ).fetchone()
        except LichessRateLimitError:
            # Never fail a session when the user already has due repeats waiting.
            due = None
    if due is None:
        with db_session() as conn:
            due = conn.execute(
                """
                SELECT p.*, s.attempts AS srs_attempts, s.best_ms, s.target_ms,
                       s.fast_threshold_ms
                FROM puzzle_srs s
                JOIN puzzles p ON p.puzzle_id = s.puzzle_id
                WHERE s.user_id = %s AND s.due_at <= now()
                  AND (%s = 'mix' OR p.angle = %s)
                ORDER BY s.due_at ASC
                LIMIT 1
                """,
                (user_id, selected_angle, selected_angle),
            ).fetchone()
    if due is None:
        if not await _ensure_pool(user_id, lichess, selected_angle, difficulty_bucket):
            raise ValueError(
                "No puzzles available. Reconnect Lichess or try another angle."
            )
        with db_session() as conn:
            due = conn.execute(
                """
                SELECT p.*, s.attempts AS srs_attempts, s.best_ms, s.target_ms,
                       s.fast_threshold_ms
                FROM puzzle_srs s
                JOIN puzzles p ON p.puzzle_id = s.puzzle_id
                WHERE s.user_id = %s AND s.due_at <= now()
                  AND (%s = 'mix' OR p.angle = %s)
                ORDER BY s.due_at ASC
                LIMIT 1
                """,
                (user_id, selected_angle, selected_angle),
            ).fetchone()
    if due is None:
        raise ValueError("No puzzles available right now.")

    puzzle = _puzzle_dict(due)
    first_sight = int(due["srs_attempts"] or 0) == 0
    user_plies = _user_moves(puzzle["solution"])
    attempt_token = secrets.token_urlsafe(24)
    ACTIVE_ATTEMPTS[attempt_token] = {
        "user_id": str(user_id),
        "puzzle": puzzle,
        "index": 0,
        "created": time.monotonic(),
        "started": None,
        "started_at": None,
        "first_sight": first_sight,
        "attempt_no": int(due["srs_attempts"] or 0) + 1,
        "user_plies": user_plies,
        "target_ms": int(due["target_ms"] or puzzle.get("target_ms") or 0)
        or baseline_for(puzzle["solution"])[1],
        "fast_threshold_ms": int(
            due["fast_threshold_ms"] or baseline_for(puzzle["solution"])[2]
        ),
    }
    return {
        "attempt_token": attempt_token,
        "puzzle_id": puzzle["puzzle_id"],
        "pre_fen": puzzle["pre_fen"],
        "trigger_uci": puzzle["trigger_uci"],
        "start_fen": puzzle["start_fen"],
        "fen": puzzle["start_fen"],
        "user_color": puzzle["user_color"],
        "orientation": puzzle["user_color"],
        "first_sight": first_sight,
        "attempt_no": int(due["srs_attempts"] or 0) + 1,
        "hidden": {
            "timer": True,
            "rating": True,
            "themes": True,
            "solution": True,
        },
    }


def _attempt_for(user_id: str, puzzle_id: str, token: str) -> dict[str, Any]:
    attempt = ACTIVE_ATTEMPTS.get(token)
    if not attempt:
        raise KeyError("Puzzle attempt not found or expired")
    if str(attempt["user_id"]) != str(user_id):
        raise KeyError("Puzzle attempt not found or expired")
    if attempt["puzzle"]["puzzle_id"] != puzzle_id:
        raise KeyError("Puzzle attempt not found or expired")
    return attempt


def mark_attempt_ready(user_id: str, puzzle_id: str, token: str) -> dict[str, Any]:
    attempt = _attempt_for(user_id, puzzle_id, token)
    _ensure_started(attempt)
    return {
        "puzzle_id": puzzle_id,
        "ready": True,
        "first_sight": bool(attempt["first_sight"]),
    }


def _apply_move(board: chess.Board, uci: str) -> chess.Move | None:
    try:
        move = chess.Move.from_uci(uci)
    except ValueError:
        return None
    if move not in board.legal_moves:
        return None
    board.push(move)
    return move


async def _finish_attempt(
    user_id: str,
    lichess: LichessClient,
    attempt: dict[str, Any],
    *,
    solved: bool,
    elapsed_ms: int,
) -> dict[str, Any]:
    puzzle = attempt["puzzle"]
    first_sight = bool(attempt["first_sight"])
    fast = solved and elapsed_ms <= int(attempt["fast_threshold_ms"])
    with db_session() as conn:
        row = conn.execute(
            "SELECT * FROM puzzle_srs WHERE user_id = %s AND puzzle_id = %s",
            (user_id, puzzle["puzzle_id"]),
        ).fetchone()
        if row is None:
            user_plies, baseline, fast_threshold = baseline_for(puzzle["solution"])
            conn.execute(
                """
                INSERT INTO puzzle_srs
                    (user_id, puzzle_id, baseline_ms, target_ms, fast_threshold_ms, due_at)
                VALUES (%s, %s, %s, %s, %s, now())
                """,
                (user_id, puzzle["puzzle_id"], baseline, baseline, fast_threshold),
            )
            row = conn.execute(
                "SELECT * FROM puzzle_srs WHERE user_id = %s AND puzzle_id = %s",
                (user_id, puzzle["puzzle_id"]),
            ).fetchone()

        attempts = int(row["attempts"]) + 1
        wins = int(row["wins"]) + (1 if solved else 0)
        best_ms = (
            min(int(row["best_ms"]), elapsed_ms)
            if row["best_ms"] is not None
            else (elapsed_ms if solved else None)
        )
        fast_streak = int(row["fast_streak"] or 0)
        status = str(row["status"] or "learning")
        interval_days = RETRY_INTERVAL_DAYS
        if solved and fast:
            fast_streak += 1
            if status == "mastered":
                current_interval = max(
                    MASTERED_INTERVAL_DAYS,
                    int(row["interval_days"] or MASTERED_INTERVAL_DAYS),
                )
                interval_days = min(MAX_INTERVAL_DAYS, current_interval * 2)
            elif status == "confirming":
                status = "mastered"
                interval_days = MASTERED_INTERVAL_DAYS
            elif fast_streak >= 2:
                status = "confirming"
                interval_days = CONFIRM_INTERVAL_DAYS
            else:
                status = "learning"
                interval_days = FIRST_FAST_INTERVAL_DAYS
        elif solved:
            status = "learning"
            interval_days = RETRY_INTERVAL_DAYS
            fast_streak = 0
        else:
            status = "learning"
            interval_days = RETRY_INTERVAL_DAYS
            fast_streak = 0

        baseline = int(row["baseline_ms"])
        adaptive_target = baseline
        if solved and best_ms:
            # Floor at half the baseline (min 4s) so one lucky fast solve does
            # not permanently crush the target time on later reviews.
            min_target = max(4000, baseline // 2)
            adaptive_target = max(min_target, min(baseline, int(best_ms * 1.15)))
        fast_threshold = int(round(adaptive_target * FAST_MULTIPLIER))
        due_at = datetime.now(timezone.utc) + timedelta(days=interval_days)
        conn.execute(
            """
            UPDATE puzzle_srs
            SET status = %s, attempts = %s, wins = %s, best_ms = %s, last_ms = %s,
                target_ms = %s, fast_threshold_ms = %s, interval_days = %s,
                fast_streak = %s, due_at = %s, last_reviewed_at = now()
            WHERE user_id = %s AND puzzle_id = %s
            """,
            (
                status,
                attempts,
                wins,
                best_ms,
                elapsed_ms,
                adaptive_target,
                fast_threshold,
                interval_days,
                fast_streak,
                due_at,
                user_id,
                puzzle["puzzle_id"],
            ),
        )
        user_rating = _get_user_puzzle_rating(user_id)
        impulsive = bool((not solved) and elapsed_ms < max(1500, int(attempt["target_ms"] * 0.35)))
        attempt_row = conn.execute(
            """
            INSERT INTO puzzle_attempts
                (user_id, puzzle_id, attempt_no, is_first_sight, solved, elapsed_ms,
                 user_plies, ms_per_ply, impulsive_fail, puzzle_rating,
                 difficulty_bucket, user_lichess_rating, lichess_rating_diff)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, NULL)
            RETURNING id
            """,
            (
                user_id,
                puzzle["puzzle_id"],
                int(attempt["attempt_no"]),
                first_sight,
                solved,
                elapsed_ms,
                int(attempt["user_plies"]),
                round(elapsed_ms / max(1, int(attempt["user_plies"])), 1),
                impulsive,
                puzzle.get("rating"),
                puzzle.get("difficulty_bucket") or "normal",
                user_rating,
            ),
        ).fetchone()

    rating_diff = None
    synced = False
    user_puzzle_rating = _get_user_puzzle_rating(user_id)
    if first_sight:
        rounds = await lichess.report_puzzle_results(
            str(puzzle.get("angle") or "mix"),
            [
                {
                    "id": puzzle["puzzle_id"],
                    "win": solved,
                    "rated": True,
                }
            ],
        )
        for round_item in rounds:
            if str(round_item.get("id")) == puzzle["puzzle_id"]:
                rating_diff = round_item.get("ratingDiff")
                synced = True
                break
        with db_session() as conn:
            conn.execute(
                """
                UPDATE puzzle_srs
                SET synced_to_lichess = %s, lichess_rating_diff = %s
                WHERE user_id = %s AND puzzle_id = %s
                """,
                (synced, rating_diff, user_id, puzzle["puzzle_id"]),
            )
            conn.execute(
                """
                UPDATE puzzle_attempts
                SET lichess_rating_diff = %s
                WHERE id = %s
                """,
                (rating_diff, attempt_row["id"]),
            )
        if rating_diff is not None:
            user_puzzle_rating = max(
                400, min(3500, user_puzzle_rating + int(rating_diff))
            )
            save_settings(user_id, {"puzzle_rating": user_puzzle_rating})

    ACTIVE_ATTEMPTS.pop(next((key for key, val in ACTIVE_ATTEMPTS.items() if val is attempt), ""), None)
    return {
        "puzzle_id": puzzle["puzzle_id"],
        "solved": solved,
        "first_sight": first_sight,
        "attempt_no": int(attempt["attempt_no"]),
        "elapsed_ms": elapsed_ms,
        "target_ms": int(attempt["target_ms"]),
        "fast_threshold_ms": int(attempt["fast_threshold_ms"]),
        "is_fast": fast,
        "rating": puzzle.get("rating"),
        "themes": puzzle.get("themes") or [],
        "solution_uci": puzzle["solution"],
        "solution_san": _solution_san(puzzle["start_fen"], puzzle["solution"]),
        "game_url": puzzle.get("game_url"),
        "status": status,
        "interval_days": interval_days,
        "fast_streak": fast_streak,
        "due_at": due_at,
        "impulsive_fail": impulsive,
        "synced_to_lichess": synced,
        "lichess_rating_diff": rating_diff,
        "user_puzzle_rating": user_puzzle_rating,
        "start_fen": puzzle["start_fen"],
        "pre_fen": puzzle["pre_fen"],
        "user_color": puzzle["user_color"],
    }


async def submit_attempt_move(
    user_id: str,
    lichess: LichessClient,
    puzzle_id: str,
    attempt_token: str,
    move_uci: str,
) -> dict[str, Any]:
    attempt = _attempt_for(user_id, puzzle_id, attempt_token)
    _ensure_started(attempt)
    puzzle = attempt["puzzle"]
    solution: list[str] = puzzle["solution"]
    board = chess.Board(ensure_full_fen(puzzle["start_fen"]))
    # Replay already accepted user/opponent moves to establish the live board.
    for accepted in solution[: attempt["index"]]:
        _apply_move(board, accepted)
    if turn_color(normalize_fen(board)) != puzzle["user_color"]:
        raise ValueError("The puzzle is not waiting for your move.")
    expected = solution[attempt["index"]]
    if move_uci != expected:
        move = _apply_move(board, move_uci)
        elapsed_ms = _elapsed_ms(attempt)
        # Match Lichess puzzle rules: any legal move delivering immediate
        # checkmate solves the puzzle, even if it differs from the main line.
        is_alt_mate = move is not None and board.is_checkmate()
        result = await _finish_attempt(
            user_id,
            lichess,
            attempt,
            solved=is_alt_mate,
            elapsed_ms=max(1, elapsed_ms),
        )
        result["played_uci"] = move_uci
        result["expected_uci"] = expected
        if is_alt_mate:
            result["alternate_mate"] = True
        result["final_fen"] = normalize_fen(board)
        return result

    move = _apply_move(board, move_uci)
    if move is None:
        raise ValueError("Illegal puzzle move.")
    attempt["index"] += 1
    while attempt["index"] < len(solution):
        opponent_uci = solution[attempt["index"]]
        opponent_move = _apply_move(board, opponent_uci)
        if opponent_move is None:
            break
        attempt["index"] += 1
        if attempt["index"] >= len(solution):
            break
        break
    if attempt["index"] >= len(solution):
        elapsed_ms = _elapsed_ms(attempt)
        result = await _finish_attempt(
            user_id, lichess, attempt, solved=True, elapsed_ms=max(1, elapsed_ms)
        )
        result["final_fen"] = normalize_fen(board)
        return result
    return {
        "puzzle_id": puzzle["puzzle_id"],
        "solved": None,
        "revealed": False,
        "fen": normalize_fen(board),
        "full_fen": ensure_full_fen(normalize_fen(board)),
        "turn": puzzle["user_color"],
        "first_sight": attempt["first_sight"],
    }


async def reveal_attempt(
    user_id: str,
    lichess: LichessClient,
    puzzle_id: str,
    attempt_token: str,
) -> dict[str, Any]:
    attempt = _attempt_for(user_id, puzzle_id, attempt_token)
    _ensure_started(attempt)
    elapsed_ms = _elapsed_ms(attempt)
    return await _finish_attempt(
        user_id, lichess, attempt, solved=False, elapsed_ms=max(1, elapsed_ms)
    )


RATING_BANDS = [
    "<1200",
    "1200-1599",
    "1600-1999",
    "2000-2399",
    "2400+",
]
ATTEMPT_BUCKETS = ["1", "2", "3", "4+"]


def _attempt_bucket(attempt_no: int) -> str:
    n = int(attempt_no)
    if n <= 1:
        return "1"
    if n == 2:
        return "2"
    if n == 3:
        return "3"
    return "4+"


def _rating_bucket(rating: int | None) -> str:
    value = int(rating or 1500)
    if value < 1200:
        return "<1200"
    if value >= 2400:
        return "2400+"
    lower = (value // 400) * 400
    return f"{lower}-{lower + 399}"


def _accuracy_pct(items: list[dict[str, Any]]) -> float | None:
    if not items:
        return None
    return round(100.0 * sum(1 for item in items if item["solved"]) / len(items), 1)


def _fast_rate_pct(items: list[dict[str, Any]]) -> float | None:
    if not items:
        return None
    hits = sum(
        1
        for item in items
        if item["solved"]
        and int(item["elapsed_ms"]) <= _fast_threshold_for_plies(int(item["user_plies"]))
    )
    return round(100.0 * hits / len(items), 1)


def _avg_ms(items: list[dict[str, Any]]) -> float | None:
    if not items:
        return None
    return round(sum(int(item["elapsed_ms"]) for item in items) / len(items), 1)


def _median_ms(items: list[dict[str, Any]]) -> float | None:
    if not items:
        return None
    return round(float(statistics.median(int(item["elapsed_ms"]) for item in items)), 1)


def _iqr_ms(items: list[dict[str, Any]]) -> tuple[float | None, float | None]:
    if len(items) < 2:
        return None, None
    values = [int(item["elapsed_ms"]) for item in items]
    q1, _med, q3 = statistics.quantiles(values, n=4, method="inclusive")
    return round(float(q1), 1), round(float(q3), 1)


def _summarize_slice(items: list[dict[str, Any]]) -> dict[str, Any]:
    first = [item for item in items if item["is_first_sight"]]
    first_solved = [item for item in first if item["solved"]]
    repeat = [item for item in items if not item["is_first_sight"]]
    first_q1, first_q3 = _iqr_ms(first)
    first_solved_q1, first_solved_q3 = _iqr_ms(first_solved)
    repeat_q1, repeat_q3 = _iqr_ms(repeat)
    return {
        "first_attempts": len(first),
        "first_accuracy": _accuracy_pct(first),
        "first_fast_rate": _fast_rate_pct(first),
        "first_median_ms": _median_ms(first),
        "first_q1_ms": first_q1,
        "first_q3_ms": first_q3,
        "first_solved_count": len(first_solved),
        "first_solved_median_ms": _median_ms(first_solved),
        "first_solved_q1_ms": first_solved_q1,
        "first_solved_q3_ms": first_solved_q3,
        "repeat_attempts": len(repeat),
        "repeat_accuracy": _accuracy_pct(repeat),
        "repeat_fast_rate": _fast_rate_pct(repeat),
        "repeat_median_ms": _median_ms(repeat),
        "repeat_q1_ms": repeat_q1,
        "repeat_q3_ms": repeat_q3,
    }


def _summarize_attempt_bucket(items: list[dict[str, Any]]) -> dict[str, Any]:
    solved = [item for item in items if item["solved"]]
    q1, q3 = _iqr_ms(solved)
    return {
        "attempts": len(items),
        "solved_count": len(solved),
        "accuracy": _accuracy_pct(items),
        "fast_rate": _fast_rate_pct(items),
        "solved_median_ms": _median_ms(solved),
        "solved_q1_ms": q1,
        "solved_q3_ms": q3,
    }


def speed_stats(user_id: str) -> dict[str, Any]:
    now = datetime.now(timezone.utc)
    since_84 = now - timedelta(days=84)
    since_28 = now - timedelta(days=28)
    window_start = now - timedelta(days=14)
    with db_session() as conn:
        rows = conn.execute(
            """
            SELECT * FROM puzzle_attempts
            WHERE user_id = %s AND created_at >= %s
            ORDER BY created_at ASC
            """,
            (user_id, since_84),
        ).fetchall()
        srs = conn.execute(
            """
            SELECT COUNT(*) AS enrolled,
                   COUNT(*) FILTER (WHERE status = 'confirming') AS confirming,
                   COUNT(*) FILTER (WHERE status = 'mastered') AS mastered,
                   COUNT(*) FILTER (WHERE due_at <= now()) AS due
            FROM puzzle_srs WHERE user_id = %s
            """,
            (user_id,),
        ).fetchone()
        recent_rows = conn.execute(
            """
            SELECT a.id, a.puzzle_id, a.attempt_no, a.is_first_sight, a.solved,
                   a.elapsed_ms, a.user_plies, a.impulsive_fail,
                   a.puzzle_rating, a.lichess_rating_diff, a.created_at,
                   s.status AS srs_status, s.interval_days AS srs_interval_days,
                   s.attempts AS srs_attempts,
                   p.game_url
            FROM puzzle_attempts a
            LEFT JOIN puzzle_srs s
                   ON s.user_id = a.user_id AND s.puzzle_id = a.puzzle_id
            LEFT JOIN puzzles p
                   ON p.puzzle_id = a.puzzle_id
            WHERE a.user_id = %s
            ORDER BY a.created_at DESC, a.id DESC
            LIMIT 25
            """,
            (user_id,),
        ).fetchall()
    rows_28 = [row for row in rows if row["created_at"] >= since_28]
    buckets: dict[str, dict[str, list[dict[str, Any]]]] = {}
    for row in rows_28:
        buckets.setdefault(_rating_bucket(row["puzzle_rating"]), {"first": [], "repeat": []})[
            "first" if row["is_first_sight"] else "repeat"
        ].append(dict(row))

    bands: list[dict[str, Any]] = []
    for bucket in RATING_BANDS:
        group = buckets.get(bucket)
        if not group or not group["first"]:
            continue
        first = group["first"]
        repeat = group["repeat"]
        first_avg = _avg_ms(first)
        repeat_avg = _avg_ms(repeat)
        first_med = _median_ms(first)
        repeat_med = _median_ms(repeat)
        compression = (
            round(100.0 * (1.0 - repeat_med / first_med), 1)
            if first_med and repeat_med is not None
            else None
        )
        bands.append(
            {
                "bucket": bucket,
                "first_attempts": len(first),
                "first_accuracy": _accuracy_pct(first),
                "first_avg_ms": first_avg,
                "first_median_ms": first_med,
                "repeat_attempts": len(repeat),
                "repeat_accuracy": _accuracy_pct(repeat),
                "repeat_avg_ms": repeat_avg,
                "repeat_median_ms": repeat_med,
                "compression_pct": compression,
            }
        )

    last = [dict(row) for row in rows_28 if row["created_at"] >= window_start]
    previous = [dict(row) for row in rows_28 if since_28 <= row["created_at"] < window_start]
    last_first = [row for row in last if row["is_first_sight"]]
    last_first_solved = [row for row in last_first if row["solved"]]
    last_repeat = [row for row in last if not row["is_first_sight"]]

    last_acc = _accuracy_pct(last)
    prev_acc = _accuracy_pct(previous)
    last_avg = _avg_ms(last)
    prev_avg = _avg_ms(previous)
    last_med = _median_ms(last)
    prev_med = _median_ms(previous)
    impulsive = [row for row in last if row["impulsive_fail"]]

    # Build a weekly series (Monday UTC week start) over the last 12 weeks,
    # omitting weeks with no attempts. Each week includes both overall metrics,
    # a per-400-point-band breakdown, and volume split by attempt bucket.
    by_week: dict[str, list[dict[str, Any]]] = {}
    for row in rows:
        day = row["created_at"].astimezone(timezone.utc).date()
        week_start = (day - timedelta(days=day.weekday())).isoformat()
        by_week.setdefault(week_start, []).append(dict(row))

    weekly_trend: list[dict[str, Any]] = []
    for week_start in sorted(by_week):
        week_rows = by_week[week_start]
        week_dt = datetime.fromisoformat(week_start)
        week_bands: dict[str, list[dict[str, Any]]] = {}
        attempt_counts = {ab: 0 for ab in ATTEMPT_BUCKETS}
        band_counts: dict[str, int] = {}
        for row in week_rows:
            bucket = _rating_bucket(row["puzzle_rating"])
            week_bands.setdefault(bucket, []).append(row)
            attempt_counts[_attempt_bucket(int(row["attempt_no"]))] += 1
            band_counts[bucket] = band_counts.get(bucket, 0) + 1
        by_band = {
            bucket: _summarize_slice(week_bands[bucket])
            for bucket in RATING_BANDS
            if bucket in week_bands
        }
        weekly_trend.append(
            {
                "week_start": week_start,
                "label": week_dt.strftime("%b %-d"),
                "overall": _summarize_slice(week_rows),
                "by_band": by_band,
                "attempt_counts": attempt_counts,
                "band_counts": band_counts,
            }
        )

    # Repetition curve over the same last-12-weeks window, grouped by rating
    # band and attempt bucket ("1", "2", "3", "4+").
    curve_groups: dict[str, dict[str, list[dict[str, Any]]]] = {}
    for row in rows:
        bucket = _rating_bucket(row["puzzle_rating"])
        ab = _attempt_bucket(int(row["attempt_no"]))
        curve_groups.setdefault(bucket, {k: [] for k in ATTEMPT_BUCKETS})[ab].append(
            dict(row)
        )
    repeat_curve = [
        {
            "bucket": bucket,
            "points": {
                ab: _summarize_attempt_bucket(curve_groups[bucket][ab])
                for ab in ATTEMPT_BUCKETS
            },
        }
        for bucket in RATING_BANDS
        if bucket in curve_groups
    ]

    recent_attempts = [
        {
            "id": int(row["id"]),
            "puzzle_id": row["puzzle_id"],
            "created_at": row["created_at"],
            "attempt_no": int(row["attempt_no"]),
            "is_first_sight": bool(row["is_first_sight"]),
            "solved": bool(row["solved"]),
            "is_fast": bool(
                row["solved"]
                and int(row["elapsed_ms"])
                <= _fast_threshold_for_plies(int(row["user_plies"]))
            ),
            "impulsive_fail": bool(row["impulsive_fail"]),
            "elapsed_ms": int(row["elapsed_ms"]),
            "baseline_fast_ms": _fast_threshold_for_plies(int(row["user_plies"])),
            "puzzle_rating": row["puzzle_rating"],
            "lichess_rating_diff": row["lichess_rating_diff"],
            "status": row["srs_status"],
            "interval_days": (
                int(row["srs_interval_days"])
                if row["srs_interval_days"] is not None
                else None
            ),
            "is_latest_for_puzzle": bool(
                row["srs_attempts"] is not None
                and int(row["attempt_no"]) == int(row["srs_attempts"])
            ),
            "game_url": row["game_url"],
        }
        for row in recent_rows
    ]

    result = {
        "generated_at": now,
        "period_days": 14,
        "bands": bands,
        "weekly_trend": weekly_trend,
        "repeat_curve": repeat_curve,
        "recent_attempts": recent_attempts,
        "deltas": {
            "accuracy_pct": (
                round(last_acc - prev_acc, 1)
                if last_acc is not None and prev_acc is not None
                else None
            ),
            "avg_ms": (
                round(last_avg - prev_avg, 1)
                if last_avg is not None and prev_avg is not None
                else None
            ),
            "median_ms": (
                round(last_med - prev_med, 1)
                if last_med is not None and prev_med is not None
                else None
            ),
            "attempts": len(last) - len(previous),
            "has_previous_period": len(previous) > 0,
        },
        "totals": {
            "attempts_last_14": len(last),
            "accuracy_last_14": last_acc,
            "avg_ms_last_14": last_avg,
            "median_ms_last_14": last_med,
            "fast_rate_last_14": _fast_rate_pct(last),
            "first_sight_attempts": len(last_first),
            "repeat_attempts": len(last_repeat),
            "first_accuracy_last_14": _accuracy_pct(last_first),
            "first_fast_rate_last_14": _fast_rate_pct(last_first),
            "repeat_accuracy_last_14": _accuracy_pct(last_repeat),
            "first_median_ms_last_14": _median_ms(last_first),
            "first_solved_median_ms_last_14": _median_ms(last_first_solved),
            "repeat_median_ms_last_14": _median_ms(last_repeat),
            "previous_attempts": len(previous),
            "impulsive_misses": len(impulsive),
            "impulsive_rate": (
                round(100.0 * len(impulsive) / len(last), 1) if last else None
            ),
            "enrolled": int(srs["enrolled"] or 0),
            "confirming": int(srs["confirming"] or 0),
            "mastered": int(srs["mastered"] or 0),
            "due": int(srs["due"] or 0),
        },
    }
    return result
