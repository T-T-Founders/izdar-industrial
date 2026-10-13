# IZDAR Industrial

Industrial data integrity, traceability and environmental compliance intelligence.

**Current stage:** 0.2.0-alpha, interactive CSV quality validation demo. This is experimental software: **NOT a certified monitoring, MRV, ETS, CBAM or environmental reporting solution**.

## What works

- Upload CSV to FastAPI through a browser (POST /api/v1/validate).
- Validate exact schema, UTF-8 encoding, UTC timestamps, IDs, duplicate records, decimal mass values, source status and unit codes.
- Accept demo kg/g/t units, normalize valid readings to kilograms and aggregate *each indicator separately*.
- Classify invalid records versus warnings, flag potential outliers by a simple relative-median heuristic, show row-level issues.
- Dynamic CO2/SO2/NOX chart, accepted/invalid counts, records with search/filters/pagination.
- Download a synthetic CSV sample; revalidate it using the API.
- Return SHA-256 hash of upload bytes; data is not intentionally persisted.

## Running locally

Prerequisites: Python 3.11+, Node.js 20+, npm.

Terminal 1 (from repository root):

    python -m venv .venv
    source .venv/bin/activate
    pip install -r services/api/requirements-dev.txt
    PYTHONPATH=services/api uvicorn app.main:app --reload

For Windows PowerShell, activate .venv/Scripts/Activate.ps1 and set $env:PYTHONPATH="services/api" before uvicorn.

Terminal 2:

    cd apps/web
    npm install
    npm run dev

Visit http://localhost:3000. The UI opens with **synthetic preview data**; press the demo verification button to actually run API checks, or import another nonsensitive CSV. The API documentation is at http://localhost:8000/docs. Override the development backend URL with NEXT_PUBLIC_API_BASE_URL when needed.

Run tests:

    PYTHONPATH=services/api pytest -q services/api/tests
    cd apps/web && npm run typecheck && npm run build

## CSV format

Required column names (column order can vary):

    observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status

Identifiers: 1–64 letters, digits, underscores or hyphens. Time: ISO-8601 UTC, for example 2026-10-01T08:00:00Z. Demo indicators: CO2, SO2, NOX. Units: kg, g, t; converted to kg, **not** to official CO2e or regulatory units. Status: raw, reviewed, rejected. Rejected records are excluded from aggregates. Limit: **2 MiB and 5,000 data rows** per file.

Invalid rows are returned with their original row number and excluded from the aggregation. Invalid whole-file format returns HTTP 422. No government calculation models are implemented. Outlier detection uses a simplistic 4x median rule; it must not be used as an emission limit.

## Project structure

- apps/web — Next.js web dashboard and downloadable synthetic CSV.
- services/api — FastAPI CSV checker, row-level validation and tests.
- data/synthetic — fabricated dataset.
- docs — product, architecture, data contract, security and roadmap.
- .github/workflows/ci.yml — backend tests plus UI typecheck/build.

## Security limitations

**Never deploy this starter to public infrastructure or submit real customer data.** It currently has **no authentication, tenancy, permission model, durable audit record, operational rate limiting, malware scanning or retention governance**. The API processes uploads in memory, but HTTP/multipart frameworks may buffer request bodies temporarily.

Before any live plant proof of concept, implement access control, site isolation, approved data residency, contracts, backups, structured logging, expert methodology verification and security assessment.

License: no open-source license is granted; all rights reserved by the respective rights holders.
