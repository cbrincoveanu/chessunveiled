from __future__ import annotations

from typing import Any

import chess
import pytest
from fastapi.testclient import TestClient

from app.chess_utils import ensure_full_fen, normalize_fen
from app.db import db_session
from app.eval_cache import contribute_evals
from app.game_check import check_game_pgn, check_multi_game_pgn
from app.main import app
from app.repertoire import add_study, rebuild_repertoire_graph
from app.stats import get_training_dashboard
from app.training import TrainingManager, record_training_outcome

PGN = """
[Event "French"]
[StudyName "French"]
[ChapterName "Advance"]
[ChapterURL "https://lichess.org/study/TEST1234/chap0001"]
[Orientation "black"]

1. e4 e6 2. d4 d5 3. e5 Bd7 { Flexible plan } 4. Nf3 a6 *
"""

WHITE_PGN = """
[Event "White"]
[StudyName "White"]
[ChapterName "King Pawn"]
[ChapterURL "https://lichess.org/study/WHITE123/chap0001"]
[Orientation "white"]

1. e4 *
"""


class FakeLichess:
    def __init__(self, explorer: dict[str, dict[str, Any]] | None = None):
        self.explorer = explorer or {}
        self.reported: list[dict[str, Any]] = []

    def get_cached_explorer(self, norm_fen: str, speeds, ratings):
        return self.explorer.get(normalize_fen(norm_fen))

    async def get_explorer(self, norm_fen: str, speeds, ratings, allow_network=True):
        return self.explorer.get(normalize_fen(norm_fen)), True

    async def get_cloud_eval(self, norm_fen: str):
        return None

    async def report_puzzle_results(self, angle, results):
        self.reported.append({"angle": angle, "results": results})
        return [
            {"id": result["id"], "win": result["win"], "ratingDiff": 7}
            for result in results
        ]


def _fen_after(moves_san: list[str]) -> str:
    board = chess.Board()
    for san in moves_san:
        board.push_san(san)
    return normalize_fen(board)


def _seed(user_id: str, study_id: str, pgn: str) -> None:
    add_study(user_id, study_id)
    with db_session() as conn:
        conn.execute(
            "UPDATE studies SET raw_pgn = %s WHERE user_id = %s AND study_id = %s",
            (pgn, user_id, study_id),
        )
    rebuild_repertoire_graph(user_id)


def _seed_evals(fens: list[str]) -> None:
    positions = []
    for fen in dict.fromkeys(fens):
        board = chess.Board(ensure_full_fen(fen))
        if board.is_game_over():
            positions.append(
                {
                    "norm_fen": fen,
                    "cp": 0,
                    "mate": None,
                    "best_move_uci": None,
                    "pv_san": "",
                    "depth": 18,
                }
            )
        else:
            move = next(iter(board.legal_moves))
            positions.append(
                {
                    "norm_fen": fen,
                    "cp": 0,
                    "mate": None,
                    "best_move_uci": move.uci(),
                    "best_move_san": board.san(move),
                    "pv_san": board.san(move),
                    "depth": 18,
                }
            )
    result = contribute_evals(positions)
    assert result["rejected"] == 0


@pytest.mark.asyncio
async def test_sparring_review_and_game_check(make_user):
    user = make_user("alice")
    _seed(user["id"], "TEST1234", PGN)
    fake = FakeLichess()
    manager = TrainingManager()
    start_fen = _fen_after(["e4", "e6", "d4", "d5", "e5"])
    state = await manager.start_session(
        user["id"], fake, color="black", start_fen=start_fen, out_of_book_moves=0
    )
    session_id = state["session_id"]
    wrong = await manager.submit_move(
        session_id, user["id"], "c7c5", fake
    )
    assert wrong["last_feedback"]["kind"] == "wrong"
    assert wrong["book_missed"] == 1
    assert wrong["current_fen"] == start_fen

    correct = await manager.submit_move(
        session_id, user["id"], "c8d7", fake
    )
    assert correct["last_feedback"]["comments"] == ["Flexible plan"]
    sess = manager.get_session(session_id, user["id"])
    fens = [sess["start_fen"]] + [move["to_fen"] for move in sess["history"]]
    _seed_evals(fens)
    review = await manager.finish_and_review(session_id, user["id"])
    assert review["review"] is not None
    assert review["review"]["moves"]
    assert review["phase"] == "finished"


@pytest.mark.asyncio
async def test_finish_and_review_accepts_shallow_fallback_without_caching(make_user):
    from app.eval_cache import get_cached_eval

    user = make_user("alice")
    _seed(user["id"], "TEST1234", PGN)
    fake = FakeLichess()
    manager = TrainingManager()
    start_fen = _fen_after(["e4", "e6", "d4", "d5", "e5"])
    state = await manager.start_session(
        user["id"], fake, color="black", start_fen=start_fen, out_of_book_moves=0
    )
    session_id = state["session_id"]
    await manager.submit_move(session_id, user["id"], "c8d7", fake)
    sess = manager.get_session(session_id, user["id"])
    fens = [sess["start_fen"]] + [move["to_fen"] for move in sess["history"]]
    fallback = []
    for fen in dict.fromkeys(fens):
        board = chess.Board(ensure_full_fen(fen))
        move = next(iter(board.legal_moves))
        fallback.append(
            {
                "norm_fen": fen,
                "cp": 0,
                "mate": None,
                "best_move_uci": move.uci(),
                "best_move_san": board.san(move),
                "pv_san": board.san(move),
                "depth": 15,
            }
        )
    review = await manager.finish_and_review(
        session_id, user["id"], fallback_evals=fallback
    )
    assert review["review"] is not None
    assert review["phase"] == "finished"
    for fen in dict.fromkeys(fens):
        assert get_cached_eval(fen) is None

    dashboard = get_training_dashboard(user["id"], "black")
    assert dashboard["overview"]["rounds_played"] == 1
    assert dashboard["overview"]["total_positions"] > 0
    assert dashboard["overview"]["daily_streak"] >= 1

    # Another tenant cannot read or mutate the completed session.
    other = make_user("bob")
    with pytest.raises(KeyError):
        manager.get_session(session_id, other["id"])


@pytest.mark.asyncio
async def test_client_opponent_move_flow(make_user):
    user = make_user("alice")
    _seed(user["id"], "WHITE123", WHITE_PGN)
    fake = FakeLichess()
    manager = TrainingManager()
    state = await manager.start_session(
        user["id"],
        fake,
        color="white",
        start_fen="rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -",
        out_of_book_moves=1,
    )
    after_e4 = await manager.submit_move(
        state["session_id"], user["id"], "e2e4", fake
    )
    assert after_e4["phase"] == "out_of_book"
    assert after_e4["awaiting_client_opponent_move"] is True
    assert after_e4["current_fen"] == _fen_after(["e4"])

    # Illegal browser-engine move is rejected.
    with pytest.raises(ValueError):
        await manager.submit_opponent_move(state["session_id"], user["id"], "e7e4")
    after_reply = await manager.submit_opponent_move(
        state["session_id"], user["id"], "e7e5"
    )
    assert after_reply["awaiting_client_opponent_move"] is False
    assert after_reply["current_fen"] == _fen_after(["e4", "e5"])
    assert after_reply["history"][-1]["source"] == "client_wasm"


@pytest.mark.asyncio
async def test_game_check_and_multi_game(make_user):
    user = make_user("Alice")
    _seed(user["id"], "TEST1234", PGN)
    pgn = """
[White "Opponent"]
[Black "Alice"]
1. e4 e6 2. d4 d5 3. exd5 exd5 *
"""
    result = await check_game_pgn(user["id"], pgn)
    assert result["color"] == "black"
    assert result["deviation"] is not None
    assert result["deviation"]["deviated_by"] == "opponent"
    assert result["deviation"]["played_san"] == "exd5"
    assert result["deviation"]["expected_moves"][0]["move_san"] == "e5"

    user_deviation = """
[White "Opponent"]
[Black "Alice"]
1. e4 e6 2. d4 d5 3. e5 c5 *
"""
    result2 = await check_game_pgn(user["id"], user_deviation, color="black")
    assert result2["deviation"]["deviated_by"] == "user"
    assert result2["deviation"]["expected_moves"][0]["move_san"] == "Bd7"

    batch = check_multi_game_pgn(
        user["id"], pgn + "\n\n" + user_deviation, source_label="Test"
    )
    assert batch["total_games"] == 2
    assert batch["opponent_deviations"] == 1
    assert batch["user_deviations"] == 1
    assert batch["top_opponent_deviations"][0]["played_san"] == "exd5"


def test_training_dashboard_tiers_and_trouble_spots(make_user):
    user = make_user("alice")
    _seed(user["id"], "TEST1234", PGN)
    fen_1e4 = _fen_after(["e4"])
    fen_2d4 = _fen_after(["e4", "e6", "d4"])
    fen_3e5 = _fen_after(["e4", "e6", "d4", "d5", "e5"])
    for _ in range(3):
        record_training_outcome(user["id"], "black", fen_1e4, is_correct=True)
        record_training_outcome(user["id"], "black", fen_2d4, is_correct=True)
    record_training_outcome(user["id"], "black", fen_3e5, is_correct=False)
    record_training_outcome(user["id"], "black", fen_3e5, is_correct=False)

    dashboard = get_training_dashboard(user["id"], "black")
    assert dashboard["overview"]["mastered"] >= 2
    assert dashboard["overview"]["problematic"] >= 1
    assert fen_3e5 in {spot["norm_fen"] for spot in dashboard["trouble_spots"]}
    assert dashboard["overview"]["unreachable_positions"] == 0
    assert dashboard["overview"]["next_unseen"] is not None
    assert len(dashboard["overview"]["activity_14d"]) == 14


def test_rustiness_weight_is_capped_and_hint_lists_all_moves(make_user):
    from app.training import _rustiness_weight

    heavy_miss = {
        "attempts": 5,
        "missed": 5,
        "streak": 0,
        "last_seen_at": "2020-01-01T00:00:00+00:00",
    }
    assert _rustiness_weight(heavy_miss) <= 5.5
    assert _rustiness_weight(None) == 2.6

    user = make_user("alice")
    multi_pgn = """
[Event "Multi"]
[StudyName "Multi"]
[ChapterName "A"]
[ChapterURL "https://lichess.org/study/MULT1234/chapA"]
[Orientation "black"]

1. e4 e6 2. d4 d5 3. e5 Bd7 *

[Event "Multi"]
[StudyName "Multi"]
[ChapterName "B"]
[ChapterURL "https://lichess.org/study/MULT1234/chapB"]
[Orientation "black"]

1. e4 e6 2. d4 d5 3. e5 c5 *
"""
    _seed(user["id"], "MULT1234", multi_pgn)
    fen = _fen_after(["e4", "e6", "d4", "d5", "e5"])
    manager = TrainingManager()
    import asyncio

    state = asyncio.run(
        manager.start_session(
            user["id"], FakeLichess(), color="black", start_fen=fen, out_of_book_moves=0
        )
    )
    hint = manager.get_hint(state["session_id"], user["id"])
    assert set(hint["expected_sans"]) == {"Bd7", "c5"}


def test_spar_from_chapter_starts_session(
    make_user, session_cookie, csrf, monkeypatch
):
    import app.main as main_module

    user = make_user("alice")
    _seed(user["id"], "TEST1234", PGN)
    fake = FakeLichess()
    monkeypatch.setattr(main_module, "_client", lambda _user: fake)
    name, token = session_cookie(user["id"])
    with TestClient(app) as client:
        client.cookies.set(name, token)
        response = client.post(
            "/api/training/start",
            headers=csrf,
            json={
                "color": "black",
                "study_id": "TEST1234",
                "chapter_id": "TEST1234:chap0001",
                "opponent_mode": "rusty",
            },
        )
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["study_id"] == "TEST1234"
    assert payload["chapter_id"] == "TEST1234:chap0001"
    assert payload["history"]
    assert payload["history"][0]["actor"] == "opponent"
    assert payload["history"][0]["in_book"] is True


def test_training_session_api_is_user_isolated(
    make_user, session_cookie, csrf
):
    alice = make_user("alice")
    bob = make_user("bob")
    _seed(alice["id"], "TEST1234", PGN)
    alice_name, alice_token = session_cookie(alice["id"])
    bob_name, bob_token = session_cookie(bob["id"])
    with TestClient(app) as client:
        client.cookies.set(alice_name, alice_token)
        started = client.post(
            "/api/training/start",
            headers=csrf,
            json={
                "color": "black",
                "start_fen": _fen_after(["e4", "e6", "d4", "d5", "e5"]),
                "out_of_book_moves": 0,
            },
        )
        assert started.status_code == 200, started.text
        session_id = started.json()["session_id"]
        client.cookies.set(bob_name, bob_token)
        assert client.get(f"/api/training/{session_id}").status_code == 404
        assert (
            client.post(
                f"/api/training/{session_id}/move",
                headers=csrf,
                json={"move_uci": "c8d7"},
            ).status_code
            == 404
        )


def test_public_site_stats_are_anonymous(make_user):
    alice = make_user("alice")
    bob = make_user("bob")
    with db_session() as conn:
        conn.execute(
            """
            INSERT INTO training_sessions (session_id, user_id, color)
            VALUES ('s1', %s, 'white')
            """,
            (alice["id"],),
        )
    with TestClient(app) as client:
        response = client.get("/api/stats/public")
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["total_users"] == 2
    assert payload["active_users_24h"] == 1
    assert payload["active_users_7d"] == 1
    assert payload["sparring_rounds_24h"] == 1
    assert payload["puzzles_24h"] == 0
    assert payload["puzzles_total"] == 0
    serialized = str(payload).lower()
    assert "alice" not in serialized
    assert "bob" not in serialized
    assert alice["id"] not in serialized
    assert bob["id"] not in serialized
