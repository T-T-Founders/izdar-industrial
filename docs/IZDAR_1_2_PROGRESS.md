# IZDAR 1.2 — Industrial Data Hub progress

## 2026-10-22 — integrated historical-workload stabilization

Continues Draft #98 / `integration/izdar-1.2` from `dcdfeadd`, main `1409b9b`.
All original #91/#92/#93 heads and ordinary merge ancestry are preserved. CPU
profiling and SQL plans reproduced a payload sort, repeated evidence parsing and
retention of unselected readiness snapshots. Runtime candidate `2d1b396` uses
existing indexes and independent streaming cursors, shares equal per-issue
evidence only within a verified read, and releases unselected snapshot payloads
after full model replay. No schema/algorithm/threshold/IPC change or trusted cache.

All 41 focused issue/readiness/cursor tests pass, including off-page tampering,
semantic replay despite a forged consistent chain, projection equivalence,
facility scope and cursor cleanup. All six integrated capacity probes pass;
Gateway-to-reviewed-Core/correction/offline-restore and five stabilization
recovery cases pass. Archive/migration/parity, Gateway and production audit pass.
Full Desktop/Electron and exact final-head Linux CI are repeated after the
documentation commit, with results appended to #98. See
[measurements and limits](IZDAR_1_2_HISTORY_PERFORMANCE.md).

No native Windows executor is attached. Native/target-PC performance and
independent review remain blocked: **NO-GO for main/release; GO for independent
review**. No versions, installers, signing or publication. IZDAR 1.3 is a separate
planning-only branch after this integration candidate; no regulatory algorithms
are added to 1.2.

The first exact-head delivery (`7f9038d`) passed 973 Desktop tests and Linux CI
(262 focused tests), but manual log review exposed an uncaught undefined-icon
exception omitted from the earlier smoke assertions. Runtime commit `7757e6f`
replaces only that unsupported Readiness icon reference with an existing asset.
A new literal-icon regression reproduces the failure before the fix; all 11
locale/icon tests and strengthened real UX/HSE smokes then pass. Complete icon
hydration and uncaught-renderer failure assertions remain enabled. Final-head
full regression and CI are rerun; prior green checks do not substitute for them.

## 2026-10-20 — Slice 1: approved folders and durable intake queue

Branch: `feat/industrial-data-hub`; target: `main`; Draft review only.
Base inspected: `0de339f1a2d18a2be8a1941d10945e9235e5ca35`.
PR #90 is merged at this base (head `0fca51f`), including the Windows test fixes
and rule-engine 1.3.0 changes. Those changes are reused, not duplicated.
PRs #91 (data workspace) and #92 (guided findings) remain separate Draft PRs.

### Existing components reused

- LocalStore disk SQLite/WAL, serialized mutations, upgrade snapshots/backups.
- Long-lived import worker, canonical intake-v4 conversion, remembered site layouts,
  deterministic source identity decisions and original file-row mappings.
- Existing versioned validation, quality screening, immutable imports, SHA-256
  replay, append-only corrections, PEK exports and source-history index.
- Core source/period/methodology, exact accounting, report drafts, approvals and
  forecast modules remain unchanged. Gateway FC04 acquisition and explicit Desktop
  evidence import remain separate; API/Web are not synchronized with Desktop.

### Implemented

Native opt-in local folder approval per facility; pause/resume/removal;
nonrecursive bounded polling; stable open-handle CSV/XLSX capture; persistent
source snapshots; automatic processing; explicit mapping review; errors/retry;
waiting-job cancellation; recovery after restart; exact duplicate links;
changed-file/overlap review; paged queue and chained history in RU/KK/EN.

Schema 19 adds four append-only queue tables. Completion/import insertion is one
transaction; old schemas and evaluators are unmodified. See
[architecture, limits and trust boundaries](INDUSTRIAL_DATA_HUB.md).

### Verification

Validation uses pinned Node 22.20.0. The full Desktop regression run passed
850 tests with no skips/failures. A final pre-read backpressure guard was then
added and verified by all 24 focused Hub tests, including refusal to read a source
when capacity is exhausted and successful capture after a slot becomes available.
Exact-head focused CI is recorded in the PR. Syntax, real Electron Hub workflow, archive closure (59 files /
72 local edges), all 12 frozen Alembic revisions and cross-engine replay/parity
also pass. Parity covers 22 legacy cases, 59 v4 cases, 20 typed-cell workbooks,
452 converter workbooks and 70 v5 cases per supported engine/locale; all 59 frozen
replay files are unchanged. Tests explicitly cover schema rollback, missing guards,
folder identity changes, links/traversal/oversize, concurrent rewriting, facility
scope, original snapshot retention, unchanged source digests after remediation,
exact duplicate links, overlap/manual review, retries/cancellation, capacity and
real child-process interruption before and after commit. A 520-file traversal
case checks bounded discovery does not starve larger folders.

The real Electron smoke covers actual main/preload/renderer controls, automatic
validation, the existing mapping wizard, errors, event history, escaping,
RU/KK/EN, keyboard focus, 200% zoom and site changes. Only the native picker is
stubbed; the production five-second stability wait is exercised.

### Benchmark

Run `node apps/desktop/scripts/bench-hub.cjs` (`hub-50-v1`). Synthetic Linux workload:
50 incoming files over two facilities plus two changed revisions; 40 measurements
per canonical file, CSV/XLSX and unfamiliar journal layouts, known/new sources,
invalid numbers and missing intervals. Expected result: 52 jobs, 42 completed
(including two exact-duplicate links), eight awaiting review, two parser failures,
40 saved imports / 1,600 observations / two validation errors. Original files and
all completed imports are checked after restart/replay.

Final local measured run (Node 22.20.0, Linux, after the full regression run):
2,186.7 ms for initial discovery/capture/drain/recovery, 22.87 files/s;
capture-to-completion p50 1,319 ms / p95 1,994 ms; sampled peak process RSS including
worker threads 120.8 MiB; Node main event-loop p99 21.35 ms / max 24.85 ms;
queue reopen/recovery 7.8 ms. The injected clock excludes the five-second producer
settlement wait. Revision review and final full replay occur after the throughput
timing window. Numbers are machine/load-specific, not a Windows or scale guarantee.
The JSON output includes the full result and measurement boundaries.

### Outstanding acceptance gates and integration

- Native Windows filesystem/junction/identity/locked-file and real UI checks before
  release, without packaging. Linux tests are not Windows acceptance.
- Independent review of the new queue schema, source capture and atomic link.
- No installer builds, version bump, release publication or merge is authorized
  by this slice. Existing release gates/workflows are preserved.
- Draft #91/#92 touch shared app integration, asset allowlist, localization,
  HTML and styles. Keep their modules and this module together during integration;
  combine script/allowlist entries and UI hooks instead of replacing either file.
  A nonmutating `git merge-tree --write-tree` check found conflicts with #91 in
  `src/security.cjs` and `ui/i18n.js`, and with #92 in `src/security.cjs`. These
  are additive asset/translation integration points; other shared files merged
  textually in that check, which does not prove combined runtime compatibility.
  Each Draft requires its own updated-base UI acceptance; neither was merged.
- Quiescence is a conservative check, not proof an arbitrary producer has finished.
  Reliable handoff requires producer close/flush/atomic rename.
- Retained queue capacity is bounded; archival/retention is not implemented.
  At retained-byte/job/event capacity, stop and design a reviewed archive policy.
- OS attribution is not independently authenticated employee identity. Nothing
  claims legal certification, equipment attestation or environmental compliance.

### Remaining development order

1. **Implemented in slice 2 below:** named/editable, facility-scoped import profiles
   and deterministic recognition, using the existing converter.
2. **Implemented in slice 3 below:** measurement history/monitoring with explicit
   quantity semantics, duplicate exclusion, gaps and configured internal screens.
3. Operational issue register, explicit review decisions and audited correction links.
4. Period readiness and explicit candidate accounting bindings/report evidence.
5. Controlled gateway file handoff and a complete 1.2 end-to-end acceptance scenario.

The 50-file intake test is not the full monitoring/issue-register/readiness
acceptance scenario. At this checkpoint, those functions were not implemented.


## 2026-10-20 — Slice 2: named profiles and deterministic recognition

Continues `feat/industrial-data-hub` / Draft PR #93 from `8babe72`. Before coding,
queue storage limits and duplicate snapshot storage were reviewed and an
[evidence-first retention proposal](DATA_HUB_RETENTION_PROPOSAL.md) documented.
No deletion or archival implementation is enabled.

Implemented named, editable, facility-scoped CSV/XLSX mapping profiles using the
existing wizard. Validation/save creates no import or quality approval. Automatic
reuse is explicitly enabled; only one exact format-v1 match is eligible. Ambiguous
matches, changed structure, disabled/unmatched formats and existing content-review
warnings require confirmation. A changed captured source can explicitly validate
a new profile revision. Old imports retain their original revision/use evidence.

Schema 20 adds immutable profile roots, chained revisions and import-use links.
Validation and parsing stay in the import worker. Original hashes, contracts,
source-row mappings, archived algorithms and schema 19 are unchanged. New uses
commit atomically with import/queue completion. Profile counts, revision counts
and serialized definition sizes are bounded. See the [profile contract and limits](NAMED_IMPORT_PROFILES.md).

Local acceptance: 870 Desktop tests pass with zero failures/skips, including
18 focused profile tests. The real Electron profile workflow passes creation,
validation/save without import, automatic reuse, rename/disable/history, ambiguity
resolution, escaping, RU/KK/EN, keyboard focus, 200% zoom and facility isolation.
Syntax, 59-file archive closure, 12 frozen Alembic revisions and pinned-Node
cross-engine replay/converter parity pass. Every schema 1–19 upgrades; populated
schema-19 queue snapshots and correction ledgers remain unchanged after upgrade.
Profile verification and parsing use the existing worker. Final cross-PR checks
and exact-head CI are recorded in PR #93. No Windows packaging, merge or release is performed.
The next functional slice is measurement history/monitoring. Operational issues,
period readiness and gateway queue handoff remain outstanding.


Slice-2 compatibility check (nonmutating merge-tree simulation): #91 remains at
`9f8f5a33094c9591fa4ba1c9cd74bcc351119bba`, #92 at
`cc18209e782577bc1286d4e224452247ac823b2d`. As in slice 1, #91 conflicts in
`src/security.cjs` and `ui/i18n.js`; #92 conflicts in `src/security.cjs`.
Combine all additive UI asset allowlist entries and translation objects on future
integration. Shared app/HTML/styles changes merge textually, but combined runtime
acceptance is not claimed. Neither PR nor its branch was edited or merged.

The retained 50-file queue workload also passes under schema 20: 52 jobs including
two revisions, 40 imports, two duplicate links, eight awaiting review and two
malformed-workbook failures, with original bytes and replay verified. Latest local
Linux run: 2,324.6 ms / 21.51 files/s, sampled peak RSS 127.3 MiB, main event-loop
p99 24.38 ms. This baseline workload has no named profiles; profile behavior is
covered by the focused cases and real UI test. Settlement waiting is excluded by
the injected clock; this is not Windows or maximum-capacity performance evidence.

## 2026-10-20 — Slice 3: industrial measurement history and monitoring

Continues `feat/industrial-data-hub` / Draft PR #93 from `e8996f4`. The working
Desktop view is **My files → Measurement history**. It provides facility-scoped
verified imported observations; source/substance/quantity/UTC-range/quality
filters; a single-stream scatter plot with explicit coverage; complete 25-row
pagination; original evidence links and existing audited correction navigation.
Returning after a correction refreshes the view and clamps pagination. RU/KK/EN,
keyboard focus and 200% zoom are covered by the real Electron workflow.

The screen reuses full import/history/correction replay, the existing worker,
Core exact physical quantities and the Rules Engine duplicate-grouping block.
No emission total or new historical validator is introduced. Unknown/censored
values remain visible without invented exact values. Repeated/conflicting
observations remain visible but are all excluded from charts, interval coverage
and change baselines. Queue links to existing imports add no measurements.
Missing source mappings disable row navigation rather than guessing a title-row
offset; original import IDs and hashes remain available.

Optional internal per-stream intervals, upper thresholds and relative-change
screens require an explicit save and reason. Additive schema 21 stores immutable
settings revisions with predecessor/hash checks and stale-save protection. No
existing migration, source hash, correction chain, import or accounting result is
rewritten. Missing intervals cover only completed UTC buckets; zero-baseline
changes are explicit review signals. Quality/heuristic findings are not legally
verified regulatory violations. See [the monitoring contract](MEASUREMENT_MONITORING.md)
for exact comparison semantics and limits.

Local verification on pinned Node 22.20.0:

- **885 Desktop tests passed**, no failures/skips, including **14 monitoring**
  tests. Coverage includes exact units, duplicates and queue links, more than 150
  reachable observations, the explicit 500-point chart cap, independent gap
  pagination, empty/invalid inputs, unknown times, heuristic errors, facility
  isolation, settings rollback/staleness/tampering, source-row mappings and
  correction-driven refresh with unchanged original SHA-256.
- Every schema **1–20** upgrades with unchanged historical meaning. A new schema-20
  fixture is written by its own `e8996f4` code. Existing fixtures and migrations
  are unchanged; populated imports and correction ledgers survive 20→21. The
  complete existing creation/upgrade/crash fault sweeps also pass.
- Real Electron monitoring, named-profile and folder-intake workflows pass.
  The monitoring smoke uses the actual existing correction form and required
  reason. Folder-smoke waits now require enabled controls and settled scope;
  assertions and production settlement checks are retained.
- Syntax/security/IPC/localization checks, 59-file frozen archive closure,
  12 frozen Alembic revisions and pinned-Node cross-engine replay/converter
  parity pass. The retained 50-file queue workload still verifies all original
  files and replays: 40 imports, 1600 observations and two exact duplicate links.
- `Data Hub / Linux` now includes monitoring tests, existing Rules Engine
  regression cases and the real monitoring smoke. Exact-head CI evidence is
  recorded in PR #93. No Windows installer or release workflow is requested.

Nonmutating merge-tree checks against the staged slice confirm #91
(`9f8f5a33094c9591fa4ba1c9cd74bcc351119bba`) conflicts in `src/security.cjs` and
`ui/i18n.js`; #92 (`cc18209e782577bc1286d4e224452247ac823b2d`) conflicts in
`src/security.cjs`. New monitoring files have no name collision. Preserve all
asset allowlist entries, dictionary additions and UI hooks during a later
integration; a clean textual merge of other shared UI files does not prove
combined runtime behavior. Neither Draft was edited or merged. Main remains
`0de339f1a2d18a2be8a1941d10945e9235e5ca35`.

Remaining limitations: native Windows acceptance is pending; replay at maximum
facility capacity is not benchmarked; fixed UTC buckets are not a site-calendar
sampling schedule. Existing import contracts and Core fact/period semantics are
not expanded or reclassified. The workspace is refreshed on entry or explicitly,
not a live equipment connection. Queue archival/retention remains a proposal;
no evidence is evicted. No merge, release, version bump or installer build.

**Next slice:** operational issue register with explicit review decisions,
source/correction links and immutable decision history. Period readiness,
explicit candidate Core bindings and controlled gateway handoff follow it.


## 2026-10-21 — Slice 4: environmental issue register and audited review

Continues `feat/industrial-data-hub` / Draft PR #93 from `6112791`. The dedicated
**Data issues** workspace captures existing validation findings, monitoring
anomalies, duplicate groups and individual missing intervals. Facility-scoped
search, filters and 25-item pagination cover the register, review history,
evidence records and source manifests. Each finding retains severity separately
from its validation-rule, heuristic, configured-screen or unknown detection basis.
These are technical quality findings, not established regulatory violations.

Explicit scans create stable issue identities and immutable evidence. Notes and
New / Under Review / Awaiting Confirmation / Resolved / Dismissed decisions append
reasoned, OS-account-attributed events with stale-head protection. Corrections use
the existing audited file workflow. A correction/new import/settings change marks
the assessment stale; explicit original-window reevaluation appends present,
absent, unknown or outside-scope evidence without changing review status.
Resolution requires a fresh absent finding; dismissal requires a current,
trusted assessment and reason. Reappearance never silently reopens a decision.

Additive schema **22** has immutable issue roots, scan/event chains and forward-only
head projections. Readers verify guards, source/setting fingerprints, identities,
chains and committed issue sets. Six fixed sender-guarded IPC methods dispatch to
the existing serialized worker. Failed scans and capacity refusals commit nothing.
A snapshot-bound cache barrier prevents an old WAL read from passing its verdict
into the next transaction after an external commit. Original imports, SHA-256,
correction history, archived algorithms and migrations 1–21 are unchanged.

Monitoring edge-case review found one genuine defect: the import validator accepts
signed zero but monitoring v1 excluded it. New **measurement-monitoring-v2** admits
only exact signed zero while preserving original text and prior-value evidence.
Negative nonzero values remain excluded. Exact zero-to-zero, zero-to-positive,
positive-to-zero and threshold-equality semantics have focused regressions. The
old monitoring evaluator and Core quantity converter are unchanged.

Verification on pinned Node 22.20.0:

- Full Desktop regression: **905/905 tests passed**, no failures or skips, including **16 issue-register/IPC/schema
  tests** and **3 monitoring-v2 regressions**. Coverage includes explicit review,
  multiple findings per record, unknown rules, >150 issues, history/manifest
  pagination, missing/title-row CSV/XLSX mappings, duplicate links, gap identities,
  facility isolation, CAS, rollback, capacity, guard/head tampering, concurrent
  settings changes, two-connection WAL reads and unchanged correction/source hashes.
- Historical schemas **1–21** upgrade; the new schema-21 fixture is generated by
  its own `6112791` code. Older fixtures are unchanged. Populated monitoring,
  sources and correction ledgers survive 21→22; creation/upgrade/crash sweeps pass.
- Four real Electron workflows: issues, monitoring, named profiles and folder
  intake. Issues covers explicit scans, paging/search/filters, escaped multiline
  notes, source manifests, original-row focus, the actual audited correction form,
  stale closure blocking, reevaluation, resolution and dismissal, RU/KK/EN,
  keyboard focus, 200% zoom and site isolation. A dismissal preserves the finding.
- Syntax/security/IPC/localization, 59-file archive closure, 12 frozen Alembic
  revisions and cross-engine replay/converter parity pass. The retained 50-file
  intake workload verifies 40 imports, 1600 observations and two duplicate links.
- `Data Hub / Linux` includes issue tests and all four Electron workflows. Exact
  final-head CI is recorded in PR #93. No Windows packaging is requested.

Nonmutating integration simulations preserve #91 at `9f8f5a3` and #92 at
`cc18209`. #91 still conflicts in `src/security.cjs` and `ui/i18n.js`; #92 conflicts
in `src/security.cjs`. Combine additive asset allowlists/dictionaries and test
shared UI hooks at future integration. Neither Draft nor its branch was modified.
Main advanced independently through #94/#96/#97 to `1409b9b`: the simulated
combination has no textual conflicts, and **53 focused issue/monitoring/cache/QA/
localization tests plus the real Electron issue workflow pass** in an isolated
tree. This is not a branch merge or full combined-runtime acceptance.

Limits: 10000 issues, 100000 events, 1000 scans, 128 MiB retained JSON/text evidence,
64 KiB per-event evidence; database/WAL/index/backup overhead is additional. No
history is evicted, including closed issues. Capacity fails explicitly; retention
remains a separately reviewed archive proposal. Native Windows acceptance and
maximum-capacity performance remain pending. Local OS attribution is not external
employee authentication or a certified signature. See [the issue-register
contract](ENVIRONMENTAL_ISSUE_REGISTER.md). No merge, version bump or release.

**Next slice:** period-readiness review with explicit candidate Core bindings,
evidence completeness and unresolved operational issues; controlled gateway
handoff remains later work. No automatic accounting or regulatory approval.

## 2026-10-21 — Slice 5: reporting readiness and controlled Core bindings

Continues `feat/industrial-data-hub` / Draft PR #93 from `5197430`. The dedicated
**Reporting readiness** workspace uses an explicitly selected existing period and
expected Core source/catalog pairs. It shows the saved original timezone/offsets
and start-inclusive, end-exclusive UTC comparison. Reproducible **Ready for Review,
Attention Required, Blocked and Insufficient Evidence** outcomes retain every
reason, coverage breakdown and evidence/issue link. These are technical outcomes,
not legal compliance, regulatory approval or a signed report.

Coverage, missing intervals, exact quantities and duplicate screening reuse the
existing monitoring/Core/Rules Engine paths. Unknown source/substance rows cannot
silently disappear from scope. Missing schedules or a current issue scan are
insufficient evidence; integrity/invalid/duplicate inputs block. Quality warnings,
missing configured intervals and unresolved operational issues remain explicit.
Browsing writes nothing. Later source, mapping/profile, correction, issue decision,
Core allocation or configuration changes stale old snapshots without rewriting them.

Core inspection confirmed that the import contract provides point observations;
it does not establish interval mass, duration, rate context, gas flow or counter
classification. The new guided route therefore supports **explicit interval mass
only**. It requires compatible original mass units, source identity/validity,
current reviewed Core context/method, user-entered endpoints and semantic evidence.
Proposal, acceptance and separately confirmed internal-draft creation are distinct
actions with required reasons. Other contextual methods remain in existing Core
tools. No concentration/rate inference, automatic correction or fact supersession.

Additive schema **23** retains assessment/proposal/acceptance/draft events and a
forward-only facility head. Seven fixed IPC methods use the existing serialized
worker. Snapshot replay, source/currentness checks, stale heads, strict scope,
append-only guards and retained Core fact/run verification fail closed. Draft
facts, existing-engine calculations and the receipt commit atomically. The live
Core store shares its original fact validator and run persistence for transaction
composition; no second accounting engine or archived rule is introduced. Partial
Core coverage still has no period total. Finalized records and period closures
are untouched; no report is approved, submitted or signed.

Verification on pinned Node **22.20.0**:

- **927/927 Desktop tests passed**, no failures/skips: **20 focused readiness,
  binding, IPC and schema tests**, plus new localization coverage and schema-22
  historical fixture. Cases include all four outcomes, UTC/Almaty boundaries,
  missing/unknown evidence, duplicate links, original title-row mappings and named
  profile provenance, corrections/issue/configuration staleness, unsupported and
  censored values, unchanged signed-zero semantics, explicit review/confirmation,
  partial Core results, closed periods, rollback, CAS, receipt-link tampering and
  immutable source/correction evidence. Existing full crash/fault sweeps pass.
- Historical schemas **1–22** upgrade to 23. The new schema-22 fixture is written
  by its own `5197430` code; older fixtures and migrations are unchanged. Populated
  issue decisions, monitoring settings, original bytes and correction ledgers
  survive upgrade. DDL failures roll back; missing guards fail on reopen.
- Real Electron readiness workflow passes insufficient-to-ready assessment,
  explicit scope/issue scans, source-row focus, escaped evidence text, proposal,
  acceptance, separate draft confirmation, existing Core total and direct saved-run navigation, stale repeat
  protection, original issue navigation, RU/KK/EN, keyboard focus, 200% zoom and
  facility isolation. The Linux workflow now runs all five Hub/profile/monitoring/
  issue/readiness smokes. Exact-head CI evidence is recorded in PR #93.
- Syntax/security/IPC/localization, the **59-file** archive closure, **12** frozen
  Alembic revisions and pinned-Node cross-engine replay/converter parity pass.
- Synthetic reporting workload: **8 sources, 7 days, 1344 hourly observations**,
  complete selected coverage and unchanged source replay. During a concurrent full
  regression run: cold 1412.6 ms, warm 449.4 ms, sampled process peak RSS 176.5 MiB,
  main-loop p99 50.69 ms. These are environment-specific observations, not maximum
  capacity or Windows acceptance. The existing intake workload remains in CI.

Nonmutating merge-tree checks keep #91 (`9f8f5a3`) and #92 (`cc18209`) unchanged.
#91 conflicts in `src/security.cjs` and `ui/i18n.js`; #92 in `src/security.cjs`.
Preserve combined asset allowlists, dictionaries and shared UI hooks at future
integration. Current main `1409b9b` combines textually without conflicts; the
isolated combined tree passes **96 focused tests plus the real readiness smoke**.
No branch was merged; full combined product acceptance remains a later gate.

Limits and blockers: native Windows and maximum-capacity acceptance remain pending.
Readiness is bounded and has no eviction/archive implementation. Supporting-document
references/digests and internal methodology reviews are operator declarations,
not independently certified evidence. Fixed UTC schedules do not implement a
regulatory/site calendar. See [the detailed contract](REPORTING_READINESS.md).
No version bump, Windows packaging, publication or merge.

**Remaining Gateway slice:** controlled offline handoff of verified Gateway
artifacts into the durable intake queue, preserving original envelopes, hashes,
source identity, mapping provenance, review gates and recovery. Reuse existing
manual Gateway preview/import and acquisition contracts; do not imply hardware
acceptance, live automatic acquisition, automatic Core binding or regulatory
submission. This handoff is not implemented by Slice 5.

## 2026-10-21 — Slice 6: controlled offline Gateway-to-Intake handoff

Continues `feat/industrial-data-hub` / Draft PR #93 from `dd7994c`. The final
planned functional slice adds a separate native **Approve Gateway evidence
folder** action, scoped to one facility. Old CSV/XLSX approvals are unchanged.
Stable, bounded canonical JSON packages pass the existing frozen
`gateway-evidence-v1` reader before queue capture. Arbitrary/noncanonical/corrupt
JSON is refused visibly without modifying producer files. No Python/collector,
network listener, equipment command, Desktop/API sync or service is introduced.

Every admitted package waits for explicit review in the existing Gateway screen.
The queue identifies synthetic/device evidence and known quality/quantity
blockers. Review shows immutable run/profile/source/package SHA, anchors/page
metadata, original sample quality and identity-preserving source codes. Core
source matches are explicit; unassigned codes remain measurement-only, with no
invented catalog mapping. Synthetic and unwitnessed-link acknowledgements retain
the existing contract. Non-mass quantities, failed samples, foreign facilities,
missing previous pages, hard chain failures and overlapping observations cannot
be committed. A stored package never witnesses its own uncertain chain links.

Additive SQLite **24** stores immutable Gateway-folder permissions and review
receipts. Original JSON bytes/SHA, quality codes and page identity remain in the
queue/import; the unchanged converter creates the separate canonical CSV for
validation/remediation/replay. A serialized commit rechecks queue head, approval,
source integrity and existing import history. Import/source/completed-event/
review-receipt persistence is atomic. Failed attempts return to explicit review;
crash recovery cannot auto-import Gateway jobs. Exact-byte links add no import or
measurements; changed bytes create separate review evidence, never replacement.
Receipts retain acknowledgement flags, source identity, verifier and chain state.

Accepted observations use existing monitoring, issue scans and reporting
readiness contracts. No automatic Core facts or accounting decisions are created.
The complete synthetic pipeline explicitly uses the existing Core workflow only
as a separately requested reference calculation and confirms duplicate queue links
do not change that saved result. Correction uses the existing append-only ledger.

Verification (pinned Node **22.20.0**, Linux):

- Full Desktop regression: **940/940 passed**, zero failures/skips; focused Gateway
  and schema coverage includes canonical admission, corrupt JSON, foreign scope,
  sample/quantity blockers, source mapping, page order/overlap, exact links,
  changed packages, stale heads, required link acknowledgements, crash/recovery,
  late rollback, immutable receipts and preserved correction/source history.
- Historical schemas **1–23** upgrade to 24. Schema-23 fixture bytes are generated
  by their own `dd7994c` code. Populated readiness snapshots, old folder permissions,
  original hashes and correction ledgers survive; DDL failure rolls back.
- Python Gateway **54 tests passed** using `python -m services.gateway.tests.ci_run`.
  The stdlib `.pyz` is built only into disposable QA directories; no Desktop
  installer, build artifact publication or application version change occurs.
- All six Hub/profile/monitoring/issues/readiness/Gateway-handoff real Electron
  workflows pass; existing standalone Gateway smoke also passes. The new path
  exercises actual packaged Python → canonical JSON → native folder approval →
  durable queue → explicit review → saved import → monitoring/readiness, with
  RU/KK/EN, keyboard focus, 200% zoom, original SHA/audit and site isolation.
- Syntax/security/IPC/localization, **59-file** replay archive closure, **12** frozen
  Alembic revisions and cross-engine validator/converter parity pass. Frozen
  Gateway implementation hashes are checked by its tests and `.pyz` builder.
- Complete handoff benchmark: **8 sources, 3 pages, 480 measurements, 1 exact link**;
  packaged export 692.6 ms, capture/review/commit 390.5 ms, complete pipeline
  2024.6 ms, sampled peak process RSS 164.0 MiB, main-loop p99 32.42 ms.
  Reporting readiness correctly remains Attention Required for the configured
  internal quality screen; source replay and the saved Core reference are intact.
  The 50-file/1600-observation intake and 8-source/1344-observation reporting
  workloads also pass. These are synthetic Linux observations, not target-hardware
  capacity guarantees or native Windows acceptance.

Efficient `Data Hub / Linux` CI now includes Gateway queue/migration/IPC tests,
Python regression, the packaged-producer Electron workflow and complete pipeline
benchmark. Exact final-commit CI is recorded in Draft PR #93. Existing installer,
release, Gateway and API workflows remain unchanged.

Integration checks preserve #91 `9f8f5a3` and #92 `cc18209`. Known conflicts remain
#91 `src/security.cjs` / `ui/i18n.js`, #92 `src/security.cjs`; combine additive
allowlists/catalogs and repeat shared UI acceptance when integration is authorized.
No branch was merged or published. Current main and isolated combined-tree
compatibility evidence are recorded with final verification below.

All six planned functional slices are implemented for review. See the
[comprehensive technical review and release-readiness checklist](IZDAR_1_2_RELEASE_READINESS.md)
and [Gateway handoff contract](GATEWAY_INTAKE_HANDOFF.md). Remaining gates are native
Windows/local-disk behavior, capacity/disk-full/restore acceptance, enterprise
retention and independent evidence anchors, cross-PR runtime integration,
independent human review and any real-device/legal certification. Queue budgets
and immutable history remain unchanged; no purge or false compliance claim.
**Next work: stabilization and acceptance; no further feature expansion or release
is authorized by this slice.**

Final Slice 6 compatibility receipt: main remains `1409b9b`; nonmutating
`merge-tree` combines it without textual conflicts. In a disposable combined tree,
**139 focused Gateway/Hub/profile/monitoring/issues/readiness/cache/QA/localization
tests and the actual packaged-Python Gateway Electron handoff pass**. #91/#92 retain
the conflicts listed above and their original heads. This is compatibility evidence,
not a merge or full/native combined-product acceptance. The final Desktop runtime
regression is **940 passed, zero failed/skipped**; strengthened populated-readiness
upgrade and queued foreign-facility cases also pass in the focused Gateway suite.

CI follow-up: the first Slice 6 run passed queue/migration/security/syntax checks
but exposed a smoke assumption that the populated facility is the default.
Same-millisecond facility creation can sort the empty site first by UUID. All
six workflow scripts now explicitly choose their intended facility after startup;
the monitoring fixture deliberately boots the empty B site before selecting A.
No runtime behavior or assertion was weakened; the same end-to-end checks pass.
Final-head Linux CI is tracked in the PR receipt.

## Stabilization — 2026-10-21 (UTC)

Reviewed the six slices as one offline system from `4f04714`, preserving SQLite
24, all archived algorithms, original hashes and immutable ledgers. No product
feature, dependency, version, installer or release configuration was added.

Three reproduced boundary defects are closed: processing could exhaust its audit
event budget and become unrecoverable; deleted unsettled files could fill the
discovery window; invalid Gateway JSON could fill that window and starve valid
packages. Processing now reserves recovery/cancellation slots, with one bounded
terminal append for already exhausted historical jobs. Discovery retires only
uncaptured ephemeral candidates; changed fingerprints retry verification. No
captured evidence or prior event is deleted or rewritten.

Five focused stabilization cases exercise those defects, actual SQLITE_FULL and
actual process termination after an uncommitted Gateway receipt. A new synthetic
acceptance probe completes packaged Python → queue/review → verified import →
monitoring/issues → readiness proposal/acceptance → explicitly confirmed existing
Core draft. It also proves late draft rollback, exact-duplicate exclusion,
staleness, correction provenance and offline restore into a new empty profile.
Focused Linux CI runs this probe, without packaging. Full exact-head regression
and Actions evidence are recorded in Draft PR #93.

The opt-in capacity probe reaches 256 MiB of retained sources, 10,000 jobs,
100,000 issue events, 1,000 assessments, near-full readiness bytes and simultaneous
issue/readiness pressure. Guards and real limits remain active. Pinned WAL,
verified backup and allocation exhaustion preserve evidence. Large-history query
latency and memory are material target-hardware acceptance gates; these synthetic
Linux results do not establish enterprise capacity or native Windows behavior.

Nonmutating main/#91/#92 simulations use deliberate asset/catalog/HTML resolutions
in an isolated detached worktree. All eight real Electron flows pass there;
the full combined regression passes **968/968**, zero failures/skips, and its
receipt records the exact tree. The additional
HTML loader conflict appears only when both #91 and #92 are combined. Their
heads and Draft states are unchanged. The future tested integration order is
main + #93, then #91, then #92, subject to separate review/authorization.

Acceptance documents:

- [Release gates and NO-GO recommendation](IZDAR_1_2_RELEASE_READINESS.md).
- [Storage, recovery, measurements and retention decisions](IZDAR_1_2_STORAGE_ACCEPTANCE.md).
- [Native Windows commands/manual expected results — BLOCKED](IZDAR_1_2_WINDOWS_ACCEPTANCE.md).
- [Exact cross-PR heads, conflicts and integration procedure](IZDAR_1_2_INTEGRATION_PLAN.md).
- [Machine-readable Linux receipt](reviews/izdar-1.2-stabilization/acceptance-linux.json).

**NO-GO for integration/release:** native Windows, target-PC capacity/latency,
independent review and deployment/retention requirements remain open. Physical
filesystem/device power loss and real antivirus interference are not certified
by Linux fault injection. No merge, version bump, installer, signing or publication
was performed; #93 remains Draft. The next work is acceptance and separately
authorized integration, not more features.

## Authorized integration — 2026-10-21 (UTC)

The user subsequently authorized combining #93, #91 and #92 into the dedicated
`integration/izdar-1.2` branch, while explicitly prohibiting a main merge,
modification/closure of the source PRs, versions, installers and publication.
The branch starts at main `1409b9b`; ordinary merge commits are `14b715b` (#93),
`9ae4817` (#91) and `d574d3a` (#92). All original heads remain reachable as exact
second parents. Source PRs remain Draft/open and their branches are unchanged.

Both imported-file triage and guided Findings review coexist with all six Hub
workflows. Conflicts preserve exact asset allowlists, both deferred presentation
models, every independent RU/KK/EN catalog, IPC restrictions and source/audit
semantics. No squash, rebase, algorithm, schema or dependency change.

Actual cross-workspace testing reproduced stale legacy tab assignments: opening
the same measurement from Monitoring after Findings lost row focus; Readiness
selected the wrong tab; issue file links failed to select correction history.
Three callers now use the named Data/History tabs, with stronger Electron checks.
The broader UX smoke also reproduced page overflow at 200% zoom in the smallest
supported window. A workspace-only grid constraint fixes it without changing
viewport/assertions. Smoke fixtures now select the intended facility explicitly
and assert/exercise the combined seven-link ecology navigation after HSE.

Combined runtime/test candidate: `ccfbfdab53a4efc304b272edd2306ba4b361f819`.
Initial actual-branch Desktop regression: **968 passed, zero failures/skips**;
full regression and Linux CI are repeated on the delivery commit, with exact-head
results appended only to the new integration Draft PR. Existing product and all
eight new workspace flows, embedded Electron SQLite, Python Gateway, replay/
archive/migration/parity guards, production audit and three synthetic benchmarks
are included in the integration receipt. No temporary-tree test substitutes for
actual-branch acceptance.

See [integration commits, resolutions and reproduction](IZDAR_1_2_INTEGRATION_PLAN.md),
[release gates](IZDAR_1_2_RELEASE_READINESS.md),
[native Windows/target-machine procedure](IZDAR_1_2_WINDOWS_ACCEPTANCE.md) and
[the combined Linux receipt](reviews/izdar-1.2-integration/acceptance-linux.json).
Native Windows and target-PC capacity/latency remain BLOCKED; no installed-package,
device, legal or production certification is claimed. The branch is for independent
review; **NO-GO for main merge/release** until mandatory gates close and separate
authorization is given.
