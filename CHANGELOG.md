# Changelog

All notable changes to Chess Unveiled are recorded here.

## v1.2.0 — 2026-12-21

### Added

- **Fast & right (%)** weekly trend tab in Tactics Speed Stats measuring the
  percentage of attempts solved correctly within the fixed baseline target
  (`8s + 3s/move × 1.25`), computable retroactively with no database migration.
- **Volume** weekly trend tab showing stacked first-sight and repeat attempt
  counts across all active weeks (no minimum sample hiding).
- Interquartile range (IQR, 25th–75th percentile) whisker bars on the weekly
  Speed trend chart, paired with an `n ≥ 12` minimum sample gate per series/week
  while keeping long solves intact.
- **Tap to start** overlay on the idle Openings sparring board and a **Random**
  color option alongside White and Black.
- Transient fallback evaluation support on `POST /api/training/{id}/finish` so
  sparring round reviews succeed on slower devices even when a browser engine
  run finishes below the shared cache contribution threshold.

### Changed

- Moved the Tactics post-puzzle verdict card (`Solved fast!`, solution replay,
  and **Next puzzle**) to the top of the right column on desktop (staying
  directly below the board on mobile) to reduce scrolling.
- Switched the weekly **Speed** trend chart from seconds to **puzzles per
  minute** (`Speed (/min)`) so upward trends mean faster solving, with reversed
  IQR bounds and median seconds still shown in tooltips.
- Unified board sizing across Tactics, Openings (Sparring and Overview), and
  Analysis (`400px` at `md`, `480px` at `lg`) and added a desktop
  viewport-height cap (`100dvh - 220px`) on `.board-frame` so shorter laptops
  avoid unnecessary vertical scrollbars.
- Added an **Openings** header matching Tactics, right-aligned **Sparring /
  Overview / Stats & Mastery**, moved the streak/mastery chip into the
  **Sparring Setup** header, kept **Sparring Setup** always visible (below live
  feedback during a round), defaulted to **Random** color and **Target Missed /
  Rusty**, removed the idle `"Opening Sparring"` label above the board, and
  renamed **Include uncovered popular moves** to **Allow unprepared opponent
  moves** with a short explanation.
- Replaced the user-facing **Browser engine depth** setting with **Browser
  engine think time (s)** (`browser_engine_seconds`, default `1s`, range
  `0.5–10s`, using `go movetime`) and raised shared eval cache thresholds to
  contribute at depth `18+` and look up `client_wasm` rows at depth `20+`.

## v1.1.0 — 2026-12-21

### Added

- Public anonymous **Site stats** overlay (`GET /api/stats/public`, 60-second
  cache) next to **Privacy & Legal / Impressum** showing registered players,
  24h/7d active users, puzzle counts, and sparring rounds.
- Dismissible repertoire conflicts via the new additive `dismissed_conflicts`
  table (`0002_dismissed_conflicts`): mark intentional alternative moves to
  quiet the red nav badge and alert banner, or restore them anytime.
- **Practice unseen** shortcut on the Openings Coverage card, jumping directly
  into sparring ahead of an unseen reachable position.
- Fresh-puzzle interleaving in Tactics: when a user has 5+ due puzzles and
  completes 3 repeats in a row, one fresh puzzle is mixed in (falling back
  gracefully to a due repeat on Lichess rate limits).
- Desktop keyboard shortcuts: `Space`/`Enter` to start or advance puzzles, and
  `←`/`→`/`Home`/`End` to step through Tactics solutions, sparring review, and
  game deviation analysis.
- Web App Manifest and home-screen icons (`192`, `512`, maskable `512`, and
  180×180 `apple-touch-icon.png`) for installing Chess Unveiled on mobile.
- Per-band inline SVG **Weekly trend** chart in Tactics Speed Stats (Speed /
  Accuracy toggle, 400-point band selector, inactive weeks omitted) plus
  median solve times across the KPI row and band table.

### Changed

- Simplified Tactics by removing the theme/difficulty settings panel; Mixed
  difficulty now runs automatically, rebalanced for brisk Woodpecker volume
  (10/40/35/10/5 around your puzzle rating, still capped at +750).
- Switched Speed Stats rating bands back to 400-point groups (`<1200`,
  `1200-1599`, `1600-1999`, `2000-2399`, `2400+`) with consistent 14-day KPIs
  and an explicit “vs prior 14 days” comparison state.
- Deduplicated the Tactics post-puzzle screen and added viewport-height-aware
  board sizing (`.board-frame`) so short mobile screens keep the board,
  solution replay, and **Next puzzle** button cleanly visible together.
- Softened Openings “rusty” move sampling (capped node weights, linear scaling,
  gentler depth decay, and short branch cooldown) so a single missed or
  transposed line no longer dominates move 1.
- Computed Openings Coverage over positions reachable from the starting
  position, displaying any off-tree positions separately.
- Updated sparring hints, reveals, and trouble-spot peeks to list all allowed
  moves when multiple repertoire moves exist.
- Cleaned up user-facing wording across the landing page, Tactics, Openings,
  Overview, Stats, Analysis, and Settings.
- Built the Docker frontend stage on `BUILDPLATFORM` to avoid QEMU `arm64`
  `npm ci` hangs, and aligned CI to Node 26.

### Fixed

- Saving Settings no longer overwrites `puzzle_rating`, `puzzle_angle`, or
  `otb_study_id` with stale values, and gap input limits now match backend
  validation.
- Moved legacy invalid puzzle-pool cleanup from `/api/puzzles/start` to a
  one-time startup task, and aligned the post-fetch due query with `mix`.
- Narrowed the global Lichess Explorer lock so one user’s 429 retry sleep never
  blocks Explorer requests for everyone else.
- Avoided a redundant Cloud Eval lookup for missing FENs during sparring review.
- Floored adaptive puzzle target times at half the baseline (minimum 4s) so a
  single lucky fast solve does not permanently crush future targets.
- Fixed `—%` formatting, raw-`ms` deltas, neutral-zero styling, unreachable
  conflict labels, study-filter reset in Overview, and the omitted `rusty`
  count in Stats & Mastery.

## v1.0.0 — 2026-12-15

First public release.

### Added

- Lichess OAuth2 PKCE sign-in with Fernet-encrypted tokens and opaque sessions.
- Multi-user PostgreSQL schema with cascade deletion and strict user scoping.
- Lichess Study sync, merged White/Black repertoire graph, transpositions,
  conflicts, Explorer data, eval sidebar, and the integrated Gap Finder.
- Openings sparring: realistic and rusty-targeted opponents, client WASM
  out-of-book replies, Cloud-first review, CPL tags, and mastery dashboards.
- Tactics: Speed-Gated Rolling Woodpecker puzzles, five-level rating-aware
  difficulty sampling (Mixed, Much easier, Easier, Normal, Harder, Much harder),
  first-sight Lichess sync, confirmation/mastery intervals that keep expanding
  on fast reviews, and speed statistics.
- Game Analysis for recent Lichess games, OTB study PGNs, and pasted PGNs.
- Tactics-first three-tab UI, account drawer, study importer, privacy/Impressum
  modal, footer, and mobile navigation.
- One-click import of three annotated beginner example studies covering White
  vs 1.e4, Black vs 1.e4, and Black vs 1.d4.
- Tactics start screen with a greyed-out board and large tap target, the
  opponent’s trigger-move animation, and an explicit “best move for White/Black”
  prompt.
- Click-through solution replay on the tactics board, plus first-sight and
  target-beaten reward strips.
- Absolute Lichess puzzle rating shown alongside the rating change after a
  puzzle attempt.
- 200-point puzzle rating bands in Speed Stats.
- Rating-aware shared-puzzle selection with safe Elo ceilings and an occasional
  much-easier confidence puzzle in Mixed.
- Expanding mastered-puzzle review intervals (45 → 90 → 180 → … days).
- Shared, position-only Lichess Explorer and evaluation caches with poisoning
  protection.
- Multi-stage Docker image, PostgreSQL/Caddy Compose stack, and GitHub Actions
  CI/CD with multi-arch GHCR publishing and Hetzner deployment.

### Changed

- New users now default to 3 out-of-book sparring moves and browser engine
  depth 18.
- The oldest of three Recent Study Notes is visually greyed out so note order is
  easier to scan.
- Repertoire conflict counts are now actionable: they open the conflict inspector,
  jump to the affected line, and list every contributing study and chapter.
- The hidden tactics clock now starts only after the trigger-move animation is
  ready on screen, so mobile scrolling no longer costs time.
- The landing page no longer carries the pre-release `beta` badge.

### Fixed

- Lichess puzzle `initialPly` handling now uses the correct zero-based index.
- Malformed legacy puzzle-pool rows are validated and purged automatically.
- Mixed puzzle difficulty reuses any suitable cached puzzle and handles Lichess
  429 rate limits gracefully.
- Puzzle starts prefer cached positions before requesting a Lichess batch and
  fall back to cached puzzles inside the safe rating band when Lichess
  rate-limits a fetch.
- Low-rated users no longer inherit high-rated puzzles from the shared cache;
  cached selection respects the requester’s puzzle rating and the chosen
  difficulty band.
- Mastered puzzles keep expanding their review interval instead of cycling back
  to a three-day confirmation.
- Puzzle solutions and results are shown prominently after every attempt.
- Starting sparring from a specific Stats & Mastery chapter or study-scoped
  Overview/analysis view no longer returns HTTP 500 (fixed SQL parameter binding
  in the filtered repertoire graph query).
- Duplicate scanner requests for hidden files no longer receive the SPA shell.
