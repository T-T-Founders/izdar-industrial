# IZDAR 1.0 progress

Baseline main SHA: `206a0e604acd791565f9eeecb7f00a9e7974a1a1` (PR #26).
Integration branch: `release/izdar-1.0`, initially the same SHA.
Current stage: final stabilization and user-authorized main integration/release
engineering delivery. Stage 7 #46 and Stage 8 #47 are technically accepted.
Stage 8 source b753022 passed all 11 applicable checks and ordinary merge
964360555b51cd8b5639c4fb45fe81a9021007d1 preserves its full history.
Versions: Desktop 1.0.2 (data integrity update, [notes](releases/1.0.2.md)); Web 0.5.0-alpha; API 0.4.1-alpha; SQLite 16.
[Final acceptance record](progress/FINAL_1_0_ACCEPTANCE.md) and
[delivery/recovery notes](releases/1.0.0.md) distinguish engineering receipts from
independent signing, legal, language, accessibility and industrial-pilot gates.

## Verified baseline

- [x] Clean main fetched; no existing 1.0 integration branch or implementation.
- [x] Required repository instructions, architecture, security, design and master
  plan read. Scope decision: [ADR 0001](adr/0001-izdar-1.0-windows-first.md).
- [x] [Main CI](https://github.com/kandykbayevtagir-wq/izdar-industrial/actions/runs/38627338844):
  api-tests, web-build, desktop-security successful.
- [x] [0.7 preview build](https://github.com/kandykbayevtagir-wq/izdar-industrial/actions/runs/38627343593):
  Windows/macOS builds and preview publication successful; unsigned prerelease.
- [x] Open [PR #27](https://github.com/kandykbayevtagir-wq/izdar-industrial/pull/27)
  inventoried: intake-v1, schema 6; requires independent review and coordination.
- [x] Local baseline Desktop: `npm ci --ignore-scripts`, `npm test` (51/51),
  `npm run check` passed on Linux / Node 24.
- [x] Python Ruff lint/format and Pyright: passed (zero type errors).
- [x] Python/Desktop/TypeScript parity: 22 cases; 20 frozen archive digests passed.
- [x] Local API with disposable PostgreSQL 16, Alembic head: 113 passed,
  2 SQLite-only locking skips, 1 existing Starlette deprecation warning.
- [x] Local Web: locked install, 25/25 tests, typecheck and production build passed.

## Stage checklist (completion requires evidence)

First reviewable PRs (independent branches, both target integration):

- [#28 baseline/scope](https://github.com/kandykbayevtagir-wq/izdar-industrial/pull/28),
  first commit `04e00ab`. Initial [PR CI](https://github.com/kandykbayevtagir-wq/izdar-industrial/actions/runs/38686035541)
  passed api-tests/web-build/desktop-security. Actual review remains pending.
- [#29 accounting slice](https://github.com/kandykbayevtagir-wq/izdar-industrial/pull/29),
  head `726ea6285df7534e2ff7be82cf9fd1c74eefb799` (implementation `6fb010f`,
  strengthened rollback/XLSX fixtures, dotted pollutant codes and legacy UTC
  identity equivalence; source records/digests remain untouched).
  Adds source/period/typed-row metadata, interval coverage/dedup, immutable
  manifests, SQLite 7, guarded IPC and RU/KK/EN UI. Tests include native Electron
  UI and app.asar worker execution. Local final results: 78/78 Node tests,
  49/49 inside Electron 44.7.1; syntax/audit/parity and real UI passed. Unpacked
  Linux app.asar/native SQLite/worker test passed. Final GitHub runs:
  [CI](https://github.com/kandykbayevtagir-wq/izdar-industrial/actions/runs/38688500181),
  [Windows/macOS packaging](https://github.com/kandykbayevtagir-wq/izdar-industrial/actions/runs/38688500239).
  Both runs completed **success** on that exact head: api-tests, web-build,
  desktop-security, Windows package/UI/packaged-ASAR and macOS package checks.
  CI API: 113 passed / 2 expected SQLite locking skips / 1 pre-existing warning;
  Web: 25 passed; Desktop: 78 passed. All 20 frozen archive digests and 22 parity
  scenarios passed. Windows/macOS Electron each ran 49 storage/domain tests.
  Domain details and limitations: `docs/ENVIRONMENTAL_ACCOUNTING.md` in #29.

Task 0B was delivered in the previous session. The user has now authorized
continuous technical review, repairs and integration without per-stage user
confirmation. See REVIEWS_1_0.md for concrete findings and fixes. Do not call
Stage 1 or IZDAR 1.0 complete until its own technical exit evidence is recorded.

- [x] 0: baseline/scope PR reviewed and accepted; #27–29 integrated.
- [x] 1: environmental foundation engineering/synthetic gate accepted in #30:
  versioned source/catalog/permit/method/limit/period/review evidence, exact
  quantities, coverage/dedup, provenance, closure/correction periods, workers,
  migration/recovery, guarded IPC and localized UI. External domain gates remain.
- [x] 2a: three traceable internal ПЭК/ФНО/2-ТП draft workflows and source register
  accepted in #31; labels accurately state unverified legal mapping.
- [ ] 2b: regulator-aligned field/template adapters and independent specialist
  acceptance. Primary source gaps and exact applicability/rounding remain open.
- [ ] 3: inactive exact-decimal scenario engineering accepted in #34; verified legal rates and specialist reference cases remain external.
- [ ] 4: internal packages/lifecycle technical gate accepted in #36. Authentic NCALayer/identity acceptance remains externally blocked.
- [x] 5a: internal exact interval-rate scenarios, insufficient-data handling and
  reproducible exports technically accepted in #39.
- [ ] 5b: independent model/domain validation and operational pilot acceptance;
  rate extremes are not statistical confidence bounds or certified alarms.
- [x] 6a/6b: durable simulator/read-only adapter and manual Desktop evidence import accepted in #44/#45.
- [ ] 6c: supervised service lifecycle and approved real-device/network pilot.
- [x] 7a: integrated workflows/accessibility engineering accepted in #46; all checks success.
- [ ] 7b: native Kazakh and Windows assistive-technology human acceptance.
- [x] 8a: final integrated CI, real installed Windows upgrade/restore and distribution tooling accepted in #47 (11 applicable checks success).
- [ ] 8b: genuine signed distribution and independent industrial pilot acceptance.

## Blockers and limitations

- Technical review/current-head CI precede every integration. User-authorized agent
  technical acceptance is recorded; independent legal/signing/pilot acceptance
  remains external.
- Intake/accounting schema reconciliation completed in #27/#29 with bridge 8;
  subsequent schemas are additive. No existing hash chain was rewritten.
- Domain specialists: official current Kazakhstan sources and methodology/rates
  need independent capture and review; existing ПЭК export is a quality workbook.
- Operator: no NCALayer test identity, signing certificates, approved plant access
  or pilot sponsor supplied. No signing/industrial/production claim is permitted.
- Product: OS actors are not employee RBAC; SQLite/backups require OS encryption.
- Baseline documentation drift (v2 intake description and stale README v0.6
  heading) is corrected in #29; no historical evaluator was edited.

Current scoped work: Stage 5 internal engineering accepted; independent model
validation and genuine EDS acceptance remain external. Stage 6 implementation
is not claimed by this acceptance. Official reporting/payment activation and authentic signing remain
blocked on source/specialist/certificate evidence. The implemented draft, scenario
and internal review workflows can be tested safely on synthetic data without
claiming those external gates have passed.

Next required human approvals: independent methodology/legal/certificate/pilot
evidence and final stable publication. Routine technical acceptance and merge
into release/izdar-1.0 are explicitly authorized; no main merge or release requested.

The latest user instruction authorizes agent technical review/acceptance for
PRs #27–29 and subsequent stages. Every merge still requires actual code review,
defect resolution and green exact-head CI; no GitHub review approval is forged.
Independent legal/security certification is not supplied by this acceptance.
Main, public tags/releases and real plant networks remain outside this work.

Changed areas in #29: additive accounting schema/domain/workers; narrow IPC and
preload; RU/KK/EN screen; migration/security/domain/Electron/ASAR tests; CI gates;
accounting/architecture/data-contract/security documentation. No dependency added.
Temporary PostgreSQL used for baseline verification was removed after tests.

## Technical acceptance and integration, 2026-10-15

PR #27 reviewed/fixed head `cbf795c90e5a83c79d7087bbc1bccc09a2555669`:
[CI 38689999037](https://github.com/kandykbayevtagir-wq/izdar-industrial/actions/runs/38689999037),
[Windows/macOS 38689999104](https://github.com/kandykbayevtagir-wq/izdar-industrial/actions/runs/38689999104),
all success. Merge `33232fff6ea1474d539f3e607671a60eceda98fa`.

PR #28 reviewed head `fb7a5a0d1e3d0fc9d98c94d14d3e6b1e25f4190b`:
[CI 38690448270](https://github.com/kandykbayevtagir-wq/izdar-industrial/actions/runs/38690448270),
all success; docs-only package workflow not triggered. Merge
`225b6cf335b639a14c40eea7374eda5ccc74c67a`.

PR #29 composed/reviewed head `9df17c96da9b7873f6bb231331b759720a67d6e5`:
[CI 38690302862](https://github.com/kandykbayevtagir-wq/izdar-industrial/actions/runs/38690302862),
[Windows/macOS 38690302887](https://github.com/kandykbayevtagir-wq/izdar-industrial/actions/runs/38690302887),
all success. Merge `5b64237bcfe60b94e0f0b45f9f46e636d512c39a`.

All were Ready for review before ordinary merge commits into release/izdar-1.0,
with no squash/rebase/history rewrite. Main remains the baseline; no release
published. Review findings/fixes are in REVIEWS_1_0.md. Earlier pending-review /
schema-6-refusal notes above are historical first-slice status, superseded here.
Agent technical acceptance is authorized by the user and is not an independent
legal/signing/pilot certification or a forged GitHub approval.

### Stage 1 continuation / Task 0C

`feat/1.0-core-foundation`: additive schema 9, versioned catalog/source/permit/
method/limit/period/internal-review evidence, exact rational physical quantities,
explicit interval mass/rate/concentration+flow and counter-delta algorithms.
Worker snapshots retain source/canonical/contract/correction lineage and
parameter/input/output SHA. Missing/overlapping/ambiguous/stale data cannot
produce a period total; all limit comparisons stay internal, not legal findings.
Immutable all-stream closure, separate correction periods and historical replay
are implemented, with typed RU/KK/EN Windows Desktop forms and trace navigation.
No archived algorithm or previous migration step changed.

Local reference cases use four synthetic facility/source scenarios, plus malformed,
rejected/censored/unknown input, overlap/dedup, reset/order, permit revision/expiry,
stale bindings, correction/closure concurrency and schema 3–8 recovery fixtures.
Exact-head final CI acceptance is recorded after the new PR checks finish.
Stage 2 form implementation has not started before Stage 1 technical acceptance.

### Stage 1 technical exit accepted

PR #30 final head `2a459eb5a6ab45358333278071927a2acfd2d050`:
[CI](https://github.com/kandykbayevtagir-wq/izdar-industrial/actions/runs/38693536184),
[Windows/macOS](https://github.com/kandykbayevtagir-wq/izdar-industrial/actions/runs/38693536153),
all five checks success on that exact head. Ready before ordinary merge
`0261ea2` into release/izdar-1.0. Local final: 110 Node / 70 bundled Electron
tests, real UI and packaged Core worker checks; 22 cross-engine cases and 28
frozen file hashes. Accounting-v2 conservatively propagates ambiguous barriers;
v1 remains byte-frozen and has an explicit historical replay regression.

Stage 1 engineering/synthetic exit is met; external industrial/methodology/legal,
Kazakh, signed installer and manual Windows pilot gates are not certified.
Stage 2 actually started on feat/1.0-regulatory-drafts: primary official-source
register captured before draft code. The source gaps/specialist gates are in
regulatory/KZ_REPORTING_SOURCE_REGISTER.md; no official form mapping enabled.

### Stage 2 internal draft implementation

Separate branch feat/1.0-regulatory-drafts. Source-register commit `aa388c5`
precedes engine code. SQLite 10 report revisions/decisions, frozen definitions
and source snapshots, exact per-source/pollutant Core provenance, explicit manual
fields/missing values, native XLSX/canonical JSON export and honest draft/internal
review lifecycle are implemented. No SIGNED/SUBMITTED/regulator-aligned state.

Local final: 124 Node tests / 84 bundled Electron tests; three real synthetic
ПЭК/ФНО/2-ТП workflows with native export, immutable review revisions, current-vs-
historical source checks and RU/KK/EN passed. Existing intake/accounting/Core UI
regressions passed; Linux app.asar registry/draft/replay/export verified.
22 validator parity cases and 34 frozen file hashes are the replay gate.
See REGULATORY_DRAFTS.md and REVIEWS_1_0.md for scope/review/fixes/bounds.
Final-head Actions acceptance and merge are recorded after the PR runs finish.

Regulatory form alignment remains blocked on consolidated primary-field/source
verification and independent specialist acceptance. Internal review packages are
functional safe work on synthetic data. No tax rate, signature identity, real
equipment access or government filing authorization has been invented. Stage 3
verified payment calculations require a separately reviewed effective-date rate
registry and named specialist reference cases; these are not claimed implemented.

## Final acceptance record for this implementation interval

PR #31 final code head `b2f5498284671879c7501afa040a683e13e2ae29`:
[CI 38697845330](https://github.com/kandykbayevtagir-wq/izdar-industrial/actions/runs/38697845330),
[Windows/macOS 38697844929](https://github.com/kandykbayevtagir-wq/izdar-industrial/actions/runs/38697844929),
all five checks **success**. Windows ran all four actual UI workflows and
packaged-ASAR Core/report/export checks; macOS built its installers and ran native
Electron regressions. Ready before ordinary merge
`344ed79fc150069f2bba13b7824ab5fb6641be0f` into release/izdar-1.0.

Integrated in order: #27 intake (`33232ff`), #28 baseline (`225b6cf`), #29 schema
bridge/coverage (`5b64237`), #30 physical Core (`0261ea2`), #31 internal reports
(`344ed79`). No squash/rebase/force push, source/ledger rewriting, main merge or
release publication. Main remains `206a0e604acd791565f9eeecb7f00a9e7974a1a1`.

Final code evidence: 124 Node tests / 84 bundled Electron tests, all four real UI
workflows, native picker and exact export SHA, 22 cross-engine parity cases / 34
frozen files, API/Web/security and both platform build checks. Migration fixtures
cover schemas 3–9 into 10, old source/contract/canonical/correction evidence and
closed Core snapshots, restore/WAL/late rollback/failure refusal.

This is an accepted engineering/synthetic increment, not completion of the whole
1.0 plan or certified industrial deployment. Official source/field/rate review,
real signing identity, current classifier evidence, manual Windows install/upgrade/
restore and an authorized pilot remain explicit gates. Stages 3–8 are not falsely
marked implemented. Stage 2 is the next stage actually developed after Stage 1;
its functional internal draft scope is integrated and its official adapters stay
disabled pending the register's blockers. No per-PR user permission is required
for authorized technical work; specialist evidence cannot be replaced by agent
self-attestation.

### Current-scope verification follow-up

A separate fix/1.0-report-scope-verification branch addresses a review finding:
a new pollutant/source stream can change the complete reporting scope without
changing any selected old run. `report-provenance-v2` pins full active membership;
current verification checks it, while old scope-less snapshots keep their original
bytes/hashes and require explicit scope review. This is live provenance validation,
not an edited archived arithmetic/export algorithm. See the follow-up PR linked
from this branch and REVIEWS_1_0.md for current-head technical acceptance.

### Stage 3 safe independent implementation

Branch feat/1.0-finance-scenarios actually starts Stage 3's inactive effective-date
assumption registry, exact KZT scenarios, full Core/rule provenance, immutable
revisions, deterministic XLSX/canonical JSON, narrow IPC and RU/KK/EN Desktop UI.
SQLite 11 is additive; archive files and all old ledgers remain unchanged.
No assumed statutory rates/MRP ship, no official payment/fine or FNO amount is
activated. Stage 3 remains incomplete until current legal applicability, regional
rates/methodology and named specialist reference cases are independently accepted.
Technical acceptance/current-head CI evidence is recorded in [PR #34](https://github.com/kandykbayevtagir-wq/izdar-industrial/pull/34).
See FINANCIAL_SCENARIOS.md for exact bounds, reproducibility and external gates.

Coordination: the user reserved services/api hardening for a separate developer
branch feat/api-security-hardening. This Desktop branch changes no services/api
files and does not certify that separate work. Main and releases stay untouched.

Stage 3 local review evidence: full Node suite 139/139 and bundled Electron
99/99 passed before two additional pinned-Core/rule tampering regressions; both
new regressions also pass. All five actual UI workflows passed, including appending
a repriced scenario while retaining the old hash. Linux packaged ASAR exercises
the real finance/Core/report worker resolvers and XLSX/JSON exports. Final complete
counts, Windows/macOS builds and integration SHA are recorded in PR #34 after CI.
22 shared validator cases and all 37 archived files passed; the original 34 archive
entries and bytes are unchanged. No services/api source changes were made.

### API security takeover and Stage 4 authorization

The user explicitly reassigned completion of PR #35 to Codex and authorized Stage 4
safe independent work after API acceptance. The prior reservation of services/api
for a separate author is superseded. PR #35 fixes PG lock-order/cached-state/dummy
hashing defects with actual concurrent regressions; no Desktop/schema/archive code
changes belong to that PR. Technical acceptance evidence is in PR #35.

Stage 3's inactive scenario engineering remains accepted; verified legal payment
activation still requires external normative/specialist evidence. It does not block
independent Stage 4 immutable internal approval packages. Authentic NCALayer/test
identity/certificate verification remain explicit blockers; no fake signing or
submitted/legal approval state may be enabled. Main/releases remain prohibited.


### API #35 accepted and Stage 4 implementation

PR #35 exact head `41bbddb848af176a03a8e669dca3baea4074e330` passed all three
[CI checks 38773031500](https://github.com/kandykbayevtagir-wq/izdar-industrial/actions/runs/38773031500).
Ready then ordinary merge `ff1acb805b3e17e80d896c1df5f2e03bb0d0d1c3` into integration;
[merge CI 38773358955](https://github.com/kandykbayevtagir-wq/izdar-industrial/actions/runs/38773358955)
also success. Local PostgreSQL/SQLite 158 passed / 7 skips, Ruff/format/Pyright
passed; 37 archive digests unchanged. Disposable PostgreSQL removed after tests.
The API-only diff did not trigger Desktop packaging; Stage 4 does require it.

Stage 4 independent engineering: exact-report immutable packets, internal decision
lifecycle/SHA chain, optimistic concurrent append protection, report/Core/full-scope
currentness, deterministic portable JSON, SQLite 12 with WAL snapshot/rollback/
restore, bounded read-only workers, guarded native export and localized Windows
UI. New report revisions require separate packets; historical approvals never
transfer. NCALayer is explicitly disabled. OS attribution is not employee RBAC or
EDS. Details and external blockers: [INTERNAL_APPROVALS.md](INTERNAL_APPROVALS.md).

Local/Windows/macOS current-head results and technical acceptance are recorded in
the Stage 4 PR after completion. Stage 4 signature gate remains open; Stage 3 legal
activation remains open. Main and public releases remain untouched. No whole-1.0
industrial/legal/pilot acceptance is claimed.

Stage 4 final local validation: 155/155 Node tests, 115/115 bundled Electron tests,
all six actual UI workflows, syntax check, npm audit (zero vulnerabilities), 22
cross-platform parity cases and 39 frozen archive files passed. This includes the
37 unchanged prior entries plus two new protocol/migration snapshots. Packaged
Linux ASAR validation passed; current-head Windows/macOS checks remain the PR gate.

Stage 4 follow-up review fixed delayed export-replay context restoration; the real
UI deterministically holds replay while switching facilities and verifies the old
package never appears in the new scope. This follow-up requires fresh current-head
CI/Windows/macOS evidence in PR #36 before merge.


### Final acceptance: API #35 and Stage 4 #36

- API #35: head `41bbddb848af176a03a8e669dca3baea4074e330`,
  [CI 38773031500](https://github.com/kandykbayevtagir-wq/izdar-industrial/actions/runs/38773031500)
  all three jobs success. Ready then ordinary merge
  `ff1acb805b3e17e80d896c1df5f2e03bb0d0d1c3`; merge CI 38773358955 success.
- Stage 4 [#36](https://github.com/kandykbayevtagir-wq/izdar-industrial/pull/36):
  head `a9f14f55813c318d132389dbc8830e700856ff84`,
  [CI 38776255235](https://github.com/kandykbayevtagir-wq/izdar-industrial/actions/runs/38776255235)
  and [Windows/macOS 38776255166](https://github.com/kandykbayevtagir-wq/izdar-industrial/actions/runs/38776255166)
  all five jobs success, including six real Windows UI workflows and actual ASAR
  approval workers. Ready then ordinary merge
  `bceda2caa6a1192c29640899354715d11a934bce` into release/izdar-1.0.
- Node 155/155, bundled Electron 115/115, 22 parity cases, 39 archive files and
  audit (0 vulnerabilities) accepted. The delayed-scope UI regression fails on
  pre-fix 9eb0f71 in an isolated worktree and passes on the accepted head.
- Old 37 archived values/bytes, import source hashes, remediation chains and old
  migrations remain unchanged. The two new archives freeze only the new approval
  protocol and schema-12 step. No dependency or synchronization feature was added.

Earlier pending CI/merge notes are chronological, superseded by this evidence.
This accepts the internal engineering increment, not authentic EDS/employee/legal/
methodology/pilot approval or installer signing. Main remains
`206a0e604acd791565f9eeecb7f00a9e7974a1a1`; no tag or public release was published.
Stage 4 external gates and Stage 2/3 legal activation remain explicitly open.

### User-authorized NCALayer connection and Stage 5 continuation

The user clarified that NCALayer connectivity should be enabled and confirmed only
NCALayer is installed, without a test certificate. A separate follow-up adds an
explicit fixed-loopback TLS/CommonUtils check in the real Windows UI. Official
NCA sources and transport threat model are recorded in NCALAYER.md. Service reply
never enables verified signing; test identity/GOST/CMS trust cases remain external.
No old packet, import, algorithm, migration or hash changes. Stage 5 interval-based
forecast development continues independently of the missing test certificate.


### NCALayer #38 acceptance and Stage 5 implementation

The user confirmed only NCALayer is installed, without a test certificate.
PR #38 head `90381a7d2dbe189cb0508989155109721f0e9ea6` passed all five jobs:
CI 38779441966, Windows/macOS 38779441930. Ready then ordinary merge
`0fee9a323433db0b76b8e0b8c6425e04f6e7efe7`; integration CI 38780445850 success.
Local Node 160/160 and bundled Electron 120/120 passed. This accepts real read-only
connectivity diagnostics, not a real-device certificate/signature test. Official
sources, strict TLS boundary and external EDS gates are recorded in NCALAYER.md.

Stage 5 independent engineering now implements immutable exact per-stream rate
scenarios, minimum contiguous history/horizon rules, insufficient-data nulls,
conditional internally reviewed threshold crossing, provenance/version resolvers,
native XLSX/canonical JSON, SQLite 13 with WAL snapshot/rollback/restore, bounded
workers and localized Windows UI. Predictions never become Core observations or
legal totals. Source correction marks currentness stale but retains old bytes.
See INTERVAL_FORECAST.md. Agent technical review/current-head CI evidence is in
the Stage 5 PR after it completes; no legal/statistical/industrial certification.

Stage 5 local acceptance evidence: 174/174 Node tests, 134/134 bundled Electron,
all seven real UI workflows, syntax, npm audit (0 vulnerabilities), 22 shared
validator parity cases and all 42 archived files passed. The 39 prior archived
entries remain byte-exact; only the new forecast evaluator/exporter/schema-13 are
added. A clean dependency installation/unpacked Linux ASAR resolves production
updater dependencies and executes genuine forecast/Core/report/finance/approval
workers and deterministic exports. Exact-head Windows/macOS and merge evidence
are recorded in the Stage 5 PR after they actually finish.


### Stage 5 final technical acceptance, 2026-10-15

[PR #39](https://github.com/kandykbayevtagir-wq/izdar-industrial/pull/39) final
head `f257f68e40f567c33e0f5a1279aada458185c4ad` passed all five jobs:
[CI 38783206212](https://github.com/kandykbayevtagir-wq/izdar-industrial/actions/runs/38783206212)
and [Windows/macOS 38783206274](https://github.com/kandykbayevtagir-wq/izdar-industrial/actions/runs/38783206274).
Windows ran seven actual UI workflows, native SQLite/Electron tests, the installer
build and real packaged-ASAR workers/dependency/export checks. macOS native tests
and universal DMG/ZIP builds passed. Ready before ordinary merge
`460636d5bc57c7b33e172e2bcef56c43b91bfc10` into release/izdar-1.0.
[Integrated CI 38784214417](https://github.com/kandykbayevtagir-wq/izdar-industrial/actions/runs/38784214417)
also completed success on that merge commit.

Accepted scope: exact time-weighted per-stream constant-rate scenarios, explicit
cutoff/horizon and insufficient-data nulls, optional internally reviewed threshold
time, immutable Core/remediation provenance and deterministic versioned JSON/XLSX,
SQLite 13 recovery and localized Desktop workflows. Currentness becomes stale
after source corrections; historical output bytes and prior chains stay exact.
Local final evidence: 174/174 Node, 134/134 bundled Electron, seven UI workflows,
syntax, audit (0 vulnerabilities), 22 parity cases and 42 archive hashes passed.
All 39 prior archive entries/bytes remain unchanged; only the new forecast
evaluator/exporter/schema-13 snapshots were added. No dependency was added.

NCALayer #38 and Stage 5 #39 are accepted engineering increments. NCALayer has
only read-only connectivity diagnostics: no signing method is exposed or enabled,
no test identity exists, and GOST/CMS trust/revocation and actual Windows-device
signature validation remain external. Forecast extremes are not probabilities,
confidence bounds, legal totals or validated operational alarms. Independent
model/domain, legal, employee-identity and pilot gates remain open. Earlier
pending CI statements are chronological and superseded by this evidence.
Main remains `206a0e604acd791565f9eeecb7f00a9e7974a1a1`; no public tag/release
or integration into main is authorized or performed.

### Desktop validation ruleset v4, 2026-10-15

Scope: new Desktop imports use `unified-2026-10-14-v4` (`validation-v4.cjs`, Python
reference `validation_v4.py`, both added to the archive manifest). It keeps every v3
rule and adds per-source median/MAD screening against an import-time facility history
(file-only fallback): `scale_suspect` (error, ×500 kg/t/g mix-ups, held out of totals
until corrected or confirmed), `relative_outlier` (×2 and robust z > 5),
`relative_drop` (÷3), `flatline` (8 identical values on a varying source),
`stale_timestamp` (before 2000), `duplicate_import`/`conflicting_import` warnings
with the related file, confirmations replayed as an engine input and a timeline by
the facility reporting day (default UTC+5). The history/offset snapshot is stored
per import (`screening_options_json`, schema 14, additive and idempotent); replay
never reads today's database. Cross-import findings are warnings so Core/accounting
keeps collapsing exact duplicates and blocking conflicting overlaps.
Server API and web stay on v3; v3/v2/v1/legacy Desktop imports replay unchanged.

Local evidence: 186/186 Desktop Node tests (`node --test test/*.test.cjs`; an earlier
count of 191 included five helper files picked up without the pattern), syntax, Desktop and web audit
(0 vulnerabilities), web typecheck/25 tests/build, Ruff, Pyright 0 errors,
158 API tests (7 skipped) on ephemeral PostgreSQL 16, parity 22 v3 cases
(Python/Desktop/Web) plus 59 v4 cases (Python/Desktop) and 44 archive hashes.
All 42 prior archive entries are byte-identical. 15 synthetic probes: v3 missed
or miscounted 14 of them (for example `14 t` among kilograms gave a 14 055 kg total);
v4 flags all 14 and produces no finding on a constant calculated series.
Thresholds are engineering defaults for pilot tuning, not validated detection limits
or regulatory criteria. Electron UI/packaging jobs run on the PR CI.

### Desktop currentness scope fixes, 2026-10-15

Findings: (1) blocker: every Core input manifest pinned all current review
decisions of the site, so any new review anywhere (for example of the next
period) marked earlier closures `changed_since_closure`, report drafts and
packets `changed_since_snapshot`, blocked approval decisions (`staleReport`) and
closing with existing runs (`staleRun`); (2) major: report content embedded the
whole facility row, so QC limits, the reporting offset or any mapped import
(remembered layouts) blocked report review transitions.

Fixes: Core input-manifest `schema_version: 2` pins only reviews targeting
revisions in that manifest; each run is re-derived with its own recorded
definition, so schema-1 runs, closures and digests verify exactly as before.
Report content `report-site-v1` pins only facility id/organization/code/name;
whole-row revisions verify unchanged and their transitions keep the parent's
definition. Finance scenarios, forecasts and approval packets use the same run
check and report content. No archived file, migration or stored hash changed.

Local evidence: 201/201 Desktop Node tests (9 new regression tests), syntax,
parity 22 v3 + 59 v4 cases and 44 archive hashes. Electron UI smokes not run
locally.


### PR #43 integration review, 2026-10-16

User explicitly authorized composing #43 with current release/izdar-1.0, including
accepted #41 hardening and #44 gateway. Ordinary merge from fb00acd; no rebase,
squash or force push. Conflict resolution preserves one storage path guard for
database/WAL/SHM/journal, atomic template save, updater's current-window/per-update
backup logic, and all intake/demo/Core/report changes. The removed fs import was
restored because actual demo main startup writes demonstration files.

Local: 250 existing Node tests plus 3 new schema-15 regressions passed; 141 bundled
Electron tests, eight real UI workflows (seven previous plus actual demo startup),
API 90 pass/9 PostgreSQL-only skips, Ruff/format/Pyright, zero npm audit findings,
22+59 parity cases and 46 shared archived files. All 44 pre-PR archives stay exact;
two new intake/OpenXML snapshots are preserved unchanged from the author's head.
Gateway's separate two archived files, 34 tests and real packaged gateway-to-Desktop
correction/reopen/PEK handoff pass. Current-head Windows/macOS and gateway CI remain
the integration gate and are recorded in PR #43 after they finish.

A real database produced by baseline fb00acd/schema14 (not a new-runtime fixture)
was upgraded and compared: original/corrected imports, ledger heads, schema-1 Core
result/currentness, closure, report XLSX, finance JSON, approval package and forecast
JSON retain exact evidence/bytes. New source_rows and inputs diagnostics are additive.
Dedicated 14→15 tests also cover committed WAL witness, late DDL rollback/retry,
backup restore and refusal before DDL when the backup fails. No old algorithm,
production migration or existing source/chain SHA was rewritten.

Main/public releases remain untouched. Stage 6 full service/UI/device pilot,
legal/methodology, authentic EDS and independent industrial acceptance stay open.


### Final Stage 7/8 stabilization, 2026-10-16

Stage 7 ordinary merge 9f3243b and Stage 8 ordinary merge 9643605 are accepted.
Stage 8 required CI succeeded on exact source b753022. Actual Windows 0.7 NSIS
upgrade, ordinary installed main/preload/renderer startup (native exit 0),
reinstall/uninstall/default-profile retention and four backup restores pass.
The test found and fixed a real 8.3-path renderer allowlist startup failure;
no origin/file permissions were broadened. 264 Node, 148 bundled Electron,
ten actual Windows UI workflows, packaged workers, 162 API tests (7 SQLite
counterparts skipped for PG-only locks), 25 Web tests/build, 34 gateway tests
per OS, parity 22+59, frozen hashes and npm audits pass. CodeQL is configured
but skipped while the repository is private (needs GitHub Advanced Security);
no CodeQL result is claimed here.
All original main archive entries and API migration bytes remain exact.

Final stabilization extends gateway push QA to main, clarifies that AGENTS does
not itself grant action permissions, and documents versioned backup/downgrade
boundaries. Main/publication receipts follow actual final PR checks, ordinary
merge and release workflows; no certified or zero-defect claim is made.
