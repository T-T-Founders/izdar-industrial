# IZDAR Industrial

Industrial data quality, source traceability and review tooling for environmental reporting workflows.

**Version:** 0.4.0-alpha — unified Next.js and FastAPI developer preview.

This is experimental software, NOT a certified MRV, CBAM, ETS, emissions accounting or governmental reporting system. It is not approved for production deployments or confidential industrial datasets.

## Implemented

- Authenticated workspace with admin, engineer and auditor roles, tenant-restricted facilities and two-hour bearer sessions.
- Bounded CSV upload (2 MiB, 5,000 records), schema and value checks, warning heuristics and per-row findings.
- Persistent PostgreSQL import history, raw-file SHA-256 digest, basic application-level audit log.
- Server-side import history filters by facility before pagination.
- Read-only historical file-snapshot quality analytics and same-facility import comparisons.
- Stored-file consistency verification and reproducible, unsigned Evidence JSON export.
- Responsive white/blue Russian web UI: login, dashboard, CSV import wizard, history, issue review, analytics and audit.
- Explicit, synthetic mock mode for UI demonstration without a backend.

## Local development: full stack

Requirements: Python 3.11+, Node 20+, Docker Desktop or Docker Compose, npm.

From the repository root, configure your own local secrets. Linux/macOS example:

    export IZDAR_DB_PASSWORD="your-strong-local-db-password"
    export IZDAR_DATABASE_URL="postgresql+psycopg://izdar:your-strong-local-db-password@localhost:5432/izdar"
    export IZDAR_LOGIN_HMAC_SECRET="$(python -c 'import secrets; print(secrets.token_urlsafe(48))')"
    docker compose up -d postgres
    python -m venv .venv
    source .venv/bin/activate
    pip install -r services/api/requirements-dev.txt
    export PYTHONPATH=services/api
    alembic -c services/api/alembic.ini upgrade head

Bootstrap one initial organization/admin/facility, using a private password:

    export IZDAR_BOOTSTRAP_TENANT_SLUG="demo-tenant"
    export IZDAR_BOOTSTRAP_TENANT_NAME="Demo Tenant"
    export IZDAR_BOOTSTRAP_FACILITY_CODE="DEMO_PLANT"
    export IZDAR_BOOTSTRAP_ADMIN_EMAIL="admin@example.invalid"
    export IZDAR_BOOTSTRAP_ADMIN_PASSWORD="replace-with-a-private-strong-password"
    python -m app.bootstrap
    uvicorn app.main:app --reload

On Windows PowerShell use the same commands but replace export VARIABLE=... with $env:VARIABLE="...", activate .venv\Scripts\Activate.ps1 and launch the backend. Keep the generated login HMAC secret stable, private and outside Git. These example passwords are placeholders, not actual credentials.

API: http://localhost:8000/docs

From another terminal:

    cd apps/web
    npm ci
    npm run dev

Web: http://localhost:3000

**The UI uses live FastAPI by default.** The configured URL defaults to http://localhost:8000. To explicitly configure the client, set NEXT_PUBLIC_API_MODE=live and NEXT_PUBLIC_API_BASE_URL=http://localhost:8000 before starting Next.js.

For a synthetic-only browser demo without the API, explicitly select MOCK mode:

    NEXT_PUBLIC_API_MODE=mock npm run dev

On Windows use $env:NEXT_PUBLIC_API_MODE="mock" then npm run dev. Mock login accepts a valid email and any eight-character password. This is NOT real authentication and mock data is not durable.

## Desktop installers and automatic GitHub Releases updates

A separate Electron desktop shell has been added under apps/desktop. It provides a Windows x64 NSIS installer (.exe), a universal macOS DMG + ZIP, and a background GitHub Releases updater. Signed installers are staged through the manual, approval-gated GitHub Actions workflow in .github/workflows/desktop-release.yml. The app loads the hosted Next.js IZDAR workspace over HTTPS; FastAPI and PostgreSQL are deployed independently, never included in the installer.

**Important:** no signed or publicly downloadable installer is available yet. Publication requires a real hosted HTTPS UI, Windows and Apple Developer signing/notarization credentials, and a separate PUBLIC binary-only distribution repository. The source repository remains private, and the client must never contain GitHub tokens.

See apps/desktop/README.md and docs/DESKTOP_RELEASES.md for the exact release setup and safe promotion sequence.

## Testing

    PYTHONPATH=services/api pytest -q services/api/tests
    cd apps/web
    npm ci
    npm test
    npm run typecheck
    npm run build

GitHub CI checks the PostgreSQL migration, Python tests, frontend TypeScript, frontend API-contract tests, Next.js build, and desktop security configuration tests. A true cross-process browser/PostgreSQL end-to-end test remains a separate quality gate.

## Repository layout

- apps/web — Next.js frontend, typed API adapter, synthetic mock and client tests.
- apps/desktop — Electron Windows/macOS desktop wrapper, update checks, native installer configuration and release security tests.
- services/api — FastAPI, SQLAlchemy, Alembic and backend tests.
- compose.yaml — loopback-only development PostgreSQL instance.
- docs/INTEGRATION.md — release integration notes and QA.
- docs/V03_BACKEND.md and docs/V032_ANALYTICS.md — documented backend contracts.
- data/synthetic — wholly fabricated sample measurements.

## Security and science limitations

No MFA, IP/distributed brute-force defense, independently immutable audit log, signed evidence, per-facility RBAC within a tenant, mature data residency controls or independent penetration test. Emission-related values are CSV import *snapshots*, not validated totals for reporting periods; do not sum snapshots as if they were disjoint periods. Evidence Pack is unsigned and cannot prove tamper resistance against privileged operators.

Never commit credentials or client plant readings. No open-source license is granted. All rights reserved by their respective rights holders.
