# Development and testing

Engineering setup instructions are maintained here so the repository front
page can focus on the product. **Use synthetic datasets only.**

**Official website:** https://izdar.org

## Offline Desktop

Requirements: Node.js **22.16+** and npm (CI uses the version in `.nvmrc`;
`apps/desktop/.npmrc` sets `engine-strict`, so older Node fails `npm ci`).
No server, Python or PostgreSQL is required to run the desktop application.

```bash
cd apps/desktop
npm ci
npm test
npm run check
npm start
```

To launch a separate synthetic demo profile, pass `--demo` to Electron or
the installed executable. See [Demo guide](DEMO.md).

## API development

Requirements: Python 3.11+, PostgreSQL and optional Docker Compose.
These values are **examples**; generate your own strong private secrets.

```bash
export IZDAR_DB_PASSWORD="replace-with-a-private-password"
export IZDAR_DB_RUNTIME_PASSWORD="replace-with-another-private-password"
export IZDAR_LOGIN_HMAC_SECRET="replace-with-a-secret-of-at-least-32-characters"
export IZDAR_MFA_ENCRYPTION_KEY="replace-with-an-independent-key-of-at-least-32-characters"
docker compose up -d postgres
python -m venv .venv
source .venv/bin/activate
pip install --require-hashes -r services/api/requirements-dev.lock
export PYTHONPATH=services/api
# Migrations run as the owner (izdar) ...
IZDAR_DATABASE_URL="postgresql+psycopg://izdar:$IZDAR_DB_PASSWORD@localhost:5432/izdar" \
  alembic -c services/api/alembic.ini upgrade head
# ... the API as izdar_runtime, a member of izdar_app that does not own the tables.
export IZDAR_DATABASE_URL="postgresql+psycopg://izdar_runtime:$IZDAR_DB_RUNTIME_PASSWORD@localhost:5432/izdar"
uvicorn app.main:app --reload
```

**Database roles.** The append-only triggers bind only roles that do not own the
tables, so the API refuses to start as a superuser or table owner. Revision
`20261110_0013` creates the group role `izdar_app` (NOLOGIN) and grants it what the
API needs in the migrated schema. `compose.yaml` creates the login role
`izdar_runtime` in `izdar_app` on a fresh volume (`ops/postgres/10-runtime-role.sh`).
For an existing database, run once as a privileged role:
`CREATE ROLE izdar_runtime LOGIN PASSWORD '...' IN ROLE izdar_app;` (after the
migration, or create `izdar_app NOLOGIN` first if the migrating role lacks
CREATEROLE). Set `IZDAR_ALLOW_OWNER_DB_ROLE=1` only for throwaway local databases;
the test suite sets it because it migrates and serves from one role.

Never commit secrets, customer observations or production certificates.
Configure `IZDAR_TRUSTED_PROXIES` and forwarded-header handling for an
approved reverse-proxy deployment. Follow [API MFA guide](API_MFA.md)
for enrollment, recovery, concurrency, key custody and revocation.

For admin bootstrapping, use [the API setup documentation](V03_BACKEND.md)
with a fresh synthetic tenant and a private password.

The interactive API docs (`/docs`, `/redoc`, `/openapi.json`) are **disabled by
default**. For local development only, start the API with `IZDAR_ENABLE_DOCS=1`
to serve them at `http://localhost:8000/docs`.

**PostgreSQL only.** The API refuses to start with a non-PostgreSQL
`IZDAR_DATABASE_URL`: one-time-code consumption and login throttling depend on
PostgreSQL row and advisory locks, which SQLite does not provide. Run
`docker compose up -d postgres` before `pytest`; the PostgreSQL-only concurrency
tests then execute instead of being skipped. The test suite alone sets
`IZDAR_ALLOW_SQLITE_TESTS=1` (see `services/api/tests/conftest.py`) to run its
SQLite parametrization; never set it for a real deployment.

**Connection pool.** Each API process keeps its own PostgreSQL pool; malformed
values stop startup:

| Variable | Default | Meaning |
| --- | --- | --- |
| `IZDAR_DB_POOL_SIZE` | 10 | Connections kept open (integer, at least 1) |
| `IZDAR_DB_MAX_OVERFLOW` | 20 | Extra connections opened under load (integer, 0 or more) |
| `IZDAR_DB_POOL_TIMEOUT` | 10 | Seconds a request waits for a free connection (positive number) |

A request holds one connection from authentication until it answers, and the
synchronous endpoints run in a 40-thread pool, so size + overflow of about 30–40
per process avoids queueing. Keep (size + overflow) × number of API processes
below PostgreSQL `max_connections` (default 100), leaving room for migrations and
administration. When no connection frees up within the timeout, or a transaction
loses a lock or serialization race (SQLSTATE 40001, 40P01 or 55P03, e.g. under a
`lock_timeout`), the API answers **503 with `Retry-After: 5`** and nothing from
that request is stored; clients should retry. Other database errors remain 500.

### How migrations are tested (SQLite versus PostgreSQL)

`alembic upgrade head` **cannot run on SQLite**: revision 0004 (and 0008) create
PL/pgSQL functions and triggers, so the chain stops at the baseline before any
later revision is reached. The suite therefore does not replay the chain on SQLite:

- **API tests (SQLite parametrization)** build the schema from the models with
  `Base.metadata.create_all` (`tests/conftest.py`). Guards that PostgreSQL gets from
  migrations are given to SQLite by the models themselves, e.g. the `audit_events`
  append-only triggers (`after_create` DDL in `app/models.py`).
- **Single-revision tests** apply one revision's `upgrade()` / `downgrade()` to a
  table shaped like the earlier revisions leave it, through
  `alembic.operations.Operations` on a SQLite connection: revision 0010
  (`test_tenant_email_migration.py`) and revision 0011
  (`test_audit_chain.py`: deterministic backfill of the audit hash chain, triggers,
  downgrade/upgrade round trip). They prove the revision's own logic, not the chain.
- **The full chain runs only on PostgreSQL.** CI runs
  `alembic -c services/api/alembic.ini upgrade head` against PostgreSQL before the
  tests, and when `IZDAR_DATABASE_URL` is a PostgreSQL URL the `workspace` fixture
  builds each test schema with the real migrations (`command.upgrade(config, "head")`)
  and the PostgreSQL-only tests (row locks, trigger checks, parallel appends) run
  instead of being skipped. PostgreSQL-specific statements of a revision (for example
  `ALTER TABLE ... DISABLE TRIGGER` during the 0011 backfill) are therefore verified
  only there.
- Revisions with a data backfill (0011) cannot be rendered with `alembic --sql`.

Alembic revisions are frozen: never edit an existing file in
`services/api/alembic/versions/`. Add a new revision and append its SHA-256 to
`services/api/alembic/migrations-sha256.json` (`python scripts/check-migration-manifest.py --write`
prints the manifest); CI fails on any edited, removed or unlisted revision.

## Web

```bash
cd apps/web
npm ci
npm test
npm run typecheck
npm run build
npm run dev
```

Web connects to FastAPI in live mode. `NEXT_PUBLIC_API_MODE=mock` is
for synthetic UI demonstrations only and **does not authenticate users**.
Although the API supports authenticator-app TOTP, the Web UI has no
corresponding complete second-factor sign-in screen.

## Quality and releases

CI is split by area and path filtered, so a documentation-only pull request
starts no jobs: `ci-desktop.yml` (Desktop unit tests, Linux Electron UI
smokes, unpacked Windows packaging check), `ci-api.yml` (lint/types, API
tests on SQLite, API/Desktop parity, golden corpus, archive closure, Linux
gateway) and `ci-web.yml`. `nightly-integrity.yml` runs the PostgreSQL
migrations and suite, the cross-engine differential, the API and Desktop
mutation checks, dependency audits and the Windows gateway/Desktop tests;
scheduled runs are skipped when nothing was committed, and release workflows
call it before building. Windows install/upgrade/restore QA
(`desktop-package-smoke.yml`) runs weekly and on demand; an unsigned QA
Setup.exe is built on `v*` tags or on demand by `desktop-build-win.yml`
(Linux container with wine by default, Windows runner as fallback; pass
`-c.compression=store` for faster QA builds). A CodeQL workflow
is configured, but it is skipped while the repository is private (code
scanning there requires GitHub Advanced Security); do not cite CodeQL
results until it actually runs. Third-party GitHub Actions are pinned to
full commit SHAs.

### Branch protection

Not currently enforced by the platform on this plan; the intended rulesets
(repository settings, applied by an owner) are: pull request required with
at least one approval from a non-author; no force pushes or
branch deletion on `main` and `release/izdar-1.0`; protected `v*` tags
(no update or delete). Until then these are project policy and an author
does not merge their own pull request without a second reviewer.
The CI workflows are path filtered and a skipped workflow reports no status,
so do not make `CI / Desktop`, `CI / API` or `CI / Web` required checks
as-is: a pull request outside their paths would wait forever. Reviewers
confirm the workflows that the change triggered are green (and, for
integrity-sensitive changes, a manual `Nightly integrity` run on the head).

Follow [Desktop release guide](DESKTOP_RELEASES.md). Green automation
does not constitute regulatory approval, real electronic signing or
authorization to process industrial production data.
