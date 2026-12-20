from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from datetime import datetime, timezone
import time
from typing import Any

import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from psycopg_pool import ConnectionPool

from app.config import DATABASE_URL, DEFAULT_SETTINGS

_pool: ConnectionPool | None = None
_public_stats_cache: tuple[float, dict[str, Any]] | None = None
PUBLIC_STATS_CACHE_TTL_SECONDS = 60.0


def get_pool() -> ConnectionPool:
    global _pool
    if _pool is None:
        _pool = ConnectionPool(
            DATABASE_URL,
            min_size=1,
            max_size=12,
            timeout=10.0,
            kwargs={"row_factory": dict_row},
            name="chessunveiled",
        )
    return _pool


def close_pool() -> None:
    global _pool
    if _pool is not None:
        _pool.close()
        _pool = None


@contextmanager
def db_session() -> Iterator[psycopg.Connection]:
    with get_pool().connection() as conn:
        yield conn


def wait_for_db(timeout_seconds: float = 30.0) -> None:
    get_pool().wait(timeout=timeout_seconds)


def database_healthy() -> bool:
    try:
        with db_session() as conn:
            row = conn.execute("SELECT 1 AS ok").fetchone()
        return bool(row and row["ok"] == 1)
    except Exception:
        return False


def load_settings(user_id: str) -> dict[str, Any]:
    with db_session() as conn:
        row = conn.execute(
            "SELECT settings_json FROM user_settings WHERE user_id = %s", (user_id,)
        ).fetchone()
        if row is None:
            user = conn.execute(
                "SELECT lichess_username FROM users WHERE id = %s", (user_id,)
            ).fetchone()
            defaults = dict(DEFAULT_SETTINGS)
            defaults["lichess_username"] = (
                user["lichess_username"] if user is not None else ""
            )
            conn.execute(
                """
                INSERT INTO user_settings (user_id, settings_json)
                VALUES (%s, %s)
                ON CONFLICT (user_id) DO NOTHING
                """,
                (user_id, Jsonb(defaults)),
            )
            return defaults

    merged = dict(DEFAULT_SETTINGS)
    stored = row["settings_json"] or {}
    if isinstance(stored, dict):
        merged.update({k: v for k, v in stored.items() if k in DEFAULT_SETTINGS})
    return merged


def save_settings(user_id: str, updates: dict[str, Any]) -> dict[str, Any]:
    current = load_settings(user_id)
    current.update({k: v for k, v in updates.items() if k in DEFAULT_SETTINGS})
    with db_session() as conn:
        conn.execute(
            """
            INSERT INTO user_settings (user_id, settings_json)
            VALUES (%s, %s)
            ON CONFLICT (user_id) DO UPDATE SET settings_json = EXCLUDED.settings_json
            """,
            (user_id, Jsonb(current)),
        )
    return current


def get_cache_stats(user_id: str) -> dict[str, int]:
    with db_session() as conn:
        row = conn.execute(
            """
            SELECT
                (SELECT COUNT(*) FROM explorer_cache) AS explorer_entries,
                (SELECT COUNT(*) FROM eval_cache WHERE source = 'cloud') AS eval_cloud_entries,
                (SELECT COUNT(*) FROM eval_cache WHERE source = 'client_wasm') AS eval_client_entries,
                (SELECT COUNT(*) FROM training_stats WHERE user_id = %s) AS training_tracked_positions,
                (SELECT COUNT(*) FROM puzzles) AS puzzle_entries,
                (SELECT COUNT(*) FROM puzzle_srs WHERE user_id = %s) AS puzzle_enrolled
            """,
            (user_id, user_id),
        ).fetchone()
    return {k: int(v or 0) for k, v in (row or {}).items()}


def get_public_site_stats(*, use_cache: bool = True) -> dict[str, Any]:
    """Return strictly anonymous aggregate site counts, cached for 60 seconds."""
    global _public_stats_cache
    now_mono = time.monotonic()
    if (
        use_cache
        and _public_stats_cache is not None
        and now_mono - _public_stats_cache[0] < PUBLIC_STATS_CACHE_TTL_SECONDS
    ):
        return _public_stats_cache[1]
    with db_session() as conn:
        row = conn.execute(
            """
            SELECT
                (SELECT COUNT(*) FROM users) AS total_users,
                (
                    SELECT COUNT(DISTINCT user_id) FROM (
                        SELECT user_id FROM puzzle_attempts
                        WHERE created_at >= now() - interval '24 hours'
                        UNION
                        SELECT user_id FROM training_sessions
                        WHERE finished_at >= now() - interval '24 hours'
                    ) active_24h
                ) AS active_users_24h,
                (
                    SELECT COUNT(DISTINCT user_id) FROM (
                        SELECT user_id FROM puzzle_attempts
                        WHERE created_at >= now() - interval '7 days'
                        UNION
                        SELECT user_id FROM training_sessions
                        WHERE finished_at >= now() - interval '7 days'
                    ) active_7d
                ) AS active_users_7d,
                (
                    SELECT COUNT(*) FROM puzzle_attempts
                    WHERE created_at >= now() - interval '24 hours'
                ) AS puzzles_24h,
                (SELECT COUNT(*) FROM puzzle_attempts) AS puzzles_total,
                (
                    SELECT COUNT(*) FROM training_sessions
                    WHERE finished_at >= now() - interval '24 hours'
                ) AS sparring_rounds_24h
            """
        ).fetchone()
    payload = {
        **{k: int(v or 0) for k, v in (row or {}).items()},
        "generated_at": datetime.now(timezone.utc).isoformat(),
    }
    _public_stats_cache = (now_mono, payload)
    return payload


def reset_database_for_tests() -> None:
    """Truncate every table while preserving the migrated schema. Test-only helper."""
    global _public_stats_cache
    _public_stats_cache = None
    with db_session() as conn:
        conn.execute(
            """
            TRUNCATE TABLE
                dismissed_conflicts, puzzle_attempts, puzzle_srs, analysis_snapshots,
                training_sessions, training_stats, repertoire_edge_sources,
                repertoire_moves, chapters, studies, user_settings,
                oauth_states, sessions, users, puzzles, explorer_cache, eval_cache
            RESTART IDENTITY CASCADE
            """
        )
