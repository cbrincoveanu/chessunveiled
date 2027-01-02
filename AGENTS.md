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
python -m pip install -r backend/requirements-dev.txt
alembic upgrade head
PYTHONPATH=backend pytest -v backend/tests

# Frontend
cd frontend && npm ci
npm test -- --run
npm run build

# Full stack
docker compose up -d --build
```

CI runs the complete pytest suite against real PostgreSQL 17 on Python 3.13.
The production image builds with Node 26 and runs on Python 3.13; the frontend
uses React 18, TypeScript 7, and Vite 8. There is no server-side Stockfish and
no lint/formatter configuration.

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
  FENs, legality, eval bounds, and 18–30 depth (`MIN_CONTRIBUTE_EVAL_DEPTH`);
  shared cache lookups default to depth 20 (`MIN_LOOKUP_EVAL_DEPTH`). Shallow
  browser evals (from `browser_engine_seconds`, default 1s) are passed
  transiently to `/api/training/{id}/finish` instead of entering `eval_cache`.
- **Review flow:** `/api/train/prepare-review` returns missing FENs; the client
  evaluates them and calls `/api/eval/contribute`, then `/api/train/finish`.
- **CSRF:** frontend `api.ts` always sends `X-Requested-With: ChessUnveiled` on
  mutations. Keep that header and the backend check.
- **Board UX:** preserve TrainView optimistic moves and ChessBoard's clearing of
  Chessground cached bounds on pointerdown.
- **Auth tokens:** decrypt per request; never log, persist in the browser, or
  return Lichess access tokens.
- **Puzzle ingestion:** Lichess `initialPly` is zero-based. Normalize and validate
  the complete solution before writing to the shared pool; malformed legacy rows
  are purged once at startup (not on `/api/puzzles/start`). Support all five
  Lichess difficulty keys (`easiest`, `easier`, `normal`, `harder`, `hardest`).
  Lichess 429s are surfaced as 429s, never 500s.
- **Puzzle clock:** `start_attempt` records the attempt but leaves `started` unset.
  The client calls `/{id}/ready` only after the trigger-move animation, and that
  is when server timing begins. Never reintroduce timing at attempt creation or
  mobile scrolling will consume the user's clock.
- **Puzzle cache:** shared pool selection is rating-first, not bucket-first: the
  `difficulty_bucket` column is relative to whoever fetched the puzzle, so use
  the requester's `puzzle_rating` plus the difficulty band. Never let cached
  high-rated puzzles leak to low-rated users; no selected puzzle may exceed the
  user's rating by more than 750 points. Mixed samples all five levels
  equally (`20%` each), selects uniformly inside the chosen level's rating
  band, and fetches that level when empty instead of draining another cached
  level. On a 429 or empty fetch, fall back only inside the safe widened band
  for the same angle before failing.
- **Puzzle SRS:** a first fast solve retries in 4 days, a second schedules a
  12-day confirmation, and mastered puzzles graduate at 35 days and keep
  expanding on fast reviews (interval doubling, capped at 3650). Slow or missed
  reviews return to learning at 2 days. First-sight Lichess rating diffs update
  the local `puzzle_rating` used for cache banding, and results include the
  updated absolute `user_puzzle_rating`.
- **UI shape:** Tactics is the default tab. Openings contains Sparring, Overview,
  and Stats & Mastery; Analysis handles game checks. Keep `Overview` inside
  `TrainView` rather than restoring a top-level Repertoire tab.
- **Starter repertoire:** `EXAMPLE_STUDIES` in `backend/app/config.py` is public
  product content. Import is per-user and idempotent; do not seed studies in the
  database or overwrite an existing user's color/enable settings.
- **Schema changes:** every PostgreSQL schema change needs an Alembic revision.
  There is no runtime `create_all`/SQLite fallback.
- **Engine assets:** `frontend/scripts/copy-engine.mjs` supports both the
  Stockfish 17 `src/` and Stockfish 19+ `bin/` layouts. Never commit generated
  `public/engine` or `dist`.

## Conventions

- Python files start with `from __future__ import annotations`; use 3.10+ union
  syntax.
- Raw psycopg queries use `%s` placeholders and `dict_row`; all writes run in a
  transaction from `db_session()`.
- Tests fake Lichess/HTTP boundaries; no external network. PostgreSQL is real.
- API changes require matching `frontend/src/api.ts` and `types.ts` updates.
- Verify lockfiles with `npm ci`; do not merge major frontend updates with
  `--legacy-peer-deps`. Upgrade Vite and `@vitejs/plugin-react` together when
  either crosses a major version.
- `frontend/dist` and `frontend/public/engine` are build output; never commit
  them.
