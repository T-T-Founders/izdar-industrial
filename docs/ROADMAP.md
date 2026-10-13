# Roadmap / delivery gates

All dates and durations are planning estimates and depend on a real pilot sponsor.

## Phase 0 — Discovery (weeks 1–2)
- Identify 15–20 relevant industrial accounts, prioritizing accessible pilot sponsors.
- Interview 5–10 environmental/reporting specialists.
- Define one file-based manual reconciliation workflow and baseline.
- Choose data-sharing terms and applicable legal requirements.
**Gate:** named buyer, approved synthetic/reference sample and measurable pain.

## Phase 1 — Developer foundation (weeks 2–3)
- Monorepo skeleton, minimal API/UI, tests, GitHub Actions and technical docs.
- Define draft schema and threat assumptions.
**Gate:** repeatable local development and CI.

## Phase 2 — MVP (weeks 3–8)
- Read-only CSV ingest, schema validation, missing/duplicate detection.
- File hash and import provenance metadata.
- Reviewable exception list and filterable history.
- Basic user roles and persistent storage before working with actual business data.
**Gate:** demo with fake data and independently reproducible results.

## Phase 3 — Pilot candidate (weeks 9–12)
- Evidence export, operational hardening, data deletion/retention and backup plan.
- Domain expert review of data model and proposed checks.
- Deployment options for customer's security perimeter.
**Gate:** security review, agreed KPIs and signed pilot scope.

## Phase 4 — Paid PoC (8–12 weeks after access)
- Single factory/site and one reporting workflow.
- Capture manual-vs-assisted review effort and exception quality.
- Produce ROI report and implementation proposal.
**Gate:** positive sponsor evaluation and budget decision.

Avoid committing to production compliance, certification or procurement timelines before written agreement.
