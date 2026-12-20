from __future__ import annotations

from typing import Any

import chess
import pytest

from app.analysis import load_analysis_snapshot, run_gap_finder
from app.chess_utils import START_NORM_FEN, normalize_fen
from app.db import db_session
from app.repertoire import (
    add_study,
    detect_conflicts,
    get_position_detail,
    get_repertoire_summary,
    load_graph_adjacency,
    rebuild_repertoire_graph,
    update_study,
)

SAMPLE_PGN = """
[Event "Test Study: French Advance"]
[StudyName "Test Study"]
[ChapterName "Advance Main"]
[ChapterURL "https://lichess.org/study/TEST1234/chap0001"]
[Orientation "black"]

1. e4 e6 2. d4 d5 3. e5 Bd7 { [%cal Gd7b5] Flexible move preparing Bb5! } 4. Nf3 (4. c3 c5) 4... a6 *

[Event "Test Study: Transposition From d4"]
[StudyName "Test Study"]
[ChapterName "From 1. d4"]
[ChapterURL "https://lichess.org/study/TEST1234/chap0002"]
[Orientation "black"]

1. d4 e6 2. e4 d5 3. e5 Bd7 4. Nf3 a6 5. Be2 Bb5 *
"""

CONFLICT_PGN = """
[Event "Conflict Study: Line A"]
[StudyName "Conflict Study"]
[ChapterName "Line A"]
[ChapterURL "https://lichess.org/study/CONF1234/chapA"]
[Orientation "black"]

1. e4 e6 2. d4 d5 3. e5 Bd7 *

[Event "Conflict Study: Line B"]
[StudyName "Conflict Study"]
[ChapterName "Line B"]
[ChapterURL "https://lichess.org/study/CONF1234/chapB"]
[Orientation "black"]

1. e4 e6 2. d4 d5 3. e5 c5 *
"""


class FakeLichess:
    def __init__(self, explorer_map: dict[str, dict[str, Any]]) -> None:
        self.map = explorer_map

    def get_cached_explorer(self, norm_fen: str, speeds, ratings):
        return self.map.get(normalize_fen(norm_fen))

    async def get_explorer(self, norm_fen: str, speeds, ratings, allow_network=True):
        return self.map.get(normalize_fen(norm_fen)), True


def _fen_after(moves_san: list[str]) -> str:
    board = chess.Board()
    for san in moves_san:
        board.push_san(san)
    return normalize_fen(board)


def _seed(user_id: str, study_id: str, pgn: str) -> None:
    add_study(user_id, study_id)
    with db_session() as conn:
        conn.execute(
            """
            UPDATE studies SET raw_pgn = %s
            WHERE user_id = %s AND study_id = %s
            """,
            (pgn, user_id, study_id),
        )
    rebuild_repertoire_graph(user_id)


def test_transposition_merging_arrows_and_comments(make_user):
    user = make_user("alice")
    _seed(user["id"], "TEST1234", SAMPLE_PGN)
    fen_after_d4_d5 = _fen_after(["e4", "e6", "d4", "d5"])
    detail = get_position_detail(user["id"], "black", fen_after_d4_d5)
    assert detail["in_repertoire"] is True
    assert len(detail["moves"]) == 1
    assert detail["moves"][0]["move_san"] == "e5"
    assert len(detail["moves"][0]["sources"]) == 2

    fen_after_e5 = _fen_after(["e4", "e6", "d4", "d5", "e5"])
    detail_e5 = get_position_detail(user["id"], "black", fen_after_e5)
    assert detail_e5["moves"][0]["move_san"] == "Bd7"
    assert detail_e5["moves"][0]["comments"] == [
        "Flexible move preparing Bb5!"
    ]
    assert detail_e5["moves"][0]["arrows"] == [
        {"orig": "d7", "dest": "b5", "brush": "green"}
    ]

    fen_after_bd7 = _fen_after(["e4", "e6", "d4", "d5", "e5", "Bd7"])
    adjacency = load_graph_adjacency(user["id"], "black")
    assert {edge["move_san"] for edge in adjacency[fen_after_bd7]} == {"Nf3", "c3"}
    assert detect_conflicts(user["id"], "black") == []
    summary = get_repertoire_summary(user["id"])
    assert summary["black"]["chapters"] == 2
    assert summary["black"]["transpositions"] >= 1


def test_conflict_detection(make_user):
    user = make_user("alice")
    bob = make_user("bob")
    _seed(user["id"], "CONF1234", CONFLICT_PGN)
    _seed(bob["id"], "CONF1234", CONFLICT_PGN)
    conflicts = detect_conflicts(user["id"], "black")
    assert len(conflicts) == 1
    assert conflicts[0]["dismissed"] is False
    assert {move["move_san"] for move in conflicts[0]["moves"]} == {"Bd7", "c5"}

    from app.repertoire import dismiss_conflict, restore_conflict

    dismiss_conflict(user["id"], "black", conflicts[0]["norm_fen"])
    assert get_repertoire_summary(user["id"])["black"]["conflicts"] == 0
    assert get_repertoire_summary(user["id"])["black"]["dismissed_conflicts"] == 1
    # Dismissing is per-user: bob still sees the active conflict.
    assert get_repertoire_summary(bob["id"])["black"]["conflicts"] == 1
    assert detect_conflicts(user["id"], "black")[0]["dismissed"] is True

    restore_conflict(user["id"], "black", conflicts[0]["norm_fen"])
    assert get_repertoire_summary(user["id"])["black"]["conflicts"] == 1
    assert get_repertoire_summary(user["id"])["black"]["dismissed_conflicts"] == 0


def test_load_graph_adjacency_filters_by_study_and_chapter(make_user):
    user = make_user("alice")
    _seed(user["id"], "TEST1234", SAMPLE_PGN)
    full = load_graph_adjacency(user["id"], "black")
    study = load_graph_adjacency(user["id"], "black", study_id="TEST1234")
    chapter = load_graph_adjacency(
        user["id"], "black", study_id="TEST1234", chapter_id="TEST1234:chap0001"
    )
    assert study
    assert set(study) == set(full)
    assert chapter
    assert {edge["move_san"] for edge in full[_fen_after([])]} == {"e4", "d4"}
    assert {edge["move_san"] for edge in chapter[_fen_after([])]} == {"e4"}
    chapter_edges = chapter[_fen_after(["e4", "e6", "d4", "d5", "e5"])]
    assert {edge["move_san"] for edge in chapter_edges} == {"Bd7"}


def test_two_users_import_same_public_study_independently(make_user):
    alice = make_user("alice")
    bob = make_user("bob")
    _seed(alice["id"], "TEST1234", SAMPLE_PGN)
    _seed(bob["id"], "TEST1234", SAMPLE_PGN)

    update_study(alice["id"], "TEST1234", enabled=False)
    # Study ownership is explicit even though the public Lichess ID is shared.
    assert get_repertoire_summary(alice["id"])["black"]["chapters"] == 0
    assert get_repertoire_summary(bob["id"])["black"]["chapters"] == 2

    adjacency = load_graph_adjacency(bob["id"], "black")
    assert adjacency
    assert not load_graph_adjacency(alice["id"], "black")
    with db_session() as conn:
        rows = conn.execute(
            "SELECT user_id, study_id FROM studies ORDER BY user_id"
        ).fetchall()
    assert len(rows) == 2
    assert {str(row["user_id"]) for row in rows} == {alice["id"], bob["id"]}


def test_analysis_jobs_are_user_scoped(make_user, session_cookie):
    from fastapi.testclient import TestClient

    from app.main import analysis_jobs, app

    alice = make_user("alice")
    bob = make_user("bob")
    alice_name, alice_token = session_cookie(alice["id"])
    bob_name, bob_token = session_cookie(bob["id"])
    analysis_jobs["job-alice"] = {
        "job_id": "job-alice",
        "user_id": alice["id"],
        "kind": "gaps",
        "status": "running",
        "done": 1,
        "total": 2,
        "message": "Scanning",
        "meta": {},
        "result": None,
        "error": None,
    }
    with TestClient(app) as client:
        client.cookies.set(alice_name, alice_token)
        assert client.get("/api/analysis/jobs/job-alice").status_code == 200
        client.cookies.set(bob_name, bob_token)
        assert client.get("/api/analysis/jobs/job-alice").status_code == 404


@pytest.mark.asyncio
async def test_gap_finder_uses_cumulative_reach_and_scopes_snapshot(make_user):
    user = make_user("alice")
    _seed(user["id"], "TEST1234", SAMPLE_PGN)
    explorer_map = {
        START_NORM_FEN: {
            "total": 10000,
            "moves": [
                {"uci": "e2e4", "san": "e4", "total": 6000, "freq": 0.60},
                {"uci": "d2d4", "san": "d4", "total": 3000, "freq": 0.30},
                {"uci": "c2c4", "san": "c4", "total": 1000, "freq": 0.10},
            ],
        },
        _fen_after(["e4"]): {
            "total": 6000,
            "moves": [{"uci": "e7e6", "san": "e6", "total": 600, "freq": 0.10}],
        },
        _fen_after(["e4", "e6"]): {
            "total": 1000,
            "moves": [
                {"uci": "d2d4", "san": "d4", "total": 800, "freq": 0.80},
                {"uci": "g1f3", "san": "Nf3", "total": 200, "freq": 0.20},
            ],
        },
        _fen_after(["e4", "e6", "d4"]): {
            "total": 800,
            "moves": [{"uci": "d7d5", "san": "d5", "total": 720, "freq": 0.90}],
        },
        _fen_after(["e4", "e6", "d4", "d5"]): {
            "total": 720,
            "moves": [
                {"uci": "e4e5", "san": "e5", "total": 360, "freq": 0.50},
                {"uci": "e4d5", "san": "exd5", "total": 360, "freq": 0.50},
            ],
        },
    }
    result = await run_gap_finder(
        user["id"],
        "black",
        FakeLichess(explorer_map),
        min_reach_prob=0.01,
        max_ply=12,
    )
    top = result["gaps"][0]
    assert top["trigger_move_san"] == "exd5"
    assert abs(top["reach_prob"] - 0.24) < 0.01
    assert "Nf3" in {gap["trigger_move_san"] for gap in result["gaps"]}
    assert "c4" in {gap["trigger_move_san"] for gap in result["gaps"]}

    snapshot = load_analysis_snapshot(
        user["id"], "gaps", "black", f"all:{START_NORM_FEN}"
    )
    assert snapshot is not None
    assert snapshot["total_gaps"] == result["total_gaps"]


def test_example_studies_are_imported_once_as_normal_user_studies(
    make_user, session_cookie, csrf, monkeypatch
):
    from fastapi.testclient import TestClient

    import app.main as main_module
    from app.main import app

    pgns = {
        "auHwafgy": """
[Event "White starter"]
[StudyName "[Starter] White 1. e4 repertoire"]
[ChapterName "Italian"]
[ChapterURL "https://lichess.org/study/auHwafgy/chap1"]
[Orientation "white"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 *
""",
        "nqrH65Wl": """
[Event "Black e4 starter"]
[StudyName "[Starter] Black vs 1. e4 repertoire"]
[ChapterName "Italian"]
[ChapterURL "https://lichess.org/study/nqrH65Wl/chap1"]
[Orientation "black"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 *
""",
        "pNeGlg5l": """
[Event "Black d4 starter"]
[StudyName "[Starter] Black vs 1. d4 repertoire"]
[ChapterName "QGD"]
[ChapterURL "https://lichess.org/study/pNeGlg5l/chap1"]
[Orientation "black"]

1. d4 d5 2. c4 e6 3. Nc3 Nf6 *
""",
    }

    class FakeStudyClient:
        async def fetch_study_pgn(self, study_id: str) -> str:
            return pgns[study_id]

    user = make_user("alice")
    name, token = session_cookie(user["id"])
    monkeypatch.setattr(main_module, "_client", lambda _user: FakeStudyClient())

    with TestClient(app) as client:
        client.cookies.set(name, token)
        listed = client.get("/api/studies/examples")
        assert listed.status_code == 200
        assert len(listed.json()["studies"]) == 3
        assert not any(
            example["already_imported"] for example in listed.json()["studies"]
        )

        imported = client.post("/api/studies/examples/import", headers=csrf)
        assert imported.status_code == 200, imported.text
        payload = imported.json()
        assert set(payload["imported"]) == set(pgns)
        assert payload["errors"] == []
        assert len(payload["studies"]) == 3
        assert payload["summary"]["white"]["chapters"] == 1
        assert payload["summary"]["black"]["chapters"] == 2

        again = client.post("/api/studies/examples/import", headers=csrf)
        assert again.status_code == 200
        assert again.json()["imported"] == []
        assert len(again.json()["studies"]) == 3

    with db_session() as conn:
        rows = conn.execute(
            "SELECT user_id, study_id FROM studies ORDER BY study_id"
        ).fetchall()
    assert len(rows) == 3
    assert {str(row["user_id"]) for row in rows} == {user["id"]}
