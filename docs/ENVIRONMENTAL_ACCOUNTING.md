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

Bindings pin their own row: its effective digest and its findings. A binding is
`stale_measurement` for new calculations when that row changed — corrected, or
re-evaluated because a correction elsewhere in the file changed the statistical
screening of this row. A correction of a row no binding uses changes nothing.
Core snapshot version 3 also pins, per import, the ledger head after the last
correction of a row the run uses; runs recorded with snapshot versions 1–2 keep
their import-wide rule when re-checked. Coverage mappings follow the same row
rule. Explicit superseding metadata is required. Historical runs and facts
remain unchanged.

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
  rejected on entry and excluded defensively during calculation. A noninterval
  mapping is checked by its observation time against the half-open period; only
  a cumulative meter may read exactly at the period end.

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
Results are snapshots; later corrections never rewrite them. The intake limit
of 2 MiB / 5,000 rows is **per file**; replaying its screening history can
involve many earlier files. Desktop routes period and Core row bindings through
the import worker, not the main window thread. A binding still verifies its
source **inside** the serialized write transaction, including when a previous
read was successful. No new IPC methods or saved verification flags are needed.

For user-initiated coverage or Core calculations, Desktop can first run
the existing read-only file check in the import worker. This also applies to
reports, scenario calculations, approval packets and period closures that
check the freshness of a selected run. A saved document identifies the
selected streams; active bindings identify their files. A write keeps its
position in the queue, but takes no SQLite write lock until this preliminary
check completes. The normal worker still verifies the document, validates
the current bindings and reads a consistent snapshot. The scheduling
hint is at least 250,000 predecessor rows for a referenced file, estimated
from the in-memory file list. The hint cannot admit a file or make a result
current. On opening a workspace, Home can request the same check for
previously calculated period limits. This is not a scan of every historical
calculation. Other sections can open before the result arrives; Home stays
on the check step and shows no provisional comparison. A late reply cannot
replace a newer workspace or redraw an unrelated form. Concurrent requests
can share one in-flight check, not a result. Time spent checking files precedes the
15-second calculation budget and can exceed it. An interrupted check alone
creates no run, revision, approval or closure.

Coverage and Core workers replay each referenced import in their own snapshot.
They can reuse the screening history from a successful full check in the same
session, not from a quick check, renderer input or stored verdict. The main
process passes bounded, in-memory digest keys separately from the request.
The worker must recompute the same key, including the import, ledger, facility
code, legacy seal, named predecessors and relevant predecessor membership.
A missing or different key requires reconstruction of that history. The
explicit file check still performs full verification. A large cold history
can exceed the deadline; see [retry steps](../apps/desktop/README.md#large-screening-histories).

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

## Stage 1 continuation: industrial-core-v1 / industrial-accounting-v1

Implementation branch `feat/1.0-core-foundation` adds SQLite **9**, independently
of `period-coverage-v1`. The first slice above describes its original behavior;
its `accounted_mass:null` and archived imports stay unchanged. New physical
calculations use `industrial-accounting-v1` + `physical-quantity-v1`, never a
changed legacy validator or arbitrary file totals.

### Configuration and evidence

`core_revisions` stores append-only, hash-checked, numbered revisions by facility,
kind and code. Roots and unique successors cannot branch. It reuses existing
organizations/sites/sources/periods. Kinds: pollutant catalog (names, aliases,
units, source reference); source validity/category/type/owner; permit revision
(authority, reference, validity, source, evidence); physical methodology; limit;
period calendar/regulatory reference; separate internal review decision. Evidence
contains a reference and document SHA, **not a claim that a document was opened,
verified externally, or signed**. No sensitive attachments are embedded.

Catalog aliases cannot ambiguously belong to two current substances at one site.
Facts pin catalog/method revisions. Limits pin a permit revision, source,
pollutant revision, reporting period, basis/unit, validity and evidence. Explicit
composite foreign keys protect site boundaries; JSON reference mirrors are
CHECK-constrained to relational columns. Internal review decisions have their
own revision chain, OS actor/time and evidence. Latest rejection/pending state
prevents the earlier review from being used. A superseded applicable permit
requires an updated limit/review for new comparisons; old runs still replay.

Source validity and reviewed period metadata must cover the calculation. Calendar
month/quarter/year boundaries are checked in the named timezone, including DST;
custom periods are explicit. An immutable closure pins all current pollutant /
source streams, their run IDs and output digests. It rejects partial/stale runs
and duplicate stream selection. `BEGIN IMMEDIATE` serializes closure against
writes while the expensive replay runs in a bounded read-only worker. No source
replay executes on the main thread during closure.

Corrections after closure do not rewrite that snapshot. Create a separate period
with identical boundaries/timezone, attach reviewed `period_type:correction`
metadata referring to the closed period, and explicitly supersede the old fact.
Historical calculations/closures retain their original inputs and hashes.
`verifyCoreClosure` reports historical replay separately from current source
changes. It never advertises a stale closed snapshot as current source truth.

### Facts, quantities and algorithms

`core_facts` pins import/row, original and canonical SHA, correction head,
effective row hash, source quality/status/flags, original observation time,
normalized UTC, explicit half-open coverage interval, methodology/catalog IDs,
uncertainty text, reason and actor/time. One current root per import/row globally;
no duplicate allocation into two current periods. A conflicting old Task 0B
allocation blocks the calculation. No existing fact/report is silently backfilled.

The new domain may resolve only `unsupported_unit`/`unknown_indicator` screening
errors using its explicit catalog and dimensional method. All other errors and
rejected source readings block binding. Original quality reports remain unchanged
and replayable. `<0.001` remains a censored observation; there is no substitution
of the detection threshold or zero for an exact quantity. It can still be
corrected through the existing remediation workflow when appropriate.

Exact bounded decimal parsing uses BigInt rational arithmetic (40 significant
digits, exponent magnitude <=40). Stored results contain exact numerator /
denominator strings. Display alone rounds to 12 decimals using half-up; it is
not an official reporting rounding rule. Normalization supports kg/g/t, g/s,
kg/h, kg/s, mg/m3 (also mg/m³), g/m3, kg/m3 and evidenced m3/s / m3/h flow.
Hour/second conversion is exactly 1/3600. Unsupported conversions are blocked.

- `interval-mass-v1`: an explicitly evidenced mass for the stated interval.
- `interval-rate-v1`: constant/representative mass rate × exact elapsed seconds;
  the representativeness assumption must be justified in method evidence.
- `concentration-flow-v1`: concentration × evidenced representative flow ×
  elapsed seconds. Missing/nonpositive flow blocks the result. This implements a
  physical identity, not a legally validated industrial sampling methodology.
- `counter-delta-v1`: differences of consecutive mass-counter readings with a
  baseline and the same reviewed method. A negative difference is a reset, never
  inferred consumption. Conflicting timestamp/identity assignments and backwards
  physical row order require review. No extrapolated start/end readings.
- Instantaneous observations contribute no period mass; estimates remain visibly
  excluded from verified interval totals.

Intervals normalize to exact kg before deduplication. Equivalent same-boundary
intervals count once with retained provenance; conflicting meanings, values and
transitive overlap clusters are excluded. Exact UTC gaps remain visible. Every
blocking finding or missing coverage yields `accounted_mass_kg:null`; eligible
partial mass is a separately named field. A verified zero exists only with
complete explicit coverage and actual zero-valued inputs. Counter derivations
retain both endpoint fact IDs.

A comparison uses the limit's dimension: complete-period mass, maximum measured
mass rate or concentration. An unreviewed/expired/mismatched limit is
`review_required`; unsupported/incomplete comparison is `insufficient_data`.
Statuses are **within/above internal limit**, always
`legal_compliance:NOT_DETERMINED`. These are not the existing import screening
thresholds and are not certified legal breach findings.

`core_runs` saves immutable full input manifests, algorithm/unit/coverage
versions, parameter/input/output digests, findings, traces, result and OS
actor/time. Replaying a run checks hashes and recomputes its original snapshot
in a worker. Later correction/configuration changes never rewrite it; new runs
verify current source/canonical/contract/correction integrity first.

### Run currentness: input-manifest schema 2

A run is current when re-deriving its input manifest from today's data gives
its stored `input_sha256`; closures, report drafts, approval packets, finance
scenarios and forecasts all use this check. Schema 1 manifests pinned every
current review decision of the site, so any new review anywhere (for example of
another reporting period) made all earlier runs, closures and reports stale.
New runs record `schema_version: 2`, which pins only current review decisions
whose target is a revision inside that manifest (pinned catalog, source and
period metadata, methods, limits, permits and permit heads). A review of an
unrelated period, source or method leaves earlier work current; a new or
superseding decision on a used revision still marks it changed.

Each run is always re-derived with its own recorded definition. Existing
schema-1 runs therefore replay, verify and report currentness exactly as before
(including staleness after any later site review); recalculate to obtain a
schema-2 run. No stored run, closure or digest is rewritten, and the frozen
evaluators are unchanged (the reviews they read are always in the narrowed set).

### Desktop, bounds, upgrade and verification

Industrial accounting → configure catalog/source/period/method → record internal
review decisions → bind imported rows → calculate → inspect missing coverage,
limit review and source trace → select all period runs → close internal snapshot.
Existing Sources & periods creates stable source/period identities. Typed entity
forms, version history, supersession and closure state are available in RU/KK/EN;
Kazakh terms still need independent native specialist review. There is no generic
JSON/SQL/path/network/rule-execution editor or authenticated employee RBAC.

Core IPC has its own fixed method allowlist, exact single argument and the same
trusted-window/main-frame/exact-file sender guard. Limits: 2,000 configuration
revisions per site, 5,000 fact revisions per period, 24 imports/run, 24 streams /
closure. Calculations, historical replay and closure checks use at most two Core
workers, 128+16 MiB JS heap each, 15 seconds. The separate original coverage pool
is unchanged. Overflow/timeouts fail without a successful saved result. UI lists
100 recent entries and explicitly says so; calculations never truncate inputs.

Migration 9 is additive and transactional with no modifications to steps 1–8 or
Alembic 0001–0004. Before upgrade, the existing mandatory WAL-inclusive snapshot
must succeed. A late DDL conflict rolls back step 9 to schema 8; restore/recovery
uses the documented snapshot procedure above. Binaries not supporting 9 refuse
it. Tests cover real versions 3–8, original bytes/canonical snapshots/correction
JSON/heads, WAL/restart, rollback and restore, not invented empty old imports.

Synthetic reference cases: 0.001 t interval = 1 kg; 1 g/s × 3600 s = 3.6 kg;
5 mg/m3 × 2 m3/s × 3600 s = 0.036 kg; mass counter 1000→3000 g = 2 kg.
Additional tests cover duplicates across files, overlap, censored/unknown/rejected
readings, cross-site references, permit expiry/revisions/unreviewed limits,
stale correction bindings, all-stream closure, concurrent correction, correction
period, current-vs-historical closure verification and fixed IPC isolation.
Real Electron QA exercises all seven configuration kinds and their localized
forms, dimensional binding, worker calculation, trace, closure and a foreign
window rejection. Windows package CI runs this workflow and native Electron
regressions; packaged-ASAR checks load Core and its workers from the actual app.

External methodological/legal validation, real measurement uncertainty models,
independent catalog taxonomy and native Kazakh review remain required before a
production/regulatory acceptance claim. Physical examples are synthetic. No
industrial equipment, government submission endpoint or signing identity is used.

### Accounting v2 acceptance refinement

New calculations select `industrial-accounting-v2`; v1 is byte-frozen and remains
available by a fixed resolver for historical runs. In addition to v1's blocked
full-period result, v2 excludes the full transitive overlap cluster of a missing /
ambiguous interval from *partial* eligible mass and coverage. An ambiguous or
unreviewed counter reading cannot be skipped to bridge two other readings into
an inferred increment. This conservative refinement has explicit regression
cases and leaves prior snapshot results/replay unchanged.
