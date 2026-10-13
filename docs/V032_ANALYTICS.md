# IZDAR v0.3.2 — historical import analytics (backend API contract)

**Purpose:** Quality analysis across successive CSV **file snapshots** for a selected industrial facility. The service does not calculate facility emissions over a regulatory period.

All endpoints are additive and authenticated using the existing Authorization: Bearer token. They perform only tenant-scoped reads and do not change the JSON responses used by v0.3 frontend development.

## 1. Facility snapshots

GET /api/v1/facilities/{facility_id}/analytics?limit=12

- facility_id is the database UUID from GET /api/v1/facilities.
- limit is an integer from 1 through 24 (default 12). Invalid limit: 422.
- Unknown or cross-tenant facility: 404.
- No history: 200 and snapshots: [].
- The most recent N imports are selected, then returned oldest-to-newest by **upload** timestamp.
- HTTP 401 when not authenticated.

Response example (synthetic):

    {
      "facility_id": "facility-uuid",
      "total_imports": 2,
      "returned_imports": 2,
      "limit": 12,
      "order": "created_at_ascending",
      "indicator_codes": ["CO2"],
      "snapshots": [
        {
          "import_id": "first-import-uuid",
          "created_at": "2026-10-14T08:00:00+00:00",
          "source": {"filename": "sample-a.csv", "sha256": "64-character digest"},
          "quality": {
            "rows": 1, "accepted_rows": 1, "invalid_rows": 0,
            "errors": 0, "warnings": 0, "accepted_percent": 100.0
          },
          "indicators": [{"indicator": "CO2", "total_kg": 2.0}]
        }
      ],
      "disclaimer": "Each point represents one imported file, NOT a nonoverlapping reporting period. ..."
    }

The example is abbreviated: it shows one sample snapshot even though total_imports says two.

**Do not sum totals across snapshots.** They can contain the same measurement dates or vastly different coverage. The created_at date is import time, not observation time.

## 2. Compare two imports

GET /api/v1/imports/{base_import_id}/compare?against={other_import_id}

Both imports must belong to the authenticated tenant **and the same facility**. The direction is BASE -> AGAINST, in the order specified by the client; it need not be chronological.

- Unauthenticated: 401.
- Import missing, including another tenant: 404.
- Two identical IDs or different facilities within the same tenant: 422.
- Read-only; an auditor may use this endpoint.

Example response subset:

    {
      "facility_id": "facility-uuid",
      "base": {"import_id": "id-a", "source": {"filename": "a.csv", "sha256": "..."}},
      "against": {"import_id": "id-b", "source": {"filename": "b.csv", "sha256": "..."}},
      "quality_delta": {"rows": 0, "accepted_rows": 0, "invalid_rows": 0, "errors": 0, "warnings": 0},
      "indicator_deltas": [
        {"indicator": "CO2", "base_total_kg": 2.0, "against_total_kg": 5.0,
         "delta_kg": 3.0, "delta_percent": 150.0}
      ],
      "comparison_basis": "imported_file_snapshot",
      "disclaimer": "Each point represents one imported file, NOT a nonoverlapping reporting period. ..."
    }

Actual base and against objects include the full same snapshot shape as in the facility analytics response.

**Null semantics:** If an indicator is absent in either import, the missing total and both delta fields are null (not zero). If the base total is zero but both indicators exist, delta_kg is returned but delta_percent is null to avoid division by zero.

**Not a legal or technical emissions trend:** The difference is a file-level mass total difference. It is not an emission increase/decrease unless the upstream observations have the same, validated scope, period, indicators and units.

## Operational notes

- The API reads existing JSON aggregates generated at import time. It does not recompute stored file integrity each time. Use the existing /api/v1/imports/{id}/integrity endpoint before treating an import as trustworthy.
- Read permissions currently apply at tenant level. A tenant member can read all facilities of that tenant. Per-facility RBAC is future work.
- There are no schema migrations and no changes to apps/web for v0.3.2.
- Backend integration tests cover authentication, tenant/site isolation, empty sets, bounded queries, quality deltas, zero/missing values and read-only behavior.
