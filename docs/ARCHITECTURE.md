# Architecture — experimental v0.2

## Implemented

Next.js (client-side dashboard) displays synthetic preview data by default, can download a demo CSV, and posts files to FastAPI. UI supports tab navigation, indicator charts, issue review, search/filter and paginated measurement rows.

FastAPI POST /api/v1/validate parses a bounded CSV (2 MiB, 5,000 records), validates columns, source IDs, UTC time, mass units, numbers and duplicates. It returns issues, accepted counts, per-indicator kg totals, daily readings and upload SHA-256. No file or state is intentionally persisted. Only demo localhost origins are permitted via CORS configuration.

## Not implemented

Authentication, authorization, secure tenancy, storage, reproducible audit logs, external system integrations, industrial process control, signed evidence exports and domain-certified emissions calculations.

## Planned production components

- Customer identity and authorization (tenant, plant, facility, user role).
- Immutable source object storage and hash-referenced ingest metadata.
- PostgreSQL for versioned mappings, validation rules, human reviewer decisions and signed audit metadata.
- Async background jobs for imports and evidence generation.
- Explicit environmental calculation methodologies with independent professional verification.
- Customer-selected deployment and security controls.

**Critical:** CORS does not protect the API from non-browser requests. Never expose this development service to the public internet or upload confidential plant data.


## Stage 2–4 additive architecture (2026-10-14)

This document's v0.2 paragraph above describes the historical **ephemeral** prototype. The repository now includes a tenant-scoped FastAPI persistence layer, a standalone offline Electron + sql.js SQLite workstation, and the Next.js web interface. Read `docs/V03_BACKEND.md`, `docs/V032_ANALYTICS.md`, and `docs/SECURITY.md` for current API and security boundaries.

The canonical CSV policy is `data/data-contract.json`, read directly by `services/api/app/validation.py`, `apps/web/lib/validate-csv.ts` and `apps/desktop/src/validation.cjs`. The Windows/macOS Electron builder copies that file to a bundled offline resource; the web build syncs `data/synthetic/observations.csv` into its public read-only demo copy. CI validates fixture parity.

Pipeline: bounded and decoded CSV (UTF-8/BOM or header-verified CP1251) → aliased header normalization → typed row validation and laboratory classification → duplicate-key exclusion → optional facility screening → source-specific median/MAD warnings → retained raw measurements and per-file aggregates. Fatal file/schema errors return 422; recoverable invalid rows are stored with `quality="error"` rather than discarded.

The API persists per-facility operator screening profiles in nullable `Facility.limit_profile_json`, scoped by tenant with admin/engineer mutations and audit entries. The v0.3 database schema advances through `20261014_0003_facility_limits`. The offline workstation uses local SQLite schema v2 and exposes UI controls for the same facility/source/indicator concept. **Neither store is automatically synchronized with the other.** Each imported file saves its active profile snapshot; history/integrity revalidation must use the snapshot, not live settings. Legacy imports may have no profile. Existing pre-upgrade imports also have a nullable `validation_ruleset` marker: `NULL` selects the frozen v0.1 verifier for historical integrity; new imports select the common JSON-backed validator. This isolates earlier persisted reports from algorithm changes without reprocessing customer records or silently rewriting their quality.

These screening thresholds are in **kg per record**, not g/s or tonnes/year and are not governmental PDV/NDV limits. The system does not evaluate real-world permit compliance, certify emissions, operate industrial equipment, or prove immutable audit provenance. Real deployments require qualified environmental review, authentication and storage threat modeling, strong backups and manual release QA.


## Stage 5–6 — Controlled row remediation, immutable source and audit ledger

An industrial CSV import is not rewritten when an engineer corrects a faulty measurement. Both the API and local Windows workstation maintain the original CSV bytes and original SHA-256. Corrections apply only to the explicit `value` cell of an existing observation row, including a strictly controlled action to **confirm a statistical anomaly** without changing its value. The original bytes and recorded import-time validation ruleset/limit profile remain the replay baseline.

Each correction requires an operator identity, nonempty justification and exact row number, then stores old/new value, action, timestamp, sequence, preceding event hash and SHA-256 of the new event. The resulting report is recalculated by replaying ordered events on the same original validator version, not by editing the source CSV. The corrected summary, findings, measurement values and trend aggregates update transactionally while historical decisions remain in the append-only ledger. The import's pinned chain head lets verification detect changes to persisted events.

**FastAPI:** tenant-scoped POST `/api/v1/imports/{id}/remediations` is restricted to admin/engineer, and events additionally appear in `GET /api/v1/audit` (admin/auditor). A locked import row prevents concurrent corrections from silently interleaving. PostgreSQL trigger guards `row_remediations` against UPDATE/DELETE. **Desktop:** local SQLite schema v3 stores replayable corrections and exposes controlled IPC, event history and inline repair tools. These histories are not synchronized.

Integrity evidence now checks the original CSV digest, the chain links and the effective report derived by deterministic replay. Hash links provide **tamper evidence inside an application-controlled trust boundary**, not hardware-backed signatures, nonrepudiation, WORM storage or a guarantee against a privileged database administrator who can replace the entire database. Before production, externally anchored/signed journal checkpoints and operational retention policies are required.

Only a finite, quantified replacement can remove a numeric-validation error. Duplicate identifiers, unknown fields, invalid timestamps or structural defects cannot be silently overridden by changing a mass value. No correction is an approved emission declaration or change to enterprise permits.


## Stage 5–6: Controlled remediation overlay and audit, 2026-10-14

A remediation does **not modify the original uploaded CSV bytes or their SHA-256 digest**. Existing imports remain reproducible using the validation ruleset and facility profile snapshot taken at ingestion. Authorized corrections operate on the effective stored measurement and derived snapshot, with each correction persisted as an append-only, SHA-256-linked event (`sequence`, `import_id`, `row_number`, `field=value`, `old_value`, `new_value`, `reason`, `actor`, `timestamp`, `kind`, `source_sha256`, `previous_hash`, `hash`). PostgreSQL `row_remediations` is separate from general audit events, linked to `import_batches.remediation_head`. Local SQLite schema v3 implements equivalent local storage and an offline-only IPC boundary. A mutation of an existing ledger row is blocked by database UPDATE/DELETE triggers; edits are represented only by new events. Old versions of the CSV are never overwritten.

On every write, under one database transaction (and row locking for PostgreSQL), the service checks source hash, existing chain and derived report, appends an event, replays the event sequence over the historical baseline, refreshes accepted-row summary/totals/timeline/findings, and updates the latest effective measurements. A rejection of the correction rolls back all changes. A second correction appends another event, preserving the complete chain. Merely confirming a statistically anomalous value is a separate `confirm` action that clears its `relative_outlier` warning; no regulatory warning is suppressed. Ingestion format errors (422) are unchanged and invalid rows can still be imported and remediated later.

The client shows remediated rows, asks for an obligatory reason and refreshes its report in place. API admin/engineer users may correct, auditors can review the log but cannot mutate. The offline workstation does not authenticate multiple users; the operating-system account name is recorded as a local actor only (not a verified identity). An import with structurally malformed, omitted column-count rows cannot be remediated through this CSV-replay implementation, because its source row mapping cannot be preserved safely; correct the file at the source and reimport instead.

**Guarantee boundary:** this is an append-only, tamper-evident *application/database* log, not an independently notarized audit service, WORM store or digitally signed evidence. A privileged administrator capable of modifying both history and the anchor can still conceal tampering; for legal-grade audit evidence, an externally anchored/signed append-only log, independent retention, backups, access monitoring and qualified verification are required.

## Format boundaries and unsigned ПЭК / telemetry (2026-10-14)

The ingestion boundary now accepts CSV, bounded values-only OpenXML workbooks and explicit JSON telemetry packages. Python uses `zipfile` and `xml.etree.ElementTree`; web/desktop share a dependency-free portable ZIP/SpreadsheetML codec packaged in `apps/desktop/src/openxml.cjs`. Desktop uses standard `node:zlib`; web uses bounded `DecompressionStream('deflate-raw')` with a bounded RFC1951 fallback for older runtimes. There is no spreadsheet npm dependency. Expansion, coordinates, XML complexity, CRC and relationship checks precede table validation.

For existing CSV, replay still reads original bytes/filename. For XLSX/telemetry, ingestion retains original workbook/canonical JSON bytes and their source digest, and stores a separate canonical UTF-8 CSV/digest with a pinned converter version. Integrity re-derives that table from the immutable source before validation/replay; a missing/unknown conversion or mismatched canonical input fails closed. Core `remediation.py`, `remediation.cjs`, frozen legacy validators, source-linked event hashes and historical aggregate semantics remain intact. Only the persistence boundary chooses canonical replay bytes/filename. Corrections never replace either source representation. Nullable migration 0005 and SQLite v4 preserve pre-upgrade behavior; PostgreSQL/SQLite audit guard triggers remain active.

The telemetry endpoint is an authenticated import adapter, not a control-system integration. Tenant ownership and existing roles gate the selected facility. A facility lock and unique `(tenant, facility, source_system, external_batch_id)` constraint protect its idempotency namespace; identical retries return the existing corrected report without duplicating audit creation. JSON/table limits are enforced before persistence. The API still has no per-user site grants inside a tenant.

ПЭК export reads only a verified effective report under the import lock, grouping accepted rows with their corrected values and pinned screening profile, and includes observation quality plus complete remediation provenance. CSV text is protected from formula injection; XLSX writes only numbers/inline strings. API export logs the generated digest; desktop export is local-only through guarded IPC and an OS save dialog. No state-approved blank, ЭЦП, nonrepudiation, regulatory methodology or certified reporting-period calculation is claimed. The final remediation head is an application-controlled checkpoint, not an externally anchored signature.
