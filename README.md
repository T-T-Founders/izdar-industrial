# IZDAR Industrial

An experimental industrial data-integrity platform for plant CSV quality review, traceable imports and environmental reporting preparation. **Not** a certified emissions, MRV, CBAM, ETS or government filing solution.

## Development status

**v0.3.2 Historical Analytics:** backend-only, read-only snapshots and comparison of CSV imports from the same tenant/facility. Adds APIs for historical quality trends; existing JSON response contracts remain unchanged. No frontend modifications. Read docs/V032_ANALYTICS.md before integrating.

**v0.3.1 Security & Reliability** adds identifier-level login throttling, tenant-scoped stored-import integrity verification and a deterministic **unsigned** Evidence Manifest. The contract of the existing frontend/API endpoints is unchanged. Frontend work is owned by a separate developer in Issue #9.

- **v0.3 backend (this repository):** PostgreSQL-ready import history, Argon2id login, 2-hour hashed opaque bearer sessions, tenant-scoped facilities/imports, roles (admin/engineer/auditor), row-level validation, basic activity audit.
- **v0.3 frontend:** in development separately under GitHub Issue #9. The current Next.js page is still the v0.2 demo, and does not yet log in or open persistent history.
- **Production-readiness:** not achieved. Do not expose the API publicly or process real customer data.

## Run the v0.3 backend locally

Requirements: Python 3.11+, Docker Desktop/Compose, Node 20+ for existing web UI.

Start PostgreSQL with your own strong local database password:

    export IZDAR_DB_PASSWORD='your-chosen-local-password'
    docker compose up -d postgres
    export IZDAR_DATABASE_URL='postgresql+psycopg://izdar:your-chosen-local-password@localhost:5432/izdar'
    export IZDAR_LOGIN_HMAC_SECRET="$(python -c 'import secrets;print(secrets.token_urlsafe(48))')"

Set up Python from the repository root:

    python -m venv .venv
    source .venv/bin/activate
    pip install -r services/api/requirements-dev.txt
    export PYTHONPATH=services/api
    alembic -c services/api/alembic.ini upgrade head

On Windows PowerShell: activate .venv\Scripts\Activate.ps1, set $env:IZDAR_DATABASE_URL and generate a persistent secret with `$env:IZDAR_LOGIN_HMAC_SECRET = python -c "import secrets; print(secrets.token_urlsafe(48))"`. Keep the secret in a local operator-managed secret store, not in Git. Losing/rotating the HMAC secret invalidates the association with existing attempt counters. Restart the API after changing it.

Bootstrap **one initial tenant, admin and facility** using the CLI (there is no open registration route):

    export IZDAR_BOOTSTRAP_TENANT_SLUG='example-plant'
    export IZDAR_BOOTSTRAP_TENANT_NAME='Example Plant (demo)'
    export IZDAR_BOOTSTRAP_FACILITY_CODE='DEMO_PLANT'
    export IZDAR_BOOTSTRAP_ADMIN_EMAIL='admin@example.invalid'
    export IZDAR_BOOTSTRAP_ADMIN_PASSWORD='choose-a-strong-unique-password'
    python -m app.bootstrap
    uvicorn app.main:app --reload

Bootstrap intentionally refuses to overwrite an existing tenant. No example password is a credential and no users are created automatically during app startup.

API documentation: http://localhost:8000/docs

Start the existing v0.2 frontend from another terminal:

    cd apps/web
    npm install
    npm run dev

The old "validate synthetic sample" button uses the deliberately unauthenticated legacy endpoint, which is **disabled by default** in v0.3. For a private/local synthetic demo only, start the API with IZDAR_ENABLE_PUBLIC_DEMO=1. Never enable that flag on a public deployment.

## API contract for parallel frontend work

All endpoints except /health and the explicitly enabled demo validator require Authorization: Bearer <access_token>. See docs/V03_BACKEND.md for request/response details.

| Method | Endpoint | Access |
| --- | --- | --- |
| POST | /api/v1/auth/login | Public login; returns bearer token, expiry and user |
| GET | /api/v1/auth/me | Authenticated user |
| POST | /api/v1/auth/logout | Authenticated user; revokes their sessions |
| GET | /api/v1/facilities | Any authenticated user (same tenant only) |
| POST | /api/v1/imports | admin / engineer; multipart file + facility_id |
| GET | /api/v1/imports | Any authenticated user, paginated, tenant scoped |
| GET | /api/v1/imports/{id} | Any authenticated user, tenant scoped |
| GET | /api/v1/imports/{id}/integrity | Any authenticated user, tenant scoped |
| GET | /api/v1/imports/{id}/evidence | Any authenticated user; unsigned manifest, only when consistency verified |
| GET | /api/v1/audit | admin / auditor, tenant scoped |
| GET | /api/v1/facilities/{facility_id}/analytics | Any authenticated user, tenant-scoped CSV import snapshots |
| GET | /api/v1/imports/{id}/compare?against={other_id} | Any authenticated user, compares two imports from the same facility |
| POST | /api/v1/validate | Local synthetic demo only, default disabled |

CSV schema is unchanged from v0.2: observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status. The facility_id multipart field is a database UUID; all CSV facility_id cells must equal the chosen facility's **code**. Maximum 2 MiB and 5000 CSV rows. A duplicate exact file (same SHA-256, same tenant + facility) is refused with HTTP 409.

**Important:** historical analytics compare uploaded file snapshots, NOT actual plant emissions over nonoverlapping periods. Time stamps in snapshots are import timestamps. Never sum snapshots across uploads: data may overlap, vary in scope and include different counts. Missing indicators are represented as nulls in comparisons rather than silently assuming zero. The new API endpoints are optional and do not need to be used by the parallel frontend developer.

## Test and CI

    PYTHONPATH=services/api pytest -q services/api/tests

GitHub Actions runs Python tests, PostgreSQL migration smoke test, and web typecheck/build. The backend test fixtures use disposable SQLite to verify tenant isolation, roles, throttling and stored-data tamper detection; the CI migration smoke test uses temporary PostgreSQL. Prune obsolete failed-attempt records periodically with `PYTHONPATH=services/api python -m app.prune_login_attempts` in an authorized operator environment. The automatic retention period for failed-attempt records is not yet configured; the CLI deletes records older than one day.

## Known limitations and scope

- Session bearer tokens are returned to the client, and must be held **in memory** by the current frontend; do not persist them in localStorage.
- Login throttling covers an account identifier only (5 failed attempts per 15 minutes), not IPs or distributed credential-spraying; it can be abused to temporarily deny an account's login. Still missing: MFA, password reset, reverse proxy limits, full encryption-at-rest controls, retention policies and regulatory validation.
- Raw CSV files (at most 2 MiB) are stored as bytes in the development DB; production should use customer-approved encrypted object storage.
- The audit log is application-level, not cryptographically tamper-proof or independently attested.
- One user belongs to one tenant; cross-tenant memberships and access administration UI are not yet supported.
- The software must be security reviewed before any public or real industrial deployment.

No open-source license is granted. All rights reserved by the respective rights holders.
