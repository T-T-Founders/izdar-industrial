# IZDAR v0.3 backend/API contract

**Status:** development preview, not production hardened and not regulatory certified.

## Authentication

POST /api/v1/auth/login Content-Type: application/json

    {"email":"user@example.invalid","password":"...your-local-password..."}

Success:

    {
      "access_token": "<opaque token>",
      "token_type": "bearer",
      "expires_at": "2026-10-14T12:00:00+00:00",
      "user": {"id":"uuid","tenant_id":"uuid","email":"user@example.invalid","role":"engineer"}
    }

Authentication failures return 401; **after five failed password attempts for the same normalized email within 15 minutes**, the endpoint returns HTTP 429 with a Retry-After header until the window expires. Known and unknown accounts receive the same response, though this is **not** IP/distributed abuse protection. Missing `IZDAR_LOGIN_HMAC_SECRET` (minimum 32 characters) returns HTTP 503 for login and must be configured locally before launching the frontend. Successful login resets that identifier's counter. Sessions expire after 2 hours. No self-registration endpoint. GET /api/v1/auth/me returns the user object. POST /api/v1/auth/logout invalidates *all* sessions for the user. Avoid browser persistence of bearer tokens.

## Facilities

GET /api/v1/facilities with bearer token returns:

    [{"id":"uuid","tenant_id":"uuid","code":"DEMO_PLANT","name":"Example plant"}]

The visible facilities are always restricted to the authenticated tenant.

## Persistent import

POST /api/v1/imports Content-Type: multipart/form-data, bearer token

- file: CSV binary, at most 2 MiB
- facility_id: selected database facility UUID (not the CSV text code)

The CSV's facility_id column is the facility *code* (e.g. DEMO_PLANT), and every row must match the chosen facility. Different facility code returns 422. Unknown/other tenant facility UUID returns 404. Auditor role cannot import (403).

Success: HTTP 201 and:

    {
      "id": "uuid",
      "tenant_id": "uuid",
      "facility_id": "uuid",
      "created_at": "ISO timestamp",
      "dataset": {"filename":"test.csv","sha256":"64 hex","schema":"demo-observations-v0.1","mode":"stored"},
      "summary": {"rows":1,"accepted_rows":1,"invalid_rows":0,"errors":0,"warnings":0,"facilities":1},
      "totals": [{"indicator":"CO2","total_kg":1.0,"count":1}],
      "timeline": [{"date":"2026-10-01","indicator":"CO2","total_kg":1.0}],
      "issues": [],
      "records": [{"row":2,"observation_id":"o1","facility_id":"DEMO_PLANT","source_id":"sensor","observed_at_utc":"2026-10-01T10:00:00Z","indicator":"CO2","value":"1","unit":"kg","status":"raw","value_kg":1.0,"quality":"valid"}],
      "disclaimer": "..."
    }

Invalid *data rows* are preserved as quality="error" and do not contribute to totals. Invalid complete file/schema returns 422. Re-upload of an exact same file to the same facility returns 409.

GET /api/v1/imports?limit=20&offset=0 returns {items:[...],total,limit,offset}, items contain id, tenant_id, facility_id, created_at, dataset and summary only. GET /api/v1/imports/{id} returns the full report, with tenant-scoped 404 for foreign identifiers.

## Stored import integrity (new additive endpoints in v0.3.1)

- `GET /api/v1/imports/{id}/integrity` requires a bearer token. Returns `{import_id,status,checks,method,disclaimer}`. Status is `verified` or `mismatch`. Checks compare the original bytes' SHA-256 and fresh validation of source records against persisted summary/totals/timeline/measurements/findings. A different tenant sees HTTP 404.
- `GET /api/v1/imports/{id}/evidence` requires a bearer token and produces `{manifest,manifest_sha256,signed:false}` if consistency checks pass. Returns HTTP 409 if they fail and logs `evidence.exported` for successful exports. The deterministic JSON manifest includes source digest/size, import context, findings and check outcomes, **not the raw CSV bytes**. The `manifest_sha256` is for reproducibility, not third-party signature verification.

This design does **not** prove a privileged DB administrator could not modify source records, digest and checks together. These features are for development quality assurance only.

## Historical Analytics (v0.3.2: optional read-only API)

- `GET /api/v1/facilities/{facility_id}/analytics?limit=12` returns the most recent 1–24 imported-file snapshots **in ascending upload-time order**. The authenticated user's tenant must own the facility or the server returns 404. Results include `total_imports`, `returned_imports`, `indicator_codes`, `snapshots`, `disclaimer`. Snapshots contain `import_id`, `created_at`, `source` (filename/hash), `quality` (rows, accepted/invalid rows, issue counts, accepted_percent), and `indicators` (individual indicator kg totals). If there are no files, snapshots is an empty array, not an error. Invalid pagination range returns 422.
- `GET /api/v1/imports/{id}/compare?against={other_id}` returns `facility_id`, `base`, `against`, `quality_delta`, `indicator_deltas`, `comparison_basis`, `disclaimer`. Both imports MUST belong to the authenticated tenant AND the same facility; inaccessible IDs return 404, different site or identical import IDs return 422. `quality_delta` compares row/error counts. Each indicator delta has base_total_kg, against_total_kg, delta_kg, delta_percent. Missing indicator and a zero baseline yield `null` as appropriate; never interpret missing coverage as zero emissions.

**Caution:** The API compares complete uploaded CSV datasets, not certified industrial reporting periods. Upload timestamps are NOT observation dates; CSV data ranges may overlap. A rise in total_kg can mean more rows, a longer time window or changed data coverage rather than an increase in emissions. All routes are read-only. See docs/V032_ANALYTICS.md.

## Audit

GET /api/v1/audit?limit=30&offset=0 for admin/auditor returns {items:[...],limit,offset}. Each event contains id, actor_user_id, action, subject_type, subject_id, metadata and happened_at. Logins and import creation are recorded. Audit has no cryptographic immutability guarantee.

## Recommended frontend architecture

- Store access token in React memory; attaching it through Authorization headers on protected API calls.
- On 401, clear session and return to login; on 403 show access denied; on 409 explain duplicate import; on 422 show validation error; on login 429 display the Retry-After wait time and avoid repeated retries.
- Keep v0.2 demo view accessible through mock data without automatic calls to the disabled endpoint.
- Handle loading, empty, success, invalid file, duplicate file, session expiry and API offline states.
- Avoid ever suggesting a quality warning is a legal emissions threshold.

## Deployment security caveats

Current code lacks IP/distributed brute-force defenses, CSRF-resistant browser session strategy, external secrets management, backup/retention governance, proven per-site RBAC within a tenant and independent security review. This preview is unsuitable for public or customer deployment.


## Additive remediation contract (stages 5–6)

`POST /api/v1/imports/{import_id}/remediations` requires an authenticated `admin` or `engineer` and an existing import in the same tenant. JSON body:

```json
{"row_number": 2, "action": "replace", "new_value": "0.05", "reason": "Сверено с журналом ПЭК"}
```

`action="confirm"` is allowed only for a current `relative_outlier` warning; it keeps the original value and requires the same nonempty `reason`. Only the `value` field is mutable; all other columns, timestamps, source IDs, CSV bytes and file digest remain untouched. No correction may be saved without a reason (HTTP 422), without the correct role (403), across tenants (404), or when replay/integrity checks fail (409). A correction produces a refreshed import detail response, with `remediations` and `remediation_head` added without removing legacy response fields.

Each event stores `sequence`, `import_id`, `row_number`, `field`, `old_value`, `new_value`, `reason`, `actor`, `timestamp`, `kind`, `source_sha256`, `previous_hash` and `hash`. The original import hash and historic validator ruleset are replay anchors. The `import.row_remediated` action in the tenant-scoped audit log records a human-readable decision. The `row_remediations` table has a DB-level append-only trigger in PostgreSQL; do not grant application roles schema/trigger administration privileges. Evidence pack export still requires a verified integrity result and is unsigned.

Alembic revision `20261014_0004` adds nullable chain-head metadata and the event ledger, preserving all earlier import rows. The Windows desktop uses local SQLite schema v3 for the same semantics, entirely offline. Anomalies and configured kg-per-observation screens remain quality indicators, not regulatory approval or PDV/NDV calculations.


## Additive remediation API — staged v0.4 alpha

`POST /api/v1/imports/{import_id}/remediations` accepts JSON with `row_number` (original CSV record row), `action` (`replace` or `confirm`), `new_value` (required for a replace), and an obligatory non-whitespace `reason` (maximum 1000 characters). `replace` accepts a finite quantified nonnegative value; `confirm` acknowledges a previously reported statistical `relative_outlier` without changing the value. Any request targeting an unknown import in another tenant returns 404. Only authenticated admin and engineer roles may POST; auditors can use existing GET reports and audit. Invalid input returns 422, corrupted history or source blocks corrections with 409. The endpoint returns a refreshed `ImportReport` with additive `remediations` and `remediation_head` fields. Existing API response attributes and `GET /api/v1/imports` remain compatible.

The source `ImportBatch.original_bytes` and `sha256` stay unchanged. Each successful mutation creates a `RowRemediation` append-only event (migration `20261014_0004_row_remediations`) and corresponding tenant-scoped `AuditEvent(action="import.row_remediated")`. A hash chain covers all event fields, the SHA-256 of the input bytes, the previous event hash, and the final anchor on `ImportBatch`. The mutable derived measurement fields, stored summary, totals, timeline and findings are recalculated by deterministic replay, using the snapshot of the original validation ruleset and facility profile. The `/integrity` endpoint verifies source bytes, event-chain integrity, derived measurements and aggregate consistency; it blocks Evidence Pack export on a mismatch.

Example request:

```json
{"row_number": 12, "action": "replace", "new_value": "0.054", "reason": "Сверено с первичным лабораторным протоколом"}
```

Confirmation example: `{"row_number":12,"action":"confirm","reason":"Аномалия подтверждена контрольным измерением"}`. Only anomaly warnings are acknowledged, never site-screening thresholds or known invalid source codes. Because this pilot has no officially approved reporting methodology, corrected values cannot constitute a certified environmental compliance statement.
