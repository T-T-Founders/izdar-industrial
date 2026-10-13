# Architecture — experimental v0.2

## Implemented

Next.js (client-side dashboard) displays synthetic preview data by default, can download a demo CSV, and posts files to FastAPI. UI supports tab navigation, indicator charts, issue review, search/filter and paginated measurement rows.

FastAPI POST /api/v1/validate parses a bounded CSV (2 MiB, 5,000 records), validates columns, source IDs, UTC time, mass units, numbers and duplicates. It returns issues, accepted counts, per-indicator kg totals, daily readings and upload SHA-256. No file or state is intentionally persisted. Only demo localhost origins are permitted via CORS configuration.

## Not implemented

Authentication, authorization, secure tenancy, storage, reproducible audit logs, external system integrations, industrial process control, signed evidence exports and domain-certified emissions calculations.

## Planned production components

- Customer identity and authorization (tenant, plant, facility, user role).
- Immutable source object storage and hash-referenced ingest metadata.
- PostgreSQL for versioned mappings, validation rules, human reviewer decisions and signed audit metadata.
- Async background jobs for imports and evidence generation.
- Explicit environmental calculation methodologies with independent professional verification.
- Customer-selected deployment and security controls.

**Critical:** CORS does not protect the API from non-browser requests. Never expose this development service to the public internet or upload confidential plant data.
