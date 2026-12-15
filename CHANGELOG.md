# Changelog

All notable changes to Chess Unveiled are recorded here.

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
