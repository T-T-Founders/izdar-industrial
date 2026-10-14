# v0.4 integration and QA

The v0.3 frontend contributed by the teammate in PR #13 has been merged with the v0.3.2 industrial backend. This additional integration patch makes the real FastAPI the default data source, preserves explicit synthetic mock mode, exposes quality analytics and unsigned evidence, and aligns server-side import history filtering.

## Contract summary

All endpoints except login, health and optional local synthetic validator require a bearer session token.

- POST /api/v1/auth/login: opaque token, expiry and user.
- GET /api/v1/facilities: tenant-restricted facilities.
- POST /api/v1/imports: CSV file plus facility_id DB UUID; CSV facility_id column must match the selected facility CODE.
- GET /api/v1/imports?limit=20&offset=0&facility_id=UUID: optional facility ID; server restricts before pagination and returns filtered total; foreign sites return 404.
- GET /api/v1/imports/{id}: row-level report, issues and measurement details.
- GET /api/v1/imports/{id}/integrity: SHA-256 plus source revalidation checks.
- GET /api/v1/imports/{id}/evidence: deterministic unsigned manifest, 409 when integrity fails.
- GET /api/v1/facilities/{id}/analytics?limit=24: bounded per-import quality snapshots.
- GET /api/v1/imports/{id}/compare?against=OTHER_ID: same-facility file-snapshot comparison, NOT certified reporting-period emissions.
- GET /api/v1/audit: tenant-restricted activity for admin/auditor.

## Suggested manual QA in live mode

1. Start PostgreSQL, apply migrations, configure IZDAR_LOGIN_HMAC_SECRET, bootstrap admin and facility, start FastAPI.
2. Start the frontend with live mode (the default). Incorrect credentials return 401, repeated attempts eventually produce 429. Log in with the bootstrap credentials.
3. Check that the user sees only their tenant's facilities, with a correct selected facility.
4. Import a synthetic CSV with facility_id column matching the selected facility code. Inspect row findings and highlighted records.
5. Open the report, verify stored-file integrity, export unsigned Evidence JSON after checks pass. Mock mode must clearly state that cryptographic verification is unavailable.
6. Upload a different file for the same facility, inspect the history and analytics comparison, and verify that file-snapshot differences are not labeled as legally verified emissions trends.
7. Check that facility history pagination/counts are server-scoped. Auditor cannot import. Foreign tenant cannot access facilities, reports, comparisons or evidence.
8. Run backend tests, frontend tests, typecheck and build. Confirm GitHub CI passes.

## Limitations

This repo is an engineering prototype, not approved for confidential customer datasets. The frontend-to-live-backend browser flow is not yet covered by an automated full-stack E2E suite; frontend contract tests verify request paths and bearer headers, while backend tests verify authorization and SQL behavior. PostgreSQL migration smoke tests are run in CI, but professional security assessment, production secrets management, malware scanning and industrial calculation validation are still required.
