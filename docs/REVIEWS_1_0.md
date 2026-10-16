# IZDAR 1.0 technical acceptance

Reviewer: Codex under the user's explicit 2026-10-15 instruction to review,
repair and integrate continuously. This is technical code/test acceptance, not
independent penetration testing, employee approval or environmental certification.

## PR #27: plant intake

Findings corrected on its original head branch:

- P1: branch conflicted with current Desktop 0.7 UI/locales/preferences and would
  downgrade version metadata. Merged current main with a normal merge commit;
  retained 0.7 and integrated the mapping UI in RU/KK/EN.
- P1: unbounded CSV records/columns and file-read TOCTOU, malformed/duplicate
  workbook coordinates and silent cell truncation. Intake-v2 enforces row/column/
  text bounds, rejects malformed workbooks and reads at most 2 MiB + one byte.
- P1: invalid explicit timezone offsets could normalize into a plausible UTC
  reading. New converter rejects that interpretation; omitted local offsets block.
- P1: generated row-only observation IDs collide across distinct files. V2 binds
  generated IDs to source-file SHA plus row; physical timestamp duplicates remain
  detectable. No existing observation ID or source file is rewritten.
- P1: remembered selected-facility mappings could silently reuse a different
  foreign facility. Each foreign code requires review; mixed sites cannot be
  collapsed. Noncanonical status mappings also require review.
- P2: stale asynchronous previews and scope changes could show the wrong mapping.
  Preview generations discard stale replies; changing site cancels the session.
- Mapping tokens are bounded, expire after five minutes, stay tied to the chosen
  site/file, and never expose source bytes or a destination-path primitive.

Archived intake-v1 and prior evaluators/converters remain byte-identical. New
behavior is separately named intake-v2 and registered in the archive manifest.
Tests: 62 Node tests, 22 cross-engine cases, 22 archived files, real Electron
intake UI (timezone → preview → canonical commit → replay) passed locally.
Windows package CI includes that real UI test; all mandatory checks must pass on
the final head before merge. No public release or source dataset is published.

## PR #28: baseline/ADR and authority

Reviewed baseline SHA, live branches, versions, original scope decision, test
evidence and security limitations. Updated AGENTS/progress to record the user's
new authorization for continuous technical acceptance; external domain/signing/
pilot gates remain separate. Documentation does not certify any future feature.

## PR #29: period accounting and migration composition

- P1: schema 6 was refused and candidate schema 7 lacked intake columns. Merged
  #27's history normally; introduced **bridge 8**, preserving migration steps 1–7.
  Versions 3–6 retain original source/canonical bytes, snapshots and event hashes;
  candidate 7 receives only additive nullable intake columns. No backfill.
- Added real v6 intake-v1 and v7 accounting upgrade/reopen fixtures checking full
  reports, source hashes, original correction JSON/heads and pre-upgrade snapshots.
- Preserved same-window/main-frame/exact-local-page IPC guards. Strict DTOs remain
  at the new boundary. Workers use read-only snapshots, bounded concurrency/heap/
  deadline and close SQLite before resolving (important for Windows recovery).
- Reviewed duplicate/conflict/partial-overlap handling, rejected rows, normalized
  legacy timestamps, PM2.5 grammar, provenance and stale correction handling.
  Coverage never manufactures a period mass or regulatory violation.
- Verified failure of snapshot creation, late migration rollback, old-schema
  restore, missing evidence trigger and unknown-future-schema refusal.

Local composed suite: 90 Node tests; real accounting UI passed; frozen validators
and prior Alembic migrations are unchanged. Exact-head Actions and integration
commit links are recorded in IZDAR_1_0_PROGRESS.md after completion. Main and
public releases are excluded from this acceptance.

## Stage 1 foundation: technical review

Reviewed new physical/domain/schema/worker/IPC/UI paths and tested independent
hand-calculated reference results (four synthetic facilities), not generated
expected outputs from the implementation. No changes to archived intake/validator
algorithms, migration blocks 1–8, old correction JSON or source digests.

Findings addressed before acceptance:

- Prevented ambiguous counter baseline identities from bypassing interval dedup.
- Moved historical replay and all-stream closure source checks to bounded workers;
  serialized closure against concurrent writes with BEGIN IMMEDIATE.
- Added relational FKs/reference type/chain triggers and JSON-mirror CHECKs.
- Superseded/expired/unreviewed permits cannot yield a current approved comparison.
- Added explicit correction-period lineage, retaining closed snapshot hashes.
- Added cross-catalog current-row lookup so a revised catalog can explicitly
  supersede an earlier binding rather than creating a duplicate allocation.
- Suppressed stale worker results if the user switched site/source/period;
  exposed current-source change separately from historical closure replay.
- Lists are bounded with visible notices; computation rejects excess inputs.

Local: 108 Node tests, 68 tests in Electron, real Core UI, existing accounting UI,
packaged Linux app.asar/native SQLite/Core calculation/replay/closure passed.
Desktop npm audit reports zero vulnerabilities. 22 cross-engine parity cases and
all frozen digests pass. Final exact-head Windows/macOS CI remains the merge gate.

External legal/methodology certification, native Kazakh review, signed installers
and a real-site pilot remain separate blockers; internal arithmetic/review state
is not presented as an official legal result.

The first #30 head `87317b9` passed all five Actions checks, including Windows
real UI/native Electron/packaged-ASAR and macOS packaging. Further code review
found that blocked ambiguous intervals also need to invalidate partial eligible
mass/coverage of overlapping neighbors. Implemented separate accounting-v2 and
frozen-v1 resolver (no archive rewrite), plus independent regression and v1 replay
tests. New final-head Actions are required; the earlier green head is insufficient.

## Stage 2 internal draft packages: technical review

Official primary-source register committed before engine implementation. Captured
2-ТП form/instruction hashes, ПЭК amendment metadata and KGD 2026 channel notice;
unverified fields/effective dates/tax rules and specialist gates are explicit.
No official blank or electronic filing schema is imitated by the review package.

Reviewed/fixed before acceptance:

- New additive SQLite 10 only; pinned predecessor SHA and site/period/type/version
  FK/chain guards; separate append-only review decisions; full old Core snapshots
  and actual NULL/corrected source heads survive upgrade/rollback/restart/restore.
- Draft/review holds a serialized immediate transaction while the read-only worker
  verifies current sources and predecessor. Queued correction cannot create a
  falsely current review snapshot. Attribution/reference time starts inside the
  serialized operation, not before waiting for earlier work.
- No actor/path/SQL/executable overrides. Fixed trusted sender/frame/file/arity
  IPC; historical replay, JSON/XLSX generation and source checks are worker-bound.
- Manual Unicode validation and frozen OpenXML literal string cells prevent
  formula injection or silent malformed-text conversion. Database/WAL/SHM export
  destinations include Windows case-insensitive protection. Canonical JSON has
  no nonfinite/undefined values and preserves exact quantity strings.
- Local civil year is taken from the pinned, timezone-validated original boundary
  (not UTC year or a later OS timezone database). Canonical field/order rules do
  not depend on OS collation. Snapshot export bytes stay repeatable.
- Duplicate source/pollutant runs, partial/stale/missing streams, mismatched
  period/year/category and source/mobile scope cannot silently become totals.
  Tax payment and unapproved official field mapping remain unavailable.
- New Core input boundary v2 blocks future coverage as actual mass; archived
  physical algorithms/facts/hashes remain unchanged. Exact fractions remain
  visible alongside Core display rounding.
- Scope reloads commit UI data atomically and discard stale async responses;
  report preview/run choices retain pinned historical IDs beyond the recent list.
  Earlier report versions stay view/export-only, with a clear latest-revision path.

Local: 124 Node tests / 84 bundled Electron tests; existing intake/accounting/Core
UI plus three real report UI workflows with native XLSX/JSON export, review and
RU/KK/EN passed. Actual Linux app.asar loads registry/draft/replay/export workers.
Visual review of the synthetic report screen completed. Exact-head Windows/macOS
Actions and integration result are the remaining technical merge gate.

This accepts the internal draft engineering scope, not legal form alignment,
independent environmental/tax review, real signatures, government filing, Windows
manual pilot or signed distribution. The source register lists external blockers.

Final #31 exact-head acceptance: `b2f5498284671879c7501afa040a683e13e2ae29`,
CI run 38697845330 and package run 38697844929 all success, merged ordinarily as
`344ed79fc150069f2bba13b7824ab5fb6641be0f`. #30 exact-head acceptance similarly
completed on `2a459eb5a6ab45358333278071927a2acfd2d050` (runs 38693536184 /
38693536153; merge `0261ea2262470b7caf069bda6a1bf8daba3bcf3a`). Earlier
pending statements are chronological review notes; current status is accepted for
the described internal engineering scope. Both retain independent external gates.

## Reporting follow-up: complete scope membership

Further review after #31 identified a currentness gap: selected SO2 runs can remain
byte-identical when a previously absent NO2 stream is mapped into the same period.
Checking only the selected runs did not detect the changed full report scope.
Fixed in the separate reporting-scope branch by pinning and comparing all active
streams under `report-provenance-v2`, in the same bounded read-only transaction.
Legacy scope-less snapshots retain exact JSON/XLSX and require explicit scope
review instead of an invented membership backfill. The UI disables review for
that state and permits creating a current successor. No frozen rule/migration/
export code or historical digest was changed. Dedicated regressions verify the
old selected run stays unchanged while report currentness changes, the old export
is identical, a new incomplete draft is current-but-blocked, and legacy replay is
preserved. Applicable current-head CI/Windows/macOS remain the follow-up merge gate.

## Stage 3 inactive financial scenarios — review record

Scope: finance-scenario-v1/finance-export-v1, schema 11, inactive source/catalog/
validity-bound assumptions, exact cumulative arithmetic, evidence/revision chains,
read-only workers, typed local UI and six guarded IPC methods. This is an agent
technical review under user authorization, not a tax-specialist/security certificate.

Findings addressed before acceptance: money cannot use binary floats or implicit
MRP/coefficients; mass cannot be prorated across rate boundaries; duplicate streams
and incomplete/stale Core input cannot yield totals. Freshness checks include full
active membership and superseded assumptions. Snapshot pins are checked against
stored rule/Core hashes; predecessor chains are verified. Historical export ignores
live freshness when generating bytes, while returning currentness separately.

UI review fixed required/optional money fields and localized rate-unit labels;
facility/period changes clear old context. Native cancellation has no success,
database export overwrite and foreign frames/windows are refused. Schema-10 WAL
witness/report XLSX/closure/remediation fixtures verify additive migration, late
rollback, snapshot refusal and restore. Services/api work is reserved for the
separate developer, not modified here. Exact-head checks are recorded in the PR
after they actually finish; no whole-Stage-3 legal acceptance is claimed.

## API hardening takeover / PR #35

The user authorized Codex to finish the API branch after the separate author's
R1–R7 candidate. Review cd7f0be reproduced R8 lock-order deadlock (PG 40P01/HTTP500),
R9 concurrent duplicate OTP acceptance from cached User identities, and R10 missing
dummy hashing. The follow-up establishes rate guards -> fresh User -> Challenge,
revalidates revoked sessions after waiting, keeps failure updates inside the MFA
transaction, restores dummy verification and adds deterministic PG regressions.
No old migration, import/remediation/contract hash or Desktop code is rewritten.
Exact-head CI and merge evidence are recorded in PR #35 after checks finish.
See API_MFA.md for key/proxy/client limitations; legal certification is not claimed.

## Stage 4 internal approval engineering — technical review

Separate branch follows accepted API #35, not the API author's old reservation.
Scope: SQLite 12 exact-report packet roots and append-only lifecycle decisions,
internal-approval-v1 resolver, fixed sender-guarded IPC, bounded read-only workers,
native canonical JSON and localized Windows UI. No signing provider is simulated.

Review checks require latest report plus full active period membership and current
Core snapshots, not only unchanged selected values. Writes reserve BEGIN IMMEDIATE
before worker snapshot/insert; expected-head SHA prevents stale concurrent append.
A new report gets a separate package, never an inherited approval. Root pins exact
JSON/XLSX bytes and full report manifest; archived report result is rebuilt during
replay. Currentness stays outside historical export bytes. Root size is bounded
before artifact regeneration. Unknown protocols, fabricated signature states and
invalid/skipped/cross-facility decisions fail closed. OS actor/time are explicitly
not employee authentication/independence or trusted timestamp.

Migration tests preserve corrected original imports, ledgers, Core closure, report
XLSX and finance JSON through real schema-11 WAL snapshot, late DDL rollback/retry
and restoration; failed snapshot prevents upgrade and missing guards refuse open.
Older fixtures remove only empty newer objects before manufacturing old schemas;
old production migration steps and all 37 prior archived hashes stay untouched.
The new protocol and migration receive their own additional archive entries.

Local UI evidence includes complete lifecycle, unchanged historical package after
report successor, RU/KK/EN, facility isolation, blocked EDS, native cancellation,
database protection and actual foreign-window denial. All five older UI workflows
pass. Packaged Linux app.asar exercises actual approval replay/export workers.
Final complete counts and exact-head Windows/macOS CI are recorded in the Stage 4
PR after completion. This review is agent technical acceptance under the user's
mandate; external NCALayer/legal/specialist/identity/pilot gates remain open.

Final local counts: Node 155/155, bundled Electron 115/115, six real UI workflows,
syntax, audit (0 vulnerabilities), parity 22 and archive 39 passed. Visual review
of the synthetic approval preview completed. Windows/macOS acceptance remains
conditional on the PR's successful current-head Actions, not inferred from Linux.

Final review also found an export-refresh UI race: context could change after the
scope comparison but before awaited replay returned. The post-await guard now
checks organization, facility, period, reload sequence and loading state before
restoring a preview. The real UI regression pauses actual IPC replay, completes a
foreign-site reload, resumes it and asserts no old preview appears; export bytes
remain exact. Scheduling hooks exist only in the QA script, never the product.


Final Stage 4 acceptance: `a9f14f55813c318d132389dbc8830e700856ff84`, runs
38776255235 and 38776255166 all five jobs success. Actual Windows Node/Electron/UI,
installer and packaged-ASAR proof passed; macOS universal DMG/ZIP passed. #36 was
Ready before ordinary merge `bceda2caa6a1192c29640899354715d11a934bce` into integration.
The delayed replay regression was also run against pre-fix 9eb0f71 and failed on
the intended scope leak, while the accepted UI passes. Earlier pending statements
are superseded; external signature/employee/legal/pilot gates remain open. API #35
acceptance and integration evidence are recorded in IZDAR_1_0_PROGRESS.md.

## NCALayer read-only connectivity follow-up

Reviewed official PKI example/CommonUtils sources at pinned revisions (NCALAYER.md).
An explicit trusted zero-argument IPC action uses only fixed loopback TLS, system
plus bundled roots, no bypass/redirect, bounded WebSocket/UTF-8/response schema and
five-second cleanup. Unknown replies cannot be interpreted as signing success.
Test harness verifies the exact read-only request and pending-call coalescing.
The real UI probes the service and retains disabled signing. No test certificate
or access to the user's Windows loopback exists; real-device and EDS acceptance
are explicit external blockers, not simulated by green CI.

## Stage 5 exact interval rate scenarios

Technical review covers frozen evaluator/exporter resolution, replay-verified Core
metadata, exact time weighting rather than mean-of-rates, explicit cutoff/reference
time, contiguous history and bounded horizon. No cut interval proration or gap
filling; consistent duplicates collapse and conflicts/quality review block totals.
Zero is distinct from insufficient data. Internal permit/limit review and validity
are checked before conditional threshold time; upper-only/already-reached cases do
not invent a baseline/historical crossing. UTC time rounds upward by a pinned rule.

Source/period/catalog binding and Core output hash have independent SQLite guards.
Writes reserve IMMEDIATE before worker snapshot. Historical scenario currentness
is separate from canonical/XLSX bytes and original Core metadata is rechecked.
Export version is pinned explicitly. UI filters thresholds by selected pollutant;
post-await org/site/period/reload guards prevent delayed old-site previews. Model
values cannot enter Core observations or report totals. Unknown versions fail closed.

Migration tests preserve corrected imports, ledgers, closure, finance JSON, report
XLSX and approval package/chain through schema-12 WAL snapshot, late DDL rollback,
restoration and failed backup. Old production migration steps/39 archives remain
exact; three new model/export/migration snapshots will be archived separately.
All seven UI workflows and the new delayed-scope regression pass locally. Actual
current-head Windows/macOS and final counts are recorded in the Stage 5 PR after
CI. External model/domain/legal/pilot and genuine EDS acceptance remain open.

Final local Stage 5 review: 174 Node / 134 bundled Electron tests, seven actual
UI workflows, syntax, audit (0), parity 22 and archive 42 pass. XLSX is parsed to
check exact scenario cells and provenance, not merely its ZIP prefix. Visual
review completed on the synthetic forecast preview. Clean production dependency
paths and real forecast workers resolve inside packaged ASAR. Current-head remote
Windows/macOS success remains mandatory before ordinary integration merge.


## Final acceptance of NCALayer diagnostics and Stage 5

NCALayer #38 exact head `90381a7d2dbe189cb0508989155109721f0e9ea6`:
CI 38779441966 and Windows/macOS 38779441930 all five jobs success; ordinary
merge `0fee9a323433db0b76b8e0b8c6425e04f6e7efe7`, integrated CI 38780445850
success. This accepts the read-only probe, not authentic EDS.

Stage 5 #39 exact head `f257f68e40f567c33e0f5a1279aada458185c4ad`:
CI 38783206212 and Windows/macOS 38783206274 all five jobs success, including
seven real Windows UI flows, installer and actual ASAR checks. Ready before
ordinary merge `460636d5bc57c7b33e172e2bcef56c43b91bfc10`; integrated
CI 38784214417 success. Local final: 174 Node / 134 Electron tests, syntax,
seven UI flows, 22 parity cases, 42 frozen archives, zero audit vulnerabilities.
The 39 prior archives and existing production migrations/ledger hashes are
unchanged. The three new forecast snapshots are now frozen separately.

This completes the internal engineering/synthetic gate for Stage 5, not external
model/domain validation, statistical calibration, legal use or pilot acceptance.
No true EDS method is exposed: a test identity and independently validated
GOST/CMS certificate/trust/revocation handling are still required. Stage 6 is
not claimed implemented here. Main and public tags/releases remain untouched.
Earlier conditional acceptance notes are superseded by these exact-head results.
