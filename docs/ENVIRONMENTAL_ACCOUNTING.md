# Environmental accounting: first 1.0 slice

Status: Task 0B for review on `feat/1.0-core-model`, targeting
`release/izdar-1.0`. **Stage 1 is not complete; this is not a released or certified
emissions accounting engine.** Existing file exports/contracts retain their scope.

## Workflow and time semantics

Choose enterprise/site → Sources & periods → register the exact imported
`source_id` → create a period with explicit offsets and IANA timezone → select
file/canonical row → state type and interval evidence → Check coverage.
RU/KK/EN are available; Kazakh terminology needs native specialist review.

Periods use half-open `[start,end)`, maximum 367 elapsed days. Dates require
seconds and `Z` or numeric offset; supported UTC years are 1970–2200. Invalid
dates, implicit local times, unknown zones and offsets inconsistent with the
period's named zone fail. Original strings and millisecond UTC are stored. DST
days retain actual 23/25 elapsed hours. No browser timezone is substituted.

## Model and physical dimensions

SQLite schema **8** (accounting tables introduced in 7) adds append-only tables:

| Table | Evidence |
|---|---|
| `emission_sources` | Site/code, label, OS actor/time; unique site/code. |
| `reporting_periods` | Site/name, original and UTC boundaries, timezone, policy, actor/time. |
| `period_measurements` | Type, file/row, original source SHA, effective record SHA, remediation head, explicit interval/reason, actor/time, optional predecessor. |
| `coverage_runs` | Consistent input manifest, findings/result, policy and deterministic digest, actor/time. |

Composite foreign keys enforce site consistency. Unique import/row roots and
unique successors prevent branching or allocating one observation independently
to different periods. Changes append a successor, retaining old facts. No old
import is backfilled with invented intervals. Source/period editing, period
closure, external attestation and employee RBAC are not implemented. OS attribution
does not prove individual identity or independent specialist approval.

- `instantaneous`: no inferred duration.
- `interval_mass`: an operator-specified interval entirely inside the period,
  with an evidence reason. This is attributed metadata, not expert approval.
- `cumulative_meter`: no incremental mass, counter subtraction or reset inference.
- `estimated`: excluded from verified interval coverage.

Values, units and pollutants come from the effective row, never renderer
overrides. Bindings require a valid/warning, nonrejected finite mass row. Current
intake supports kg/g/t. Concentrations (mg/m3) and rates (g/s, kg/h) do not become
mass without a later reviewed dimensional method and flow/duration inputs.

**Every result returns `accounted_mass: null`, `mass_status: methodology_required`.**
Covered duration is not a legally applicable period emission total. Existing
kg-per-observation quality profiles are not permits/normative period limits.
No financial, legal-breach or regulatory-compliance conclusion is generated.

## Coverage policy `period-coverage-v1`

Each run is scoped to one site/source/period/pollutant. It replay-verifies every
referenced import against source bytes, canonical conversion, saved contract,
original reference time and correction chain. Failure excludes that source with
`integrity_mismatch`; no mass zero is substituted.

Bindings pin the whole import remediation head and effective row digest. A later
correction anywhere in that import makes its bindings `stale_measurement` for
new calculations. Explicit superseding metadata is required. Historical runs and
facts remain unchanged. This conservative policy is deliberately import-wide.

- Equal-boundary intervals with identical raw value/unit collapse once, retaining
  all references (`duplicate_interval`). Lexically different values/units are
  conservatively conflicting; no undocumented numeric equality tolerance.
- Different values for one interval are excluded (`conflicting_interval`).
- Partially overlapping clusters are entirely excluded, including transitive
  overlaps and neighbors of already-conflicting intervals.
- Conflicting type/interval/value assignments for a repeated observation ID or
  timestamp are excluded (`conflicting_observation`).
- Adjacent intervals are allowed. Exact UTC gaps are the complement of eligible
  intervals. No partial mass allocation occurs.
- Noninterval facts yield `no_interval_semantics`; outside-period metadata is
  rejected on entry and excluded defensively during calculation.

`complete`, `partial`, `insufficient_data`, `requires_review` describe interval
coverage only. Even complete coverage supplies no approved emissions total.
Duplicate warnings stay visible.

## Bounds, consistency and IPC

Limits: 1,000 sources/periods each per site; 5,000 mapping revisions per period;
5,000 current facts and 24 imports per calculation. Overflow fails explicitly,
never truncates a calculation. The UI renders the first 100 gaps/findings/traces
with a notice; the complete result is stored locally.

Calculation runs in a read-only SQLite worker transaction (one WAL snapshot),
maximum two concurrent workers, 128 MiB old/16 MiB young JS heap and 15 seconds.
Busy/timeout/failure records no successful result. Normal reads remain available.
Results are snapshots; later corrections never rewrite them. One-source replay
when explicitly creating a binding remains synchronous, bounded by existing
2 MiB/5,000-row intake. More extensive performance/cancellation work remains.

The existing portable typed-JSON hash encoding covers the full result and input
manifest, excluding execution UUID/time. Unchanged snapshots have equal output
digests. This is application-controlled consistency evidence, not independent
immutability or a legal signature.

Seven fixed IPC/preload methods: `listEmissionSources`, `createEmissionSource`,
`listReportingPeriods`, `createReportingPeriod`, `listPeriodMeasurements`,
`createPeriodMeasurement`, `getPeriodCoverage`. Each requires the exact trusted
window, main frame and local entrypoint, exact argument count and strict bounded
DTOs. Unknown fields, invalid UUIDs/enums/control characters fail. No SQL, paths,
actor overrides, arbitrary network targets or execution primitives are exposed.
Renderer CSP and local resource allowlist remain unchanged.

## Migration, rollback and intake coordination

Migration steps 1–5 and frozen evaluators/converters remain unchanged. Existing
databases require a successful separate WAL-inclusive snapshot before upgrade.
Snapshot failure closes the connection and prevents structural writes. Accounting
DDL/version change is transactional. Source bytes/digests, saved reports/contracts,
original event JSON/hashes and remediation triggers remain unchanged. Schemas
3/4/5 have permanent synthetic upgrade/reopen/restore fixtures. Newer schemas fail.

PR #27 and #29 are reconciled without rewriting either history. Intake schema
6 upgrades to accounting 7 and bridge 8; the original Task 0B schema 7 (without
intake columns) receives only additive nullable columns in bridge 8. All existing
source bytes, canonical CSV, snapshots and correction events remain in place.
Old binaries reject 8; rollback requires the trusted pre-upgrade snapshot and
matching binary. New intake-v2 and archived intake-v1 resolve independently.

Restore: stop all IZDAR processes; preserve/move the old SQLite main file and
matching WAL/SHM together; restore an app-created snapshot in an empty userData
location; never combine restored main with old sidecars. Verify source/ledger
integrity after opening. Database/backups remain unencrypted; OS encryption and
protected backup custody are required for sensitive use.

## Evidence and next work

Tests cover gaps/adjacency/duplicates/conflicts, identity reuse, noninterval
refusal, timezones/DST, source/site/row boundaries, tampering, remediation and
supersession, append-only evidence, worker concurrency, v3–v5 migration/restore,
WAL, failed snapshot, transactional rollback and unknown/future-schema refusal.

`npm run test:ui` uses actual Electron, production UI/preload/guarded IPC, worker
and disk store: source/period forms, localized validation, mapping, coverage/gaps,
trace navigation, language changes, correction, supersession and rejection from
another real window. All userData is temporary/synthetic. Linux headless and
no-sandbox flags belong only to the QA launcher, never product configuration.
`scripts/smoke-packaged-accounting.cjs <unpacked-executable>` additionally runs
SQLite, frozen replay resources and the coverage worker from the actual
`app.asar`, using the packaged Electron binary. Windows package CI runs both
checks; macOS retains the storage tests and installer builds.

Remaining Stage 1: permit/revision evidence, approved normative limits, versioned
pollutant catalog/source validity, reviewed dimensional/interval/counter methods,
immutable period closure, three facility scenarios, wider recovery/performance
testing. Review this slice and reconcile #27 before dependent implementation.
Official report, finance, signature, forecast and gateway stages remain pending.
