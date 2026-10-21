# IZDAR Industrial architecture

## Industrial Data Hub development slice

The isolated 1.2 intake slice adds approved local CSV/XLSX folders and a durable,
facility-scoped queue while Desktop runs. Additive SQLite schema 19 preserves
the existing import/conversion/validation worker and historical hashes; queue
completion and import creation commit atomically. No service, network collector,
API synchronization or automatic correction/approval is introduced. See
[Industrial Data Hub](INDUSTRIAL_DATA_HUB.md) for state transitions, trust boundaries
and capacity limits. [Named import profiles](NAMED_IMPORT_PROFILES.md) add schema 20
with immutable facility-scoped mapping revisions and import-use provenance, using
format-v1 exact recognition and the existing intake worker.
[Measurement monitoring](MEASUREMENT_MONITORING.md) adds a read-only verified
history workspace using Core quantities and Rules Engine duplicate grouping;
schema 21 stores only append-only internal monitoring settings. No historical
accounting totals, imported records or archived algorithms change.
[The environmental issue register](ENVIRONMENTAL_ISSUE_REGISTER.md) adds schema 22
for stable issue identities, immutable scan/review chains and guarded ledger heads.
Detection and review states are independent; reevaluation is explicit and corrections
reuse the existing audited workflow. Monitoring v2 fixes accepted signed-zero
normalization while keeping its v1 evaluator intact. See [1.2 progress](IZDAR_1_2_PROGRESS.md) for acceptance status.

## Current architecture — 1.0 engineering preview

**Website:** https://izdar.org

- **Desktop 1.0.x** (current: `apps/desktop/package.json`) is the primary Windows-first offline Electron product,
  with an available macOS engineering build and local SQLite schema 16.
  It includes reviewed CSV/XLSX intake, versioned Core accounting,
  internal reporting drafts, inactive financial scenarios, approval
  evidence packages, forecasts and backups/recovery.
- **Gateway** is a separately operated Python read-only Modbus TCP FC04
  acquisition tool, with durable evidence journaling and explicit manual
  import into Desktop. It does not write to industrial devices.
- **Web 0.5.0-alpha / API 0.4.1-alpha** are a separate Next.js/
  FastAPI/PostgreSQL development edition. The API supports optional TOTP
  authenticator-app two-factor login and recovery codes; the Web login flow
  asks for the authenticator (TOTP) or a recovery code after the password when
  the account has MFA enabled. Enrollment management screens are not part of
  this edition. Stored imports, their measurements/findings and the
  per-tenant audit log are append-only with a hash-chained audit trail
  (see [API_MFA.md](API_MFA.md), "Stored data guarantees"); that is tamper
  *evidence*, not protection against the database owner.
  Desktop and server data are not automatically synchronized.
- **Distribution** has real Windows 0.7→1.0 installed upgrade/recovery
  testing, CI and unsigned engineering installers. Signed publisher
  identity, legal/regulatory acceptance, genuine NCA signing and an
  authorized industrial pilot remain independent gates.

For the current product scope see [PRODUCT.md](PRODUCT.md), for authentication
see [API_MFA.md](API_MFA.md) and for acceptance evidence see
[IZDAR_1_0_PROGRESS.md](IZDAR_1_0_PROGRESS.md).

## Historical 0.7 Desktop / 0.4 API baseline (retained for compatibility reference)

Desktop 0.7.0 is an offline Electron workstation. Web 0.5.0-alpha with API 0.4.1-alpha is a separate multi-user preview backed by PostgreSQL. They share data-quality semantics but do not synchronize databases. Synthetic demonstrations are supported; neither product is certified for environmental reporting or approved for confidential production data.

Desktop uses Electron's built-in `node:sqlite`, a disk database under OS `userData`, an 8 MiB page-cache target, WAL and synchronous FULL commits. It does not load/export the whole database on every mutation. Existing sql.js files are standard SQLite and are opened in place. Schema v5 adds nullable contract snapshots; a separate consistent backup is made before any upgrade, retaining original bytes and ledger triggers. Automatic daily backups retain seven days; pre-upgrade backups are retained separately. Manual and updater backups use SQLite snapshots including committed WAL data, fsync and atomic rename. Never copy an open main SQLite file alone. Large JSON reports and validation still execute synchronously in the desktop main process; this is not a claim of unlimited scale or a completed long-duration deployment test.

The API stores source bytes, optional canonical CSV, derived measurements/findings, per-file aggregates, operator profiles, snapshot contracts and append-only decisions. PostgreSQL locks serialize facility telemetry and per-import corrections; login advisory locks protect the failed-attempt window. Database constraints remain the final duplicate guard. Upload and JSON parsing have bounded async transport; synchronous validation and DB work run in FastAPI's worker thread pool, not the event loop. List/history queries select metadata and aggregates without source blobs. No object store, task queue or industrial control/write-back is implemented.

## Versioned data flow

CSV goes directly to the validator. XLSX/JSON become a bounded canonical table at intake; original uploaded bytes or canonical JSON have their own SHA-256. The canonical CSV and digest are stored separately. Replay uses that table while conversion verification regenerates it with the recorded converter version. Accepted measurements have numerical mass; laboratory annotations and invalid rows remain available for review.

New imports use `unified-2026-10-14-v5` (API and Desktop; earlier API imports stay on `unified-2026-10-14-v3`), a private contract snapshot and portable `contract_sha256`, plus a screening snapshot (facility history, reporting-day offset) frozen at import time. The snapshot includes aliases, factors, severity, anomaly and screening rules; the operator profile has a separate import-time snapshot. Configuration changes require no copy of the algorithm: factories bind the saved snapshot. V3 also binds the future-time check to the original import's `created_at`; v2 imports retain frozen v2 semantics. An algorithm change requires a new engine/version; archived algorithms/converters must not be edited. `data/contracts/archive-sha256.json` and CI guard archive files. Versioning policy and the fingerprint encoding are in `data/contracts/README.md`.

Historical `null` rulesets use frozen legacy validators; `unified-2026-10-14` uses the archived October contract and v1 algorithms. Neither original source digests nor ledger hashes are rewritten. New events use `hash_version=sorted-json-v1`; legacy Python sorted-key and Desktop insertion-order verifiers are retained. There is no cross-product synchronization or automatic conversion of legacy ledgers.

Python is the numerical reference. A synthetic golden corpus executes the actual Python, CJS and TypeScript engines and checks all records, summaries, findings, totals, time normalization, contract fingerprints and a shared event digest. Localized messages/platform metadata are intentionally excluded from semantic comparison. V2 defines IEEE-754 mass calculations, three-decimal half-up aggregates and millisecond UTC normalization; legacy results retain their original semantics. API, web mock and new Desktop intake reject the whole file if any row belongs to a different selected facility. The historical v1 Desktop policy is retained during replay.

## Security and operations

Argon2id passwords, expiring opaque bearer tokens, tenant scoping and role checks protect server operations. Admin endpoints provision users/sites, reset passwords and deactivate accounts; password resets/deactivation revoke sessions and append audit metadata without passwords. Logout revokes the current token; all-device logout is explicit. Browser bearer tokens remain in memory by design; a refresh requires sign-in. Authentication cleanup has an opt-in systemd timer template; no scheduler is silently deployed.

Audit/decision tables are append-only, with PostgreSQL and Desktop triggers. Source, snapshot and replay checks are application-level tamper evidence, not independent signing, WORM or external notarization. A database owner can modify privileged state. Retention must use a documented, authorized archival policy and independent backup custody; the app never drops audit triggers to erase records. See `docs/SECURITY.md`.

## Delivery and verification

### IZDAR 1.0 industrial foundation (historical engineering implementation record)

Sources, timezone-aware periods and explicitly typed row bindings are separate
append-only domain entities in SQLite schema 8 (introduced in 7). Coverage uses replay-verified
inputs in bounded read-only workers, rejects conflicting intervals and retains
immutable manifests/results. It never derives period mass from file totals.
Existing imports, contracts, source hashes and correction histories are unchanged.
Schemas 6 and 7 upgrade additively through bridge 8; intake-v1/v2 retain separate resolvers.
See [ENVIRONMENTAL_ACCOUNTING.md](ENVIRONMENTAL_ACCOUNTING.md) for limits,
upgrade/restore semantics. SQLite 9 adds separately versioned physical facts,
permit/catalog/method/limit/review revisions and immutable period closure. New
industrial-accounting-v1 uses exact rational dimensions, coverage/dedup, pinned
provenance and bounded workers; old coverage-v1 and all archived rules are intact.
Internal review does not establish legal compliance or external certification. Electron remains offline;
the separate Web/API edition is not expanded.

CI uses hashed Python dependency locks, Ruff, Pyright, migrated PostgreSQL HTTP tests, parallel-request tests, cross-engine parity, Web tests/type generation/build, npm audits, Desktop persistence/security tests and unsigned Windows/macOS installer builds. Desktop packaging checks the SQLite runtime inside Electron itself. Preview installers are public at the main repository's Releases page and keep updates disabled. A trusted macOS release still requires Apple Developer ID signing and notarization; passing CI does not replace those credentials or field validation.

### Stage 2 internal review package boundary

SQLite 10 adds immutable report revisions and separate internal review decisions.
Frozen definition/source-register snapshots, exact Core quantities and original
source/correction provenance feed three internal draft workflows. Canonical JSON
and versioned XLSX exports are deterministic and generated in bounded workers;
manual evidence and current-source verification are separate from old snapshots.
No official template mapping, filing or legal signature is implied. See
[REGULATORY_DRAFTS.md](REGULATORY_DRAFTS.md) and the primary-source register.

## Stage 3 illustrative finance increment

SQLite 11 and a bounded read-only worker add inactive effective-date assumptions
and exact financial scenarios alongside Core and report revisions. Complete Core
provenance, full period stream membership, assumptions and rounding are pinned.
Changes append revisions; historical SHA and deterministic exports remain fixed.
No verified payment/penalty engine is activated. See [FINANCIAL_SCENARIOS.md](FINANCIAL_SCENARIOS.md).

## Stage 4 internal approval evidence

SQLite 12 adds immutable exact-report packages and a reasoned decision SHA chain.
A separate frozen internal-approval-v1 resolver pins canonical JSON/XLSX artifacts;
current report/source membership is checked before every append under an IMMEDIATE
writer reservation and bounded read-only worker snapshot. Historical exports stay
stable. Narrow IPC/native JSON export and RU/KK/EN Windows UI keep OS attribution
explicit; no renderer network or signing capability is added. NCALayer remains
unavailable until official integration/test identity/security acceptance. See
[INTERNAL_APPROVALS.md](INTERNAL_APPROVALS.md). Main/releases remain gated.

## Stage 5 interval forecast

SQLite 13 adds immutable per-stream rate scenarios alongside Core observations.
The separate interval-forecast-v1 model consumes replay-verified Core intervals;
contiguous sufficient history is mandatory, missing values remain null. Exact
baseline/extreme-rate scenarios and conditional internal threshold reach time
cannot become factual or regulatory mass. Engine/export versions and full source
provenance are pinned; live currentness stays outside historical export bytes.
Bounded read-only workers, serialized IMMEDIATE append, four guarded IPC methods
and RU/KK/EN Windows UI preserve the offline boundary. See INTERVAL_FORECAST.md.

## Desktop gateway evidence boundary

Stage 6b adds explicit review/manual import of canonical acquisition-v1 JSON.
The separately frozen gateway-evidence-v1 converter preserves original JSON
SHA-256 and derives canonical CSV for existing validation/remediation/replay.
SQLite remains 15; existing archives and ledger hashes are unchanged. Only
all-good mass observations are eligible; other quantities/quality states remain
inspectable evidence. Duplicate overlapping pages and foreign sites are refused.
Package consistency is not device attestation or proof of the full external
journal. See [gateway workflow](READONLY_GATEWAY.md#desktop-evidence-review-stage-6b)
and [acceptance/gates](progress/STAGE6_GATEWAY_DESKTOP.md).


### IZDAR 1.2 reporting readiness (Slice 5)

Desktop's Reporting readiness workspace assesses explicit existing periods and
source/catalog scope using verified monitoring capture and the issue ledger.
`reporting-readiness-v1` produces reproducible technical outcomes; it computes no
emissions total. Additive schema 23 retains immutable assessment/proposal/acceptance/
draft events with a facility chain and forward-only head. Seven controlled IPC
methods reuse the existing worker. Explicit interval-mass proposals require
reviewed Core context, compatible original units, semantic evidence, acceptance
and separate draft confirmation. Core's existing fact validator, manifest v3 and
`industrial-accounting-v2` run in one transaction with the receipt. No finalized
record changes. See [contracts, limitations and retention](REPORTING_READINESS.md).

### IZDAR 1.2 controlled Gateway handoff (Slice 6)

Separately approved local Gateway folders feed the existing durable Hub queue.
Only exact canonical packages accepted by frozen `gateway-evidence-v1` are
captured; all wait for explicit existing Gateway review. SQLite 24 adds immutable
folder permissions and review receipts, leaving schemas 1–23 unchanged. The
existing worker/converter/import transaction preserves JSON and canonical CSV;
import/source/completion/receipt commit atomically. Historical anchors, overlaps,
quality, quantity and acknowledgements are rechecked under serialization. Exact
links add no measurements. Monitoring/issues/readiness reuse saved imports;
no automatic Core facts, equipment access, Python execution or submission.
See [handoff contract](GATEWAY_INTAKE_HANDOFF.md) and
[stabilization gates](IZDAR_1_2_RELEASE_READINESS.md).
