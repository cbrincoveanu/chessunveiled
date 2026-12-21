from __future__ import annotations

import asyncio
import logging
import mimetypes
import uuid
from contextlib import asynccontextmanager
from typing import Any, Literal

from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from app import auth
from app.analysis import load_analysis_snapshot, run_gap_finder
from app.auth import require_user, user_token
from app.chess_utils import START_NORM_FEN, extract_study_id, normalize_fen
from app.config import (
    COOKIE_SECURE,
    EXAMPLE_STUDIES,
    FRONTEND_DIST_DIR,
    GITHUB_REPOSITORY_URL,
    MAX_EVAL_CONTRIBUTIONS,
    MIN_CONTRIBUTE_EVAL_DEPTH,
    MIN_LOOKUP_EVAL_DEPTH,
    OPERATOR_ADDRESS,
    OPERATOR_CONTACT_EMAIL,
    OPERATOR_NAME,
    PUBLIC_BASE_URL,
    SECRET_KEY,
)
from app.db import (
    close_pool,
    database_healthy,
    get_cache_stats,
    get_public_site_stats,
    load_settings,
    save_settings,
    wait_for_db,
)
from app.eval_cache import contribute_evals, lookup_batch, lookup_eval
from app.game_check import check_game_pgn, check_multi_game_pgn
from app.lichess import LichessClient, LichessRateLimitError
from app.puzzles import (
    _purge_invalid_pool,
    mark_attempt_ready,
    reveal_attempt,
    speed_stats,
    start_attempt,
    submit_attempt_move,
)
from app.repertoire import (
    add_study,
    delete_study,
    detect_conflicts,
    detect_scope_entry,
    dismiss_conflict,
    get_position_detail,
    get_repertoire_summary,
    list_studies,
    restore_conflict,
    study_exists,
    sync_studies,
    update_study,
)
from app.stats import get_training_dashboard
from app.training import MissingEvalsError, TrainingManager

mimetypes.add_type("application/wasm", ".wasm")
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("application/manifest+json", ".webmanifest")

logger = logging.getLogger(__name__)
training_manager = TrainingManager()
analysis_jobs: dict[str, dict[str, Any]] = {}


@asynccontextmanager
async def lifespan(_app: FastAPI):
    if COOKIE_SECURE and SECRET_KEY == "dev-only-change-me-before-deploying":
        logger.warning(
            "SECRET_KEY is using the development default while COOKIE_SECURE is enabled."
        )
    try:
        wait_for_db(timeout_seconds=10.0)
        _purge_invalid_pool()
    except Exception:
        logger.warning("Startup DB readiness check or legacy puzzle cleanup failed.", exc_info=True)
    yield
    close_pool()


app = FastAPI(
    title="Chess Unveiled",
    version="1.2.0",
    lifespan=lifespan,
    docs_url="/api/docs",
    openapi_url="/api/openapi.json",
)


@app.middleware("http")
async def security_and_csrf(request: Request, call_next):
    if (
        request.method in {"POST", "PATCH", "PUT", "DELETE"}
        and request.url.path.startswith("/api/")
    ):
        requested_with = request.headers.get("x-requested-with")
        origin = request.headers.get("origin")
        if requested_with != "ChessUnveiled" and origin != PUBLIC_BASE_URL:
            return JSONResponse(
                {"detail": "CSRF check failed. Reload the application and retry."},
                status_code=403,
            )
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    response.headers.setdefault("Permissions-Policy", "geolocation=(), microphone=()")
    if request.url.path.startswith("/assets/") and response.status_code == 200:
        response.headers.setdefault(
            "Cache-Control", "public, max-age=31536000, immutable"
        )
    return response


app.include_router(auth.router)


class SettingsUpdate(BaseModel):
    explorer_speeds: list[str] | None = None
    explorer_ratings: list[int] | None = None
    browser_engine_seconds: float | None = Field(default=None, ge=0.5, le=10.0)
    sparring_elo: int | None = Field(default=None, ge=1320, le=3000)
    out_of_book_moves: int | None = Field(default=None, ge=0, le=15)
    gap_min_reach: float | None = Field(default=None, ge=0.0005, le=0.5)
    gap_max_ply: int | None = Field(default=None, ge=4, le=30)
    gap_max_api_calls: int | None = Field(default=None, ge=10, le=500)
    lichess_username: str | None = None
    otb_study_id: str | None = None
    puzzle_angle: str | None = Field(default=None, max_length=32)
    puzzle_rating: int | None = Field(default=None, ge=400, le=3500)


class StudyCreate(BaseModel):
    study_id_or_url: str
    color_override: Literal["white", "black"] | None = None
    sync_now: bool = True


class StudyPatch(BaseModel):
    enabled: bool | None = None
    color_override: Literal["white", "black"] | None = None


class SyncRequest(BaseModel):
    study_id: str | None = None


class GapScanRequest(BaseModel):
    color: Literal["white", "black"]
    study_id: str | None = None
    root_fen: str | None = None
    min_reach_prob: float | None = None
    max_ply: int | None = None
    max_api_calls: int | None = None


class TrainingStartRequest(BaseModel):
    color: Literal["white", "black"]
    study_id: str | None = None
    chapter_id: str | None = None
    start_fen: str | None = None
    opponent_mode: Literal["realistic", "rusty"] = "realistic"
    include_gaps: bool = False
    out_of_book_moves: int | None = Field(default=None, ge=0, le=15)
    sparring_elo: int | None = Field(default=None, ge=1320, le=3000)


class TrainingMoveRequest(BaseModel):
    move_uci: str
    force_out_of_book: bool = False


class OpponentMoveRequest(BaseModel):
    move_uci: str


class EvalBatchRequest(BaseModel):
    fens: list[str] = Field(min_length=1, max_length=120)
    depth: int | None = Field(default=None, ge=12, le=30)


class EvalContributionItem(BaseModel):
    norm_fen: str
    cp: int | None = None
    mate: int | None = None
    best_move_uci: str | None = None
    best_move_san: str | None = None
    pv_san: str | None = None
    depth: int = Field(ge=MIN_CONTRIBUTE_EVAL_DEPTH, le=30)


class ReviewFallbackEvalItem(BaseModel):
    norm_fen: str
    cp: int | None = None
    mate: int | None = None
    best_move_uci: str | None = None
    best_move_san: str | None = None
    pv_san: str | None = None
    depth: int = Field(ge=1, le=30)


class FinishTrainingRequest(BaseModel):
    evals: list[ReviewFallbackEvalItem] = Field(default_factory=list, max_length=120)


class EvalContributeRequest(BaseModel):
    positions: list[EvalContributionItem] = Field(
        min_length=1, max_length=MAX_EVAL_CONTRIBUTIONS
    )


class GameCheckRequest(BaseModel):
    pgn: str
    color: Literal["white", "black"] | None = None
    evaluate_deviation: bool = True


class LichessGamesCheckRequest(BaseModel):
    username: str | None = None
    max_games: int = Field(default=20, ge=1, le=50)
    perf_types: list[str] = Field(default_factory=lambda: ["rapid", "classical"])


class StudyGamesCheckRequest(BaseModel):
    study_id_or_url: str
    color_override: Literal["white", "black"] | None = None
    save_default: bool = True


class PuzzleStartRequest(BaseModel):
    angle: str | None = Field(default=None, max_length=32)
    difficulty: Literal[
        "mixed", "easiest", "easier", "normal", "harder", "hardest"
    ] = "mixed"


class PuzzleMoveRequest(BaseModel):
    attempt_token: str
    move_uci: str


class PuzzleReadyRequest(BaseModel):
    attempt_token: str


class PuzzleRevealRequest(BaseModel):
    attempt_token: str


def _client(user: dict[str, Any]) -> LichessClient:
    return LichessClient(user_token(user))


def _user_id(user: dict[str, Any]) -> str:
    return str(user["id"])


@app.get("/api/healthz")
def healthz():
    if database_healthy():
        return {"status": "ok", "db": "ok"}
    return JSONResponse({"status": "error", "db": "unavailable"}, status_code=503)


@app.get("/api/health")
def health(user: dict[str, Any] = Depends(require_user)) -> dict[str, Any]:
    return {
        "status": "ok",
        "database": "ok",
        "cache": get_cache_stats(_user_id(user)),
    }


@app.get("/api/meta")
def meta() -> dict[str, Any]:
    return {
        "name": "Chess Unveiled",
        "license": "GPL-3.0-or-later",
        "repository": GITHUB_REPOSITORY_URL,
        "operator": {
            "name": OPERATOR_NAME,
            "contact_email": OPERATOR_CONTACT_EMAIL,
            "address": OPERATOR_ADDRESS,
        },
        "hosting": "Hetzner (EU)",
        "trackers": False,
        "ads": False,
    }


@app.get("/api/settings")
def api_get_settings(user: dict[str, Any] = Depends(require_user)):
    uid = _user_id(user)
    return {
        "settings": load_settings(uid),
        "cache": get_cache_stats(uid),
        "user": {
            "id": uid,
            "lichess_id": user["lichess_id"],
            "lichess_username": user["lichess_username"],
        },
    }


@app.put("/api/settings")
def api_update_settings(
    payload: SettingsUpdate, user: dict[str, Any] = Depends(require_user)
):
    updates = {key: value for key, value in payload.model_dump().items() if value is not None}
    return {"settings": save_settings(_user_id(user), updates)}


@app.get("/api/studies")
def api_list_studies(user: dict[str, Any] = Depends(require_user)):
    uid = _user_id(user)
    return {"studies": list_studies(uid), "summary": get_repertoire_summary(uid)}


@app.get("/api/studies/importable")
async def api_importable_studies(user: dict[str, Any] = Depends(require_user)):
    uid = _user_id(user)
    try:
        studies = await _client(user).fetch_study_list(user["lichess_username"])
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    existing = {study["study_id"] for study in list_studies(uid)}
    for study in studies:
        study["already_imported"] = study["study_id"] in existing
    return {"studies": studies}


@app.get("/api/studies/examples")
def api_example_studies(user: dict[str, Any] = Depends(require_user)):
    uid = _user_id(user)
    return {
        "studies": [
            {
                **example,
                "url": f"https://lichess.org/study/{example['study_id']}",
                "already_imported": study_exists(uid, example["study_id"]),
            }
            for example in EXAMPLE_STUDIES
        ]
    }


@app.post("/api/studies/examples/import")
async def api_import_example_studies(user: dict[str, Any] = Depends(require_user)):
    uid = _user_id(user)
    imported: list[str] = []
    for example in EXAMPLE_STUDIES:
        if not study_exists(uid, example["study_id"]):
            add_study(uid, example["study_id"], example["color"])
            imported.append(example["study_id"])
    result = await sync_studies(
        uid,
        _client(user),
        study_ids=[example["study_id"] for example in EXAMPLE_STUDIES],
    )
    return {
        **result,
        "imported": imported,
        "examples": [
            {
                **example,
                "url": f"https://lichess.org/study/{example['study_id']}",
                "already_imported": True,
            }
            for example in EXAMPLE_STUDIES
        ],
        "studies": list_studies(uid),
    }


@app.post("/api/studies")
async def api_add_study(
    payload: StudyCreate, user: dict[str, Any] = Depends(require_user)
):
    uid = _user_id(user)
    try:
        created = add_study(uid, payload.study_id_or_url, payload.color_override)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    sync_result = None
    if payload.sync_now:
        sync_result = await sync_studies(uid, _client(user), study_id=created["study_id"])
    return {
        "study": created,
        "sync": sync_result,
        "studies": list_studies(uid),
        "summary": get_repertoire_summary(uid),
    }


@app.patch("/api/studies/{study_id}")
def api_patch_study(
    study_id: str, payload: StudyPatch, user: dict[str, Any] = Depends(require_user)
):
    uid = _user_id(user)
    updates = payload.model_dump(exclude_unset=True)
    update_study(
        uid,
        study_id,
        enabled=payload.enabled,
        color_override=updates.get("color_override", "__unchanged__"),
    )
    return {"studies": list_studies(uid), "summary": get_repertoire_summary(uid)}


@app.delete("/api/studies/{study_id}")
def api_delete_study(study_id: str, user: dict[str, Any] = Depends(require_user)):
    uid = _user_id(user)
    delete_study(uid, study_id)
    return {"studies": list_studies(uid), "summary": get_repertoire_summary(uid)}


@app.post("/api/studies/sync")
async def api_sync_studies(
    payload: SyncRequest | None = None, user: dict[str, Any] = Depends(require_user)
):
    uid = _user_id(user)
    result = await sync_studies(
        uid, _client(user), study_id=payload.study_id if payload else None
    )
    return {**result, "studies": list_studies(uid)}


@app.get("/api/repertoire/summary")
def api_repertoire_summary(user: dict[str, Any] = Depends(require_user)):
    uid = _user_id(user)
    return {"summary": get_repertoire_summary(uid), "studies": list_studies(uid)}


@app.get("/api/repertoire/position")
async def api_repertoire_position(
    color: Literal["white", "black"] = Query("black"),
    fen: str = Query(START_NORM_FEN),
    study_id: str | None = None,
    chapter_id: str | None = None,
    include_explorer: bool = True,
    include_eval: bool = False,
    user: dict[str, Any] = Depends(require_user),
):
    uid = _user_id(user)
    try:
        detail = get_position_detail(
            uid, color, fen, study_id=study_id, chapter_id=chapter_id
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    settings = load_settings(uid)
    client = _client(user)
    explorer_data = None
    if include_explorer:
        try:
            explorer_data, _ = await client.get_explorer(
                detail["norm_fen"],
                settings["explorer_speeds"],
                settings["explorer_ratings"],
            )
        except Exception:
            explorer_data = client.get_cached_explorer(
                detail["norm_fen"],
                settings["explorer_speeds"],
                settings["explorer_ratings"],
            )
    eval_data = None
    eval_missing = False
    if include_eval:
        try:
            eval_data = await lookup_eval(
                detail["norm_fen"],
                client,
                min_depth=MIN_LOOKUP_EVAL_DEPTH,
            )
            eval_missing = eval_data is None
        except Exception:
            eval_data = None
            eval_missing = True
    return {
        **detail,
        "explorer": explorer_data,
        "eval": eval_data,
        "eval_missing": eval_missing,
        "engine_depth": MIN_LOOKUP_EVAL_DEPTH,
    }


class ConflictDismissRequest(BaseModel):
    color: Literal["white", "black"]
    norm_fen: str


@app.get("/api/repertoire/conflicts")
def api_repertoire_conflicts(
    color: Literal["white", "black"] = Query("black"),
    study_id: str | None = None,
    user: dict[str, Any] = Depends(require_user),
):
    return {"conflicts": detect_conflicts(_user_id(user), color, study_id=study_id)}


@app.post("/api/repertoire/conflicts/dismiss")
def api_dismiss_conflict(
    payload: ConflictDismissRequest, user: dict[str, Any] = Depends(require_user)
):
    uid = _user_id(user)
    try:
        canonical = dismiss_conflict(uid, payload.color, payload.norm_fen)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"norm_fen": canonical, "dismissed": True, "summary": get_repertoire_summary(uid)}


@app.post("/api/repertoire/conflicts/restore")
def api_restore_conflict(
    payload: ConflictDismissRequest, user: dict[str, Any] = Depends(require_user)
):
    uid = _user_id(user)
    try:
        canonical = restore_conflict(uid, payload.color, payload.norm_fen)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"norm_fen": canonical, "dismissed": False, "summary": get_repertoire_summary(uid)}


@app.get("/api/repertoire/scope-entry")
def api_scope_entry(
    color: Literal["white", "black"] = Query("black"),
    study_id: str | None = None,
    chapter_id: str | None = None,
    user: dict[str, Any] = Depends(require_user),
):
    return detect_scope_entry(
        _user_id(user), color, study_id=study_id, chapter_id=chapter_id
    )


@app.get("/api/eval")
async def api_eval_position(
    fen: str = Query(...),
    depth: int | None = Query(default=None, ge=12, le=30),
    user: dict[str, Any] = Depends(require_user),
):
    target_depth = depth or MIN_LOOKUP_EVAL_DEPTH
    ev = await lookup_eval(fen, _client(user), min_depth=target_depth)
    return {
        "eval": ev,
        "missing": ev is None,
        "depth": target_depth,
    }


@app.post("/api/eval/cache-batch")
async def api_eval_cache_batch(
    payload: EvalBatchRequest, user: dict[str, Any] = Depends(require_user)
):
    depth = payload.depth or MIN_LOOKUP_EVAL_DEPTH
    result = await lookup_batch(payload.fens, _client(user), min_depth=depth)
    result["depth"] = depth
    return result


@app.post("/api/eval/contribute")
def api_eval_contribute(
    payload: EvalContributeRequest, user: dict[str, Any] = Depends(require_user)
):
    return contribute_evals([item.model_dump() for item in payload.positions])


@app.get("/api/explorer")
async def api_explorer_position(
    fen: str = Query(...), user: dict[str, Any] = Depends(require_user)
):
    uid = _user_id(user)
    settings = load_settings(uid)
    try:
        data, from_cache = await _client(user).get_explorer(
            fen, settings["explorer_speeds"], settings["explorer_ratings"]
        )
        return {"explorer": data, "from_cache": from_cache}
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


def _create_job(user_id: str, kind: str, meta: dict[str, Any]) -> str:
    job_id = uuid.uuid4().hex[:10]
    analysis_jobs[job_id] = {
        "job_id": job_id,
        "user_id": user_id,
        "kind": kind,
        "status": "running",
        "done": 0,
        "total": 0,
        "message": "Starting...",
        "meta": meta,
        "result": None,
        "error": None,
    }
    if len(analysis_jobs) > 40:
        oldest = next(iter(analysis_jobs))
        if oldest != job_id:
            analysis_jobs.pop(oldest, None)
    return job_id


def _progress_callback(job_id: str):
    def callback(done: int, total: int, message: str) -> None:
        job = analysis_jobs.get(job_id)
        if job:
            job["done"] = done
            job["total"] = total
            job["message"] = message

    return callback


@app.get("/api/analysis/snapshot")
def api_get_analysis_snapshot(
    kind: Literal["gaps"] = Query(...),
    color: Literal["white", "black"] = Query(...),
    study_id: str | None = None,
    root_fen: str | None = None,
    user: dict[str, Any] = Depends(require_user),
):
    uid = _user_id(user)
    if root_fen:
        root = normalize_fen(root_fen)
    elif study_id:
        root = detect_scope_entry(uid, color, study_id=study_id)["root_fen"]
    else:
        root = START_NORM_FEN
    return {
        "snapshot": load_analysis_snapshot(
            uid, kind, color, f"{study_id or 'all'}:{root}"
        )
    }


@app.post("/api/analysis/gaps/start")
async def api_start_gap_scan(
    payload: GapScanRequest, user: dict[str, Any] = Depends(require_user)
):
    uid = _user_id(user)
    job_id = _create_job(uid, "gaps", payload.model_dump())
    client = _client(user)

    async def runner() -> None:
        try:
            result = await run_gap_finder(
                uid,
                payload.color,
                client,
                study_id=payload.study_id,
                root_fen=payload.root_fen,
                min_reach_prob=payload.min_reach_prob,
                max_ply=payload.max_ply,
                max_api_calls=payload.max_api_calls,
                progress_cb=_progress_callback(job_id),
            )
            analysis_jobs[job_id]["status"] = "completed"
            analysis_jobs[job_id]["result"] = result
            analysis_jobs[job_id]["message"] = f"Found {result['total_gaps']} gaps"
        except Exception as exc:
            analysis_jobs[job_id]["status"] = "failed"
            analysis_jobs[job_id]["error"] = str(exc)

    asyncio.create_task(runner())
    return {"job_id": job_id}


@app.get("/api/analysis/jobs/{job_id}")
def api_get_analysis_job(job_id: str, user: dict[str, Any] = Depends(require_user)):
    job = analysis_jobs.get(job_id)
    if not job or str(job["user_id"]) != _user_id(user):
        raise HTTPException(status_code=404, detail="Analysis job not found")
    return {key: value for key, value in job.items() if key != "user_id"}


@app.post("/api/training/start")
async def api_training_start(
    payload: TrainingStartRequest, user: dict[str, Any] = Depends(require_user)
):
    uid = _user_id(user)
    try:
        return await training_manager.start_session(
            uid,
            _client(user),
            color=payload.color,
            study_id=payload.study_id,
            chapter_id=payload.chapter_id,
            start_fen=payload.start_fen,
            opponent_mode=payload.opponent_mode,
            include_gaps=payload.include_gaps,
            out_of_book_moves=payload.out_of_book_moves,
            sparring_elo=payload.sparring_elo,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/training/{session_id}")
def api_training_state(session_id: str, user: dict[str, Any] = Depends(require_user)):
    try:
        session = training_manager.get_session(session_id, _user_id(user))
        return training_manager._serialize_state(session)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.post("/api/training/{session_id}/move")
async def api_training_move(
    session_id: str,
    payload: TrainingMoveRequest,
    user: dict[str, Any] = Depends(require_user),
):
    try:
        return await training_manager.submit_move(
            session_id,
            _user_id(user),
            payload.move_uci,
            _client(user),
            force_out_of_book=payload.force_out_of_book,
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/training/{session_id}/opponent-move")
async def api_training_opponent_move(
    session_id: str,
    payload: OpponentMoveRequest,
    user: dict[str, Any] = Depends(require_user),
):
    try:
        return await training_manager.submit_opponent_move(
            session_id, _user_id(user), payload.move_uci
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/training/{session_id}/hint")
def api_training_hint(session_id: str, user: dict[str, Any] = Depends(require_user)):
    try:
        return training_manager.get_hint(session_id, _user_id(user))
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.post("/api/training/{session_id}/prepare-review")
async def api_training_prepare_review(
    session_id: str, user: dict[str, Any] = Depends(require_user)
):
    try:
        return await training_manager.prepare_review(
            session_id, _user_id(user), _client(user)
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.post("/api/training/{session_id}/finish")
async def api_training_finish(
    session_id: str,
    payload: FinishTrainingRequest | None = None,
    user: dict[str, Any] = Depends(require_user),
):
    try:
        fallback = (
            [item.model_dump() for item in payload.evals]
            if payload and payload.evals
            else None
        )
        return await training_manager.finish_and_review(
            session_id, _user_id(user), fallback_evals=fallback
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except MissingEvalsError as exc:
        return JSONResponse(
            {
                "detail": "Some positions still need browser evaluation.",
                "missing": exc.missing,
            },
            status_code=409,
        )


@app.post("/api/training/{session_id}/review")
async def api_training_review_legacy(
    session_id: str, user: dict[str, Any] = Depends(require_user)
):
    return await api_training_finish(session_id, user)


@app.get("/api/stats/public")
def api_public_site_stats() -> dict[str, Any]:
    return get_public_site_stats()


@app.get("/api/stats")
def api_training_stats(
    color: Literal["white", "black"] = Query("black"),
    user: dict[str, Any] = Depends(require_user),
):
    return get_training_dashboard(_user_id(user), color)


@app.post("/api/puzzles/start")
async def api_puzzle_start(
    payload: PuzzleStartRequest, user: dict[str, Any] = Depends(require_user)
):
    try:
        return await start_attempt(
            _user_id(user),
            _client(user),
            angle=payload.angle,
            difficulty_bucket=payload.difficulty,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except LichessRateLimitError as exc:
        raise HTTPException(status_code=429, detail=str(exc)) from exc


@app.post("/api/puzzles/{puzzle_id}/ready")
def api_puzzle_ready(
    puzzle_id: str, payload: PuzzleReadyRequest, user: dict[str, Any] = Depends(require_user)
):
    try:
        return mark_attempt_ready(_user_id(user), puzzle_id, payload.attempt_token)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.post("/api/puzzles/{puzzle_id}/move")
async def api_puzzle_move(
    puzzle_id: str, payload: PuzzleMoveRequest, user: dict[str, Any] = Depends(require_user)
):
    try:
        return await submit_attempt_move(
            _user_id(user),
            _client(user),
            puzzle_id,
            payload.attempt_token,
            payload.move_uci,
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/puzzles/{puzzle_id}/reveal")
async def api_puzzle_reveal(
    puzzle_id: str,
    payload: PuzzleRevealRequest,
    user: dict[str, Any] = Depends(require_user),
):
    try:
        return await reveal_attempt(
            _user_id(user), _client(user), puzzle_id, payload.attempt_token
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.get("/api/puzzles/speed-stats")
def api_puzzle_speed_stats(user: dict[str, Any] = Depends(require_user)):
    return speed_stats(_user_id(user))


@app.post("/api/game-check")
async def api_game_check(
    payload: GameCheckRequest, user: dict[str, Any] = Depends(require_user)
):
    try:
        return await check_game_pgn(
            _user_id(user),
            payload.pgn,
            color=payload.color,
            evaluate_deviation=payload.evaluate_deviation,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/game-check/lichess")
async def api_game_check_lichess(
    payload: LichessGamesCheckRequest, user: dict[str, Any] = Depends(require_user)
):
    uid = _user_id(user)
    settings = load_settings(uid)
    username = (payload.username or settings.get("lichess_username") or "").strip()
    if not username:
        raise HTTPException(status_code=400, detail="Set your Lichess username first.")
    try:
        pgn_text = await _client(user).fetch_user_games_pgn(
            username, max_games=payload.max_games, perf_types=payload.perf_types
        )
        return check_multi_game_pgn(
            uid,
            pgn_text,
            source_label=f"Lichess ({username} · {', '.join(payload.perf_types)})",
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@app.post("/api/game-check/study")
async def api_game_check_study(
    payload: StudyGamesCheckRequest, user: dict[str, Any] = Depends(require_user)
):
    uid = _user_id(user)
    try:
        sid = extract_study_id(payload.study_id_or_url)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if payload.save_default:
        save_settings(uid, {"otb_study_id": sid})
    try:
        pgn_text = await _client(user).fetch_study_pgn(sid)
        return check_multi_game_pgn(
            uid,
            pgn_text,
            color_override=payload.color_override,
            source_label=f"Lichess Study ({sid})",
        )
    except (ValueError, PermissionError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


if FRONTEND_DIST_DIR.is_dir():
    assets_dir = FRONTEND_DIST_DIR / "assets"
    if assets_dir.is_dir():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    @app.get("/{full_path:path}")
    def serve_spa(full_path: str):
        if full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="API route not found")
        candidate = (FRONTEND_DIST_DIR / full_path).resolve()
        dist_root = FRONTEND_DIST_DIR.resolve()
        if (
            full_path
            and candidate.is_file()
            and str(candidate).startswith(str(dist_root))
        ):
            headers = {}
            if candidate.suffix in {".wasm", ".js"} or "engine" in candidate.parts:
                headers["Cache-Control"] = "public, max-age=31536000, immutable"
            media_type = (
                "application/wasm" if candidate.suffix == ".wasm" else None
            )
            return FileResponse(str(candidate), headers=headers, media_type=media_type)
        # Never return the SPA shell for scanner bait, hidden files, or missing
        # assets. The app has no client-side URL router, so only clean paths
        # fall through to index.html.
        segments = [segment for segment in full_path.split("/") if segment]
        if "." in full_path or any(
            segment.startswith(".") or "@" in segment for segment in segments
        ):
            raise HTTPException(status_code=404, detail="Not found")
        index_html = FRONTEND_DIST_DIR / "index.html"
        if index_html.is_file():
            return FileResponse(str(index_html))
        raise HTTPException(status_code=404, detail="Frontend not built")
