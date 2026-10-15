# IZDAR 1.0 progress

Baseline main SHA: `206a0e604acd791565f9eeecb7f00a9e7974a1a1` (PR #26).
Integration branch: `release/izdar-1.0`, initially the same SHA.
Current stage: 0A baseline verification; 0B accounting slice next.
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
- Known baseline documentation drift: ARCHITECTURE still describes v2 as new
  intake, although source/data contract use v3; README has a stale v0.6 heading.

Next implementable task: Task 0B, a complete first accounting slice in a separate
feature PR against integration, using synthetic fixtures only.

Next required human approval: review of concrete PRs; final public stable 1.0
publication requires separate explicit authorization. No new release requested.
