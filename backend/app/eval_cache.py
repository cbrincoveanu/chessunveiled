from __future__ import annotations

from typing import Any

import chess

from app.chess_utils import ensure_full_fen, format_eval_label, normalize_fen
from app.config import MAX_EVAL_CONTRIBUTIONS, MIN_CONTRIBUTE_EVAL_DEPTH
from app.db import db_session
from app.lichess import LichessClient


def _format_eval(row: dict[str, Any]) -> dict[str, Any]:
    cp = row.get("cp")
    mate = row.get("mate")
    return {
        "norm_fen": row["norm_fen"],
        "cp": int(cp) if cp is not None else None,
        "mate": int(mate) if mate is not None else None,
        "label": format_eval_label(
            int(cp) if cp is not None else None,
            int(mate) if mate is not None else None,
        ),
        "best_move_uci": row.get("best_move_uci"),
        "best_move_san": row.get("best_move_san"),
        "pv_san": row.get("pv_san") or "",
        "depth": int(row.get("depth") or 0),
        "source": row.get("source") or "client_wasm",
    }


def get_cached_eval(norm_fen: str, min_depth: int = 0) -> dict[str, Any] | None:
    nf = normalize_fen(norm_fen)
    with db_session() as conn:
        row = conn.execute("SELECT * FROM eval_cache WHERE norm_fen = %s", (nf,)).fetchone()
    if not row:
        return None
    if row["source"] != "cloud" and int(row["depth"]) < min_depth:
        return None
    return _format_eval(row)


def _store_cloud(norm_fen: str, data: dict[str, Any]) -> dict[str, Any]:
    with db_session() as conn:
        conn.execute(
            """
            INSERT INTO eval_cache
                (norm_fen, cp, mate, best_move_uci, best_move_san, pv_san, depth, source, updated_at)
            VALUES (%s, %s, %s, %s, %s, %s, %s, 'cloud', now())
            ON CONFLICT (norm_fen) DO UPDATE SET
                cp = EXCLUDED.cp,
                mate = EXCLUDED.mate,
                best_move_uci = EXCLUDED.best_move_uci,
                best_move_san = EXCLUDED.best_move_san,
                pv_san = EXCLUDED.pv_san,
                depth = EXCLUDED.depth,
                source = 'cloud',
                updated_at = now()
            WHERE eval_cache.source <> 'cloud' OR EXCLUDED.depth > eval_cache.depth
            """,
            (
                norm_fen,
                data.get("cp"),
                data.get("mate"),
                data.get("best_move_uci"),
                data.get("best_move_san"),
                data.get("pv_san") or "",
                int(data.get("depth") or 0),
            ),
        )
    return get_cached_eval(norm_fen) or {**data, "norm_fen": norm_fen}


async def lookup_eval(
    norm_fen: str, lichess: LichessClient, *, min_depth: int = 0
) -> dict[str, Any] | None:
    nf = normalize_fen(norm_fen)
    cached = get_cached_eval(nf, min_depth=min_depth)
    if cached is not None:
        return cached
    cloud = await lichess.get_cloud_eval(nf)
    if cloud is not None:
        return _store_cloud(nf, cloud)
    return None


async def lookup_batch(
    fens: list[str], lichess: LichessClient, *, min_depth: int = 0
) -> dict[str, Any]:
    evals: dict[str, dict[str, Any]] = {}
    missing: list[str] = []
    for raw_fen in list(dict.fromkeys(fens))[:MAX_BATCH_FENS]:
        try:
            nf = normalize_fen(raw_fen)
        except Exception:
            continue
        found = await lookup_eval(nf, lichess, min_depth=min_depth)
        if found is None:
            missing.append(nf)
        else:
            evals[nf] = found
    return {"evals": evals, "missing": missing, "cached": len(evals)}


MAX_BATCH_FENS = 120
MAX_CONTRIBUTIONS = MAX_EVAL_CONTRIBUTIONS


def _validate_eval(
    item: dict[str, Any], *, min_depth: int = MIN_CONTRIBUTE_EVAL_DEPTH
) -> tuple[dict[str, Any] | None, str | None]:
    try:
        raw_fen = str(item.get("norm_fen") or item.get("fen") or "")
        norm_fen = normalize_fen(raw_fen)
        board = chess.Board(ensure_full_fen(norm_fen))
    except Exception:
        return None, "Invalid FEN"

    depth = item.get("depth")
    if not isinstance(depth, int) or not min_depth <= depth <= 30:
        return None, f"depth must be an integer between {min_depth} and 30"

    best_move_uci = item.get("best_move_uci")
    best_move_san = item.get("best_move_san")
    if board.is_checkmate() or board.is_stalemate():
        best_move_uci = None
        best_move_san = None
    else:
        if not best_move_uci or not isinstance(best_move_uci, str):
            return None, "best_move_uci is required for non-terminal positions"
        try:
            move = chess.Move.from_uci(best_move_uci)
        except ValueError:
            return None, "best_move_uci is not valid UCI"
        if move not in board.legal_moves:
            return None, "best_move_uci is illegal in norm_fen"
        try:
            best_move_san = board.san(move)
        except Exception:
            return None, "best_move_san could not be derived"

    cp = item.get("cp")
    mate = item.get("mate")
    if cp is not None:
        if not isinstance(cp, (int, float)):
            return None, "cp must be numeric or null"
        cp = max(-10000, min(10000, int(round(cp))))
    if mate is not None:
        if not isinstance(mate, (int, float)):
            return None, "mate must be numeric or null"
        mate = max(-100, min(100, int(mate)))
    if cp is None and mate is None:
        return None, "cp or mate is required"

    pv_san = item.get("pv_san")
    if pv_san is not None and not isinstance(pv_san, str):
        pv_san = str(pv_san)
    return (
        {
            "norm_fen": norm_fen,
            "cp": cp,
            "mate": mate,
            "best_move_uci": best_move_uci,
            "best_move_san": best_move_san,
            "pv_san": (pv_san or "")[:1000],
            "depth": depth,
        },
        None,
    )


def _validate_contribution(item: dict[str, Any]) -> tuple[dict[str, Any] | None, str | None]:
    return _validate_eval(item, min_depth=MIN_CONTRIBUTE_EVAL_DEPTH)


def validate_review_eval(item: dict[str, Any]) -> dict[str, Any] | None:
    checked, _error = _validate_eval(item, min_depth=1)
    if checked is None:
        return None
    return _format_eval({**checked, "source": "client_wasm"})


def contribute_evals(items: list[dict[str, Any]]) -> dict[str, Any]:
    if len(items) > MAX_CONTRIBUTIONS:
        return {
            "accepted": 0,
            "rejected": len(items),
            "errors": [f"At most {MAX_CONTRIBUTIONS} positions per request"],
        }
    accepted = 0
    rejected = 0
    errors: list[str] = []
    with db_session() as conn:
        for raw in items:
            checked, error = _validate_contribution(raw)
            if checked is None:
                rejected += 1
                if len(errors) < 10:
                    errors.append(error or "invalid contribution")
                continue
            result = conn.execute(
                """
                INSERT INTO eval_cache
                    (norm_fen, cp, mate, best_move_uci, best_move_san, pv_san,
                     depth, source, updated_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s, 'client_wasm', now())
                ON CONFLICT (norm_fen) DO UPDATE SET
                    cp = EXCLUDED.cp,
                    mate = EXCLUDED.mate,
                    best_move_uci = EXCLUDED.best_move_uci,
                    best_move_san = EXCLUDED.best_move_san,
                    pv_san = EXCLUDED.pv_san,
                    depth = EXCLUDED.depth,
                    updated_at = now()
                WHERE eval_cache.source = 'client_wasm'
                  AND EXCLUDED.depth > eval_cache.depth
                RETURNING norm_fen
                """,
                (
                    checked["norm_fen"],
                    checked["cp"],
                    checked["mate"],
                    checked["best_move_uci"],
                    checked["best_move_san"],
                    checked["pv_san"],
                    checked["depth"],
                ),
            ).fetchone()
            if result is not None:
                accepted += 1
            else:
                # A cloud row or a deeper client row won; treat as an accepted no-op
                # so the API response stays backwards-compatible.
                accepted += 1
    return {"accepted": accepted, "rejected": rejected, "errors": errors}
