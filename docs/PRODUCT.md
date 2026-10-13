# Product brief — IZDAR v0.1

**Stage:** discovery; the claims in this document are hypotheses, not verified customer findings.

## Problem hypothesis

An industrial reporting team may have to reconcile manually prepared spreadsheets with measurements, laboratory reports, production volumes and supporting evidence. Inconsistent units, missing timestamps, broken provenance and untracked revisions create costly review work and audit risk.

## Target buyer and user
- Economic buyer (to validate): plant environmental/HSE director, head of industrial digitalization, or compliance lead.
- Daily user: environmental engineer, reporting analyst, internal auditor.
- First segment to interview: Kazakhstan metals producers with repeatable facility-level reporting and exports.

## First use case
1. Import a historical dataset in CSV format.
2. Identify unmapped fields, invalid units, duplicates, missing readings and inconsistent timestamps.
3. Preserve import provenance, checks, reviewer decisions and revision history.
4. Produce an evidence package referencing the underlying source files.

The MVP must never imply that passing software validation makes a record legally compliant. Legal and technical rules require domain-expert sign-off.

## Suggested pilot metrics
- At least 95% of agreed sample files parse or return actionable errors.
- 100% of imported files have provenance metadata and a stable digest.
- Comparison of manual versus assisted review time, under the same sample and scope.
- 0 silent changes to accepted raw records.
- Customer reviewer approves the traceability and exception reporting workflow.

These are proposed acceptance targets and must be negotiated with the pilot customer.

## Explicit exclusions
- Controlling production machinery or writing back to SCADA/PLC.
- Government filing or certification without certified integrations.
- A generic ESG reporting platform.
- Predictive maintenance, energy optimization and HSE incident management.

## Discovery gate
Do not spend heavily on integrations before 5–10 interviews confirm an actual budget owner, recurrent task, permitted pilot dataset and willingness to pay.
