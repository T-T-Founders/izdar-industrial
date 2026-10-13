# IZDAR development roadmap (updated for v0.3.2-alpha)

## Implemented in the repository (development only)

- v0.2: synthetic dashboard, bounded UTF-8 CSV validation, per-row issues and basic quality graphics.
- v0.3: tenant-aware PostgreSQL models, migrations, admin bootstrap, Argon2id login, roles, persistent CSV imports, import history and application audit.
- v0.3.1: login identifier throttling, source consistency revalidation and unsigned reproducible Evidence Manifest.
- v0.3.2: read-only API to inspect last 1–24 import snapshots for a facility, compare two same-site imports, track validation quality across uploads without treating it as a certified emissions trend.
- Parallel teammate track: complete the authenticated Next.js workspace and import-review interface in Issue #9. Avoid editing apps/web from backend branches.

## Upcoming steps (prioritize real buyer evidence)

1. Interview 5–10 industrial reporting/HSE engineers and identify one measurable workflow with a willing pilot sponsor.
2. Integrate frontend with login, CSV ingest and history endpoints using the documented API contract. Historical analytics are OPTIONAL.
3. Implement per-facility RBAC within one tenant, trusted identity provider or multi-factor authentication, and IP/distributed login abuse protections.
4. Add storage encryption and separation, retention/deletion policy, verified backups, metrics/logging, threat modeling and independent penetration test.
5. Add customer CSV/Excel mapping and a quality-rule catalog; keep any domain-specific calculations under specialist review.
6. Add reviewer decisions, independently verifiable source provenance/signatures and immutable audit logging after data residency and customer agreements.
7. Conduct a controlled site pilot only after legal/security approval and agreed KPIs.

**Limitations:** no certified emissions accounting, no official ETS/MRV/CBAM compliance, no customer production readiness, and no independent data attestation.
