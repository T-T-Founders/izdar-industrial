# IZDAR 1.0 progress

Baseline main SHA: `206a0e604acd791565f9eeecb7f00a9e7974a1a1` (PR #26).
Integration branch: `release/izdar-1.0`, initially the same SHA.
Current stage: PR #27–29 technical acceptance/integration; Stage 1 continuation authorized.
Versions: Desktop 0.7.0; Web 0.5.0-alpha; API 0.4.1-alpha; SQLite 5.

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

- [ ] 0: baseline/scope PR reviewed and accepted.
- [ ] 1: environmental foundation. First slice: sources, timezone-aware periods,
  explicit typed row mappings, dedup/coverage, safe schema upgrade, guarded IPC,
  RU/KK/EN UI. Permits, normative limits, catalog and full accounting remain next.
- [ ] 2: versioned ПЭК, ФНО 870.00, 2-ТП (воздух) draft workflows and source register.
- [ ] 3: exact-decimal finance, effective-date rates, specialist reference cases.
- [ ] 4: immutable approval revisions; authentic NCALayer or disabled blocker.
- [ ] 5: interval-based forecast with safe insufficient-data handling.
- [ ] 6: durable simulator and genuine read-only adapter, no control commands.
- [ ] 7: coherent localized workflows, accessibility and native Kazakh review.
- [ ] 8: integrated CI, Windows install/upgrade/restore, signing and pilot gates.

## Blockers and limitations

- Reviewer: baseline and each feature PR need actual review; no self-approved merge.
- Integration owner: PR #27 schema-6/intake changes need reconciliation before a
  combined release. Accounting version 7 will reject unintegrated schema 6.
- Domain specialists: official current Kazakhstan sources and methodology/rates
  need independent capture and review; existing ПЭК export is a quality workbook.
- Operator: no NCALayer test identity, signing certificates, approved plant access
  or pilot sponsor supplied. No signing/industrial/production claim is permitted.
- Product: OS actors are not employee RBAC; SQLite/backups require OS encryption.
- Baseline documentation drift (v2 intake description and stale README v0.6
  heading) is corrected in #29; no historical evaluator was edited.

Next implementable task after first-slice acceptance: reconcile #27 and continue
Stage 1 with source validity/pollutant catalog, permit evidence and reviewed
normative limits. Period mass remains unavailable pending reviewed methodology.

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
