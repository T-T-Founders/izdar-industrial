# Roadmap (updated after v0.2-alpha)

## Shipped in development branch
- API and web skeleton with CI.
- In-memory CSV import and bounded validation.
- Row-level error and warning reports.
- Synthetic dataset with intentional negative reading, duplicate, rejected status, bad UTC and relative outlier.
- React dashboard with chart selector, quality ring, interactive issue list, search, filter and pagination.
- Test suite for malformed, oversized and valid CSV.

## Next milestones
1. Interview 5–10 industrial reporting and HSE teams. Identify approved pilot data workflow and budget owner.
2. Add structured application logging and improved input defenses, define signed source provenance.
3. Implement identity, tenant/site authorization and approved persistent storage **before accepting real industrial data**.
4. Create import configuration/mapping for plant-export CSV and Excel.
5. Implement reviewer decisions, immutable source audit, reproducible evidence export.
6. Introduce domain-reviewed emissions rules only after qualified method validation.
7. Run controlled 8–12 week site-specific PoC after contracts, access and threat review.

No production regulatory compliance is claimed for v0.2.
