# IZDAR Industrial

Industrial data quality, source traceability and review tooling for environmental reporting workflows.

**Versions:** Desktop v1.0.0 engineering preview (offline, local-first); Web v0.5.0-alpha and API v0.4.1-alpha (separate, server-based development preview).

This is experimental software, NOT a certified MRV, CBAM, ETS, emissions accounting or governmental reporting system. It is not approved for production deployments or confidential industrial datasets.

## Implemented

- Authenticated workspace with admin, engineer and auditor roles, tenant-restricted facilities and two-hour bearer sessions.
- Bounded CSV upload (2 MiB, 5,000 records), schema and value checks, warning heuristics and per-row findings.
- Persistent PostgreSQL import history, raw-file SHA-256 digest, basic application-level audit log.
- Server-side import history filters by facility before pagination.
- Read-only historical file-snapshot quality analytics and same-facility import comparisons.
- Stored-file consistency verification and reproducible, unsigned Evidence JSON export.
- Responsive web UI in Russian, Kazakh and English with light/dark themes: login, overview, file upload, files, issue review, analytics and audit. Desktop has the same languages and themes. Design rules: docs/design/DESIGN.md. Screenshots in apps/web/docs/screenshots predate this redesign.
- Explicit, synthetic mock mode for UI demonstration without a backend.

## Local development: full stack

Requirements: Python 3.11+, Node 20+, Docker Desktop or Docker Compose, npm.

From the repository root, configure your own local secrets. Linux/macOS example:

    export IZDAR_DB_PASSWORD="your-strong-local-db-password"
    export IZDAR_DATABASE_URL="postgresql+psycopg://izdar:your-strong-local-db-password@localhost:5432/izdar"
    export IZDAR_LOGIN_HMAC_SECRET="$(python -c 'import secrets; print(secrets.token_urlsafe(48))')"
    export IZDAR_MFA_ENCRYPTION_KEY="$(python -c 'import secrets; print(secrets.token_urlsafe(48))')"
    # Behind a reverse proxy, list the proxy addresses/CIDRs so login throttling sees client IPs,
    # not one shared proxy IP for every user. Leave unset when clients connect directly.
    # export IZDAR_TRUSTED_PROXIES="127.0.0.1,10.0.0.0/8"
    docker compose up -d postgres
    python -m venv .venv
    source .venv/bin/activate
    pip install --require-hashes -r services/api/requirements-dev.lock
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

## Offline Windows/macOS workstation — 1.0 engineering preview

The desktop application is now a STANDALONE offline workstation, not a remote web wrapper. It runs a bundled UI and stores company and site records, original CSV bytes, row validation findings and import history in an SQLite file under the operating system's userData directory, outside the installation. No domain, HTTPS backend, Python, Postgres or Docker is required to use the desktop application.

Data file: Electron app.getPath('userData') / izdar-data.sqlite. Typical Windows: %APPDATA%/@izdar/desktop/izdar-data.sqlite. Typical macOS: ~/Library/Application Support/@izdar/desktop/izdar-data.sqlite. The exact location is shown inside the application.

Daily backups are created before the first write, users can export a full SQLite backup manually, and an additional mandatory pre-update backup is created BEFORE applying an auto-downloaded update. Schema migrations must preserve historical imports; unknown newer schemas are rejected without writing. Data remains on the computer when the signed app binary is updated.

Desktop development requires Node 22.16+ (Web development uses its separate Node requirement). Developer run: cd apps/desktop && npm ci && npm test && npm start. See apps/desktop/README.md and docs/DESKTOP_RELEASES.md.

Download Windows/macOS installers from **[GitHub Releases](https://github.com/kandykbayevtagir-wq/izdar-industrial/releases)**. The preview channel publishes unsigned Windows x64 Setup.exe and universal Intel/Apple Silicon macOS DMG/ZIP with checksums and exact source/build provenance; preview installers have automatic updates disabled. Signed/notarized releases remain a separate credential-gated workflow. See [release instructions](docs/DESKTOP_RELEASES.md). User data is never uploaded.

The 1.0 Desktop adds explicit period/source semantics, versioned Core calculations
and closure, traceable internal report drafts, inactive financial scenarios,
internal approval packets, interval forecasts and manual read-only gateway evidence
intake. RU/KK/EN work routes preserve the selected site and period. Legal forms,
actual electronic signatures and equipment writes are not enabled by these tools.
See [implementation progress and external gates](docs/IZDAR_1_0_PROGRESS.md).
The release kit also includes a standalone gateway (Python 3.11+) and npm SBOM;
Desktop itself still requires neither Python nor a server.

Security caveat: the desktop SQLite database and backups are not encrypted by the app. Enable FileVault/BitLocker and restrict OS account access. The alpha lacks per-employee RBAC, cross-device sync, independent penetration testing and regulator-certified calculations. Do not use live confidential plant data before a controlled security review.

## Existing server-based edition (separate)

Next.js, FastAPI and PostgreSQL remain in this repo for optional web development. They are not used by the offline desktop. These databases do not automatically synchronize.

## Testing

    PYTHONPATH=services/api pytest -q services/api/tests
    cd apps/web
    npm ci
    npm test
    npm run typecheck
    npm run build

GitHub CI checks the PostgreSQL migration, Python tests, frontend TypeScript, frontend API-contract tests, Next.js build, and offline desktop CSV/persistence/restart tests. A true cross-process browser/PostgreSQL end-to-end test remains a separate quality gate.

## Repository layout

- apps/web — Next.js frontend, typed API adapter, synthetic mock and client tests.
- apps/desktop — standalone offline Electron UI, local SQLite, CSV validator, backups and signed installer pipeline.
- services/api — FastAPI, SQLAlchemy, Alembic and backend tests.
- compose.yaml — loopback-only development PostgreSQL instance.
- docs/INTEGRATION.md — release integration notes and QA.
- docs/V03_BACKEND.md and docs/V032_ANALYTICS.md — documented backend contracts.
- data/synthetic — wholly fabricated sample measurements.

## Security and science limitations

No MFA, IP/distributed brute-force defense, independently immutable audit log, signed evidence, per-facility RBAC within a tenant, mature data residency controls or independent penetration test. Emission-related values are CSV import *snapshots*, not validated totals for reporting periods; do not sum snapshots as if they were disjoint periods. Evidence Pack is unsigned and cannot prove tamper resistance against privileged operators.

Never commit credentials or client plant readings. No open-source license is granted. All rights reserved by their respective rights holders.
