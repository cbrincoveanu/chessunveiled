from __future__ import annotations

import hashlib
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

ROOT = Path(__file__).resolve().parents[2]
os.environ.setdefault(
    "DATABASE_URL",
    os.environ.get(
        "TEST_DATABASE_URL",
        "postgresql://chessunveiled:chessunveiled@127.0.0.1:55432/chessunveiled",
    ),
)
os.environ.setdefault("SECRET_KEY", "test-secret-key-not-for-production")
os.environ.setdefault("PUBLIC_BASE_URL", "http://testserver")
os.environ.setdefault("COOKIE_SECURE", "false")

import psycopg  # noqa: E402

from app.auth import _create_session, encrypt_token  # noqa: E402
from app.db import db_session, reset_database_for_tests  # noqa: E402


def _database_available() -> tuple[bool, str]:
    try:
        with psycopg.connect(os.environ["DATABASE_URL"], connect_timeout=3) as conn:
            conn.execute("SELECT 1")
        return True, ""
    except Exception as exc:
        return False, str(exc)


@pytest.fixture(scope="session", autouse=True)
def migrated_database():
    available, error = _database_available()
    if not available:
        if os.environ.get("REQUIRE_POSTGRES") == "1":
            pytest.fail(f"PostgreSQL is required in CI but unavailable: {error}")
        pytest.skip(
            "PostgreSQL unavailable. Run `docker compose up -d db` and set DATABASE_URL. "
            f"({error})"
        )
    env = {**os.environ, "DATABASE_URL": os.environ["DATABASE_URL"]}
    result = subprocess.run(
        [sys.executable, "-m", "alembic", "upgrade", "head"],
        cwd=ROOT,
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    if result.returncode != 0:
        pytest.fail(f"Alembic upgrade failed:\n{result.stdout}\n{result.stderr}")


@pytest.fixture(autouse=True)
def clean_state(migrated_database):
    reset_database_for_tests()
    from app.main import analysis_jobs, training_manager
    from app.puzzles import ACTIVE_ATTEMPTS

    training_manager._sessions.clear()
    training_manager._recent_branches.clear()
    ACTIVE_ATTEMPTS.clear()
    analysis_jobs.clear()
    yield
    from app.main import analysis_jobs as jobs
    from app.puzzles import ACTIVE_ATTEMPTS as attempts

    attempts.clear()
    jobs.clear()


@pytest.fixture
def csrf() -> dict[str, str]:
    return {"X-Requested-With": "ChessUnveiled"}


@pytest.fixture
def make_user():
    def factory(name: str = "alice", token: str | None = None) -> dict[str, Any]:
        lichess_id = name.lower()
        encrypted = encrypt_token(token or f"lip_{name}_token")
        with db_session() as conn:
            row = conn.execute(
                """
                INSERT INTO users
                    (lichess_id, lichess_username, encrypted_access_token, token_scopes)
                VALUES (%s, %s, %s, %s)
                RETURNING id, lichess_id, lichess_username
                """,
                (
                    lichess_id,
                    name,
                    encrypted,
                    "study:read puzzle:read puzzle:write",
                ),
            ).fetchone()
        return {
            "id": str(row["id"]),
            "lichess_id": row["lichess_id"],
            "lichess_username": row["lichess_username"],
            "encrypted_access_token": encrypted,
            "token": token or f"lip_{name}_token",
        }

    return factory


@pytest.fixture
def session_cookie():
    def factory(user_id: str) -> tuple[str, str]:
        token = _create_session(str(user_id))
        hashed = hashlib.sha256(token.encode()).hexdigest()
        return "cu_session", token

    return factory
