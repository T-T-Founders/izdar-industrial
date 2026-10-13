# IZDAR Industrial

Industrial data integrity, traceability and environmental compliance intelligence.

**Status:** pre-MVP / v0.1.0-alpha. This repository is a private, experimental codebase. It is **not** a certified monitoring, emissions accounting, CBAM, or regulatory reporting system.

## Product hypothesis

Industrial operators frequently aggregate heterogeneous readings, spreadsheets, laboratory data and supporting documents. IZDAR aims to make those data easier to validate, trace, review and export as audit-ready evidence. Product-market fit and Kazakhstan-specific legal requirements must be verified with industrial customers and independent specialists.

**Initial user:** environmental reporting / industrial data assurance team at a metals producer.  
**Initial workflow:** import a historical CSV export, validate its provenance and schema, flag suspicious or incomplete records, preserve revisions, and assemble review evidence.  
**Not in scope for v0.1:** equipment control, predictive maintenance, an official CBAM filing service, sensor hardware, or automatic regulatory certification.

## Repository

- apps/web — Next.js dashboard prototype (no real plant data).
- services/api — FastAPI starter with a health endpoint.
- data/synthetic — clearly labeled fictional observations for UI and testing.
- docs/PRODUCT.md — target user, assumptions, success metrics.
- docs/ARCHITECTURE.md — proposed technical structure and trust boundaries.
- docs/DATA_CONTRACT.md — proposed first import format.
- docs/SECURITY.md — security requirements and known limitations.
- docs/ROADMAP.md — milestones and go/no-go criteria.
- AGENTS.md — instructions for coding agents.

## Local development

API (Python 3.11+):

    python -m venv .venv
    source .venv/bin/activate
    pip install -r services/api/requirements-dev.txt
    PYTHONPATH=services/api uvicorn app.main:app --reload
    PYTHONPATH=services/api pytest -q services/api/tests

The API health response is available at http://localhost:8000/health.

Web UI (Node.js 20+):

    cd apps/web
    npm install
    npm run dev

The web UI is available at http://localhost:3000. It is currently a static empty-state prototype and is not connected to the API. CI checks Python tests and TypeScript types. A lockfile will be committed once dependencies have been resolved and tested.

## Ground rules

1. Never commit customer industrial data, credentials, contracts, or unlicensed datasets.
2. Do not claim calculations are regulatory-compliant before expert validation against an identified methodology and applicable law.
3. Use synthetic fixtures for all demos until a data processing agreement and customer approval are in place.
4. Build in short-lived branches and merge only after review and passing checks.

**License:** no open-source license is granted. All rights reserved by the respective rights holders. Do not distribute or reuse this code without permission.
