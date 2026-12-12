# AGENTS.md

Chess Unveiled is a multi-user, open-source chess trainer: FastAPI +
PostgreSQL + React/Chessground, served as one SPA/API process. Read `SPEC.md`
before changing architecture.

## Commands

```bash
# Start local Postgres (host port 55432)
docker compose up -d db
export DATABASE_URL=postgresql://chessunveiled:chessunveiled@127.0.0.1:55432/chessunveiled

# Backend
python -m pip install -r backend/requirements.txt
cd backend && alembic upgrade head && cd ..
PYTHONPATH=backend pytest -v backend/tests

# Frontend
cd frontend && npm ci
npm test -- --run
npm run build

# Full stack
docker compose up -d --build
```

CI runs the complete pytest suite against a real PostgreSQL 17 service. There
is no server-side Stockfish and no lint/formatter configuration.

## Architecture rules that are easy to break

- **Canonical FEN:** `normalize_fen()` is `board.epd()` (four fields, legal
  en-passant). Use it for every graph node, cache key, stat, and SRS key.
  `ensure_full_fen()` is only for python-chess/URLs. Normalize Lichess castling
  with `parse_lichess_uci()`.
- **Tenant isolation:** every user-owned query includes `user_id`. Every
  in-memory session, puzzle attempt, and analysis job stores `user_id` and
  rejects access by another user. Shared caches are global.
- **Destructive sync is scoped:** `rebuild_repertoire_graph(user_id)` deletes
  only that user's moves, edge sources, and chapters, then rebuilds from stored
  PGNs. Explorer/eval caches, training stats, sessions, and snapshots survive.
- **No server engine:** never add `chess.engine`, a Stockfish binary, or an apt
  Stockfish package. Browser WASM is the only non-Cloud engine.
- **Eval cache:** Cloud rows are immutable to client contributions. A
  `client_wasm` row may be inserted or upgraded only at greater depth. Validate
  FENs, legality, eval bounds, and 12–30 depth.
- **Review flow:** `/api/train/prepare-review` returns missing FENs; the client
  evaluates them and calls `/api/eval/contribute`, then `/api/train/finish`.
- **CSRF:** frontend `api.ts` always sends `X-Requested-With: ChessUnveiled` on
  mutations. Keep that header and the backend check.
- **Board UX:** preserve TrainView optimistic moves and ChessBoard's clearing of
  Chessground cached bounds on pointerdown.
- **Auth tokens:** decrypt per request; never log, persist in the browser, or
  return Lichess access tokens.

## Conventions

- Python files start with `from __future__ import annotations`; use 3.10+ union
  syntax.
- Raw psycopg queries use `%s` placeholders and `dict_row`; all writes run in a
  transaction from `db_session()`.
- Tests fake Lichess/HTTP boundaries; no external network. PostgreSQL is real.
- API changes require matching `frontend/src/api.ts` and `types.ts` updates.
- `frontend/dist` is build output; never commit it.
