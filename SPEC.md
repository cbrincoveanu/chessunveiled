# Chess Unveiled — Product & Technical Specification

**Project:** Chess Unveiled (`https://chessunveiled.com`)
**License:** GPL-3.0-or-later
**Status:** v1.2.0

## 1. Product

Chess Unveiled is a free-forever, open-source, multi-user chess training web app.
Players sign in with Lichess (OAuth2 + PKCE), sync their Lichess Studies into a
merged repertoire graph, drill openings against a realistic sparring partner,
solve speed-gated rolling Woodpecker puzzles, and compare real games with their
repertoire.

### Primary navigation

1. **Tactics** — speed-gated Woodpecker SRS, rating-aware five-level difficulty
   sampling, and first-sight transfer statistics.
2. **Openings** — Sparring, Overview (merged White/Black graph, Explorer, eval
   sidebar, conflict inspector, integrated Gap Finder), Stats & Mastery, and a
   one-click annotated beginner repertoire (White vs 1.e4, Black vs 1.e4,
   Black vs 1.d4).
3. **Analysis** — recent Lichess games, an OTB Lichess Study, or pasted PGN.

Settings, sign-out, and account deletion live in the top-right user menu. The
logged-out landing page explains the three primary workflows and offers
one-click “Continue with Lichess”. The application is mobile-first with an
unobtrusive footer, privacy/legal modal, GitHub link, and no trackers or ads.
New users can import three annotated starter studies from study settings; the
IDs live in `EXAMPLE_STUDIES` as public product content, not seeded user data.

### Explicit v1 boundaries

- No server-side Stockfish, no `chess.engine`, no Stockfish apt package.
- Browser WASM Stockfish handles out-of-book sparring and evaluation on Cloud
  Eval misses.
- Only the Gap Finder analysis is retained. Rare Lines, Weak Move Finder,
  Predictability, and the standalone Analyze tab are out of scope.

## 2. Architecture

- **Backend:** FastAPI, Python 3.13, python-chess, httpx, psycopg 3 pool,
  Alembic, Fernet-encrypted Lichess tokens.
- **Database:** PostgreSQL 17.
- **Frontend:** React 18, TypeScript 7, Vite 8, Tailwind CSS 4, Chessground,
  chess.js, single-threaded lite Stockfish WASM in a Web Worker.
- **Serving:** FastAPI serves the built SPA and all API routes on port 8000.
- **Production:** Caddy 2 provides automatic HTTPS and reverse proxies to the
  app container. GitHub Actions tests, builds, pushes to GHCR, and deploys the
  exact commit SHA over SSH.

## 3. Data model

### User-owned tables (cascade from `users`)

- `users` — lowercase-canonical Lichess ID, display username, encrypted token,
  scopes, timestamps.
- `sessions` — SHA-256 hash of the opaque cookie token, expiry.
- `oauth_states` — one-time PKCE state + verifier, ten-minute TTL.
- `user_settings` — JSONB settings, including the Lichess username and
  browser-engine think time (`browser_engine_seconds`, default 1s).
- `studies` — `(user_id, study_id)`, independent per user, raw PGN and sync
  metadata.
- `chapters` — `(user_id, chapter_id)`, chapter metadata and start FEN.
- `repertoire_moves` — `(user_id, color, from_fen, move_uci)`.
- `repertoire_edge_sources` — per-chapter annotations, arrows, mainline flag,
  ply.
- `dismissed_conflicts` — `(user_id, color, norm_fen)` for intentional
  alternative moves suppressed from conflict badges/alerts.
- `training_stats` — `(user_id, color, norm_fen)`.
- `training_sessions` — completed sparring rounds.
- `analysis_snapshots` — `(user_id, snapshot_key)`, Gap Finder results.
- `puzzle_srs` — per-user rolling Woodpecker scheduling state.
- `puzzle_attempts` — every server-timed puzzle attempt.

### Shared cross-user caches (never removed with a user)

- `puzzles` — global Lichess puzzle pool keyed by puzzle ID.
- `explorer_cache` — canonical FEN + speed/rating response cache.
- `eval_cache` — canonical FEN eval cache with `cloud` / `client_wasm` sources.

All user-owned reads and writes include `user_id`. In-memory training sessions,
puzzle attempts, and analysis jobs also store `user_id`; ownership is verified on
every read, mutation, and poll.

## 4. Canonical chess rules

- `normalize_fen()` returns `board.epd()`: four fields with legal en-passant.
  This is the sole key for graph nodes, caches, stats, and SRS lookups.
- `ensure_full_fen()` adds `0 1` to four-field keys when python-chess needs a
  complete FEN.
- `parse_lichess_uci()` maps king-takes-rook castling (`e1h1` → `e1g1`) before
  legality checks.
- Repertoire rebuilds are destructive only for the requesting user's graph;
  caches, training statistics, sessions, and snapshots survive syncs.

## 5. Authentication and security

- Login creates a cryptographic state, 64-byte verifier, S256 challenge, and
  redirects to `https://lichess.org/oauth`.
- Scopes: `study:read puzzle:read puzzle:write`.
- Callback consumes state exactly once, exchanges the code, fetches the account,
  encrypts the access token with Fernet derived from `SECRET_KEY`, upserts the
  user, seeds settings, and sets an opaque HttpOnly, SameSite=Lax cookie.
  `Secure` is enabled when `PUBLIC_BASE_URL` is HTTPS.
- Sessions expire after 90 days.
- State-changing `/api/*` requests require `X-Requested-With: ChessUnveiled` or
  an `Origin` equal to `PUBLIC_BASE_URL`.
- Logout revokes the Lichess token best-effort. Account deletion revokes the
  token, deletes the user (cascading all user data), and leaves shared caches.
- Every Explorer and puzzle-batch call uses the requesting user's decrypted
  token. Tokens are never logged or returned to the browser.

## 6. Repertoire and training

- Study PGNs are parsed into chapter metadata and every variation edge.
- Edges merge by canonical FEN, preserving comments and `%cal`/`%csl` shapes
  and chapter links. Conflicts are positions where the user has more than one
  prepared move.
- Sparring samples opponent moves by Explorer frequency. “Rusty” mode weights
  branches containing missed or stale user positions.
- Out-of-book opponent moves use Explorer while the sample is healthy. Otherwise
  the move endpoint returns `awaiting_client_opponent_move: true`; the browser
  engine plays an Elo-limited move and submits it to
  `POST /api/training/{id}/opponent-move`.
- Review is Cloud-first: `prepare-review` returns cached/cloud evals and missing
  FENs. The browser evaluates missing FENs, contributes them, and then requests
  `finish`, which calculates CPLs, tags, verdict, and persists the round.
- The Stats panel exposes a daily streak, 14-day activity, five position tiers
  (`unseen`, `learning`, `rusty`, `problematic`, `mastered`), chapter coverage,
  trouble spots, and recent rounds.

## 7. Eval cache safety

1. Backend cache lookup → Lichess Cloud Eval → browser fallback.
2. `POST /api/eval/cache-batch` returns cached/cloud evals and missing FENs.
3. `POST /api/eval/contribute` accepts at most 60 positions.
4. `normalize_fen()` validates every FEN; `best_move_uci` must be legal unless
   the position is terminal; `cp` is clamped to ±10000; `mate` to ±100; depth
   must be 18–30 for shared cache contributions (cache lookups default to depth
   20 for `client_wasm` rows). Shallow browser evals may be passed transiently to
   round review without entering `eval_cache`.
5. `client_wasm` can never overwrite `cloud`; it may insert or replace an
   existing `client_wasm` row only at a strictly greater depth.

## 8. Speed-Gated Rolling Woodpecker

- On start, an attempt is recorded server-side with the puzzle’s user-move count;
  the hidden clock does not begin until the client confirms the trigger-move
  animation is complete.
- Default target: `8000 + 3000 * user_plies` milliseconds; fast threshold is
  125% of target.
- Timer, rating, themes, and solution are hidden until the attempt is revealed.
- Any legal move that delivers immediate checkmate counts as solved, matching
  Lichess puzzle rules even when it differs from the official solution move.
- The client shows the opponent’s last move before enabling the board and starts
  the timer only after that animation, so scrolling cannot consume puzzle time.
- A correct fast solve increments `fast_streak` and schedules a 4-day retry.
  Two consecutive fast solves move the puzzle to a 12-day confirmation
  interval. A fast correct confirmation graduates it to a 35-day interval;
  every subsequent fast review doubles the mastered interval (35 → 70 → 140 →
  …), capped at 3650 days. Slow correct answers and failures reset the fast
  streak and return to learning in 2 days.
- Recipes are “rolling”: repeated cycles retain best/last time and recompute the
  adaptive target.
- First-sight attempts are reported to Lichess with the user’s own token, and the
  rating difference is stored and applied to the local `puzzle_rating` so cache
  calibration stays current between logins. Results return the rating change and
  the updated absolute `user_puzzle_rating` for display.
- Difficulty choices map to relative target bands around the user’s puzzle rating:
  `easiest` (−600, warm-up), `easier` (−300), `normal` (−50), `harder` (+250),
  and `hardest` (+500, stretch). The Tactics UI uses `mixed` automatically,
  sampling all five levels with weights tuned for brisk Woodpecker volume
  (10/40/35/10/5).
- Adaptive target times tighten on fast solves down to a floor of half the
  baseline (minimum 4s) so one lucky fast solve does not permanently crush the
  target.
- Pool replenishment selects cached global puzzles by absolute rating band for the
  requesting user rather than trusting the original fetcher’s difficulty label;
  only if no cached puzzle fits does it fetch a Lichess batch and insert with
  `ON CONFLICT (puzzle_id) DO NOTHING`. Hardest/mixed selections never exceed the
  user’s rating by more than 750 points, so high-rated shared-cache puzzles cannot
  leak to low-rated users. If Lichess rate-limits a fetch, a cached puzzle inside
  the widened safe band is used before returning 429.
- Speed Stats covers the last 12 weeks with a fixed multi-chart layout across
  400-point rating bands (`<1200`, `1200-1599`, `1600-1999`, `2000-2399`,
  `2400+`): 14-day KPI summary cards and comparison with the preceding 14 days
  (once history exceeds 14 days), weekly first-sight accuracy, weekly
  first-sight solved-only speed (puzzles/min), repetition curves for accuracy
  and solved-only speed across attempt buckets `1st` / `2nd` / `3rd` / `4+`
  (noting SRS selection bias on higher repeats), and a full-width weekly
  volume bar chart toggling between `Attempt #` and `Rating band`. Points with
  `n < 8` render as unconnected hollow dots, colliding dots fan out
  horizontally, and column hover/tap reveals all bands at once. The page also
  lists the 25 most recent puzzle attempts with current SRS status, keeps long
  solves intact, and flags impulsive misses.
- `GET /api/stats/public` serves anonymous aggregate counts (cached for 60s)
  for the footer Site stats overlay.

## 9. Deployment

- `Dockerfile`: Node 26 build stage copies the lite single-threaded WASM engine
  and builds the SPA; Python 3.13 runtime runs as non-root `appuser`.
- `entrypoint.sh`: `alembic upgrade head && exec uvicorn ...`.
- `docker-compose.yml`: local Postgres 17 + app on port 8000.
- `docker-compose.prod.yml`: Caddy, app image, and internal-only Postgres.
- `.github/workflows/deploy.yml`: PostgreSQL 17 service, Alembic, backend tests,
  frontend tests/build, multi-arch image push, SSH deploy, health polling.
