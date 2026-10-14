# IZDAR CSV data contract — schema v0.1, parser rules 2026-10-14

This is a **research/testing schema**, not a Kazakhstan government emissions form, a certified PDV/NDV methodology, or an EU CBAM declaration. Environmental professionals must review any regulatory methodology separately.

## Single source of truth

`data/data-contract.json` defines the allowed eight logical columns, bilingual aliases, indicators, unit factors, issue codes and severities, laboratory tokens, duplicate keys, anomaly parameters and limit-screening thresholds. The FastAPI, Next.js mock, and standalone Electron validators **load the same JSON at runtime/build time**. Every rule change must update the JSON, the three implementations where algorithms are involved, and the associated tests.

The existing external dataset schema identifier `demo-observations-v0.1` and report shape remain unchanged for compatibility.

## CSV file and transport

- Maximum **2 MiB** of raw bytes and **5,000 logical data records**. Files must have a bare `.csv` filename (no paths); NUL bytes are forbidden.
- UTF-8, UTF-8 BOM and Windows-1251 are accepted; Windows-1251 fallback is permitted only if its decoded header matches the contract. Mixed/binary input is not accepted.
- Either comma `,` or semicolon `;` may delimit columns. The first header row selects the delimiter; quote escaping, quoted delimiters, CRLF and multiline quoted fields use CSV semantics.
- For semicolon files, a decimal comma (for example `0,05`) is normalized to `0.05` for calculation while the original string remains in `record.value`. Standard dot decimals and numeric exponent forms remain supported. No locale-dependent thousands separators or silent rounding are inferred.
- The physical time must be a valid UTC ISO-8601 timestamp with `Z` or `+00:00` (seconds required). Dates and offsets are not silently shifted to UTC.
- Fatal **file/schema** failures still produce HTTP 422; a **row-level** validation error produces `quality="error"` and a finding without aborting an otherwise valid import. The original bytes and accepted/problematic records persist in the existing database model.

## Logical columns

| Canonical field | Meaning |
| --- | --- |
| `observation_id` | Source observation ID; ASCII letters, digits, underscore or hyphen, 1–64 characters |
| `facility_id` | Code of the selected facility, same identifier syntax |
| `source_id` | Measurement/source identifier, same syntax |
| `observed_at_utc` | Valid UTC ISO timestamp |
| `indicator` | `CO2`, `SO2`, `NOX`, `CO`, `H2S`, `PM10`, `PM2.5`, `DUST` |
| `value` | Finite nonnegative measurement, bounded by 1e12 input units for demo sanity |
| `unit` | Mass: `kg`, `g`, or `t`; converted to kg |
| `status` | `raw`, `reviewed`, or `rejected` |

English and Russian header aliases are enumerated in `data/data-contract.json`. Header aliases map back to the eight canonical names; duplicates after alias normalization and unknown/missing columns are fatal schema errors. `NOx` normalizes to `NOX`. The listed indicator **names** are for lab data classification only; values are not governmental permissible emission limits.

## Laboratory annotations

| Raw value | Finding code | Severity | Stored value and aggregate handling |
| --- | --- | --- | --- |
| `<0.001`, `< 0,005` | `below_detection_limit` | error | Raw string preserved, `value_kg=null`, excluded pending lab review |
| `н/обн`, `не обн.`, `не обнаружено`, `-` | `not_detected` | error | Raw string preserved, `value_kg=null`, excluded |
| `простой`, `ремонт` | `facility_offline` | error | Raw string preserved, `value_kg=null`, excluded |
| Malformed or unsupported number | `invalid_number` | error | Raw preserved, excluded |
| Rejected source status | `source_rejected` | warning | Stored but excluded from aggregates |

No arbitrary substitution of detection limits with zero or half the detection threshold occurs. Row findings keep `row`, `field`, `code`, `severity`, `message`. The `error` severity for an unquantified reading denotes missing verifiable numerical mass; it is **not** evidence of a regulatory breach.

## Duplicate and statistical checks

- Duplicate `source_id + observation_id` within one file: `duplicate_observation` (`error`).
- Duplicate `facility_id + source_id + indicator + normalized UTC timestamp`, even under another observation ID: `duplicate_measurement` (`error`). The second reading is retained for review but omitted from totals. The first reading is not automatically changed.
- A statistical warning `relative_outlier` uses groups of at least five valid, nonrejected observations sharing the **same facility, source, and indicator**. It flags a value when it is over four times the group's median and either the median absolute deviation (MAD) is zero or the robust standardized deviation exceeds six. It does not interpret a spike as a legal exceedance.

## Configurable facility-level quality limits (not legal PDV/NDV)

**There are no built-in numeric emission-limit defaults.** Limits are explicit, optional operator-entered profiles for **kg per individual observation**. They are not g/s, an annual emission quantity, nor a valid replacement for site-specific approved Kazakhstan PDV/NDV documentation. A future certified environmental engine must model measurement period, permit scope, physical units and applicable approved methodologies separately.

Profile format:

```json
{
  "facility_id": "PLANT_A",
  "limits": [
    {"indicator": "SO2", "max_kg_per_observation": 10},
    {"indicator": "SO2", "source_id": "CEMS_01", "max_kg_per_observation": 8}
  ]
}
```

Limits are positive, finite values. `source_id` is optional; its matching limit overrides the facility-wide indicator limit. For a valid, nonrejected observation:
- Below 80% of the active threshold: no finding.
- From 80% **through 100%, inclusive**: `approaching_limit` (`warning`).
- Above 100%: `limit_exceeded` (`warning`; red-risk display may be applied by a consumer).

Both are **quality warnings**, not blocking format errors or official regulatory exceedance determinations. The report retains its backward-compatible two-severity `error | warning` contract; no `critical` severity is silently added.

### Persistence and authorization

- **FastAPI:** `GET /api/v1/facilities/{facility_id}/limits` returns the configured profile; `PUT /api/v1/facilities/{facility_id}/limits` accepts `{"limits":[...]}` with an authenticated admin/engineer role. Auditors may read but not write. Both routes are tenant-scoped; foreign/unknown facilities return 404. Each update records a `facility.limits_updated` audit event.
- **Desktop:** local SQLite schema v2 stores the profile per facility; the offline user can edit per-indicator/source thresholds under the facilities section. It does not sync the profile to the server.
- **Historical reproducibility:** each imported file stores its **import-time** profile snapshot separately from its source bytes. Revalidation uses the stored snapshot, not the active (possibly edited) facility profile. Old imports with no profile have `null` snapshots and no limit findings. Historical imports also have a `null` validation ruleset marker, so integrity revalidation uses the frozen v0.1 evaluator that originally produced their records. New imports store `validation_ruleset="unified-2026-10-14"` and use the shared JSON contract. This is a compatibility exception: the frozen legacy validators are **read-only**, not used for new ingestion. The database metadata additions are nullable and require no rewriting of old measurements.

Profile unit handling and defaults are identical in all three validators, and the same `data/data-contract.json` governs the indicators, status codes and 80% threshold. API storage and desktop storage remain independent.

## Canonical demo fixture

`data/synthetic/observations.csv` is authoritative. `apps/web/public/demo-observations.csv` is a derived static copy served by Next.js; it must never be manually edited. Run `node apps/web/scripts/sync-demo-data.cjs` to update it. `--check` fails if bytes diverge, and CI runs the check before typechecking/building. The web dev/build commands regenerate the copy.

## Existing response contract

Validation returns `dataset` (filename, raw SHA-256, schema, mode), `summary`, `totals`, `timeline`, `records`, `issues` and `disclaimer`. Accepted rows are valid or warning, excluding `status=rejected`. All aggregates are per-file data-quality visualizations, **not reporting-period emissions**.

Unchanged safety boundaries: no real customer data without permission, no certified emission factors, no automatic control-system integrations or legal compliance claims. Existing HTTP 422 schema failures and soft-failed problematic rows continue to work.
