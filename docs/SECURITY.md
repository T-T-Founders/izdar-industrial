# Security and confidentiality — v0.3 development

This repository is restricted research software, **not approved for production use or customer data**.

Implemented safeguards: Argon2id password hashes; random bearer session tokens with only SHA-256 digests persisted; 2-hour expiry; role checks for imports and audit; tenant-filtered facility/import/event queries; CSV limits and schema checks; explicit CLI-only bootstrap; legacy public demo endpoint disabled by default.

Remaining risks: no login rate limiting/account lockout, MFA, external IdP, independent audit protection, encrypted object storage, formal data retention/deletion, backup validation, password reset, per-site permissions inside a single tenant, full upload abuse defenses or independent pen test. SQLite fixtures are used for app tests; CI separately tests PostgreSQL migrations.

Operational requirements before a real pilot: strict TLS, least-privilege DB credentials, encrypted volumes, approved data-processing location and contract, monitoring, backup/restore drills, tenant leakage testing, security review and qualified environmental methodology approval. Do not connect to industrial control networks or store real operational measurements before these gates.

Never commit credentials, production databases or actual customer datasets.
