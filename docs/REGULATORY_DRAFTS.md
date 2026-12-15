# IZDAR regulatory review packages (Stage 2)

Three **internal draft workflows**: ПЭК/ӨЭБ, ФНО 870.00 and 2-ТП (воздух)/2-ТП
(ауа). They are not approved government blanks, legally verified calculations,
signatures or submission adapters. Source capture preceded engine code:
[official source register](regulatory/KZ_REPORTING_SOURCE_REGISTER.md).

## Actual workflow

Choose organization/site → prepare a reviewed accounting period and Core runs →
Report drafts → choose type/period → select one run per source/pollutant → inspect
missing inputs → add manual identity/location/program/applicability evidence →
save an immutable draft → inspect quantities, findings and source trace → request
specialist review → optionally record internal review → export XLSX / canonical
JSON using the native save picker. Missing fields stay absent and never become
zero. Three real Electron synthetic workflows exercise this entire path.

Candidate constraints are explicit product rules: quarter for ПЭК/ФНО and year
for 2-ТП; the ФНО reference capture is scoped to 2026. This does **not** establish
legal filing frequency. Period type/calendar comes from reviewed Core metadata;
a correction period refers to its closed predecessor. Local year is derived in
the named timezone, not from the UTC date's year. An unended period cannot be
ready for specialist review. ПЭК draft categories are I/II from the captured act
metadata; applicability and exceptions still require independent acceptance.

## Definitions, source capture and manual evidence

`report-definitions-v1` pins type/jurisdiction/form reference, internal field
schema, candidate scope, aggregation policy and source reference. Full definition
and source-register snapshots/digests are bound to every revision. Captured dates,
PDF hashes, confirmed facts and unresolved fields/effective dates/channel/schema
questions remain distinct. No copied earlier-year template is called current.

All calculated fields use **IZDAR internal IDs**. No official cell mapping is
approved. Source treatment/capture quantities, monitoring-program fields and
ФНО payment stay explicitly unavailable when not supplied by an implemented,
verified domain. The engine does not invent tax rates or infer captured/untreated
mass from an observed emitted mass. Official substance taxonomy and KATO existence
remain unverified even when a string passes syntax checks.

Manual entries contain field/value/reason/evidence reference/SHA and OS actor/time.
Unknown fields, actor overrides and malformed/control/ill-formed Unicode fail.
When adding or correcting details, enter the source, document reference
and file SHA-256 on step 3. This basis applies only to the new or changed
values. Unchanged fields retain their own evidence, author and date. The
form does not borrow a document from the first field of an older revision.
For an evidence-only revision, entering a new basis without changing any
field or removing any entry deliberately updates **all** manual entries.
Leave the three evidence inputs blank to preserve existing attribution.
Syntax checks for 12-digit BIN/IIN and 9-digit KATO
do not validate identity, ownership or classifier existence. No sensitive real
customer values are included in fixtures.

## Quantities and provenance

Inputs are saved Core runs, never imported-file totals. Each run is historically
replayed and its current source snapshot checked in one read-only WAL transaction.
Different sites/periods are refused. Duplicate source/pollutant selection, absent
current streams, incomplete coverage and stale remediations block technical
readiness and aggregate totals. Exact line quantities retain their own historical
status/reference. Mobile sources are not accepted by the stationary-source 2-ТП
draft. Permit/limit and substance-mapping review limitations stay visible.

Computed lines retain source/catalog/method/permit IDs, exact kg/t fractions,
run/algorithm/digests, interval derivation, both counter endpoints where relevant,
import original/canonical/contract/correction hashes and uncertainty text. Totals
sum only compatible, complete source streams by pollutant; no double count of
one source under two catalog revisions. Exact rational conversion kg→t is 1/1000.
No tax/official rounding mode is assumed.

Core input boundary **industrial-core-v2** additionally refuses future observation
or interval coverage as actual mass (estimates are a separate fact type). This is
new-input validation with a recorded domain version; no frozen arithmetic engine
or historical fact/report/hash was edited. The Core UI also shows exact fractions
so a tiny positive quantity cannot appear solely as a rounded display zero.

## Revisions, review and export

SQLite **10** adds `report_revisions` and separate `report_review_decisions`, both
append-only. Report revisions pin predecessor ID/SHA, version, manifest digest,
state, reason and OS attribution. Composite FKs and a revision-chain trigger guard
site/period/type/version lineage. Replay validates predecessor hashes and rebuilds
the saved result from its original input snapshot, including old source-register
and definition versions. Later correction/configuration changes do not rewrite it.
Current-source status is returned separately from the pinned historical artifact.

Only these states exist: `DRAFT`, `READY_FOR_SPECIALIST_REVIEW`,
`REVIEWED_INTERNALLY`. Each transition appends a new revision and decision evidence,
requires unchanged saved inputs and no blocking technical findings. Internal
review is explicitly OS-attributed, not authenticated independent specialist
approval. `SIGNED` and `SUBMITTED` are rejected; `regulator_aligned` and
`machine_submittable` remain false in every state. Public release is not implied.

Canonical JSON v1 is UTF-8 with lexically sorted object keys, original array order,
JSON primitives, integer metadata and exact quantity strings (no nonfinite,
undefined or floating money values). Its SHA-256 is the revision's output digest.
The versioned XLSX exporter uses the frozen OpenXML writer, fixed ZIP metadata
and literal inline string cells. Exporting one unchanged revision repeats the
same bytes. Formula-like manual text is never evaluated. Workbook sheets show
summary, accounting lines, manual/missing inputs, source/interval evidence,
physical observation rows, validation and revision audit. The full canonical JSON
is a separate export, not an oversized embedded worksheet cell.

Export, replay and draft calculation run in the shared bounded Core worker pool
(two workers, 128+16 MiB JS heap, 15 seconds). Creation/review holds a serialized
immediate transaction until worker verification finishes, excluding a concurrent
source correction from slipping between verification and save. Timeout/error
rolls back without a successful revision. The old coverage pool is unchanged.
Native picker is the only destination authority; renderer exposes no paths,
network/SQL/executable rules. Database/WAL/SHM destinations are refused, including
case variants on Windows. Scope loads are applied atomically and stale async
results are discarded when the user switches facility/period.

Bounds: 24 runs/draft, existing Core input limits, 100 saved report revisions per
period, 16 MiB canonical/export payload, 32 JSON nesting levels, 20,000 rows/sheet,
16 columns, 32,767 characters/cell and the frozen transport's 8 MiB part/16 MiB ZIP
expansion limits. Overflow is an explicit failure. UI lists at most 100 findings;
JSON retains full saved findings. Bounds are review-package limits, not measured
continuous industrial-telemetry capacity.

## Upgrade, recovery, verification and remaining gates

Steps 1–9 and Alembic 0001–0004 remain byte-identical. Mandatory WAL-inclusive
snapshot precedes structural upgrade. Migration 10 is additive/transactional;
late failure rolls back to 9 with a trusted snapshot. Existing 3–8 fixtures still
verify originals/canonical CSV/contracts/corrections after upgrade. Schema-9
fixtures retain closed Core runs, source ledgers (including actual NULL heads),
restart, restore and missing-trigger refusal. Old binaries refuse schema 10.
Restore with the matching binary and a clean location, never stale WAL sidecars.

Tests cover all three synthetic workflows, missing metadata, duplicate streams,
period/year mismatch, bad KATO/tax IDs, site isolation, literal-formula export,
canonical SHA/byte repeatability, immutable review transitions, tampering, queued
correction vs review, changed source/new revision and historical replay. Actual
Windows CI runs production UI/preload/IPC/store/workers and native export; asar
QA checks packaged source registry, replay and JSON/XLSX worker resolution.

Open external gates: consolidated ПЭК/ФНО fields/effective dates/rounding, applicable
2-ТП consolidation/taxonomy, current KATO reference, environmental/tax specialist
acceptance, native Kazakh terminology review, real Windows manual install/upgrade/
restore, signed installers and an authorized industrial pilot. Primary notices
or green CI do not satisfy these gates. No government auto-filing, NCALayer or
real equipment connection is implemented. Later finance rules require their own
verified effective-date registry and signed-off reference cases; absent rules
never produce a monetary obligation.

### Current-period membership verification v2

New snapshots additionally pin `report-provenance-v2` and the complete active
source/catalog stream membership in the same read transaction. Opening/exporting
checks both selected run digests and this full membership. Adding a new pollutant
can leave every previously selected run unchanged; the old report is still marked
`changed_since_snapshot` and needs a successor. A new incomplete draft can be
current while explicitly missing a stream; these are separate states.

Earlier v1 manifests did not record full membership. Their canonical JSON/XLSX
and historical replay remain unchanged, but current-scope status is conservatively
`requires_scope_review`; creating a successor records verifiable membership.
No membership is backfilled or inferred into an old manifest. Review is disabled
until a current successor is saved. Frozen calculation/export modules are intact.

### Site identity projection `report-site-v1`

Earlier drafts embedded the whole `facilities` row in report content and its
`content_sha256`, including QC screening limits, remembered intake column
layouts and the reporting-day offset. Ordinary site settings changes or any
mapped import therefore changed the content and blocked every later review
transition with `invalidTransition`. New DRAFT revisions record
`site_projection_version: "report-site-v1"` and pin only what the package
renders and links: facility `id`, `organization_id`, `code`, `name` and the
organization `id`, `name`, `created_at`. These settings no longer appear in
report JSON/XLSX or approval packets.

Revisions without the field keep their whole-row content and verify unchanged.
A review transition reproduces its parent's content, so a transition from such
a parent still uses the whole row and still requires unchanged site settings;
saving a new DRAFT successor switches the chain to the projection.
