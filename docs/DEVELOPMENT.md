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

To launch the persistent [synthetic demo profile](DEMO.md), run
`npm start -- --demo` from `apps/desktop`. The similarly named `npm run demo`
is a developer-only, throwaway Home screen scene, not the seeded database.

For a headless smoke test use `node --test test/getting-started.test.cjs`.
It verifies [first-import.csv](../data/synthetic/first-import.csv) with a
fresh workspace for `KZ-DEMO-A`, including a close and reopen. The older
`observations.csv` contains **two facilities** and is not suitable for a
single-facility import. A mixed-facility rejection is intentional.

## API development

Requires Python 3.11+, PostgreSQL (the local Compose example uses 16)
and, for the database command below, Docker Compose v2. Run from the repository
root in Bash. This is a **fresh, synthetic development database**, not a
migration or recovery procedure for an existing deployment. Use a dedicated
development port and data volume. For an existing test installation load its
own saved secrets instead.

1. Create a virtual environment and install the locked dependencies.

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install --require-hashes -r services/api/requirements-dev.lock
export PYTHONPATH=services/api
```

2. Generate **three independent random secrets** (for example, with a
password manager, 64 hex characters each). Keep them private and stable
across restarts. Use a URL-safe database password. The database volume
retains its initial password, and replacing the MFA key can lock users out.
The prompts keep values out of shell history. Do not enable shell tracing.

```bash
read -rsp 'Development DB password: ' IZDAR_DB_PASSWORD; echo
read -rsp 'Login HMAC secret: ' IZDAR_LOGIN_HMAC_SECRET; echo
read -rsp 'MFA encryption key: ' IZDAR_MFA_ENCRYPTION_KEY; echo
export IZDAR_DB_PASSWORD IZDAR_LOGIN_HMAC_SECRET IZDAR_MFA_ENCRYPTION_KEY
export IZDAR_DATABASE_URL="postgresql+psycopg://izdar:${IZDAR_DB_PASSWORD}@127.0.0.1:5432/izdar"
docker compose up -d --wait postgres
alembic -c services/api/alembic.ini upgrade head
alembic -c services/api/alembic.ini current
```

With a standalone local PostgreSQL instance, skip Compose and use the URL
of a dedicated empty development database with schema creation privileges.
Confirm Alembic reports `(head)` before continuing.

3. Create one synthetic tenant, administrator and facility **once**. Choose
a separate, single-line private password of 12–256 characters for the
administrator. Spaces at either end count: `IFS=` keeps Bash from silently
removing them. An existing tenant is never overwritten.

```bash
(
  export IZDAR_BOOTSTRAP_TENANT_SLUG=qa-synthetic
  export IZDAR_BOOTSTRAP_TENANT_NAME="Synthetic local QA"
  export IZDAR_BOOTSTRAP_ADMIN_EMAIL=admin@example.test
  export IZDAR_BOOTSTRAP_FACILITY_CODE=KZ-DEMO-A
  IFS= read -rsp 'New synthetic admin password: ' IZDAR_BOOTSTRAP_ADMIN_PASSWORD || exit 1; echo
  export IZDAR_BOOTSTRAP_ADMIN_PASSWORD
  python -m app.bootstrap
)
```

4. Start the API in this shell. In another terminal check
[the local health endpoint](http://127.0.0.1:8000/health), then follow
[Web](#web). To restart later, restore the environment from steps 1–2,
reuse the same secrets and database, and skip bootstrap.

```bash
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Never commit secrets, customer observations or production certificates.
Configure `IZDAR_TRUSTED_PROXIES` and forwarded-header handling only for an
approved reverse-proxy deployment. See the [API contract](V03_BACKEND.md)
and [API MFA guide](API_MFA.md) for enrollment, recovery and revocation.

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

From a second terminal at the repository root, with the API running:

```bash
cd apps/web
npm ci
npm test
npm run typecheck
npm run build
npm run start -- --hostname 127.0.0.1 --port 3000
```

At [http://127.0.0.1:3000](http://127.0.0.1:3000) sign in with
`admin@example.test`, the chosen admin password and organization
`qa-synthetic`. In the new import flow select `KZ-DEMO-A` and upload
[first-import.csv](../data/synthetic/first-import.csv). Expect three
measurements, 4 kg CO2 and 0.25 kg SO2. Open the saved report. Uploading
the same file again for this facility should produce a duplicate, not
another import. Browser and Desktop do not share a database.

For hot reload use `npm run dev -- --hostname 127.0.0.1` instead of building
and starting the production bundle. The default API base is
`http://localhost:8000`; set `NEXT_PUBLIC_API_BASE_URL` **before** building
if you need to use `http://127.0.0.1:8000` explicitly. For different Web
origins, configure `IZDAR_CORS_ORIGINS` on the API to match them.

Web supports the TOTP/recovery challenge for enrolled accounts; enrollment
is API-only. Bearer tokens are held in memory. A page reload requires a new
login, not a new bootstrap. `NEXT_PUBLIC_API_MODE=mock` is an explicit
development-only demonstration with no authentication; do not use it in a
production build. See the [Web guide (RU)](../apps/web/README.md).

## Quality and releases

Run checks locally before requesting hosted work. From the repository
root with both npm installations, the Python environment and a dedicated
**test** PostgreSQL database, not a production or shared workspace:

```bash
npm --prefix apps/desktop run check
npm --prefix apps/desktop test
npm --prefix apps/web run lint
npm --prefix apps/web test
npm --prefix apps/web run build
export PYTHONPATH=services/api
python scripts/check-migration-manifest.py
python scripts/check-archive-imports.py
python scripts/check-validator-parity.py
IZDAR_REQUIRE_DESKTOP_PARITY=1 pytest -q -rs -n 2 --dist loadgroup services/api/tests
python -m services.gateway.tests.ci_run
node services/gateway/tests/desktop-handoff.cjs
```

The test database account needs permission to create and drop isolated
schemas. Check the skip reasons: SQLite-only coverage does not validate
PostgreSQL concurrency or migrations. Installed upgrade/recovery, signing
and interactive accessibility checks still require the target platform.

The main test workflows are path-filtered: `ci-desktop.yml` (Desktop unit tests, Linux Electron UI
smokes, unpacked Windows packaging check), `ci-api.yml` (lint/types, API
tests on SQLite, API/Desktop parity, golden corpus, archive closure, Linux
gateway) and `ci-web.yml`. `nightly-integrity.yml` runs the PostgreSQL
migrations and suite, the cross-engine differential, the API and Desktop
mutation checks, dependency audits and the Windows gateway/Desktop tests;
scheduled runs are skipped when nothing was committed. A preview build can
opt into the full suite; do not assume a preview ran it. Windows install/upgrade/restore QA
(`desktop-package-smoke.yml`) runs weekly and on demand; an unsigned QA
Setup.exe is built on `v*` tags or on demand by `desktop-build-win.yml`
(Linux container with wine by default, Windows runner as fallback; pass
`-c.compression=store` for faster QA builds). The CodeQL workflow is not path-filtered: on public
repositories it can run even for documentation-only pull requests. Do not
cite a result without checking the actual run and commit. Third-party GitHub Actions are pinned to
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
