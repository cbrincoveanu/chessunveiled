# Changelog

All notable changes to Chess Unveiled are recorded here.

## v1.0.0 — 2026-12-13

First public release.

### Added

- Lichess OAuth2 PKCE sign-in with Fernet-encrypted tokens and opaque sessions.
- Multi-user PostgreSQL schema with cascade deletion and strict user scoping.
- Lichess Study sync, merged White/Black repertoire graph, transpositions,
  conflicts, Explorer data, eval sidebar, and the integrated Gap Finder.
- Openings sparring: realistic and rusty-targeted opponents, client WASM
  out-of-book replies, Cloud-first review, CPL tags, and mastery dashboards.
- Tactics: Speed-Gated Rolling Woodpecker puzzles, mixed difficulty, first-sight
  Lichess sync, confirmation/graduation intervals, and speed statistics.
- Game Analysis for recent Lichess games, OTB study PGNs, and pasted PGNs.
- Tactics-first three-tab UI, account drawer, study importer, privacy/Impressum
  modal, footer, and mobile navigation.
- One-click import of three annotated beginner example studies covering White
  vs 1.e4, Black vs 1.e4, and Black vs 1.d4.
- Shared, position-only Lichess Explorer and evaluation caches with poisoning
  protection.
- Multi-stage Docker image, PostgreSQL/Caddy Compose stack, and GitHub Actions
  CI/CD with multi-arch GHCR publishing and Hetzner deployment.

### Fixed

- Repertoire conflict counts are now actionable: they open the conflict inspector,
  jump to the affected line, and list every contributing study and chapter.
- Lichess puzzle `initialPly` handling now uses the correct zero-based index.
- Malformed legacy puzzle-pool rows are validated and purged automatically.
- Mixed puzzle difficulty reuses any suitable cached bucket and handles Lichess
  429 rate limits gracefully.
- Puzzle solutions and results are shown prominently after every attempt.
- Duplicate scanner requests for hidden files no longer receive the SPA shell.
