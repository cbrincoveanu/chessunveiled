# Contributing

Thanks for helping improve Chess Unveiled. The project is GPL-3.0-or-later and
welcomes focused bug fixes, tests, documentation, and accessibility work.

## Ground rules

- No server-side chess engine. Non-Cloud evaluation runs in the browser with the
  bundled Stockfish WASM worker.
- Every user-owned database query or in-memory record must be scoped by
  `user_id`. Shared caches are keyed only by position.
- Canonical four-field FENs from `normalize_fen()` are the keys for repertoire
  nodes, caches, and stats.
- Do not weaken authentication, CSRF, token encryption, or eval-cache poisoning
  protections.
- Keep the multi-user schema and Docker/Caddy deployment architecture intact.

## Development

```bash
cp .env.example .env
docker compose up -d db
export DATABASE_URL="postgresql://chessunveiled:YOUR_DB_PASSWORD@127.0.0.1:55432/chessunveiled"

python -m pip install -r backend/requirements-dev.txt
alembic upgrade head
PYTHONPATH=backend uvicorn app.main:app --reload --port 8000
```

In a second terminal:

```bash
cd frontend
npm ci
npm run dev
```

The backend test suite uses real PostgreSQL and fake Lichess boundaries, so it
never makes external network calls.

## Before opening a pull request

```bash
PYTHONPATH=backend pytest -v backend/tests
cd frontend
npm test -- --run
npm run build
```

Also verify:

```bash
test -s dist/engine/stockfish.js
test -s dist/engine/stockfish.wasm
```

Update `frontend/src/types.ts` and `frontend/src/api.ts` whenever an API shape
changes. Add a regression test for every bug fix.

## Pull requests

Keep commits focused and describe the user-visible behavior and test coverage.
Do not include `.env`, database dumps, personal data, or generated build output.
By contributing, you agree that your changes are licensed under
GPL-3.0-or-later.

## Dependency updates

Dependabot groups minor and patch updates. Major updates are reviewed one at a
time and should never be merged with `--legacy-peer-deps`. In particular, Vite
and `@vitejs/plugin-react` must move to adjacent major versions together.

## Release checklist

1. Update `CHANGELOG.md` and the application/frontend version.
2. Run Alembic `upgrade head → downgrade base → upgrade head` on a clean database.
3. Run backend tests, frontend tests, and the production build.
4. Verify `stockfish.js` and `stockfish.wasm` exist in `frontend/dist/engine/`.
5. Build the Docker image and confirm `/api/healthz` reports a healthy database.
6. Deploy, then smoke-test Lichess login, study import, sparring, a Tactics puzzle,
   Overview/Gap Finder, and one Analysis flow.
7. Confirm a recent database backup exists before tagging the release.
8. Create the `v1.0.0` tag (for example `git tag -a v1.0.0 -m "Chess Unveiled v1.0.0"`)
   and push it only after the deployed release passes the smoke test.
