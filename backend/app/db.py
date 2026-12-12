from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Any

import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from psycopg_pool import ConnectionPool

from app.config import DATABASE_URL, DEFAULT_SETTINGS

_pool: ConnectionPool | None = None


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


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def utc_now_iso() -> str:
    return utc_now().isoformat()


def json_value(value: Any) -> Jsonb:
    return Jsonb(value)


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


def reset_database_for_tests() -> None:
    """Truncate every table while preserving the migrated schema. Test-only helper."""
    with db_session() as conn:
        conn.execute(
            """
            TRUNCATE TABLE
                puzzle_attempts, puzzle_srs, analysis_snapshots,
                training_sessions, training_stats, repertoire_edge_sources,
                repertoire_moves, chapters, studies, user_settings,
                oauth_states, sessions, users, puzzles, explorer_cache, eval_cache
            RESTART IDENTITY CASCADE
            """
        )
