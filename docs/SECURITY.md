# IZDAR Industrial — security and trust boundaries

**Current editions:** Desktop **1.0.x engineering preview** (current: see `apps/desktop/package.json`);
Web **0.5.0-alpha** and API **0.4.1-alpha** are separate.
**Website:** https://izdar.org

**Production status:** not independently approved to process confidential
plant datasets or connect to industrial-control networks.

## Implemented controls by edition

| Control | Offline Desktop | Web / FastAPI |
| --- | --- | --- |
| Account identity | Local operating-system attribution; **not** strong employee authentication | Tenant-scoped accounts, password login and expiring opaque sessions |
| Authorization | Sandboxed Electron renderer, trusted IPC sender and bounded operations | Role checks, tenant scoping and account/session revocation |
| MFA / 2FA | **Not implemented** | Optional **TOTP authenticator-app MFA in the API**; recovery codes and short-lived challenges |
| MFA sign-in UI | Not applicable | **Web challenge screen not yet implemented** |
| Data at rest | Local SQLite and backups, **not encrypted by IZDAR** | PostgreSQL; deployment encryption and access restrictions are operator responsibilities |
| Evidence | Source SHA-256, versioned replay and audit-chain checks | Import integrity validation and tenant-scoped audit |
| Network | Core Desktop workflows work offline; optional separate read-only gateway | HTTPS, reverse-proxy and trusted-proxy configuration required |

## MFA implementation — precise scope

The server-side API implements time-based one-time passwords (TOTP)
compatible with standard authenticator applications: enrollment/confirmation,
password-first short-lived challenges, code verification before full session
issuance, recovery codes, encrypted MFA secrets and challenge/session
revocation. Anti-replay/transaction race tests and scoped login throttling
are included.

MFA is **optional per account**, not universally enforced: users without
enrollment retain password-only login. **The Web interface does not have
a complete second-factor prompt**, so API capability must not be marketed
as completed Web MFA. This is not social login, Google/Microsoft OAuth
or an enterprise SSO integration. Offline Desktop does not use API MFA.

See [API MFA security design](API_MFA.md) for key custody, proxy/header
trust, fallback and recovery constraints.

## Residual risks and external gates

- OS full-disk encryption, restrictive user accounts and protected backup
  custody are needed for confidential Desktop SQLite and snapshot files.
- Desktop has no independently authenticated per-employee RBAC. OS usernames
  and local hash chains are not legally equivalent to employee signatures.
- A privileged database owner or compromised workstation can bypass
  application-level evidence checks. Independently trusted attestation
  is not available.
- No independent penetration test, approved industrial network map or
  plant deployment security assessment has been completed.
- The preview installers are unsigned; Authenticode and Apple
  Developer ID/notarization are separate release gates.
- NCALayer offers connection diagnostics **only**, not document signing.
  Financial assumptions, regulatory mappings and methodologies require
  appropriate independent review.
- The API requires operator-held MFA/HMAC keys, TLS, a correctly scoped
  trusted-proxy configuration, backup/rotation planning and routine
  credential review.

**Security enquiries:** [izdar.org](https://izdar.org).
Never post secrets, privileged diagnostics or real industrial datasets
to public issue trackers.

## Historical technical security records

The following versioned engineering records remain available for audit
context. Any prior-version wording in them is historical and does not
override the current capabilities or limitations described above.

## IZDAR 1.0 accounting slice (not a released production capability)

New source/period/mapping/coverage IPC is exact-window/main-frame/local-page
guarded, validates exact arity and bounded strict DTOs, and exposes no SQL, file
path, actor override or network primitive. Coverage replays up to 24 imports in
read-only SQLite worker snapshots with concurrency/heap/time limits. A correction
invalidates pinned bindings; conflicts fail closed for coverage. Four new domain
tables reject UPDATE/DELETE. These are local consistency controls, not independent
attestation or employee RBAC. Existing source bytes and remediation hashes are
untouched. Schema-6 intake and Task 0B schema-7 upgrades are reconciled by additive bridge 8.
No installer is published by technical acceptance. See ENVIRONMENTAL_ACCOUNTING.md for migration,
WAL-aware restore, limits and remaining methodology requirements.


## Remediation and audit invariants

- Only authenticated `admin`/`engineer` roles may submit a correction. Read-only `auditor` users can inspect the audit record but not alter it; every operation remains scoped to the caller's tenant.
- The correction must specify an existing row and a nonempty human explanation (up to 1000 characters). Replacement must be a valid quantified numeric value. A confirm action can acknowledge a statistical anomaly without changing the measurement, but cannot confirm arbitrary format errors.
- Source CSV bytes, source SHA-256, the import-time ruleset and source-specific limit profile are never overwritten by a correction. A correction appends a linked event, updates the effective report and creates an audit record in the same transaction. Older ledger entries must never be modified or deleted.
- The per-import hash head, event sequence and `previous_hash` are checked on integrity verification and before subsequent corrections; tampering blocks further remediation. The PostgreSQL event table has an UPDATE/DELETE prevention trigger. SQLite additionally denies UPDATE/DELETE on the ledger through local triggers and applies chain checks at the application layer (each event must also carry the verified import's own `import_id`; the API checks `import_id` and `tenant_id` the same way); OS-level access controls and backups are still necessary.
- A malicious database superuser, a tampered binary, or full database replacement can bypass these application-level controls. This is **not cryptographic nonrepudiation or immutable storage in the regulatory/legal sense**. True tamper resistance requires external signatures, independently stored signed checkpoints and governed log retention.
- The Electron renderer's restricted IPC bridge remains the only way to edit local records; the web frontend never uses an unrestricted mutation endpoint. Audit summaries should avoid exposing tokens or passwords. This workflow is not permission to use IZDAR for certified Kazakhstan environmental compliance reporting.


## Append-only remediation audit: security assumptions and residual risks

- Source CSV bytes and original SHA-256 are immutable from application endpoints. The corrected view is rebuilt by replaying ordered events rather than editing original bytes; historic ruleset and limit-profile snapshots remain pinned.
- FastAPI rejects unauthenticated writes, restricts remediation to admin/engineer roles, scopes the batch, rows and events to the signed-in tenant, validates non-empty reasons and changed finite values, and uses a transactional row lock on the import. Auditors may read but may not correct. The database additionally denies UPDATE/DELETE on `row_remediations` through PostgreSQL triggers.
- Offline desktop exposes only specific, sender-guarded `izdar:remediateRow` and `izdar:auditTrail` IPC methods; no arbitrary SQL or write-file capability reaches the sandboxed renderer. SQLite v3 forbids UPDATE/DELETE on the ledger table and retains durable encrypted-at-rest? **No**: the local SQLite file is not encrypted by IZDAR; rely on OS full-disk encryption, userData folder ACLs and careful backup handling. Local audit actors are operating-system usernames, not strong user authentication.
- Ledger hash links `previous_hash` and the full event body (`import_id`, `row_number`, old/new values, explanation, actor, time, kind and source file digest) to the batch's stored `remediation_head`. Read-time integrity verification replays corrections using the original input and checks the persisted derived report. Unknown rulesets and chain mismatch fail closed.
- This proves **application-level consistency and tamper-evidence**, not absolute immutability. Database superusers and malware with direct file/DB access can alter or drop triggers and rewrite both event history and stored head. It is not a hardware-backed signature, externally witnessed timestamp or a legally accredited emissions compliance control. For production audit-grade guarantees, introduce independently anchored signed hashes, immutable offsite copies, separation of duty, recovery drills, DB backup retention, monitoring and external security review.
- No automatic uploading of private plant data or audit metadata to GitHub, update services or browser analytics is added. Existing network isolation, CSRF/CORS assumptions, trusted-source checks and size limits remain in effect.


### Database write-once controls

Alembic migration `20261014_0004` installs PostgreSQL `BEFORE UPDATE OR DELETE` guards on **both** `row_remediations` and `audit_events`. Application roles must not own or disable these triggers; the CI migration test checks their presence. Since revision `20261110_0013` this is enforced: migrations run as the schema owner and create the `izdar_app` group role with only the row privileges the API needs (no TRUNCATE, no UPDATE/DELETE on the append-only tables); the API must log in as a member of `izdar_app` and refuses to start as a superuser or as a member of the table owner (`IZDAR_ALLOW_OWNER_DB_ROLE=1` exists for local development and tests only). `test_runtime_role.py` runs the whole API as such a role and shows it cannot disable, drop or bypass the triggers. SQLite offline remediation events are likewise protected against update/delete through local triggers. Append-only rows remain vulnerable to privileged database replacement or trigger disabling, so verification is explicitly tamper-evident rather than independently signed nonrepudiation.

### Desktop facility settings are not evidence records

On Desktop, changes to a facility's QC limit profile, reporting-day offset and remembered file layouts are plain `UPDATE`s without an append-only change record (the API logs `facility.limits_updated`). Each import snapshots the profile, offset and layout it was made with and seals them, so historical results stay reproducible, but who changed a threshold and when is **not** provable on Desktop. Treat the QC profile as operator configuration, not as an evidence record.

### New bounded formats and inert exports

XLSX ingestion rejects formulas/cached formulas, macros, external relationships, encrypted/ZIP64 archives, DTD/entity declarations, unsafe ZIP paths and excessive expansion/XML/coordinates. Telemetry is bearer-authenticated, role/tenant-scoped, bounded before parsing, and rejects duplicate keys, nonfinite JSON and unknown observation fields. Neither adapter contacts an upstream system. Canonical-source re-derivation is included in integrity checks before remediation or export. Inert XLSX strings and escaped CSV prefixes prevent uploaded text from becoming export formulas. Neither format supplies malware scanning or independently signed evidence.

Dependency review also fixes pre-existing advisories: `csv-parse` upgrades to 7.0.3; the desktop build tree pins `global-agent` 4.1.3 to remove vulnerable `sprintf-js`/roarr; the web tree pins compatible PostCSS 8.5.30 without upgrading Next.js across a major version. Lockfiles and full `npm audit` make these resolutions reviewable. The pinned versions should be revisited during future dependency maintenance.


## Architecture audit hardening

New import replay uses a saved contract snapshot with a portable digest and an explicit archived algorithm; the saved operator profile remains separate. Archive checksum and cross-engine tests protect reproducibility. Old source bytes and platform-specific ledger hashes are never rewritten. Unknown versions or inconsistent snapshots fail closed. These are application-level controls; they do not prevent a privileged owner from replacing both data and hashes.

Admin provisioning/reset/deactivation routes require an active tenant admin; other tenants return 404, engineer/auditor callers return 403. Passwords are never returned or logged to audit. Resets and deactivation revoke all target sessions. Logout defaults to current-token revocation; all-device revocation requires an explicit query option. Browser tokens remain in memory and refresh signs out deliberately; persistent browser credentials need a separately reviewed HttpOnly-cookie/CSRF design.

Expired session/failure cleanup has explicit maintenance and opt-in systemd timer templates. Append-only audit/decision records are excluded from cleanup. Retention/deletion obligations must be settled before confidential data intake, with an authorized archival policy, isolated tenant deployments where appropriate and independent backup controls. Do not disable append-only triggers as a routine cleanup mechanism.

Desktop uses native SQLite WAL. Backups must use the application snapshot operation or a properly stopped/checkpointed database; copying only an open main `.sqlite` file can omit recent committed data. Disk encryption and protected backup custody remain operator responsibilities. Preview binaries remain unsigned; Gatekeeper trust requires Developer ID signing plus Apple notarization, and cannot be supplied by a code change alone.

## Industrial Core boundary (SQLite 9)

The fixed Core IPC allowlist accepts strict bounded entity/fact DTOs with no actor,
SQL, filename, URI-fetch or executable methodology overrides. Existing sender,
frame, sandbox, CSP and local file restrictions remain intact. Core configuration,
facts, calculation runs and closures are append-only, with composite site foreign
keys, mirrored JSON reference CHECKs and revision-chain constraints. An OS database
owner can still alter privileged state; hashes are not independent notarization.

Core calculation, run replay and closure checks execute in bounded read-only WAL
snapshot workers. Closing holds a serialized immediate write transaction until
worker verification completes, so a concurrent correction cannot slip between
verification and closure. Timeouts/failures roll back without a successful result.
A closed historical snapshot retains its hashes when later source corrections
change current evidence. Internal review attribution is not employee RBAC, legal
expert approval or an electronic signature. No signing keys, real attachments or
industrial endpoints are introduced.

## Regulatory draft evidence (SQLite 10)

Fixed guarded report IPC supports definitions, revision listing/creation/replay and
native-picker export. It exposes no arbitrary path/SQL/network/evaluation method.
Actor overrides, unknown fields, unsupported lifecycle states, malformed Unicode,
cross-site/period runs and oversized payloads fail. Revision/decision tables are
append-only with pinned predecessor SHA/site FKs; canonical JSON rejects nonfinite
or undefined values. All manual strings become literal XLSX inline cells, never
formulas or active links. JSON/XLSX export runs in bounded read-only workers;
working database and WAL/SHM destinations are protected (Windows case-insensitive).

Creation/review is serialized with BEGIN IMMEDIATE while a worker checks source
and predecessor snapshots. A queued remediation cannot change inputs between
verification and save. Current-source changes are shown separately from immutable
historical artifacts. OS-attributed internal review never grants regulator-aligned,
signed or submitted status. See REGULATORY_DRAFTS.md and the source-register gates.

## Desktop illustrative finance boundary

SQLite 11 financial assumptions remain EXAMPLE_ONLY; no renderer can activate a
legal payment/fine rule. Strict decimal DTOs reject floats, paths, actor overrides
and unknown fields. Immutable revision chains pin Core/rule evidence; live freshness
checks include full period membership. Worker deadlines/limits, trusted frame/window
IPC and native export destination guards remain enforced. No dependency, renderer
network access, archived algorithm or API authentication behavior changes here.

The user originally reserved services/api hardening for a separate developer,
then explicitly reassigned completion of PR #35 to Codex. Its independent
transaction/lifecycle review and exact-head CI are required. See API_MFA.md.

Stage 4 internal review packages (SQLite 12) attribute an OS account and preserve
append-only exact-artifact evidence; they do not authenticate employee authority
or provide a trusted electronic seal. NCALayer is disabled with an explicit
external blocker, no renderer networking/private key handling added. Export guards
protect the current database and sidecars. See [INTERNAL_APPROVALS.md](INTERNAL_APPROVALS.md).

NCALayer diagnostics are now an explicit main-process-only read-only TLS probe,
fixed to 127.0.0.1:13579, with bounded protocol/deadline and mandatory OS/bundled CA
validation. Renderer networking remains prohibited. No signing/key/password method
is invoked or trusted signature state enabled. See NCALAYER.md for official source
revisions, threat boundary and missing test-certificate/validation acceptance.

Stage 5 forecast is a bounded offline calculation, not an industrial write path or
a certified alarm. Four fixed IPC methods enforce trusted sender/frame and typed
inputs; native export protects database sidecars. Forecast records are append-only,
Core bindings and replay hashes checked, stale inputs cannot create new estimates.
No renderer networking, new dependency or source/correction mutation. OS attribution
and external methodology/pilot limits are documented in INTERVAL_FORECAST.md.


## API account identifiers and early pilot databases

**E-mail uniqueness is global across tenants.** Sign-in takes only an e-mail and a
password, so the account must be resolved without a tenant; per-tenant uniqueness
would make that ambiguous. Consequence (accepted, CWE-204): a tenant administrator
who tries to create a user with an address that already exists in another tenant
receives HTTP 409 where a fresh address returns 201, which reveals that the address
is registered somewhere and blocks it for the other tenant. The 409 text is generic
and names neither the tenant nor the cause. Where this matters, issue accounts from
unique per-tenant mailbox names or deploy one API/database per tenant. A tenant
selector in the login request plus a `(tenant_id, email)` unique constraint would
remove the leak but changes the sign-in contract and needs its own migration.

**Alembic history.** Revisions `20261014_0001` to `0008` are frozen by
`services/api/alembic/migrations-sha256.json` and a CI check. Revisions 0003 and
0004 were edited after first being committed (the `import_batches.validation_ruleset`
column and the `izdar_audit_events_immutable` trigger were added late). A database
migrated with the earliest form of those files reports the same `alembic_version`
but may lack them. Verify every early pilot database once:

```sql
SELECT EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_name = 'import_batches' AND column_name = 'validation_ruleset')
       AS has_validation_ruleset;
SELECT EXISTS (SELECT 1 FROM pg_trigger
               WHERE tgname = 'izdar_audit_events_immutable' AND NOT tgisinternal)
       AS has_audit_trigger;
```

Both must be `true`. Revision `20261016_0008` (re)creates the audit trigger with its own
function (`audit_events is append-only`), so `alembic upgrade head` repairs a missing
trigger. A missing column is not repaired by it: add
`ALTER TABLE import_batches ADD COLUMN validation_ruleset VARCHAR(32);` by hand (nullable,
as in 0003) or re-create the pilot database from `head`.
