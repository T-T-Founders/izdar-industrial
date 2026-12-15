# IZDAR backend/API contract — 0.4.1-alpha

**Status:** development preview, not production hardened and not regulatory certified.

## Authentication

For local migrations and the one-time CLI bootstrap, use
[Development](DEVELOPMENT.md#api-development). There is no public signup.

`POST /api/v1/auth/login` with `Content-Type: application/json`:

```json
{"tenant":"qa-synthetic","email":"admin@example.test","password":"<private password>"}
```

`tenant` is the organization slug. It can be omitted when the email resolves
unambiguously; supply it when the same address belongs to several organizations.
An account without MFA receives a session:

```json
{
  "access_token": "<opaque token>",
  "token_type": "bearer",
  "expires_at": "2026-10-14T12:00:00+00:00",
  "user": {
    "id": "<uuid>", "tenant_id": "<uuid>", "email": "admin@example.test",
    "role": "admin", "totp_enabled": false
  }
}
```

For an enrolled account the password step returns **only** `mfa_required: true`,
`mfa_token` and `expires_at`. The challenge lasts five minutes; it is not
a bearer token. Post `{"mfa_token":"<challenge>","code":"<TOTP or recovery code>"}`
to `/api/v1/auth/mfa/verify` to obtain the session.

Wrong credentials return 401; throttling can return 429 with `Retry-After`.
Respect the wait period rather than retrying automatically. Login requires
`IZDAR_LOGIN_HMAC_SECRET` and MFA requires an independent
`IZDAR_MFA_ENCRYPTION_KEY`. Missing configuration can return 503.
[API MFA](API_MFA.md) documents account and IP budgets, trusted proxies,
enrollment, revocation and recovery.

Use `Authorization: Bearer <access_token>` on protected routes. Sessions
expire after two hours. `GET /api/v1/auth/me` returns the current user.
`POST /api/v1/auth/logout` revokes the current session; explicitly use
`?all_sessions=true` to revoke all sessions. Do not persist bearer tokens
in browser storage.

## Facilities

GET /api/v1/facilities with bearer token returns:

    [{"id":"uuid","tenant_id":"uuid","code":"DEMO_PLANT","name":"Example plant"}]

The visible facilities are always restricted to the authenticated tenant.

## Persistent import

POST /api/v1/imports Content-Type: multipart/form-data, bearer token

- file: CSV or XLSX binary, at most 2 MiB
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

Import and audit list pagination accepts a limit of 1–100 and a non-negative signed 64-bit offset. Values outside these bounds return 422.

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

GET /api/v1/audit?limit=30&offset=0 for admin/auditor returns {items:[...],limit,offset}. Each event contains id, actor_user_id, action, subject_type, subject_id, metadata and happened_at. Logins and import creation are recorded. Check `GET /api/v1/audit/integrity` for the tenant hash chain. This is tamper evidence, not notarization or protection against a privileged database owner.

## Recommended frontend architecture

- Store access token in React memory; attaching it through Authorization headers on protected API calls.
- On 401, clear session and return to login; on 403 show access denied; on 409 explain duplicate import; on 422 show validation error; on login 429 display the Retry-After wait time and avoid repeated retries.
- Keep v0.2 demo view accessible through mock data without automatic calls to the disabled endpoint.
- Handle loading, empty, success, invalid file, duplicate file, session expiry and API offline states.
- Avoid ever suggesting a quality warning is a legal emissions threshold.

## Deployment security caveats

Application throttling is not a network perimeter. External secret custody, backup and retention governance, per-site authorization requirements and independent security review remain deployment gates. This preview is unsuitable for public or customer deployment.


## Additive remediation contract (stages 5–6)

`POST /api/v1/imports/{import_id}/remediations` requires an authenticated `admin` or `engineer` and an existing import in the same tenant. JSON body:

```json
{"row_number": 2, "action": "replace", "new_value": "0.05", "reason": "Сверено с журналом ПЭК"}
```

Before a multi-user edit, read `GET /api/v1/imports/{import_id}`. When it returns
`supports_remediation_precondition: true`, include the report's `remediation_head`
as `expected_remediation_head` in the POST body. It is a lowercase 64-character
hex digest (64 zeros before the first edit). The server checks it under the
write lock. If a decision intervened, even on another row, the POST returns
409 `Correction history changed; reload the import before saving` without
appending an event. Reload and review the new state; do **not** blindly retry
against a newer digest. For sequential edits use the hash of your own accepted
decision as the next precondition. If the response was lost, inspect the ledger
before deciding whether to retry. This is optimistic concurrency control, not
an idempotency key. Omitting the optional field preserves legacy behaviour;
older servers do not advertise it and reject unknown fields.

`action="confirm"` keeps the current value and requires a nonempty `reason`.
Only the findings listed in this report's `confirmable_codes` can be confirmed;
other problems on the same row may remain. Only `value` is editable. HTTP 422
rejects invalid input, 403 rejects callers without write access, 404 hides
cross-tenant imports and 409 also blocks a failed integrity check. The
response includes the refreshed report, append-only `remediations`,
`remediation_head` and the affected row's `remediation_result`.

Each event stores `sequence`, `import_id`, `row_number`, `field`, `old_value`, `new_value`, `reason`, `actor`, `timestamp`, `kind`, `source_sha256`, `previous_hash` and `hash`. The original import hash and historic validator ruleset are replay anchors. The `import.row_remediated` action in the tenant-scoped audit log records a human-readable decision. The `row_remediations` table has a DB-level append-only trigger in PostgreSQL; do not grant application roles schema/trigger administration privileges. Evidence pack export still requires a verified integrity result and is unsigned.

Alembic revision `20261014_0004` adds nullable chain-head metadata and the event ledger, preserving all earlier import rows. The Windows desktop uses local SQLite schema v3 for the same semantics, entirely offline. Anomalies and configured kg-per-observation screens remain quality indicators, not regulatory approval or PDV/NDV calculations.


## Additive remediation API — staged v0.4 alpha

`POST /api/v1/imports/{import_id}/remediations` accepts JSON with `row_number` (original CSV record row), `action` (`replace` or `confirm`), `new_value` (required for a replace), and an obligatory non-whitespace `reason` (maximum 1000 characters). `replace` accepts a finite quantified nonnegative value; `confirm` acknowledges a finding listed in `confirmable_codes` without changing the value. Any request targeting an unknown import in another tenant returns 404. Only authenticated admin and engineer roles may POST; auditors can use existing GET reports and audit. Invalid input returns 422, corrupted history or source blocks corrections with 409. The endpoint returns a refreshed `ImportReport` with additive `remediations` and `remediation_head` fields. Existing API response attributes and `GET /api/v1/imports` remain compatible.

The source `ImportBatch.original_bytes` and `sha256` stay unchanged. Each successful mutation creates a `RowRemediation` append-only event (migration `20261014_0004_row_remediations`) and corresponding tenant-scoped `AuditEvent(action="import.row_remediated")`. A hash chain covers all event fields, the SHA-256 of the input bytes, the previous event hash, and the final anchor on `ImportBatch`. The mutable derived measurement fields, stored summary, totals, timeline and findings are recalculated by deterministic replay, using the snapshot of the original validation ruleset and facility profile. The `/integrity` endpoint verifies source bytes, event-chain integrity, derived measurements and aggregate consistency; it blocks Evidence Pack export on a mismatch.

Example request:

```json
{"row_number": 12, "action": "replace", "new_value": "0.054", "reason": "Сверено с первичным лабораторным протоколом"}
```

Confirmation example: `{"row_number":12,"action":"confirm","reason":"Аномалия подтверждена контрольным измерением"}`. Only anomaly warnings are acknowledged, never site-screening thresholds or known invalid source codes. Because this pilot has no officially approved reporting methodology, corrected values cannot constitute a certified environmental compliance statement.

## Additive XLSX / telemetry / unsigned ПЭК API

Persistent multipart imports now accept `.csv` and `.xlsx` with the existing 2 MiB limit. XLSX conversion is versioned `openxml-v1`; the original workbook bytes/digest stay immutable and `canonical_csv` is the replay baseline. Telemetry uses versioned `telemetry-v1` and preserves a canonical JSON source package. Report datasets add `source_format`, `canonical_sha256`, `conversion_version`, `source_system`, `external_batch_id`; full reports add `validation_ruleset` and `limit_profile_snapshot`. Existing response fields and legacy CSV replay remain compatible.

`POST /api/v1/imports/telemetry`, `Content-Type: application/json`, accepts `facility_id`, `source_system` (1–64 ASCII letters/digits/underscore/hyphen), optional nonblank `external_batch_id` (1–128 characters), and 1–5,000 `observations`. The request is streamed with a 2 MiB bound before JSON parsing. Unsupported media type returns 415, oversized transport returns 413, invalid envelope/schema returns 422; recoverable observation-quality errors persist in the report. Authenticated admin/engineer and tenant ownership of the selected site are required. There is no anonymous telemetry ingest or upstream command channel.

Observation fields follow `docs/DATA_CONTRACT.md`, with optional facility code filled from the selected site and optional status defaulting to raw. Canonical JSON hashes ignore whitespace and object-key order; arrays retain order and typed numeric representations are not normalized to measurement semantics. The idempotency namespace includes tenant, site and source system. Identical keyed retries return 200/current report, initial imports return 201, conflicting keys return 409. An identical package without an external key returns 409 on repetition. Import creation and its append-only audit entry commit in one transaction; keyed retries do not append a second creation event.

`GET /api/v1/imports/{id}/export?format=xlsx` (default) or `format=csv` is tenant-scoped and available to all authenticated roles. It locks the batch, verifies original digest, canonical conversion, correction chain and effective artifacts, then returns a `Content-Disposition: attachment` response with `Cache-Control: no-store`. Unsupported formats return 422; integrity mismatch returns 409. XLSX MIME type is `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`; CSV is UTF-8 BOM with semicolon delimiters. An append-only `pek.exported` event records the artifact SHA-256, source digest and remediation head.

The export is a production **data-quality** summary, not a governmental form or an ЭЦП-signed report. Its three sheets, accepted-row grouping, units, limit status, remediation count and audit fields are specified in `docs/DATA_CONTRACT.md`. It includes all current corrections and uses the pinned profile, not current site settings.

Migration 0005 introduced nullable canonical source/conversion/idempotency fields and the telemetry unique constraint. Migration 0006 adds nullable contract snapshots/digests. Apply both before running current code; migrations 0001–0005 and historical bytes/NULL legacy rulesets remain unchanged. Desktop now uses disk SQLite schema v5. No automatic API synchronization is introduced.

## Contract snapshots and operations

Apply migrations through `20261014_0006`; migrations 0001–0005 remain unchanged. New imports persist `validation_ruleset=unified-2026-10-14-v2`, `contract_snapshot`, `contract_sha256` and the operator profile snapshot. Historical null/v1 imports resolve frozen evaluators without a backfill or source/hash rewrite. Conversion versions are `openxml-v2` and `telemetry-v2`; old v1 converters remain available. Integrity checks reject missing/corrupt snapshots and use the saved contract for remediation and PEK export.

Tenant admins can provision additional engineers/auditors/admins and sites through `/api/v1/admin`: see `docs/INTEGRATION.md` for endpoints. Password reset and account deactivation revoke sessions and append nonsecret audit metadata. Self-deactivation is refused.

Uploads and telemetry execute synchronous validation/persistence in the worker thread pool. Lists/history select only bounded metadata/aggregates, excluding raw and canonical blobs. CI runs the HTTP suite against isolated, fully migrated PostgreSQL schemas as well as SQLite; concurrent batch retries, corrections and failed logins exercise PostgreSQL locks. Cleanup of expired sessions/failures is an explicit daily maintenance job, with opt-in timer templates. Audit retention remains append-only and requires an independently authorized archival policy.
