# Security and confidentiality — v0.3.1 development

This repository is restricted research software, **not approved for production use or customer data**.

Implemented safeguards: Argon2id password hashes; random bearer session tokens with only SHA-256 digests persisted; 2-hour expiry; role checks for imports and audit; tenant-filtered facility/import/event queries; CSV limits and schema checks; explicit CLI-only bootstrap; legacy public demo endpoint disabled by default. New in v0.3.1: identifier-level failed-login throttling (5 within 15 minutes, PostgreSQL advisory lock for same account), a mandatory operator-managed HMAC secret, optional pruning of old attempt records, and a tenant-scoped self-consistency check of stored imports before unsigned evidence manifest export.

Remaining risks: account-identifier throttling is not network/IP throttling and attackers can deliberately block account logins; no generic distributed credential-spraying controls, MFA, external IdP, independent audit protection, encrypted object storage, formal data retention/deletion, backup validation, password reset, per-site permissions inside a tenant, comprehensive upload abuse defenses, or independent pen test. Auth attempt pruning requires a trusted scheduled operator job. A verified integrity response demonstrates application-level consistency *inside the same database trust boundary*; it is not a signature, a tamper-proof audit log, legal evidence attestation or an emissions methodology verification. SQLite fixtures test application behavior; CI separately tests PostgreSQL migrations.

Operational requirements before a real pilot: strict TLS, least-privilege DB credentials, encrypted volumes, approved data-processing location and contract, monitoring, backup/restore drills, tenant leakage testing, security review and qualified environmental methodology approval. Do not connect to industrial control networks or store real operational measurements before these gates.

Never commit credentials, production databases or actual customer datasets.
