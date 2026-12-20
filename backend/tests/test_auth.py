from __future__ import annotations

from typing import Any
from urllib.parse import parse_qs, urlparse

import pytest
from fastapi.testclient import TestClient

from app import auth
from app.db import db_session
from app.main import app


class FakeResponse:
    def __init__(self, status_code: int, data: dict[str, Any] | None = None):
        self.status_code = status_code
        self._data = data or {}
        self.text = ""

    def json(self):
        return self._data

    def raise_for_status(self):
        if self.status_code >= 400:
            raise RuntimeError(f"HTTP {self.status_code}")


class FakeLichessHttp:
    def __init__(self, *args, **kwargs):
        self.token_requests: list[dict[str, Any]] = []

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return False

    async def post(self, url, data=None, json=None, headers=None):
        self.token_requests.append({"url": url, "data": data})
        return FakeResponse(
            200,
            {
                "access_token": "lip_oauth_access_token",
                "token_type": "Bearer",
                "scope": "study:read puzzle:read puzzle:write",
            },
        )

    async def get(self, url, headers=None):
        return FakeResponse(
            200,
            {
                "id": "Alice_On_Lichess",
                "username": "AliceOnLichess",
                "perfs": {"puzzle": {"rating": 1765, "games": 50}},
            },
        )

    async def delete(self, url, headers=None):
        return FakeResponse(204)


def test_login_pkce_and_callback(monkeypatch):
    monkeypatch.setattr(auth.httpx, "AsyncClient", FakeLichessHttp)
    fake_http = FakeLichessHttp()
    monkeypatch.setattr(auth.httpx, "AsyncClient", lambda *a, **k: fake_http)

    with TestClient(app) as client:
        response = client.get("/api/auth/login", follow_redirects=False)
        assert response.status_code == 302
        location = response.headers["location"]
        parsed = urlparse(location)
        assert parsed.netloc == "lichess.org"
        assert parsed.path == "/oauth"
        query = parse_qs(parsed.query)
        assert query["client_id"] == ["chessunveiled.com"]
        assert query["scope"] == ["study:read puzzle:read puzzle:write"]
        assert query["code_challenge_method"] == ["S256"]
        state = query["state"][0]

        with db_session() as conn:
            row = conn.execute(
                "SELECT code_verifier FROM oauth_states WHERE state = %s", (state,)
            ).fetchone()
        assert row is not None
        assert len(row["code_verifier"]) >= 64
        assert len(query["code_challenge"][0]) == 43

        callback = client.get(
            "/api/auth/callback",
            params={"code": "one_time_code", "state": state},
            follow_redirects=False,
        )
        assert callback.status_code == 302
        assert callback.headers["location"] == "/"
        me = client.get("/api/auth/me").json()
        assert me["authenticated"] is True
        assert me["user"]["lichess_id"] == "alice_on_lichess"
        assert me["user"]["lichess_username"] == "AliceOnLichess"

        with db_session() as conn:
            user = conn.execute(
                "SELECT * FROM users WHERE lichess_id = 'alice_on_lichess'"
            ).fetchone()
            settings = conn.execute(
                "SELECT settings_json FROM user_settings WHERE user_id = %s",
                (user["id"],),
            ).fetchone()
            replay = conn.execute(
                "SELECT * FROM oauth_states WHERE state = %s", (state,)
            ).fetchone()
        assert user is not None
        assert "lip_oauth_access_token" not in user["encrypted_access_token"]
        assert settings["settings_json"]["lichess_username"] == "AliceOnLichess"
        assert settings["settings_json"]["puzzle_rating"] == 1765
        assert replay is None
        assert fake_http.token_requests[0]["data"]["grant_type"] == "authorization_code"
        assert fake_http.token_requests[0]["data"]["client_id"] == "chessunveiled.com"

        # State is single-use.
        replay_response = client.get(
            "/api/auth/callback",
            params={"code": "another", "state": state},
            follow_redirects=False,
        )
        assert replay_response.status_code == 400


def test_account_deletion_cascades_all_user_rows(
    monkeypatch, make_user, session_cookie, csrf
):
    user = make_user("alice")
    name, token = session_cookie(user["id"])
    async def no_revoke(encrypted: str):
        return None
    monkeypatch.setattr(auth, "_revoke_lichess_token", no_revoke)
    with db_session() as conn:
        conn.execute(
            """
            INSERT INTO studies (user_id, study_id, name, raw_pgn)
            VALUES (%s, 'STUDY123', 'Private', '')
            """,
            (user["id"],),
        )
        conn.execute(
            """
            INSERT INTO chapters
                (user_id, chapter_id, study_id, chapter_order, name, color, start_fen)
            VALUES (%s, 'STUDY123:ch1', 'STUDY123', 1, 'Chapter', 'white',
                    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -')
            """,
            (user["id"],),
        )
        conn.execute(
            """
            INSERT INTO repertoire_moves
                (user_id, color, from_fen, move_uci, move_san, to_fen, is_user_turn)
            VALUES (%s, 'white',
                    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -',
                    'e2e4', 'e4', 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -',
                    TRUE)
            """,
            (user["id"],),
        )
        conn.execute(
            """
            INSERT INTO training_stats (user_id, color, norm_fen, attempts, correct)
            VALUES (%s, 'white', 'fen', 2, 1)
            """,
            (user["id"],),
        )
        conn.execute(
            """
            INSERT INTO training_sessions (session_id, user_id, color)
            VALUES ('private-round', %s, 'white')
            """,
            (user["id"],),
        )
        conn.execute(
            """
            INSERT INTO analysis_snapshots
                (user_id, snapshot_key, kind, color, scope_key, result_json)
            VALUES (%s, 'gaps:white:scope', 'gaps', 'white', 'scope', '{}'::jsonb)
            """,
            (user["id"],),
        )
        conn.execute(
            """
            INSERT INTO puzzles
                (puzzle_id, pre_fen, start_fen, user_color, solution_json)
            VALUES ('shared-puzzle',
                    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -',
                    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -',
                    'white', '["e2e4"]'::jsonb)
            ON CONFLICT (puzzle_id) DO NOTHING
            """
        )
        conn.execute(
            """
            INSERT INTO puzzle_srs
                (user_id, puzzle_id, baseline_ms, target_ms, fast_threshold_ms)
            VALUES (%s, 'shared-puzzle', 11000, 11000, 13750)
            """,
            (user["id"],),
        )
        conn.execute(
            """
            INSERT INTO puzzle_attempts
                (user_id, puzzle_id, attempt_no, is_first_sight, solved,
                 elapsed_ms, user_plies, ms_per_ply, difficulty_bucket)
            VALUES (%s, 'shared-puzzle', 1, TRUE, TRUE, 1000, 1, 1000.0, 'normal')
            """,
            (user["id"],),
        )

    with TestClient(app) as client:
        client.cookies.set(name, token)
        response = client.delete("/api/auth/account", headers=csrf)
        assert response.status_code == 200, response.text

    with db_session() as conn:
        counts = {}
        for table, column in [
            ("studies", "user_id"),
            ("chapters", "user_id"),
            ("repertoire_moves", "user_id"),
            ("training_stats", "user_id"),
            ("training_sessions", "user_id"),
            ("analysis_snapshots", "user_id"),
            ("puzzle_srs", "user_id"),
            ("puzzle_attempts", "user_id"),
            ("sessions", "user_id"),
        ]:
            row = conn.execute(
                f"SELECT COUNT(*) AS n FROM {table} WHERE {column} = %s", (user["id"],)
            ).fetchone()
            counts[table] = row["n"]
        shared_puzzles = conn.execute("SELECT COUNT(*) AS n FROM puzzles").fetchone()
    assert all(value == 0 for value in counts.values()), counts
    assert shared_puzzles["n"] == 1


def test_csrf_header_required(monkeypatch, make_user, session_cookie):
    user = make_user("alice")
    name, token = session_cookie(user["id"])
    async def no_revoke(encrypted: str):
        return None
    monkeypatch.setattr(auth, "_revoke_lichess_token", no_revoke)
    with TestClient(app) as client:
        client.cookies.set(name, token)
        rejected = client.put("/api/settings", json={"sparring_elo": 2100})
        assert rejected.status_code == 403
        accepted = client.put(
            "/api/settings",
            json={"sparring_elo": 2100},
            headers={"X-Requested-With": "ChessUnveiled"},
        )
        assert accepted.status_code == 200
        assert accepted.json()["settings"]["sparring_elo"] == 2100


def test_logout_and_account_deletion_preserve_shared_caches(
    monkeypatch, make_user, session_cookie, csrf
):
    user = make_user("alice")
    other = make_user("bob")
    name, token = session_cookie(user["id"])
    async def no_revoke(encrypted: str):
        return None
    monkeypatch.setattr(auth, "_revoke_lichess_token", no_revoke)
    with db_session() as conn:
        conn.execute(
            """
            INSERT INTO explorer_cache (cache_key, norm_fen, speeds, ratings, response_json)
            VALUES ('shared', 'fen', 'rapid', '1800', '{}'::jsonb)
            """
        )
        conn.execute(
            """
            INSERT INTO eval_cache (norm_fen, cp, depth, source)
            VALUES ('shared-fen', 12, 40, 'cloud')
            """
        )
        conn.execute(
            """
            INSERT INTO puzzles
                (puzzle_id, pre_fen, start_fen, user_color, solution_json, rating)
            VALUES ('p1',
                    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -',
                    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -',
                    'white', '["e2e4"]'::jsonb, 1500)
            """
        )

    with TestClient(app) as client:
        client.cookies.set(name, token)
        logout = client.post("/api/auth/logout", headers=csrf)
        assert logout.status_code == 200
        assert client.get("/api/auth/me").json() == {"authenticated": False}

    name, token = session_cookie(user["id"])
    with TestClient(app) as client:
        client.cookies.set(name, token)
        deleted = client.delete("/api/auth/account", headers=csrf)
        assert deleted.status_code == 200
        assert deleted.json()["deleted"] is True
        assert client.get("/api/auth/me").json() == {"authenticated": False}

    with db_session() as conn:
        alice = conn.execute(
            "SELECT * FROM users WHERE lichess_id = 'alice'"
        ).fetchone()
        bob = conn.execute("SELECT * FROM users WHERE lichess_id = 'bob'").fetchone()
        explorer = conn.execute("SELECT COUNT(*) AS n FROM explorer_cache").fetchone()
        evals = conn.execute("SELECT COUNT(*) AS n FROM eval_cache").fetchone()
        puzzles = conn.execute("SELECT COUNT(*) AS n FROM puzzles").fetchone()
    assert alice is None
    assert bob is not None
    assert explorer["n"] == 1
    assert evals["n"] == 1
    assert puzzles["n"] == 1
