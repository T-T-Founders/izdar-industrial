# Architecture audit remediation — 2026-10-14

Baseline: `e5059a495381097252b8ff358c6e1fbc1be5b4ad`. Changes use only synthetic QA inputs.

| Finding | Result |
| --- | --- |
| Current contract breaks historical replay | New imports store independent contract snapshots/digests and a separate algorithm version. Historical null/v1 imports use immutable archives. Configuration changes reuse factories; changing an algorithm requires a new version. Missing/tampered snapshots block correction/export. |
| Python/JS/domain drift | Python reference corpus runs actual Desktop and Web engines: timestamps, rounding, aliases, CP1251, XLSX, lab tokens, duplicates, profiles, sparse rows and fatal files. New events have the same explicitly versioned sorted-key hash. Original platform-specific hashes remain unchanged. New mixed-facility intake is rejected as a whole in all products. Mock correction row mapping and payload hashing are fixed. |
| Desktop full-DB load/export | Built-in disk SQLite, WAL, FULL commits, 8 MiB cache target. Standard old sql.js files open without exporting/moving source data. SQLite v5 migration creates a separate pre-upgrade backup and preserves ledger triggers. Backups include WAL data and fsync/atomic rename. Regression forbids whole-file reads at startup/list/write/backup with a 32 MiB payload fixture; Electron itself executes storage tests. |
| API list/history loads source blobs | Explicit column selection with raiseload; HTTP SQL-capture regression asserts raw/canonical payloads are absent. |
| No server provisioning/management | Tenant-scoped admin user/site endpoints, password reset, activation/deactivation and session revocation. All changes append nonsecret audit events. Password hashes are never returned. |
| SQLite-only behavior tests | HTTP suite parameterized over SQLite and fully migrated, isolated PostgreSQL schemas. Real parallel telemetry/correction and login-lock checks; original immutable migration triggers remain tested. |
| Async handlers block server loop | Sync ingest/validation/persistence runs in FastAPI's worker pool. A blocked-validator regression proves health remains responsive. JSON transport remains bounded. |
| Dependency/process drift | Hashed runtime/dev Python locks, Ruff/Pyright CI, generated Next files excluded and regenerated before typecheck, current architecture/operations documentation, component version updates, PR template/CODEOWNERS and explicit existing UNLICENSED status. |
| Logout/pruning | Current-device logout by default; all-device opt-in. Expired sessions/login failures have a tested cleanup command and opt-in daily systemd templates; audit is never pruned by auth maintenance. |
| Release 404 | Already fixed in the baseline: installers are published to the existing public main repository. New preview builds use the same infrastructure. |

## Deliberate boundaries and remaining operational work

Browser sessions remain in memory: refresh requires sign-in. Persisting bearer tokens in localStorage is not introduced; a persistent session requires a separately reviewed HttpOnly-cookie/CSRF design. Desktop/API remain independent products with no synchronization, no per-user site grants within a tenant, and no general administrative UI. The provisioning API removes the need for handwritten SQL.

Append-only audit retention is preserved. Confidential-data intake requires a legally authorized retention/archive policy and backup custody; no trigger-dropping deletion path is introduced. The timer templates must be installed by an operator on an authorized server; CI does not deploy them.

Preview binaries remain unsigned. Apple Developer ID/notarization credentials and Windows signing certificates are needed for a trusted distribution channel. This audit fix cannot by itself remove Apple's unsigned-app warning. Release pages distinguish preview from signed releases.

The changes remove the identified whole-file storage mechanism and test bounded reads; they do not establish months of plant operation, unlimited memory/performance, complete browser E2E coverage, regulatory correctness or independent audit signing. Large Desktop report processing still runs synchronously and needs workload-specific profiling before a real-data rollout.

## Verification

Local verification: 109 API tests passed with PostgreSQL enabled; two skips are the SQLite counterparts of PostgreSQL-only locking checks, both actual PostgreSQL checks pass. Web: 25 tests, typecheck and production build. Desktop: 43 tests; 21 storage/format tests also run inside Electron. Both npm audits report zero vulnerabilities. Ruff, Pyright and frozen-archive parity pass. GitHub job results and release provenance are available in the associated PR/run.
