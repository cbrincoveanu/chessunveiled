from __future__ import annotations

from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.chess_utils import START_NORM_FEN
from app.db import db_session
from app.eval_cache import contribute_evals, get_cached_eval, lookup_batch
from app.main import app


class FakeCloud:
    def __init__(self):
        self.calls = 0

    async def get_cloud_eval(self, norm_fen: str) -> dict[str, Any] | None:
        self.calls += 1
        return {
            "norm_fen": norm_fen,
            "cp": 23,
            "mate": None,
            "best_move_uci": "e2e4",
            "best_move_san": "e4",
            "pv_san": "e4 e5 Nf3",
            "depth": 42,
            "source": "cloud",
        }


def test_client_contributions_validate_and_never_overwrite_cloud():
    legal = {
        "norm_fen": START_NORM_FEN,
        "cp": 10,
        "mate": None,
        "best_move_uci": "e2e4",
        "best_move_san": "e4",
        "pv_san": "e4 e5",
        "depth": 18,
    }
    result = contribute_evals([legal])
    assert result == {"accepted": 1, "rejected": 0, "errors": []}
    assert get_cached_eval(START_NORM_FEN)["source"] == "client_wasm"

    with db_session() as conn:
        conn.execute(
            """
            UPDATE eval_cache
            SET cp = 30, best_move_uci = 'd2d4', best_move_san = 'd4',
                depth = 50, source = 'cloud'
            WHERE norm_fen = %s
            """,
            (START_NORM_FEN,),
        )

    deeper_client = {**legal, "cp": 99999, "best_move_uci": "d2d4", "depth": 30}
    assert contribute_evals([deeper_client])["accepted"] == 1
    cached = get_cached_eval(START_NORM_FEN)
    assert cached["source"] == "cloud"
    assert cached["depth"] == 50
    assert cached["cp"] == 30

    illegal = {**legal, "best_move_uci": "e2e5", "depth": 20}
    bad_depth = {**legal, "depth": 17}
    no_eval = {**legal, "cp": None, "mate": None, "depth": 20}
    result = contribute_evals([illegal, bad_depth, no_eval])
    assert result["accepted"] == 0
    assert result["rejected"] == 3


@pytest.mark.asyncio
async def test_lookup_uses_min_depth_20_for_client_wasm():
    shallow = {
        "norm_fen": START_NORM_FEN,
        "cp": 15,
        "mate": None,
        "best_move_uci": "e2e4",
        "best_move_san": "e4",
        "pv_san": "e4 e5",
        "depth": 18,
    }
    assert contribute_evals([shallow])["accepted"] == 1
    assert get_cached_eval(START_NORM_FEN, min_depth=20) is None
    assert get_cached_eval(START_NORM_FEN, min_depth=18) is not None


@pytest.mark.asyncio
async def test_batch_lookup_is_cloud_first_then_cache():
    cloud = FakeCloud()
    first = await lookup_batch([START_NORM_FEN, START_NORM_FEN], cloud)
    assert first["missing"] == []
    assert first["evals"][START_NORM_FEN]["source"] == "cloud"
    assert first["evals"][START_NORM_FEN]["label"] == "+0.2"
    assert cloud.calls == 1

    second = await lookup_batch([START_NORM_FEN], cloud)
    assert second["cached"] == 1
    assert cloud.calls == 1


def test_eval_endpoints_require_csrf_and_validate_bounds(
    make_user, session_cookie, csrf
):
    user = make_user("alice")
    name, token = session_cookie(user["id"])
    with TestClient(app) as client:
        client.cookies.set(name, token)
        rejected = client.post(
            "/api/eval/contribute",
            json={
                "positions": [
                    {
                        "norm_fen": START_NORM_FEN,
                        "cp": 10,
                        "best_move_uci": "e2e4",
                        "depth": 18,
                    }
                ]
            },
        )
        assert rejected.status_code == 403

        too_many = client.post(
            "/api/eval/contribute",
            headers=csrf,
            json={
                "positions": [
                    {
                        "norm_fen": START_NORM_FEN,
                        "cp": 10,
                        "best_move_uci": "e2e4",
                        "depth": 18,
                    }
                ]
                * 61
            },
        )
        assert too_many.status_code == 422
