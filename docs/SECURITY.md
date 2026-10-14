# Security and confidentiality — v0.3.1 development

This repository is restricted research software, **not approved for production use or customer data**.

Implemented safeguards: Argon2id password hashes; random bearer session tokens with only SHA-256 digests persisted; 2-hour expiry; role checks for imports and audit; tenant-filtered facility/import/event queries; CSV limits and schema checks; explicit CLI-only bootstrap; legacy public demo endpoint disabled by default. New in v0.3.1: identifier-level failed-login throttling (5 within 15 minutes, PostgreSQL advisory lock for same account), a mandatory operator-managed HMAC secret, optional pruning of old attempt records, and a tenant-scoped self-consistency check of stored imports before unsigned evidence manifest export.

Remaining risks: account-identifier throttling is not network/IP throttling and attackers can deliberately block account logins; no generic distributed credential-spraying controls, MFA, external IdP, independent audit protection, encrypted object storage, formal data retention/deletion, backup validation, password reset, per-site permissions inside a tenant, comprehensive upload abuse defenses, or independent pen test. Auth attempt pruning requires a trusted scheduled operator job. A verified integrity response demonstrates application-level consistency *inside the same database trust boundary*; it is not a signature, a tamper-proof audit log, legal evidence attestation or an emissions methodology verification. SQLite fixtures test application behavior; CI separately tests PostgreSQL migrations.

Operational requirements before a real pilot: strict TLS, least-privilege DB credentials, encrypted volumes, approved data-processing location and contract, monitoring, backup/restore drills, tenant leakage testing, security review and qualified environmental methodology approval. Do not connect to industrial control networks or store real operational measurements before these gates.

Never commit credentials, production databases or actual customer datasets.


## Remediation and audit invariants

- Only authenticated `admin`/`engineer` roles may submit a correction. Read-only `auditor` users can inspect the audit record but not alter it; every operation remains scoped to the caller's tenant.
- The correction must specify an existing row and a nonempty human explanation (up to 1000 characters). Replacement must be a valid quantified numeric value. A confirm action can acknowledge a statistical anomaly without changing the measurement, but cannot confirm arbitrary format errors.
- Source CSV bytes, source SHA-256, the import-time ruleset and source-specific limit profile are never overwritten by a correction. A correction appends a linked event, updates the effective report and creates an audit record in the same transaction. Older ledger entries must never be modified or deleted.
- The per-import hash head, event sequence and `previous_hash` are checked on integrity verification and before subsequent corrections; tampering blocks further remediation. The PostgreSQL event table has an UPDATE/DELETE prevention trigger. SQLite applies checks at the application layer; OS-level access controls and backups are still necessary.
- A malicious database superuser, a tampered binary, or full database replacement can bypass these application-level controls. This is **not cryptographic nonrepudiation or immutable storage in the regulatory/legal sense**. True tamper resistance requires external signatures, independently stored signed checkpoints and governed log retention.
- The Electron renderer's restricted IPC bridge remains the only way to edit local records; the web frontend never uses an unrestricted mutation endpoint. Audit summaries should avoid exposing tokens or passwords. This workflow is not permission to use IZDAR for certified Kazakhstan environmental compliance reporting.
