# Architecture and implementation status

## Current repository
- Next.js dashboard: static, synthetic/empty-state UI only.
- FastAPI: health endpoint only.
- GitHub Actions: Python tests and web TypeScript check.
- No persistence, data ingest, authentication, calculation engine, or integrations are implemented.

## Target MVP architecture (planned)

CSV/Excel exports -> read-only ingest service -> schema/unit/time validation -> canonical records -> reviewer workflow -> evidence export

Supporting components:
- PostgreSQL: tenants, facilities, schema mappings, checks, calculation versions, review decisions, audit metadata.
- Object storage: original inputs and generated evidence, with SHA-256 digests.
- Background worker: import validation and export jobs.
- API authentication and RBAC: scoped to tenant/site roles.
- Event audit: append-only events, attribution, timestamps and correlation IDs.

## Boundaries
- Do not connect to control networks or change process values.
- Separate import storage and metadata from user-facing exports.
- Every measurement has facility ID, source ID, measured time, pollutant/indicator code, value and explicit unit.
- Store timestamps in UTC and preserve original source timezone where provided.
- Derive quantities only through versioned rules accompanied by references and reviewers.

## Delivery milestones
1. Static dashboard plus API starter.
2. Secure CSV upload in a restricted development environment with size/content validation.
3. Idempotent import, provenance and schema checks.
4. Persistent storage, tenancy and permission model.
5. Reviewer workflow and reproducible evidence export.
6. Domain-validated calculations only after independent methodology review.

## Unresolved design decisions
Hosting/on-prem requirements, plant network segmentation, permissible data retention, signing/hashing strategy, legal entities for data processing, audit log tamper resistance, and approved reporting standards all require pilot discussions.
