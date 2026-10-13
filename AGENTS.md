# Engineering instructions for AI coding agents

## Mission
Build the narrowest useful demonstration of IZDAR's industrial data integrity workflow. Avoid building a general ERP, operational-control system, or unverified regulatory engine.

## Priorities
1. Correctness and traceable provenance ahead of feature count.
2. Synthetic data by default; never request, store, or publish customer datasets without approval.
3. Explicit assumptions, units, time zones, calculation versions, and reproducibility.
4. Read-only integrations until formal threat modeling and client sign-off.
5. Conventional readable code, small PRs, meaningful tests, and migration discipline.

## Stack
- UI: Next.js with TypeScript.
- API: FastAPI on Python 3.11+.
- Planned storage: PostgreSQL for metadata/audit entries; object storage for immutable raw inputs. Neither is implemented yet.
- Local workflow: develop against mock data. No cloud infrastructure should be deployed without explicit authorization.

## Required PR checks
- State what changed, why, test results, and security/regulatory implications.
- Document any new input format and add tests for malformed inputs and edge cases.
- Do not add credentials, secrets, real plant measurements, or production endpoints.
- Do not present demo-only calculations or sample values as legally accepted emissions results.
- Leave main stable; changes via feature branch and pull request.

## Immediate next work
Follow docs/ROADMAP.md and linked GitHub issues. Start with customer discovery and a read-only, testable CSV validation pipeline.
