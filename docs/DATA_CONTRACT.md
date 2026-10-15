# IZDAR CSV data contract — schema v0.1, parser rules 2026-10-14

This is a **research/testing schema**, not a Kazakhstan government emissions form, a certified PDV/NDV methodology, or an EU CBAM declaration. Environmental professionals must review any regulatory methodology separately.

## Single source of truth

`data/data-contract.json` defines the current intake configuration. New persisted imports store a full contract snapshot and portable `contract_sha256`, separately from `validation_ruleset="unified-2026-10-14-v3"` and the import-time operator profile. Replay binds the snapshot and the import's own `created_at` to the archived v3 algorithm; it does not use today's JSON or today's clock. Imports tagged `unified-2026-10-14-v2` keep replaying through the frozen v2 engine with their original English finding texts. Ordinary configuration changes reuse the engine. Algorithm changes require a new tag and immutable archive, described in `data/contracts/README.md`. Historical unified imports bind the archived October JSON/v1 algorithms; pre-unified imports retain legacy behavior. CI verifies archive checksums and Python/Desktop/Web parity on a synthetic golden corpus.

V2 numerical calculations use IEEE-754 binary64 and three-decimal half-up totals; UTC timestamps normalize to seconds or exactly three fractional digits. Original v1 rounding/time formatting remain frozen. New API/Web/Desktop intake rejects a whole file containing any foreign facility code; old Desktop row-level facility findings remain reproducible during historical replay.

The existing external dataset schema identifier `demo-observations-v0.1` and report shape remain unchanged for compatibility.

## CSV file and transport

- Maximum **2 MiB** of raw bytes and **5,000 logical data records**. Files must have a bare `.csv` filename (no paths); NUL bytes are forbidden.
- UTF-8, UTF-8 BOM and Windows-1251 are accepted; Windows-1251 fallback is permitted only if its decoded header matches the contract. Mixed/binary input is not accepted.
- Either comma `,` or semicolon `;` may delimit columns. The first header row selects the delimiter; quote escaping, quoted delimiters, CRLF and multiline quoted fields use CSV semantics.
- For semicolon files, a decimal comma (for example `0,05`) is normalized to `0.05` for calculation while the original string remains in `record.value`. Standard dot decimals and numeric exponent forms remain supported. No locale-dependent thousands separators or silent rounding are inferred.
- The physical time must be a valid UTC ISO-8601 timestamp with `Z` or `+00:00` (seconds required). Dates and offsets are not silently shifted to UTC.
- **v3:** an observation later than the import reference time plus `timestamps.max_future_seconds` (50,400 s = 14 h, the widest real UTC offset) produces `future_timestamp` (`error`) and is excluded from totals. The reference is the import's stored `created_at` (millisecond UTC), so replay and corrections give the same result years later. Exactly reference + 14 h is still accepted; one millisecond more is not. The buffer tolerates local time mislabelled as `Z` while catching typos such as `2099-01-01`.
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

No arbitrary substitution of detection limits with zero or half the detection threshold occurs. Row findings keep `row`, `field`, `code`, `severity`, `message`. In v3 the `message` is the Russian text from the bound contract's `messages` map (one entry per issue code, enforced at engine construction), so all three platforms produce byte-identical findings; the stable `code` remains the machine key. File-level errors are Russian too, and a schema mismatch lists the missing canonical columns. The `error` severity for an unquantified reading denotes missing verifiable numerical mass; it is **not** evidence of a regulatory breach.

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
- **Historical reproducibility:** each imported file stores its **import-time** profile snapshot separately from its source bytes. Revalidation uses the stored snapshot, not the active (possibly edited) facility profile. Old imports with no profile have `null` snapshots and no limit findings. Historical imports also have a `null` validation ruleset marker, so integrity revalidation uses the frozen v0.1 evaluator that originally produced their records. New imports store `validation_ruleset="unified-2026-10-14-v3"` with a full contract snapshot and its digest. This is a compatibility exception: the frozen legacy validators are **read-only**, not used for new ingestion. The database metadata additions are nullable and require no rewriting of old measurements.

Profile unit handling and defaults are checked against the Python reference in all three validators. Historical indicators, factors, status codes and screening thresholds come from the saved contract. API storage and desktop storage remain independent.

## Canonical demo fixture

`data/synthetic/observations.csv` is authoritative. `apps/web/public/demo-observations.csv` is a derived static copy served by Next.js; it must never be manually edited. Run `node apps/web/scripts/sync-demo-data.cjs` to update it. `--check` fails if bytes diverge, and CI runs the check before typechecking/building. The web dev/build commands regenerate the copy.

## Existing response contract

The first IZDAR 1.0 accounting slice introduces separate, explicit source/period/
typed-row metadata; it does not change these CSV columns or frozen validators.
Observation time never implies a coverage interval. New coverage output supplies
duration/gaps and provenance, with `accounted_mass=null` until a reviewed method
exists. See [ENVIRONMENTAL_ACCOUNTING.md](ENVIRONMENTAL_ACCOUNTING.md).

Validation returns `dataset` (filename, raw SHA-256, schema, mode), `summary`, `totals`, `timeline`, `records`, `issues` and `disclaimer`. Accepted rows are valid or warning, excluding `status=rejected`. All aggregates are per-file data-quality visualizations, **not reporting-period emissions**.

Unchanged safety boundaries: no real customer data without permission, no certified emission factors, no automatic control-system integrations or legal compliance claims. Existing HTTP 422 schema failures and soft-failed problematic rows continue to work.

## XLSX and telemetry boundaries (`openxml-v2` / `telemetry-v2`)

New ingestion uses the current ruleset (`unified-2026-10-14-v3`). Existing CSV/legacy replay semantics and migration revisions 0001–0004 are unchanged. XLSX and telemetry have two immutable representations: `original_bytes` with the **source SHA-256**, and `canonical_csv` with a separate SHA-256. `source_format` and `conversion_version` identify the boundary conversion. Integrity checks regenerate the canonical representation from the source and replay the original ruleset/profile plus ordered remediation events. Historical CSV imports have NULL conversion fields and keep their original verifier.

- Accept bare `.csv` or `.xlsx` filenames, at most 2 MiB of input and 5,000 observations. No SheetJS or new spreadsheet dependencies are used.
- XLSX reads workbook sheet order and selects the **first nonempty worksheet**. All eight contract headers, including their Russian aliases, must occur in one of its first **15 physical rows**. Titles and blank rows before that header are omitted. A nonempty sheet without that header is rejected rather than silently selecting another sheet.
- Shared strings, inline/rich strings, numeric cells and style-marked Excel dates are supported. Sparse cells become explicit empty fields. Date styles use the 1900/1904 date system; Excel's fictional 1900-02-29 is rejected. Excel serial dates have no timezone: this boundary interprets them as **UTC**, requiring the source operator to supply UTC data. Plain timestamp strings keep the existing strict UTC validation.
- The stored canonical table starts at header row 1, so `row_number=2` is its first observation, regardless of its worksheet position. These canonical row numbers are the remediation identifiers; they are not Excel row coordinates.
- Decimal commas and laboratory strings such as `<0.001` remain verbatim values; duplicates, invalid readings and configured screening limits use the same validator as CSV. No detection-limit substitution occurs.
- ZIP bounds/CRC, maximum 256 entries, 8 MiB per expanded part and 16 MiB total expansion are enforced. Worksheet coordinates are bounded to 5,016 rows / 64 columns, XML complexity and cell text are bounded. Images are inert, verified ZIP parts. Formulas (even with cached values), macros, external relationships, encrypted archives, ZIP64, DTD/entity declarations and unsafe paths are rejected. This is a values-only SpreadsheetML subset, not arbitrary Excel execution.

Telemetry uses the eight canonical observation fields. `facility_id` in the outer request is the database UUID; an observation's optional `facility_id` is the selected facility **code** and must match. Omitted observation `facility_id` is filled from the selected facility; omitted `status` defaults to `raw`. Other fields are required. `value` may be a string (including lab annotations) or a finite JSON number; booleans, nested objects, unknown fields and duplicate JSON keys are rejected. The source hash covers UTF-8 JSON with sorted object keys, compact separators and preserved array order, including envelope metadata. CSV escaping preserves commas, quotes and newlines. This canonical JSON is an application format, not an RFC 8785/JCS signature standard.

## Unsigned ПЭК export

`GET /api/v1/imports/{id}/export?format=xlsx|csv` verifies source/conversion/chain/derived-report consistency before exporting the effective values, including all replayed corrections. A mismatch returns 409.

The workbook has `Свод ПЭК`, `Записи наблюдений`, and `Журнал аудита (Audit Trail)` sheets. Summary groups accepted observations (valid/warning, excluding rejected/error rows) by facility, source, indicator and original unit. It contains count, total **kg**, mean/max in the **group's original unit**, number of remediation events affecting accepted group rows, and `not_configured | within_profile | approaching_limit | limit_exceeded` based on the pinned profile. Correction counts are event counts, including confirmations, not distinct row counts. All rows, including excluded readings, appear in the observation sheet with quality findings and `Remediated / Исправлено` markers. Audit lists original and canonical SHA-256, contract ruleset, profile snapshot, the final chain head (64 zeroes if there are no corrections) and every correction's old/new value, reason, actor and timestamp.

CSV is a UTF-8 BOM, semicolon-delimited summary with the same aggregates and two explanatory rows before its header. Text beginning with a spreadsheet formula prefix is escaped; XLSX uses inert inline-string cells and numeric literals, never formulas.

Every sheet/CSV contains: **«Производственная сводная ведомость контроля качества данных ПЭК (сформировано в IZDAR Industrial)»**. This is not a state form, an electronically signed declaration, a permit-compliance assessment, or a certified reporting-period mass calculation. Summing imported per-observation masses does not establish nonoverlapping measurement coverage.

API persistence additionally bounds filenames to 255 characters and observation text to the existing database widths (IDs/value 128, timestamp 64, indicator/unit/status 32). Oversized text returns a file-level 422 instead of an unhandled PostgreSQL error; ordinary malformed/laboratory readings remain recoverable row findings.

## IZDAR 1.0 physical fact boundary

Desktop SQLite 9 adds `industrial-core-v1` / `physical-quantity-v1` metadata, not
a new archived CSV schema. Original rows, screening flags, source/canonical SHA,
contract and correction heads remain unchanged. Versioned catalog/method facts
can interpret supported rate/concentration units only through the new explicit
dimensional domain; they never rewrite the old quality report. Censored values
remain censored. Period intervals and observation timestamps are distinct.

Exact mass results use numerator/denominator strings, with null for missing or
blocked full-period results. Permit limits and internal review evidence are
separate from quality thresholds. See ENVIRONMENTAL_ACCOUNTING.md for DTOs,
units, calculation versions, bounds and correction-period/closure semantics.

## Regulatory draft package v1

`izdar-review-package-v1` binds saved Core runs, facility/period, manual field
attribution, definition/source snapshots and versioned validation issues. Exact
kg/t quantities are fractions; absent fields and blocked totals are null. IDs are
IZDAR internal fields, not approved government cell IDs. Sorted-key UTF-8 canonical
JSON v1 has a direct SHA-256; integer metadata/exact quantity strings only.
Revisions pin predecessor SHA and never mutate old content. Core input boundary
v2 records its version and prevents future coverage being entered as actual mass.
See REGULATORY_DRAFTS.md for bounds, states, replay/export and external gates.

## Financial scenario snapshots

Desktop SQLite 11 adds append-only finance rule/scenario revisions, without changing
source CSV/XLSX contracts, migration steps or remediation hashes. Monetary inputs
are bounded decimal strings; exact outputs use numerator/denominator strings.
Every rule is EXAMPLE_ONLY, with explicit validity, source/catalog revision, rate
unit, optional MRP, multiplier and evidence. Scenarios pin Core outputs and active
period membership. Missing/duplicate/stale/boundary inputs block the total. Legal
payment/fines remain null. Engine/export versions resolve frozen code; currentness
is outside the canonical snapshot. See [FINANCIAL_SCENARIOS.md](FINANCIAL_SCENARIOS.md).

Desktop SQLite 12 adds approval_packets and approval_decisions without backfilling
old report/import data. internal-approval-v1 pins report revision/full manifest,
canonical JSON/XLSX SHA-256, OS actor, time and reason. Each append pins sequence,
previous SHA and decision; independent versioning/resolver preserves replay.
Canonical JSON package exports include root and complete decisions; signed and
submitted are always false. Live source/head currentness is outside hashed bytes.
See [INTERNAL_APPROVALS.md](INTERNAL_APPROVALS.md) for constraints and trust limits.

SQLite 13 forecast_runs pins a Core run/output SHA, source/period/catalog, cutoff,
reference time, reason/OS actor, forecast and export versions. No imported source,
canonical table, correction or earlier snapshot is updated. interval-forecast-v1
stores exact rational scenario masses and optional internal threshold time; actual
period mass remains null. Insufficient-data scenarios contain null estimates.
Canonical JSON and XLSX replay the pinned version; currentness is separate.
See INTERVAL_FORECAST.md for eligibility, horizon and precision rules.
