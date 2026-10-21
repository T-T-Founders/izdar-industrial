# Integration and QA — current preview

The Industrial Data Hub development branch adds an optional, Desktop-only local
folder handoff. Producers should close/flush a temporary file and atomically
rename it to CSV/XLSX in an explicitly approved folder. Monitoring runs only while
Desktop is open; unknown mappings/revisions require review. See
[the handoff and recovery contract](INDUSTRIAL_DATA_HUB.md). This does not change
the HTTP API or add Desktop/server synchronization.
[Named import profiles](NAMED_IMPORT_PROFILES.md) provide facility-scoped,
explicitly validated mapping reuse; changed/ambiguous formats require review. Gateway JSON remains on its
existing explicit review/import path until a separate queue-handoff slice.

Desktop is offline; Web uses real FastAPI by default and explicit synthetic mock mode for demonstrations. Web 0.5.0-alpha with API 0.4.1-alpha and Desktop 0.7.0 are separate products without database synchronization.

## Contract summary

All endpoints except login, health and optional local synthetic validator require a bearer session token.

- POST /api/v1/auth/login: opaque token, expiry and user.
- GET /api/v1/facilities: tenant-restricted facilities.
- POST /api/v1/imports: CSV file plus facility_id DB UUID; CSV facility_id column must match the selected facility CODE.
- GET /api/v1/imports?limit=20&offset=0&facility_id=UUID: optional facility ID; server restricts before pagination and returns filtered total; foreign sites return 404.
- GET /api/v1/imports/{id}: row-level report, issues and measurement details.
- GET /api/v1/imports/{id}/integrity: SHA-256 plus source revalidation checks.
- GET /api/v1/imports/{id}/evidence: deterministic unsigned manifest, 409 when integrity fails.
- GET /api/v1/facilities/{id}/analytics?limit=24: bounded per-import quality snapshots.
- GET /api/v1/imports/{id}/compare?against=OTHER_ID: same-facility file-snapshot comparison, NOT certified reporting-period emissions.
- GET /api/v1/audit: tenant-restricted activity for admin/auditor.

## Suggested manual QA in live mode

1. Start PostgreSQL, apply migrations, configure IZDAR_LOGIN_HMAC_SECRET, bootstrap admin and facility, start FastAPI.
2. Start the frontend with live mode (the default). Incorrect credentials return 401, repeated attempts eventually produce 429. Log in with the bootstrap credentials.
3. Check that the user sees only their tenant's facilities, with a correct selected facility.
4. Import a synthetic CSV with facility_id column matching the selected facility code. Inspect row findings and highlighted records.
5. Open the report, verify stored-file integrity, export unsigned Evidence JSON after checks pass. Mock mode must clearly state that cryptographic verification is unavailable.
6. Upload a different file for the same facility, inspect the history and analytics comparison, and verify that file-snapshot differences are not labeled as legally verified emissions trends.
7. Check that facility history pagination/counts are server-scoped. Auditor cannot import. Foreign tenant cannot access facilities, reports, comparisons or evidence.
8. Run backend tests, frontend tests, typecheck and build. Confirm GitHub CI passes.

## Limitations

This repo is an engineering prototype, not approved for confidential customer datasets. The frontend-to-live-backend browser flow is not yet covered by an automated full-stack E2E suite; frontend contract tests verify request paths and bearer headers, while backend tests verify authorization and SQL behavior. CI runs HTTP behavioral tests on both SQLite and fully migrated, isolated PostgreSQL schemas, including parallel ingestion/corrections and advisory login locks. Cross-platform golden fixtures check the actual Python/Desktop/TypeScript engines. Professional security assessment, production secrets management, malware scanning and industrial calculation validation are still required.

## XLSX, ПЭК and telemetry integration

- `POST /api/v1/imports` accepts multipart CSV **or XLSX**. Web/desktop file pickers allow both. The existing eight-field schema, row-quality report and role/tenant checks remain in place; the report's source hash is the uploaded workbook hash.
- `POST /api/v1/imports/telemetry` accepts bounded JSON from an explicitly configured upstream sender. It imports observations; it sends no commands or writes back to АСМ/1С. Authenticate with the existing bearer session and an admin/engineer role. `facility_id` must be owned by the user's tenant; foreign/unknown facilities return 404, auditors receive 403.
- Idempotency key scope is `(tenant_id, facility_id, source_system, external_batch_id)`. First acceptance returns **201**. Repeating identical canonical JSON returns **200**, the same import ID and its **current remediated report**, with no second import/audit creation. Reusing the key with another package returns **409**. Without a key, an exact duplicate returns 409. Facility row locking and a database unique constraint protect concurrent PostgreSQL ingestion. This feature does not create per-user site grants inside a tenant; that remains a separate authorization feature.
- `GET /api/v1/imports/{id}/export?format=xlsx|csv` returns a binary attachment to an authenticated user, including auditors. Export verifies integrity afresh and records `pek.exported`. Cross-tenant IDs return 404; inconsistency returns 409. Web downloads use bearer-authenticated fetch, not a public link. Desktop saves through a trusted, guarded IPC method and OS save dialog; no arbitrary path/write primitive reaches the renderer.
- Apply Alembic through `20261014_0006` before launching the API. Desktop creates a separate pre-upgrade snapshot and upgrades existing files to schema v5, preserving original bytes, legacy rulesets and ledger triggers. Native disk SQLite replaces whole-file sql.js load/export; manual/updater backups include committed WAL data. Desktop remains offline and is not synchronized with the API.
- `DataSource.createTelemetry` and `DataSource.exportPek` are available to web clients. Mock telemetry supports synthetic ingestion/idempotency/corrections; mock **verified export remains unavailable (503)** because the mock cannot verify immutable source history.

Synthetic telemetry example (replace the outer UUID with a locally bootstrapped synthetic facility):

```json
{
  "facility_id": "<synthetic-facility-database-uuid>",
  "source_system": "ASM",
  "external_batch_id": "synthetic-2026-10-01-001",
  "observations": [{
    "observation_id": "reading-001",
    "source_id": "sensor-01",
    "observed_at_utc": "2026-10-01T10:00:00Z",
    "indicator": "SO2",
    "value": "<0.001",
    "unit": "kg"
  }]
}
```

Additional QA: import `data/synthetic/xlsx-fixture.xlsx` into synthetic facility `PLANTA`; its first sheet is empty and its second has Russian titles/headers, shared/inline strings and Excel dates. Correct canonical row 3 from `<0.001` to `2,5`. The corrected summary must total **4.25 kg**, with the decision in the audit sheet and unchanged source SHA-256. Change the live profile and verify export still uses its import-time snapshot. Repeat a telemetry key with the same/different body, then verify 200/409 and tenant/role restrictions. Corrupted source, canonical input or chain must block corrections and export.

## Administration and maintenance

Tenant admins use `GET/POST /api/v1/admin/users`, `POST /api/v1/admin/users/{id}/password`, `PUT /api/v1/admin/users/{id}/active`, and `POST /api/v1/admin/facilities`. Engineer/auditor callers receive 403; other-tenant target users return 404. Passwords have 12–256 characters and never enter audit payloads. Reset/deactivation revokes target sessions. Facilities remain tenant-scoped; individual within-tenant site grants are not implemented. The UI has no general account-management screens yet; authenticated API clients can provision accounts without handwritten SQL.

`POST /api/v1/auth/logout` revokes the current session. Add `?all_sessions=true` explicitly for all-device revocation. Web sessions are intentionally held in memory; refresh requires sign-in. Do not store bearer tokens in localStorage as a workaround.

Run `PYTHONPATH=services/api python -m app.prune_login_attempts` daily in a trusted configured environment. It removes expired sessions and login failures older than one day; audit/history is untouched. `ops/systemd/izdar-auth-prune.{service,timer}` are opt-in templates: adapt paths, create the service account, protect the environment file and enable the timer on an authorized server. No production deployment is performed by CI.

Install reproducibly with `pip install --require-hashes -r services/api/requirements-dev.lock` (production runtime: `requirements.lock`). Check Python using `ruff check`, `ruff format --check` and `pyright`. Web `npm run typecheck` first generates Next declarations; generated files are not tracked. Desktop tests require Node 22.16+ or the packaged Electron runtime.

## IZDAR 1.0 draft reporting integration

Desktop's internal ПЭК/ФНО 870.00/2-ТП review packages consume pinned Core runs,
not file summaries or live government APIs. XLSX and canonical JSON are produced
offline through the native save picker. Primary-source URLs are evidence links;
there are no stored filing credentials or government submission requests.
The primary-source register records the new KNP ISNA notice for 2026 separately
from unverified tax form fields/rates. Official machine schemas, specialist
acceptance and real signing identities remain external gates. Web/API edition
interfaces and all archived import/remediation/replay contracts are unchanged.

## Desktop financial scenarios

The local-only finance IPC exposes six fixed methods: listFinanceRules,
createFinanceRule, listFinanceScenarios, createFinanceScenario, getFinanceScenario
and exportFinanceScenario. A source/catalog-bound assumption and complete current
Core runs are required for an illustrative total. Native dialogs export XLSX/JSON;
no file path, actor override, rate activation or SQL reaches the renderer. No API
sync, government filing, verified payment or OT access is introduced. Details:
[FINANCIAL_SCENARIOS.md](FINANCIAL_SCENARIOS.md).

Desktop Stage 4 supplies offline internal review packages through fixed local IPC
and native canonical JSON export. It exposes no automatic API/Desktop sync,
external signing port or industrial write path. NCALayer remains unavailable until
official protocol, test identity, trust/revocation checks and security review are
provided. See [INTERNAL_APPROVALS.md](INTERNAL_APPROVALS.md).

Stage 5 offers local per-source/pollutant rate scenarios and deterministic native
XLSX/JSON snapshots. It does not publish alarms, synchronize with the API, create
measured observations or write to plant systems. NCALayer diagnostics remain a
separate optional local TLS read-only action; EDS needs external certificate and
validation acceptance. See INTERVAL_FORECAST.md and NCALAYER.md.

## Desktop gateway evidence boundary

Stage 6b adds explicit review/manual import of canonical acquisition-v1 JSON.
The separately frozen gateway-evidence-v1 converter preserves original JSON
SHA-256 and derives canonical CSV for existing validation/remediation/replay.
SQLite remains 15; existing archives and ledger hashes are unchanged. Only
all-good mass observations are eligible; other quantities/quality states remain
inspectable evidence. Duplicate overlapping pages and foreign sites are refused.
Package consistency is not device attestation or proof of the full external
journal. See [gateway workflow](READONLY_GATEWAY.md#desktop-evidence-review-stage-6b)
and [acceptance/gates](progress/STAGE6_GATEWAY_DESKTOP.md).

Chain coverage policy (`gateway-chain-v3`, not frozen; canonical CSV, SQLite
schema and replay are unchanged). A package passes the frozen reader alone, so
the import adds checks against what is already stored. Witnesses are gateway
records stored for any site of the same organization (a spool may serve several
sites); another organization's records never verify anything.

- A final page (`next_after: null`) must contain the record its
  `chain_snapshot` head points to, or a stored record with exactly that digest
  must sit at that position (the spool head may belong to another run).
  Otherwise `gateway.unverifiedHead`: a tail-truncated package cannot be saved.
- A page with `after >= 0` needs the stored page that holds tick `after`
  (`gateway.missingPreviousPage`): pages of a run import in order.
- Any record or earlier head of the same run that this package covers must
  match what is stored (`gateway.chainConflict`).
- Every link whose predecessor is not inside the package (the first record, and
  each record after a position gap where other runs interleave) is verified only
  when a stored record with exactly that `previous_sha256` digest sits at the
  preceding position.
- Packages carry no spool identity, so a stored record of another run at a
  position this package claims (or right before an unverified link) with another
  digest may be a second gateway or tampering. It is counted as a collision and
  shown; it is never accepted silently.
- Saving a package with unverified links or collisions requires an explicit
  acknowledgement (`gateway.unverifiedLinksAcknowledgement`), enforced in the
  backend as well as the UI. Runs that reference each other can therefore be
  imported in either order; the status is recomputed as records are stored.

Review and import details show the head status, the first link, verified links
out of total, position gaps and collisions. Imports saved before this policy keep
opening and verifying; their status is shown as of now. Packages are not signed,
so the policy detects truncation, mis-ordering and journal mix-ups, not forgery.
