from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.chess_utils import START_NORM_FEN
from app.db import db_session, load_settings
from app.lichess import DIFFICULTY_BY_BUCKET, LichessClient, LichessRateLimitError
from app.main import app
from app.puzzles import (
    ACTIVE_ATTEMPTS,
    _purge_invalid_pool,
    _rating_bucket,
    _select_pool_puzzle,
    _store_puzzles,
    baseline_for,
    mark_attempt_ready,
    speed_stats,
    start_attempt,
    submit_attempt_move,
)


class FakePuzzles:
    def __init__(self, rating: int = 1510):
        self.reported: list[dict[str, Any]] = []
        self.fetch_calls = 0
        self.fetched_buckets: list[str] = []
        self.rating = rating

    def get_cached_explorer(self, *args, **kwargs):
        return None

    async def get_explorer(self, *args, **kwargs):
        return None, True

    async def get_cloud_eval(self, *args, **kwargs):
        return None

    async def fetch_puzzle_batch(self, angle="mix", difficulty_bucket="normal", nb=30):
        self.fetch_calls += 1
        self.fetched_buckets.append(difficulty_bucket)
        return [
            {
                "puzzle_id": "Fetched01",
                "pre_fen": START_NORM_FEN,
                "trigger_uci": None,
                "start_fen": START_NORM_FEN,
                "user_color": "white",
                "solution": ["e2e4", "e7e5", "g1f3"],
                "rating": self.rating,
                "plays": 100,
                "themes": ["opening"],
                "angle": angle,
                "difficulty_bucket": difficulty_bucket,
                "game_id": "g1",
                "game_url": "https://lichess.org/g1",
            }
        ]

    async def report_puzzle_results(self, angle, results):
        self.reported.append({"angle": angle, "results": results})
        return [
            {"id": result["id"], "win": result["win"], "ratingDiff": 7}
            for result in results
        ]


def _insert_puzzle(
    puzzle_id: str = "p1",
    solution=None,
    rating: int = 1500,
    *,
    difficulty_bucket: str = "normal",
):
    solution = solution or ["e2e4", "e7e5", "g1f3"]
    with db_session() as conn:
        conn.execute(
            """
            INSERT INTO puzzles
                (puzzle_id, pre_fen, trigger_uci, start_fen, user_color,
                 solution_json, rating, plays, themes_json, angle,
                 difficulty_bucket, game_id, game_url)
            VALUES (%s, %s, NULL, %s, 'white', %s, %s, 100, %s, 'mix',
                    %s, 'game1', 'https://lichess.org/game1')
            """,
            (
                puzzle_id,
                START_NORM_FEN,
                START_NORM_FEN,
                __import__("json").dumps(solution),
                rating,
                __import__("json").dumps(["opening", "fork"]),
                difficulty_bucket,
            ),
        )


def _set_due(user_id: str, puzzle_id: str, delta_days: int):
    with db_session() as conn:
        conn.execute(
            "UPDATE puzzle_srs SET due_at = %s WHERE user_id = %s AND puzzle_id = %s",
            (
                datetime.now(timezone.utc) + timedelta(days=delta_days),
                user_id,
                puzzle_id,
            ),
        )


@pytest.mark.asyncio
async def test_woodpecker_fast_streak_confirmation_and_graduation(make_user):
    user = make_user("alice")
    fake = FakePuzzles()
    _insert_puzzle()
    started = await start_attempt(user["id"], fake, difficulty_bucket="normal")
    assert started["hidden"]["timer"] is True
    assert started["hidden"]["rating"] is True
    assert "rating" not in started
    assert "themes" not in started
    token = started["attempt_token"]

    first_leg = await submit_attempt_move(
        user["id"], fake, "p1", token, "e2e4"
    )
    assert first_leg["solved"] is None
    assert first_leg["fen"] == "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq -"
    solved = await submit_attempt_move(user["id"], fake, "p1", token, "g1f3")
    assert solved["solved"] is True
    assert solved["first_sight"] is True
    assert solved["rating"] == 1500
    assert solved["themes"] == ["opening", "fork"]
    assert solved["synced_to_lichess"] is True
    assert solved["lichess_rating_diff"] == 7
    assert solved["user_puzzle_rating"] == 1507
    assert solved["interval_days"] == 4
    assert solved["fast_streak"] == 1
    assert fake.reported[0]["results"][0]["rated"] is True

    with db_session() as conn:
        srs = conn.execute(
            "SELECT * FROM puzzle_srs WHERE user_id = %s AND puzzle_id = 'p1'",
            (user["id"],),
        ).fetchone()
        attempts = conn.execute("SELECT * FROM puzzle_attempts").fetchall()
    assert srs["attempts"] == 1
    assert srs["wins"] == 1
    assert srs["fast_streak"] == 1
    assert srs["status"] == "learning"
    assert attempts[0]["is_first_sight"] is True
    assert attempts[0]["lichess_rating_diff"] == 7

    _set_due(user["id"], "p1", -1)
    second = await start_attempt(user["id"], fake, difficulty_bucket="normal")
    assert second["first_sight"] is False
    await submit_attempt_move(
        user["id"], fake, "p1", second["attempt_token"], "e2e4"
    )
    second_done = await submit_attempt_move(
        user["id"], fake, "p1", second["attempt_token"], "g1f3"
    )
    assert second_done["status"] == "confirming"
    assert second_done["interval_days"] == 12
    assert second_done["fast_streak"] == 2
    assert second_done["user_puzzle_rating"] == 1507
    assert len(fake.reported) == 1  # only first-sight attempts are synced

    _set_due(user["id"], "p1", -1)
    third = await start_attempt(user["id"], fake, difficulty_bucket="normal")
    await submit_attempt_move(
        user["id"], fake, "p1", third["attempt_token"], "e2e4"
    )
    third_done = await submit_attempt_move(
        user["id"], fake, "p1", third["attempt_token"], "g1f3"
    )
    assert third_done["status"] == "mastered"
    assert third_done["interval_days"] == 35
    assert len(fake.reported) == 1

    # Mastered puzzles keep expanding their interval on fast reviews.
    _set_due(user["id"], "p1", -1)
    fourth = await start_attempt(user["id"], fake, difficulty_bucket="normal")
    await submit_attempt_move(
        user["id"], fake, "p1", fourth["attempt_token"], "e2e4"
    )
    fourth_done = await submit_attempt_move(
        user["id"], fake, "p1", fourth["attempt_token"], "g1f3"
    )
    assert fourth_done["status"] == "mastered"
    assert fourth_done["interval_days"] == 70
    assert fourth_done["fast_streak"] == 4

    _set_due(user["id"], "p1", -1)
    fifth = await start_attempt(user["id"], fake, difficulty_bucket="normal")
    await submit_attempt_move(
        user["id"], fake, "p1", fifth["attempt_token"], "e2e4"
    )
    fifth_done = await submit_attempt_move(
        user["id"], fake, "p1", fifth["attempt_token"], "g1f3"
    )
    assert fifth_done["status"] == "mastered"
    assert fifth_done["interval_days"] == 140
    assert len(fake.reported) == 1
    assert load_settings(user["id"])["puzzle_rating"] == 1507


@pytest.mark.asyncio
async def test_wrong_puzzle_reveals_metadata_and_flags_impulsive_fail(make_user):
    user = make_user("alice")
    fake = FakePuzzles()
    _insert_puzzle("p2")
    started = await start_attempt(user["id"], fake, difficulty_bucket="normal")
    result = await submit_attempt_move(
        user["id"], fake, "p2", started["attempt_token"], "e2e3"
    )
    assert result["solved"] is False
    assert result["interval_days"] == 2
    assert result["expected_uci"] == "e2e4"
    assert result["rating"] == 1500
    assert result["themes"] == ["opening", "fork"]
    assert result["elapsed_ms"] >= 1
    assert result["impulsive_fail"] is True
    assert result["solution_uci"] == ["e2e4", "e7e5", "g1f3"]

    stats = speed_stats(user["id"])
    assert stats["totals"]["attempts_last_14"] == 1
    assert stats["totals"]["impulsive_misses"] == 1
    assert stats["totals"]["impulsive_rate"] == 100.0
    assert stats["bands"][0]["first_accuracy"] == 0.0


@pytest.mark.asyncio
async def test_puzzle_attempts_are_user_isolated(make_user):
    alice = make_user("alice")
    bob = make_user("bob")
    fake = FakePuzzles()
    _insert_puzzle()
    started = await start_attempt(alice["id"], fake, difficulty_bucket="normal")
    with pytest.raises(KeyError):
        await submit_attempt_move(
            bob["id"], fake, "p1", started["attempt_token"], "e2e4"
        )


@pytest.mark.asyncio
async def test_shared_pool_replenishment_uses_global_cache_once(make_user):
    alice = make_user("alice")
    bob = make_user("bob")
    fake = FakePuzzles()
    first = await start_attempt(alice["id"], fake, difficulty_bucket="normal")
    assert first["puzzle_id"] == "Fetched01"
    assert fake.fetch_calls == 1
    # Bob can reuse the shared global puzzle without another Lichess call.
    second = await start_attempt(bob["id"], fake, difficulty_bucket="normal")
    assert second["puzzle_id"] == "Fetched01"
    assert fake.fetch_calls == 1
    assert _select_pool_puzzle(alice["id"], 1500, "mix", "normal") is None


@pytest.mark.asyncio
async def test_mixed_difficulty_samples_five_buckets(make_user, monkeypatch):
    import app.puzzles as puzzle_module

    user = make_user("alice")
    fake = FakePuzzles()
    monkeypatch.setattr(puzzle_module, "_choose_mixed_level", lambda: "hardest")
    started = await start_attempt(user["id"], fake, difficulty_bucket="mixed")
    assert started["puzzle_id"] == "Fetched01"
    assert fake.fetched_buckets[-1] == "hardest"
    assert set(DIFFICULTY_BY_BUCKET) == {
        "easiest",
        "easier",
        "normal",
        "harder",
        "hardest",
    }


@pytest.mark.asyncio
async def test_mixed_difficulty_fetches_chosen_level_instead_of_draining_other_level(
    make_user, monkeypatch
):
    import app.puzzles as puzzle_module

    user = make_user("alice")
    bob = make_user("bob")
    fake = FakePuzzles(rating=1750)
    # Even when normal has a cached puzzle, rolling "harder" must fetch harder
    # instead of silently draining normal.
    _insert_puzzle("poolnormal", rating=1500)
    monkeypatch.setattr(puzzle_module, "_choose_mixed_level", lambda: "harder")
    started = await start_attempt(user["id"], fake, difficulty_bucket="mixed")
    assert started["puzzle_id"] == "Fetched01"
    assert fake.fetch_calls == 1
    assert fake.fetched_buckets[-1] == "harder"

    # When the chosen level IS in the cache, a fresh user reuses it with no Lichess call.
    monkeypatch.setattr(puzzle_module, "_choose_mixed_level", lambda: "normal")
    reused = await start_attempt(bob["id"], fake, difficulty_bucket="mixed")
    assert reused["puzzle_id"] == "poolnormal"
    assert fake.fetch_calls == 1


@pytest.mark.asyncio
async def test_high_rated_user_can_get_easy_cached_puzzle_for_variety(make_user):
    alice = make_user("alice")
    bob = make_user("bob")
    with db_session() as conn:
        conn.execute(
            """
            INSERT INTO user_settings (user_id, settings_json)
            VALUES (%s, '{"puzzle_rating": 2200}'::jsonb), (%s, '{"puzzle_rating": 2200}'::jsonb)
            ON CONFLICT (user_id) DO UPDATE
            SET settings_json = user_settings.settings_json || '{"puzzle_rating": 2200}'::jsonb
            """,
            (alice["id"], bob["id"]),
        )
    _insert_puzzle("easy1400", rating=1400)
    _insert_puzzle("hard2800", rating=2800)
    fake = FakePuzzles()

    easiest = await start_attempt(alice["id"], fake, difficulty_bucket="easiest")
    assert easiest["puzzle_id"] == "easy1400"
    assert fake.fetch_calls == 0

    hardest = await start_attempt(bob["id"], fake, difficulty_bucket="hardest")
    assert hardest["puzzle_id"] == "hard2800"
    assert fake.fetch_calls == 0


@pytest.mark.asyncio
async def test_low_rated_user_never_receives_high_rated_cache_puzzle(make_user):
    user = make_user("alice")
    with db_session() as conn:
        conn.execute(
            """
            INSERT INTO user_settings (user_id, settings_json)
            VALUES (%s, '{"puzzle_rating": 1200}'::jsonb)
            ON CONFLICT (user_id) DO UPDATE
            SET settings_json = user_settings.settings_json || '{"puzzle_rating": 1200}'::jsonb
            """,
            (user["id"],),
        )
    _insert_puzzle("high2500", rating=2500, difficulty_bucket="hardest")
    fake = FakePuzzles(rating=1800)

    started = await start_attempt(user["id"], fake, difficulty_bucket="hardest")
    assert started["puzzle_id"] == "Fetched01"
    assert fake.fetch_calls == 1
    assert started["puzzle_id"] != "high2500"


@pytest.mark.asyncio
async def test_pool_cache_selects_inside_requested_rating_band(make_user):
    user = make_user("alice")
    fake = FakePuzzles()
    _insert_puzzle("poolnear", rating=1700)
    _insert_puzzle("poolhard", rating=2300)
    started = await start_attempt(user["id"], fake, difficulty_bucket="normal")
    assert started["puzzle_id"] == "poolnear"
    assert fake.fetch_calls == 0


@pytest.mark.asyncio
async def test_pool_cache_prefers_nearby_rating_before_fetch(make_user):
    user = make_user("alice")
    fake = FakePuzzles()
    _insert_puzzle("pooldistant", rating=1700)
    started = await start_attempt(user["id"], fake, difficulty_bucket="normal")
    assert started["puzzle_id"] == "pooldistant"
    assert fake.fetch_calls == 0


@pytest.mark.asyncio
async def test_clock_starts_only_when_client_reports_puzzle_ready(make_user):
    user = make_user("alice")
    fake = FakePuzzles()
    _insert_puzzle()
    started = await start_attempt(user["id"], fake, difficulty_bucket="normal")
    token = started["attempt_token"]
    assert ACTIVE_ATTEMPTS[token]["started"] is None

    ready = mark_attempt_ready(user["id"], "p1", token)
    assert ready["ready"] is True
    first_started = ACTIVE_ATTEMPTS[token]["started"]
    assert first_started is not None

    mark_attempt_ready(user["id"], "p1", token)
    assert ACTIVE_ATTEMPTS[token]["started"] == first_started

    first_leg = await submit_attempt_move(user["id"], fake, "p1", token, "e2e4")
    assert first_leg["solved"] is None


def test_puzzle_ready_endpoint_starts_the_clock(
    make_user, session_cookie, csrf, monkeypatch
):
    import app.puzzles as puzzle_module

    user = make_user("alice")
    _insert_puzzle()
    monkeypatch.setattr(puzzle_module, "_choose_mixed_level", lambda: "normal")
    name, token = session_cookie(user["id"])
    with TestClient(app) as client:
        client.cookies.set(name, token)
        started = client.post(
            "/api/puzzles/start",
            headers=csrf,
            json={"angle": "mix", "difficulty": "mixed"},
        )
        assert started.status_code == 200, started.text
        attempt_token = started.json()["attempt_token"]
        response = client.post(
            "/api/puzzles/p1/ready",
            headers=csrf,
            json={"attempt_token": attempt_token},
        )
    assert response.status_code == 200, response.text
    assert response.json()["ready"] is True
    assert ACTIVE_ATTEMPTS[attempt_token]["started"] is not None


@pytest.mark.asyncio
async def test_rate_limit_falls_back_to_cached_other_difficulty(make_user, monkeypatch):
    user = make_user("alice")
    fake = FakePuzzles()
    _insert_puzzle("fallbacknormal", rating=1500, difficulty_bucket="normal")
    calls = 0

    async def rate_limited(*args, **kwargs):
        nonlocal calls
        calls += 1
        raise LichessRateLimitError(15)

    monkeypatch.setattr(fake, "fetch_puzzle_batch", rate_limited)
    started = await start_attempt(user["id"], fake, difficulty_bucket="hardest")
    assert started["puzzle_id"] == "fallbacknormal"
    assert calls == 1


@pytest.mark.asyncio
async def test_rate_limit_never_serves_unsafe_high_rated_cache_puzzle(
    make_user, monkeypatch
):
    user = make_user("alice")
    with db_session() as conn:
        conn.execute(
            """
            INSERT INTO user_settings (user_id, settings_json)
            VALUES (%s, '{"puzzle_rating": 1200}'::jsonb)
            ON CONFLICT (user_id) DO UPDATE
            SET settings_json = user_settings.settings_json || '{"puzzle_rating": 1200}'::jsonb
            """,
            (user["id"],),
        )
    _insert_puzzle("waytoohard", rating=2500, difficulty_bucket="hardest")
    fake = FakePuzzles()

    async def rate_limited(*args, **kwargs):
        raise LichessRateLimitError(15)

    monkeypatch.setattr(fake, "fetch_puzzle_batch", rate_limited)
    with pytest.raises(LichessRateLimitError):
        await start_attempt(user["id"], fake, difficulty_bucket="mixed")


def test_rating_buckets_use_400_point_bands():
    assert _rating_bucket(1199) == "<1200"
    assert _rating_bucket(1200) == "1200-1599"
    assert _rating_bucket(1599) == "1200-1599"
    assert _rating_bucket(1600) == "1600-1999"
    assert _rating_bucket(1999) == "1600-1999"
    assert _rating_bucket(2000) == "2000-2399"
    assert _rating_bucket(2399) == "2000-2399"
    assert _rating_bucket(2400) == "2400+"


def test_puzzle_rate_limit_returns_429(
    make_user, session_cookie, csrf, monkeypatch
):
    import app.main as main_module
    from app.lichess import LichessRateLimitError

    user = make_user("alice")
    name, token = session_cookie(user["id"])
    _insert_puzzle("rate01")

    async def rate_limited(*args, **kwargs):
        raise LichessRateLimitError(15)

    monkeypatch.setattr(main_module, "start_attempt", rate_limited)
    with TestClient(app) as client:
        client.cookies.set(name, token)
        response = client.post(
            "/api/puzzles/start",
            headers=csrf,
            json={"angle": "mix", "difficulty": "mixed"},
        )
    assert response.status_code == 429
    assert "rate-limiting" in response.json()["detail"]


def test_baseline_formula():
    plies, baseline, fast_threshold = baseline_for(["e2e4", "e7e5", "g1f3"])
    assert plies == 2
    assert baseline == 14000
    assert fast_threshold == 17500


def test_lichess_fen_is_position_after_last_move():
    client = LichessClient("token")
    parsed = client._puzzle_from_item(
        {
            "puzzle": {
                "id": "abc12345",
                "fen": "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
                "lastMove": "e2e4",
                "solution": ["e7e5", "g1f3"],
                "rating": 1400,
                "themes": ["opening"],
                "plays": 10,
            },
            "game": {"id": "game1"},
        },
        angle="mix",
        difficulty_bucket="normal",
    )
    assert parsed is not None
    assert parsed["start_fen"] == (
        "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -"
    )
    assert parsed["user_color"] == "black"
    assert parsed["trigger_uci"] == "e2e4"
    assert parsed["solution_json"] == ["e7e5", "g1f3"]


def test_store_real_lichess_parser_output_uses_solution_json():
    client = LichessClient("token")
    parsed = client._puzzle_from_item(
        {
            "puzzle": {
                "id": "api12345",
                "fen": "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
                "lastMove": "e2e4",
                "solution": ["e7e5", "g1f3"],
                "rating": 1420,
                "themes": ["opening"],
                "plays": 55,
            },
            "game": {"id": "game2"},
        },
        angle="mix",
        difficulty_bucket="normal",
    )
    assert parsed is not None
    _store_puzzles([parsed])
    with db_session() as conn:
        row = conn.execute(
            "SELECT * FROM puzzles WHERE puzzle_id = 'api12345'"
        ).fetchone()
    assert row is not None
    assert row["solution_json"] == ["e7e5", "g1f3"]
    assert row["themes_json"] == ["opening"]
    assert row["rating"] == 1420


def test_pgn_fallback_uses_zero_based_initial_ply():
    client = LichessClient("token")
    parsed = client._puzzle_from_item(
        {
            "puzzle": {
                "id": "fallback1",
                "solution": ["f1b5", "a7a6"],
                "rating": 1500,
                "themes": ["opening"],
                "plays": 12,
                "initialPly": 3,
            },
            "game": {
                "id": "fallbackgame",
                "pgn": "1. e4 e5 2. Nf3 Nc6",
            },
        },
        angle="mix",
        difficulty_bucket="normal",
    )
    assert parsed is not None
    assert parsed["trigger_uci"] == "b8c6"
    assert parsed["start_fen"] == (
        "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq -"
    )
    assert parsed["user_color"] == "white"
    assert parsed["solution_json"] == ["f1b5", "a7a6"]


def test_parser_rejects_puzzle_whose_solution_starts_with_wrong_side():
    client = LichessClient("token")
    parsed = client._puzzle_from_item(
        {
            "puzzle": {
                "id": "badpuzzle",
                "fen": "8/8/6p1/3k2P1/pp1P1P2/3K4/P7/8 w - -",
                "lastMove": "g7g6",
                "solution": ["b4b3", "a2b3"],
                "rating": 1899,
                "themes": ["endgame"],
                "plays": 10,
            },
            "game": {"id": "IDPiQRtp"},
        },
        angle="mix",
        difficulty_bucket="normal",
    )
    assert parsed is None


def test_invalid_legacy_pool_rows_are_purged():
    with db_session() as conn:
        conn.execute(
            """
            INSERT INTO puzzles
                (puzzle_id, pre_fen, start_fen, user_color, solution_json, rating)
            VALUES ('legacybad', %s, %s, 'white', %s, 1500)
            """,
            (
                START_NORM_FEN,
                START_NORM_FEN,
                '["b4b3", "a2b3"]',
            ),
        )
    _purge_invalid_pool()
    with db_session() as conn:
        row = conn.execute(
            "SELECT * FROM puzzles WHERE puzzle_id = 'legacybad'"
        ).fetchone()
    assert row is None


def test_puzzle_api_hides_metadata_until_reveal(
    make_user, session_cookie, csrf, monkeypatch
):
    import app.main as main_module

    user = make_user("alice")
    name, token = session_cookie(user["id"])
    _insert_puzzle("api001")
    fake = FakePuzzles()
    monkeypatch.setattr(main_module, "_client", lambda _user: fake)

    with TestClient(app) as client:
        client.cookies.set(name, token)
        started = client.post(
            "/api/puzzles/start", headers=csrf, json={"angle": "mix", "difficulty": "normal"}
        )
        assert started.status_code == 200, started.text
        payload = started.json()
        assert payload["hidden"]["timer"] is True
        assert "rating" not in payload
        assert "themes" not in payload
        assert "solution_uci" not in payload
        wrong = client.post(
            "/api/puzzles/api001/move",
            headers=csrf,
            json={"attempt_token": payload["attempt_token"], "move_uci": "e2e3"},
        )
        assert wrong.status_code == 200, wrong.text
        revealed = wrong.json()
        assert revealed["solved"] is False
        assert revealed["rating"] == 1500
        assert revealed["themes"] == ["opening", "fork"]
        assert set(revealed["solution_uci"]) == {"e2e4", "e7e5", "g1f3"}


def test_mixed_weights_and_safe_ceiling():
    from app.puzzles import DIFFICULTY_FALLBACK_BOUNDS, DIFFICULTY_RATING_BOUNDS, MIXED_WEIGHTS

    assert sum(MIXED_WEIGHTS.values()) == 100
    assert len(set(MIXED_WEIGHTS.values())) == 1
    assert all(high <= 750 for _, high in DIFFICULTY_RATING_BOUNDS.values())
    assert all(high <= 750 for _, high in DIFFICULTY_FALLBACK_BOUNDS.values())


@pytest.mark.asyncio
async def test_adaptive_target_floor_and_speed_stats_weekly_trend(make_user):
    user = make_user("alice")
    fake = FakePuzzles()
    _insert_puzzle("floor1", rating=1500)
    started = await start_attempt(user["id"], fake, difficulty_bucket="normal")
    assert started["puzzle_id"] == "floor1"
    token = started["attempt_token"]
    await submit_attempt_move(user["id"], fake, "floor1", token, "e2e4")
    solved = await submit_attempt_move(user["id"], fake, "floor1", token, "g1f3")
    assert solved["solved"] is True

    with db_session() as conn:
        srs = conn.execute(
            "SELECT baseline_ms, target_ms FROM puzzle_srs WHERE user_id = %s AND puzzle_id = 'floor1'",
            (user["id"],),
        ).fetchone()
    # A near-instant solve should not drop target below half the baseline.
    assert srs["target_ms"] >= max(4000, srs["baseline_ms"] // 2)

    stats = speed_stats(user["id"])
    assert stats["deltas"]["has_previous_period"] is False
    assert stats["totals"]["first_sight_attempts"] == 1
    assert stats["totals"]["repeat_attempts"] == 0
    assert stats["totals"]["median_ms_last_14"] is not None
    # Inactive weeks are omitted from weekly_trend; this week has a 1200-1599 entry.
    assert len(stats["weekly_trend"]) == 1
    assert stats["weekly_trend"][0]["overall"]["first_attempts"] == 1
    assert stats["weekly_trend"][0]["by_band"]["1200-1599"]["first_attempts"] == 1
    assert stats["bands"][0]["bucket"] == "1200-1599"
    assert stats["bands"][0]["first_median_ms"] is not None


@pytest.mark.asyncio
async def test_weekly_trend_omits_empty_weeks_and_splits_by_band(make_user):
    user = make_user("alice")
    _insert_puzzle("p_low", rating=1700)
    _insert_puzzle("p_high", rating=2100)
    now = datetime.now(timezone.utc)
    week_a_ts = now - timedelta(days=21)
    week_b_ts = now - timedelta(days=7)
    week_a = (week_a_ts.date() - timedelta(days=week_a_ts.date().weekday())).isoformat()
    week_b = (week_b_ts.date() - timedelta(days=week_b_ts.date().weekday())).isoformat()
    with db_session() as conn:
        conn.execute(
            """
            INSERT INTO puzzle_attempts
                (user_id, puzzle_id, attempt_no, is_first_sight, solved,
                 elapsed_ms, user_plies, ms_per_ply, puzzle_rating,
                 difficulty_bucket, created_at)
            VALUES
                (%s, 'p_low', 1, TRUE, TRUE, 10000, 2, 5000.0, 1700, 'normal', %s),
                (%s, 'p_high', 1, TRUE, FALSE, 24000, 2, 12000.0, 2100, 'normal', %s),
                (%s, 'p_high', 1, TRUE, TRUE, 18000, 2, 9000.0, 2200, 'normal', %s)
            """,
            (user["id"], week_a_ts, user["id"], week_a_ts, user["id"], week_b_ts),
        )
    stats = speed_stats(user["id"])
    assert [point["week_start"] for point in stats["weekly_trend"]] == [week_a, week_b]
    assert set(stats["weekly_trend"][0]["by_band"]) == {"1600-1999", "2000-2399"}
    assert set(stats["weekly_trend"][1]["by_band"]) == {"2000-2399"}
    assert stats["weekly_trend"][0]["by_band"]["2000-2399"]["first_median_ms"] == 24000.0
    assert stats["weekly_trend"][1]["by_band"]["2000-2399"]["first_median_ms"] == 18000.0


@pytest.mark.asyncio
async def test_weekly_trend_computes_iqr_and_keeps_long_attempts(make_user):
    user = make_user("alice")
    _insert_puzzle("p_iqr", rating=1700)
    now = datetime.now(timezone.utc)
    # Include a genuine >10 minute attempt; nothing should be dropped.
    times_ms = [5000, 10000, 15000, 20000, 620000]
    with db_session() as conn:
        for elapsed in times_ms:
            conn.execute(
                """
                INSERT INTO puzzle_attempts
                    (user_id, puzzle_id, attempt_no, is_first_sight, solved,
                     elapsed_ms, user_plies, ms_per_ply, puzzle_rating,
                     difficulty_bucket, created_at)
                VALUES
                    (%s, 'p_iqr', 1, TRUE, TRUE, %s, 2, %s, 1700, 'normal', %s)
                """,
                (user["id"], elapsed, float(elapsed) / 2.0, now),
            )
    stats = speed_stats(user["id"])
    band_slice = stats["weekly_trend"][0]["by_band"]["1600-1999"]
    assert band_slice["first_attempts"] == 5
    assert band_slice["first_median_ms"] == 15000.0
    assert band_slice["first_q1_ms"] == 10000.0
    assert band_slice["first_q3_ms"] == 20000.0
    # user_plies=2 => baseline 14s, fast threshold 17.5s => 3 of 5 solved fast.
    assert band_slice["first_fast_rate"] == 60.0


@pytest.mark.asyncio
async def test_interleaves_fresh_puzzle_after_three_repeats_with_backlog(
    make_user, monkeypatch
):
    import app.puzzles as puzzle_module

    user = make_user("alice")
    fake = FakePuzzles(rating=1500)
    monkeypatch.setattr(puzzle_module, "_choose_mixed_level", lambda: "normal")
    # Seed 5 due repeats and 1 unseen puzzle in the global pool.
    for idx in range(5):
        pid = f"due{idx}"
        _insert_puzzle(pid, rating=1500)
        with db_session() as conn:
            conn.execute(
                """
                INSERT INTO puzzle_srs
                    (user_id, puzzle_id, attempts, wins, baseline_ms, target_ms,
                     fast_threshold_ms, due_at)
                VALUES (%s, %s, 1, 1, 14000, 14000, 17500, now() - interval '1 hour')
                """,
                (user["id"], pid),
            )
    _insert_puzzle("fresh0", rating=1500)
    # Record 3 consecutive repeat attempts.
    with db_session() as conn:
        for idx in range(3):
            conn.execute(
                """
                INSERT INTO puzzle_attempts
                    (user_id, puzzle_id, attempt_no, is_first_sight, solved,
                     elapsed_ms, user_plies, ms_per_ply, difficulty_bucket)
                VALUES (%s, %s, 2, FALSE, TRUE, 5000, 2, 2500.0, 'normal')
                """,
                (user["id"], f"due{idx}"),
            )

    started = await start_attempt(user["id"], fake, difficulty_bucket="mixed")
    assert started["puzzle_id"] == "fresh0"
    assert started["first_sight"] is True
    assert fake.fetch_calls == 0


@pytest.mark.asyncio
async def test_interleave_falls_back_to_due_puzzle_on_rate_limit(
    make_user, monkeypatch
):
    user = make_user("alice")
    fake = FakePuzzles(rating=1500)
    for idx in range(5):
        pid = f"due{idx}"
        _insert_puzzle(pid, rating=1500)
        with db_session() as conn:
            conn.execute(
                """
                INSERT INTO puzzle_srs
                    (user_id, puzzle_id, attempts, wins, baseline_ms, target_ms,
                     fast_threshold_ms, due_at)
                VALUES (%s, %s, 1, 1, 14000, 14000, 17500, now() - interval '1 hour')
                """,
                (user["id"], pid),
            )
    with db_session() as conn:
        for idx in range(3):
            conn.execute(
                """
                INSERT INTO puzzle_attempts
                    (user_id, puzzle_id, attempt_no, is_first_sight, solved,
                     elapsed_ms, user_plies, ms_per_ply, difficulty_bucket)
                VALUES (%s, %s, 2, FALSE, TRUE, 5000, 2, 2500.0, 'normal')
                """,
                (user["id"], f"due{idx}"),
            )

    async def rate_limited(*args, **kwargs):
        raise LichessRateLimitError(15)

    monkeypatch.setattr(fake, "fetch_puzzle_batch", rate_limited)
    started = await start_attempt(user["id"], fake, difficulty_bucket="mixed")
    assert started["puzzle_id"].startswith("due")
    assert started["first_sight"] is False


@pytest.mark.asyncio
async def test_alternate_checkmate_in_one_is_accepted(make_user):
    user = make_user("alice")
    fake = FakePuzzles()
    mate_fen = "6k1/5ppp/8/8/8/4Q3/R1B5/6K1 w - -"
    with db_session() as conn:
        conn.execute(
            """
            INSERT INTO puzzles
                (puzzle_id, pre_fen, trigger_uci, start_fen, user_color,
                 solution_json, rating, plays, themes_json, angle,
                 difficulty_bucket, game_id, game_url)
            VALUES ('mate1', %s, NULL, %s, 'white', %s, 1500, 100, %s, 'mix',
                    'normal', 'game1', 'https://lichess.org/game1')
            """,
            (
                mate_fen,
                mate_fen,
                __import__("json").dumps(["e3e8"]),
                __import__("json").dumps(["mateIn1"]),
            ),
        )
    started = await start_attempt(user["id"], fake, difficulty_bucket="normal")
    # Ra8# is not the official move (Qe8#), yet it delivers checkmate in one.
    result = await submit_attempt_move(
        user["id"], fake, "mate1", started["attempt_token"], "a2a8"
    )
    assert result["solved"] is True
    assert result["alternate_mate"] is True
    assert result["played_uci"] == "a2a8"
    assert result["expected_uci"] == "e3e8"
    assert result["solution_uci"] == ["e3e8"]
    assert fake.reported[-1]["results"][0] == {
        "id": "mate1",
        "win": True,
        "rated": True,
    }


@pytest.mark.asyncio
async def test_alternate_checkmate_accepted_on_final_move_of_multimove_puzzle(make_user):
    user = make_user("alice")
    fake = FakePuzzles()
    start_fen = "6k1/p4ppp/8/8/8/4Q3/1R6/5rK1 w - -"
    with db_session() as conn:
        conn.execute(
            """
            INSERT INTO puzzles
                (puzzle_id, pre_fen, trigger_uci, start_fen, user_color,
                 solution_json, rating, plays, themes_json, angle,
                 difficulty_bucket, game_id, game_url)
            VALUES ('mate2', %s, NULL, %s, 'white', %s, 1500, 100, %s, 'mix',
                    'normal', 'game1', 'https://lichess.org/game1')
            """,
            (
                start_fen,
                start_fen,
                __import__("json").dumps(["g1f1", "a7a6", "e3e8"]),
                __import__("json").dumps(["mateIn2"]),
            ),
        )
    started = await start_attempt(user["id"], fake, difficulty_bucket="normal")
    first_leg = await submit_attempt_move(
        user["id"], fake, "mate2", started["attempt_token"], "g1f1"
    )
    assert first_leg["solved"] is None
    result = await submit_attempt_move(
        user["id"], fake, "mate2", started["attempt_token"], "b2b8"
    )
    assert result["solved"] is True
    assert result["alternate_mate"] is True
    assert result["played_uci"] == "b2b8"
    assert result["expected_uci"] == "e3e8"
    assert fake.reported[-1]["results"][0]["win"] is True


@pytest.mark.asyncio
async def test_non_checkmate_check_is_still_rejected_in_mate_in_one(make_user):
    user = make_user("alice")
    fake = FakePuzzles()
    mate_fen = "6k1/5ppp/8/8/8/4Q3/R1B5/6K1 w - -"
    with db_session() as conn:
        conn.execute(
            """
            INSERT INTO puzzles
                (puzzle_id, pre_fen, trigger_uci, start_fen, user_color,
                 solution_json, rating, plays, themes_json, angle,
                 difficulty_bucket, game_id, game_url)
            VALUES ('matecheck', %s, NULL, %s, 'white', %s, 1500, 100, %s, 'mix',
                    'normal', 'game1', 'https://lichess.org/game1')
            """,
            (
                mate_fen,
                mate_fen,
                __import__("json").dumps(["e3e8"]),
                __import__("json").dumps(["mateIn1"]),
            ),
        )
    started = await start_attempt(user["id"], fake, difficulty_bucket="normal")
    # Bxh7+ gives check, not checkmate, so it must remain wrong.
    result = await submit_attempt_move(
        user["id"], fake, "matecheck", started["attempt_token"], "c2h7"
    )
    assert result["solved"] is False
    assert "alternate_mate" not in result
    assert result["expected_uci"] == "e3e8"


@pytest.mark.asyncio
async def test_speed_stats_includes_recent_attempts_isolated_per_user(make_user):
    alice = make_user("alice")
    bob = make_user("bob")
    fake = FakePuzzles()
    _insert_puzzle("r1", rating=1600)
    _insert_puzzle("r2", rating=1900)

    s1 = await start_attempt(alice["id"], fake, difficulty_bucket="normal")
    p1 = s1["puzzle_id"]
    await submit_attempt_move(alice["id"], fake, p1, s1["attempt_token"], "e2e4")
    await submit_attempt_move(alice["id"], fake, p1, s1["attempt_token"], "g1f3")

    _set_due(alice["id"], p1, -1)
    s2 = await start_attempt(alice["id"], fake, difficulty_bucket="normal")
    assert s2["puzzle_id"] == p1
    await submit_attempt_move(alice["id"], fake, p1, s2["attempt_token"], "e2e3")

    alice_recent = speed_stats(alice["id"])["recent_attempts"]
    assert len(alice_recent) == 2
    # Most recent attempt comes first and reflects current SRS status.
    assert alice_recent[0]["puzzle_id"] == p1
    assert alice_recent[0]["attempt_no"] == 2
    assert alice_recent[0]["solved"] is False
    assert alice_recent[0]["is_latest_for_puzzle"] is True
    assert alice_recent[0]["status"] == "learning"
    assert alice_recent[0]["interval_days"] == 2
    assert alice_recent[0]["game_url"] == "https://lichess.org/game1"
    # Earlier attempt on the same puzzle is marked non-latest.
    assert alice_recent[1]["attempt_no"] == 1
    assert alice_recent[1]["solved"] is True
    assert alice_recent[1]["is_latest_for_puzzle"] is False

    # Other users must never see Alice's attempts.
    assert speed_stats(bob["id"])["recent_attempts"] == []


@pytest.mark.asyncio
async def test_speed_stats_repeat_curve_solved_only_and_attempt_counts(make_user):
    alice = make_user("alice")
    bob = make_user("bob")
    _insert_puzzle("c1", rating=1700)
    now = datetime.now(timezone.utc)
    old = now - timedelta(days=90)
    with db_session() as conn:
        conn.execute(
            """
            INSERT INTO puzzle_attempts
                (user_id, puzzle_id, attempt_no, is_first_sight, solved,
                 elapsed_ms, user_plies, ms_per_ply, puzzle_rating,
                 difficulty_bucket, created_at)
            VALUES
                -- First sight: 2s miss must not affect solved median (12s, 20s -> 16s).
                (%s, 'c1', 1, TRUE, FALSE, 2000, 2, 1000.0, 1700, 'normal', %s),
                (%s, 'c1', 1, TRUE, TRUE, 12000, 2, 6000.0, 1700, 'normal', %s),
                (%s, 'c1', 1, TRUE, TRUE, 20000, 2, 10000.0, 1700, 'normal', %s),
                -- Repeat buckets: #2, #3, #4 and #6 (both in 4+).
                (%s, 'c1', 2, FALSE, TRUE, 10000, 2, 5000.0, 1700, 'normal', %s),
                (%s, 'c1', 3, FALSE, FALSE, 3000, 2, 1500.0, 1700, 'normal', %s),
                (%s, 'c1', 4, FALSE, TRUE, 8000, 2, 4000.0, 1700, 'normal', %s),
                (%s, 'c1', 6, FALSE, TRUE, 4000, 2, 2000.0, 1700, 'normal', %s),
                -- Older than 12 weeks: excluded from repeat_curve and weekly_trend.
                (%s, 'c1', 1, TRUE, TRUE, 99000, 2, 49500.0, 1700, 'normal', %s)
            """,
            (
                alice["id"], now,
                alice["id"], now,
                alice["id"], now,
                alice["id"], now,
                alice["id"], now,
                alice["id"], now,
                alice["id"], now,
                alice["id"], old,
            ),
        )

    stats = speed_stats(alice["id"])
    assert len(stats["weekly_trend"]) == 1
    week = stats["weekly_trend"][0]
    assert week["attempt_counts"] == {"1": 3, "2": 1, "3": 1, "4+": 2}
    assert week["band_counts"] == {"1600-1999": 7}
    band_slice = week["by_band"]["1600-1999"]
    assert band_slice["first_attempts"] == 3
    assert band_slice["first_solved_count"] == 2
    assert band_slice["first_solved_median_ms"] == 16000.0
    assert band_slice["first_solved_q1_ms"] == 14000.0
    assert band_slice["first_solved_q3_ms"] == 18000.0

    assert stats["totals"]["first_solved_median_ms_last_14"] == 16000.0
    # user_plies=2 -> baseline fast threshold 17.5s; 1 of 3 first sights solved & fast.
    assert stats["totals"]["first_fast_rate_last_14"] == 33.3
    # 4 of 7 total solved & fast (12s, 10s, 8s, 4s).
    assert stats["totals"]["fast_rate_last_14"] == 57.1

    assert len(stats["repeat_curve"]) == 1
    curve = stats["repeat_curve"][0]
    assert curve["bucket"] == "1600-1999"
    assert curve["points"]["1"]["attempts"] == 3
    assert curve["points"]["1"]["solved_count"] == 2
    assert curve["points"]["1"]["accuracy"] == 66.7
    assert curve["points"]["1"]["solved_median_ms"] == 16000.0
    assert curve["points"]["2"]["solved_median_ms"] == 10000.0
    assert curve["points"]["3"]["attempts"] == 1
    assert curve["points"]["3"]["solved_count"] == 0
    assert curve["points"]["3"]["solved_median_ms"] is None
    assert curve["points"]["3"]["accuracy"] == 0.0
    assert curve["points"]["4+"]["attempts"] == 2
    assert curve["points"]["4+"]["solved_count"] == 2
    assert curve["points"]["4+"]["solved_median_ms"] == 6000.0

    assert speed_stats(bob["id"])["repeat_curve"] == []





