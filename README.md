# ♞ Chess Unveiled

**Multi-user, free-forever, open-source chess trainer.**
`https://chessunveiled.com`

Chess Unveiled turns your Lichess Studies into a repertoire sparring partner,
adds spaced-repetition Woodpecker tactics, merges White/Black repertoires by
position, finds your highest-reach repertoire gaps, and checks real games
against the exact line you planned.

- **Sign in with Lichess** using OAuth2 + PKCE — no passwords shared.
- **Tactics:** first-sight transfer and rolling Woodpecker repetition with
  hidden timer/rating/themes until reveal, automatic rating-aware mixed
  difficulty tuned for brisk pattern volume, fresh-puzzle interleaving during
  repeat backlogs, and Speed Stats with 400-point bands and per-band weekly
  trends (**Speed (/min)** with IQR, **Accuracy (%)**, **Fast & right (%)**,
  and **Volume**).
- **Openings:** one-tap sparring (defaulting to random color and softened
  rusty-targeted lines), always-visible setup with optional unprepared
  Explorer moves, a **Practice unseen** shortcut, an Overview with the merged
  FEN graph, dismissible intentional alternatives, Gap Finder, Stats & Mastery,
  and a one-click annotated starter repertoire (White 1.e4, Black vs 1.e4, Black
  vs 1.d4).
- **Analysis:** recent Lichess games, an OTB Lichess Study, or pasted PGN with
  configurable browser Stockfish think time (default 1s) and Cloud-first eval
  caching.
- **Installable & private:** PWA manifest and home-screen icons, desktop
  keyboard shortcuts, no ads, no trackers, no third-party analytics, and no
  server-side engine. The footer **Site stats** overlay shows only anonymous
  aggregate totals. Shared caches are keyed only by position; all user data is
  scoped by account and cascades on deletion.

## Architecture

```text
Browser (React 18 + Vite 8 + Chessground + chess.js)
  ├── /api/* ───────────────┐
  ├── Stockfish WASM worker │  (out-of-book moves, eval misses)
  └── Lichess OAuth redirect│
                            ▼
                     FastAPI (Python 3.13)
                      ├── Fernet token vault + opaque sessions
                      ├── user-scoped repertoire / training / puzzles
                      ├── shared explorer + eval caches
                      └── Lichess API with the user's own token
                            │
                            ▼
                     PostgreSQL 17
```

Production:

```text
Internet → Caddy (auto HTTPS) → app container → PostgreSQL (internal network)
                                  ▲
                           GHCR multi-arch image
                                  ▲
                    GitHub Actions (test → build → SSH deploy)
```

The frontend is built with Node 26 and TypeScript 7. No Stockfish package is
installed on the server. `stockfish-*-lite-single` WASM is copied from the
official npm package into the frontend build and served
as `/engine/stockfish.js` + `/engine/stockfish.wasm`. It requires no
cross-origin isolation headers.

## Quick start with Docker

```bash
cp .env.example .env
# Set SECRET_KEY and POSTGRES_PASSWORD. For local HTTP keep COOKIE_SECURE=false.

docker compose up -d --build
```

Open <http://localhost:8000>. The local PostgreSQL container is exposed on
`127.0.0.1:55432` so host-side tests and `uvicorn` can use it.

## Local development

```bash
cp .env.example .env
docker compose up -d db

export DATABASE_URL="postgresql://chessunveiled:YOUR_DB_PASSWORD@127.0.0.1:55432/chessunveiled"
python -m pip install -r backend/requirements-dev.txt
alembic upgrade head
PYTHONPATH=backend uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

In another terminal:

```bash
cd frontend
npm ci
npm run dev
```

`npm run dev` and `npm run build` copy the lite single-threaded Stockfish WASM
into `frontend/public/engine/` automatically. Vite proxies `/api` to
`127.0.0.1:8000`.

## Tests

The backend suite uses a real PostgreSQL 17 database and fake HTTP boundaries —
no external network calls. If PostgreSQL is unavailable locally, the suite skips
with a clear message. CI sets `REQUIRE_POSTGRES=1`, so there is no fallback in
CI.

```bash
export DATABASE_URL="postgresql://chessunveiled:YOUR_DB_PASSWORD@127.0.0.1:55432/chessunveiled"
alembic upgrade head
PYTHONPATH=backend pytest -v backend/tests

cd frontend
npm test -- --run
npm run build
test -s dist/engine/stockfish.js
test -s dist/engine/stockfish.wasm
```

The suite covers PKCE login/callback, CSRF, user A vs user B isolation, account
cascade deletion preserving shared caches, anonymous public site stats,
eval-cache poisoning rules, transpositions, dismissible conflicts, the Gap
Finder, sparring with softened rusty sampling, browser-supplied out-of-book
moves and review, real-game deviations, and Woodpecker SRS graduation with
expanding review intervals, backlog interleaving, and 400-point per-band weekly
trends.

## Configuration

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string. Compose overrides it for the `db` service. |
| `SECRET_KEY` | Derives the Fernet key for Lichess tokens and signs nothing else. Use 32+ random bytes. |
| `POSTGRES_PASSWORD` | Local/prod database password. URL-encode special characters if constructing `DATABASE_URL` manually. |
| `PUBLIC_BASE_URL` | Exact public origin. Controls OAuth redirect URI, CSRF Origin checks, secure cookies. |
| `LICHESS_CLIENT_ID` | `chessunveiled.com` for the public instance. Lichess requires no static client registration. |
| `COOKIE_SECURE` | Force secure session cookies. Automatically true when `PUBLIC_BASE_URL` is HTTPS. |
| `DOMAIN` | Production apex domain used by Caddy and Compose. |
| `GHCR_OWNER` | GHCR owner used by production Compose; CI passes the repository owner automatically. |
| `OPERATOR_NAME`, `OPERATOR_ADDRESS`, `OPERATOR_CONTACT_EMAIL` | Optional Impressum details shown in the Privacy & Legal modal. |
| `GITHUB_REPOSITORY_URL` | Optional source link shown in the footer. |
| `TEST_DATABASE_URL` | Optional local test URL alias. |

Secrets, `.env`, `data/`, `node_modules/`, and build output are gitignored.

## First-Time Hetzner Bootstrap (10 minutes)

1. **DNS:** point `A`/`AAAA` records for the apex domain and `www` at the
   server. Open inbound TCP `80` and `443` (and UDP `443` for HTTP/3).
2. **Server directory and environment:**

   ```bash
   ssh root@YOUR_SERVER
   mkdir -p /opt/chessunveiled/deploy
   cd /opt/chessunveiled
   cat > .env <<'ENV'
   SECRET_KEY=PASTE_OPENSSL_RAND_HEX_32
   POSTGRES_PASSWORD=PASTE_A_STRONG_PASSWORD
   DOMAIN=chessunveiled.com
   PUBLIC_BASE_URL=https://chessunveiled.com
   LICHESS_CLIENT_ID=chessunveiled.com
   COOKIE_SECURE=true
   ACME_EMAIL=YOUR_EMAIL@example.com
   GHCR_OWNER=YOUR_GITHUB_OWNER
   OPERATOR_NAME=
   OPERATOR_ADDRESS=
   OPERATOR_CONTACT_EMAIL=
   GITHUB_REPOSITORY_URL=https://github.com/YOUR_GITHUB_OWNER/chessunveiled
   ENV
   chmod 600 .env
   openssl rand -hex 32   # use the output for SECRET_KEY
   ```

   The deploy workflow places `docker-compose.prod.yml` and
   `deploy/Caddyfile` in this directory. `POSTGRES_PASSWORD` must not contain
   characters that break the Compose-generated URL unless you URL-encode them.
3. **Docker:** install Docker Engine + Compose plugin. Make the GHCR package
   public after the first workflow run, or log the server into GHCR
   (`docker login ghcr.io`).
4. **GitHub repository secrets:** add
   `HETZNER_HOST` (IP/DNS), `HETZNER_USER` (`root` or a deploy user with Docker
   access), `HETZNER_SSH_KEY` (private key), and optionally `HETZNER_PORT`
   (default `22`).
5. **First deploy:** push to `main`. GitHub Actions runs the PostgreSQL-backed
   suite, publishes
   `ghcr.io/<repo-owner>/chessunveiled:latest` and `:<commit-sha>`, copies the
   compose/Caddy files over SSH, pulls the exact SHA, starts the stack, polls
   `/api/healthz` for up to 30 seconds, prunes dangling images, and leaves Caddy
   to issue certificates automatically.

Caddy redirects `www` to the apex, enables zstd/gzip, serves the app with
security headers, and keeps the database off the host network. PostgreSQL data
and Caddy certificates live in named volumes.

### Updating and backups

Every push to `main` is a deployment. GitHub Actions deploys the exact commit
SHA. For backups, Hetzner’s optional automatic server backups cover the whole VM. A
logical database dump is still useful before major upgrades:

```bash
cd /opt/chessunveiled
docker compose -f docker-compose.prod.yml exec -T db \
  pg_dump -U chessunveiled chessunveiled | gzip > chessunveiled-$(date +%F).sql.gz
```

Restore logical dumps only into a clean database, or use Hetzner’s full-server
backup for disaster recovery. Stop the app before restoring and verify the
database before restarting Caddy.

## API overview

- `/api/auth/login`, `/callback`, `/me`, `/logout`, `DELETE /account`
- `/api/settings`, `/api/studies`, `/api/studies/importable`, `/api/studies/examples`, `/api/studies/sync`
- `/api/repertoire/position`, `/conflicts`, `/conflicts/dismiss`, `/conflicts/restore`, `/scope-entry`
- `/api/eval`, `/api/eval/cache-batch`, `/api/eval/contribute`
- `/api/explorer`
- `/api/analysis/gaps/start`, `/api/analysis/jobs/{id}`, `/api/analysis/snapshot`
- `/api/training/start`, `/{id}/move`, `/{id}/opponent-move`, `/hint`,
  `/prepare-review`, `/finish`
- `/api/puzzles/start`, `/{id}/ready`, `/{id}/move`, `/{id}/reveal`, `/speed-stats`
- `/api/game-check`, `/lichess`, `/study`
- `/api/healthz`, `/api/meta`, `/api/stats/public`

All mutating `/api` routes require `X-Requested-With: ChessUnveiled` or a
same-origin `Origin`, in addition to the SameSite=Lax session cookie.

## Contributing and security

Read `CONTRIBUTING.md` for the development workflow and `SECURITY.md` for
private vulnerability reporting. Use GitHub’s private security advisory flow
rather than a public issue for security reports.

## License

GPL-3.0-or-later. Chessground and Stockfish are GPL-3.0. See `LICENSE`.

Lichess is a separate service and is not affiliated with Chess Unveiled.
