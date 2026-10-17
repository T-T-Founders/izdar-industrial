# IZDAR CSV data contract — schema v0.1, parser rules 2026-10-14

This is a **research/testing schema**, not a Kazakhstan government emissions form, a certified PDV/NDV methodology, or an EU CBAM declaration. Environmental professionals must review any regulatory methodology separately.

## Single source of truth

`data/data-contract.json` defines the current intake configuration. New Desktop imports store a full contract snapshot and portable `contract_sha256`, separately from `validation_ruleset="unified-2026-10-14-v4"`, the import-time operator profile and the import-time screening snapshot (`screening_options_json`). Replay binds the snapshot, the screening snapshot and the import's own `created_at` to the archived v4 algorithm; it does not use today's JSON, today's database or today's clock. The server API and the web edition stay on v3 (frozen editions); Desktop v3 imports keep replaying through the frozen v3 engine. Imports tagged `unified-2026-10-14-v2` keep replaying through the frozen v2 engine with their original English finding texts. Ordinary configuration changes reuse the engine. Algorithm changes require a new tag and immutable archive, described in `data/contracts/README.md`. Historical unified imports bind the archived October JSON/v1 algorithms; pre-unified imports retain legacy behavior. CI verifies archive checksums and Python/Desktop/Web parity on a synthetic golden corpus.

V2 numerical calculations use IEEE-754 binary64 and three-decimal half-up totals; UTC timestamps normalize to seconds or exactly three fractional digits. Original v1 rounding/time formatting remain frozen. New API/Web/Desktop intake rejects a whole file containing any foreign facility code; old Desktop row-level facility findings remain reproducible during historical replay.

The existing external dataset schema identifier `demo-observations-v0.1` and report shape remain unchanged for compatibility.

## CSV file and transport

- Maximum **2 MiB** of raw bytes and **5,000 logical data records**. Files must have a bare `.csv` filename (no paths); NUL bytes are forbidden.
- UTF-8, UTF-8 BOM and Windows-1251 are accepted; Windows-1251 fallback is permitted only if its decoded header matches the contract. Mixed/binary input is not accepted.
- Either comma `,` or semicolon `;` may delimit columns. The first header row selects the delimiter; quote escaping, quoted delimiters, CRLF and multiline quoted fields use CSV semantics.
- For semicolon files, a decimal comma (for example `0,05`) is normalized to `0.05` for calculation while the original string remains in `record.value`. Standard dot decimals and numeric exponent forms remain supported. No locale-dependent thousands separators or silent rounding are inferred.
- The physical time must be a valid UTC ISO-8601 timestamp with `Z` or `+00:00` (seconds required). Dates and offsets are not silently shifted to UTC.
- **v4:** an observation earlier than `timestamps.min_utc` (2000-01-01T00:00:00Z) produces `stale_timestamp` (`error`): an empty Excel date (1899/1900), a Unix-epoch default (1970) or a two-digit year typo. It is excluded from totals.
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
| `1,000` (comma and exactly three digits; v5, Desktop) | `ambiguous_thousands_separator` | warning | Read as 1.000 as before, kept in totals; the operator should check whether one thousand was meant |

No arbitrary substitution of detection limits with zero or half the detection threshold occurs. Row findings keep `row`, `field`, `code`, `severity`, `message`. In v3 the `message` is the Russian text from the bound contract's `messages` map (one entry per issue code, enforced at engine construction), so all three platforms produce byte-identical findings; the stable `code` remains the machine key. File-level errors are Russian too, and a schema mismatch lists the missing canonical columns. The `error` severity for an unquantified reading denotes missing verifiable numerical mass; it is **not** evidence of a regulatory breach.

## Duplicate and statistical checks

- Duplicate `source_id + observation_id` within one file: `duplicate_observation` (`error`).
- Duplicate `facility_id + source_id + indicator + normalized UTC timestamp`, even under another observation ID: `duplicate_measurement` (`error`). The second reading is retained for review but omitted from totals. The first reading is not automatically changed.
- **v3** `relative_outlier` uses groups of at least five valid, nonrejected observations sharing the **same facility, source, and indicator**. It flags a value when it is over four times the group's median and either the median absolute deviation (MAD) is zero or the robust standardized deviation exceeds six. It does not interpret a spike as a legal exceedance.

### v4 screening (`screening` section of the contract)

v4 screens each **source + indicator** group (valid, nonrejected rows with a mass) against a reference:

- **Reference.** If the facility history frozen at import time has at least `min_samples` (5) values for the source and indicator, its median and MAD are the reference; otherwise the file's own median/MAD if the file has at least 5 such rows; otherwise there is no spike/drop check. History is the median/MAD of the most recent `history_max_values` (500) accepted values from **earlier imports of the same facility**, computed by Desktop and stored with the import. A whole file typed in the wrong unit is therefore caught as soon as the site has history.
- **`scale_suspect` (`error`).** The value is at least `scale_ratio` (500) times the typical level, or positive and at most 1/500 of it (a kg/t/g mix-up such as `14 t` among kilograms, or grams typed as kilograms). The typical level is the history median with at least `scale_min_samples` (3) values, else the file median with at least 3 rows; a zero typical level disables the check. The row is excluded from totals until it is corrected or confirmed.
- **`relative_outlier` (`warning`).** The value is above `spike_ratio` (2) times the reference median and the robust z-score `|v − median| / (1.4826 · MAD)` exceeds `robust_z` (5), or MAD is zero.
- **`relative_drop` (`warning`).** The value multiplied by `drop_ratio` (3) is below the reference median, with the same robust z condition. Drops to zero and zero runs on a working source are reported here.
- **`flatline` (`warning`).** At least `flatline_min_run` (8) consecutive observations (by time) with an identical mass, when the reference median and MAD are both positive. Constant calculated series (MAD = 0) are not flagged; rows already flagged above are not flagged twice.
- **Evidence.** Screening findings carry `expected_kg` (the reference median) or `run_length`; the UI shows them next to the message.
- **Confirmation.** An operator may confirm codes listed in `screening.confirmable`. Confirmed rows are passed to the engine as an explicit input on replay (rebuilt CSV row numbers), so findings, quality and totals come from the same code path.

### v4 cross-import checks

For each valid, nonrejected row, v4 looks up the same `source_id + indicator + normalized UTC time` among accepted rows of **earlier imports of the facility** (lookup frozen with the import). The same mass (relative tolerance 1e-9) gives `duplicate_import`, a different mass gives `conflicting_import`; both are `warning` and carry `related_file`. They are warnings, not errors: the import report describes its own file, while Core/accounting — the only cross-file aggregation — collapses exact duplicate intervals and blocks period totals on conflicting overlaps. Turning them into errors would hide the conflict from that layer.

### v4 reporting day

The timeline groups masses by the facility's reporting day (`observed_at_utc` + `reporting_utc_offset_minutes`), not by UTC date. The offset is a facility setting (default `screening.default_reporting_utc_offset_minutes` = 300, UTC+5, Kazakhstan's single time zone since 2024-03-01) frozen with each import. Totals are unchanged by the offset.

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
- **Historical reproducibility:** each imported file stores its **import-time** profile snapshot separately from its source bytes. Revalidation uses the stored snapshot, not the active (possibly edited) facility profile. Old imports with no profile have `null` snapshots and no limit findings. Historical imports also have a `null` validation ruleset marker, so integrity revalidation uses the frozen v0.1 evaluator that originally produced their records. New Desktop imports store `validation_ruleset="unified-2026-10-14-v4"` with a full contract snapshot, its digest and the screening snapshot. This is a compatibility exception: the frozen legacy validators are **read-only**, not used for new ingestion. The database metadata additions are nullable and require no rewriting of old measurements.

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

## XLSX and telemetry boundaries (`openxml-v2` / `telemetry-v2`; XLSX is `openxml-v3` for new imports)

New ingestion uses the current ruleset (`unified-2026-10-14-v3`). Existing CSV/legacy replay semantics and migration revisions 0001–0004 are unchanged. XLSX and telemetry have two immutable representations: `original_bytes` with the **source SHA-256**, and `canonical_csv` with a separate SHA-256. `source_format` and `conversion_version` identify the boundary conversion. Integrity checks regenerate the canonical representation from the source and replay the original ruleset/profile plus ordered remediation events. Historical CSV imports have NULL conversion fields and keep their original verifier.

- Accept bare `.csv` or `.xlsx` filenames, at most 2 MiB of input and 5,000 observations. No SheetJS or new spreadsheet dependencies are used.
- XLSX reads workbook sheet order and selects the **first nonempty worksheet**. All eight contract headers, including their Russian aliases, must occur in one of its first **15 physical rows**. Titles and blank rows before that header are omitted. A nonempty sheet without that header is rejected rather than silently selecting another sheet.
- Shared strings, inline/rich strings, numeric cells and style-marked Excel dates are supported. Sparse cells become explicit empty fields. Date styles use the 1900/1904 date system; Excel's fictional 1900-02-29 is rejected. Excel serial dates have no timezone: this boundary interprets them as **UTC** and flags each such row with the `excel_date_assumed_utc` warning (see `openxml-v3` below); the source operator must supply UTC data. Plain timestamp strings keep the existing strict UTC validation.
- The stored canonical table starts at header row 1, so `row_number=2` is its first observation, regardless of its worksheet position. These canonical row numbers are the remediation identifiers; they are not Excel row coordinates.
- Decimal commas and laboratory strings such as `<0.001` remain verbatim values; duplicates, invalid readings and configured screening limits use the same validator as CSV. No detection-limit substitution occurs.
- ZIP bounds/CRC, maximum 256 entries, 8 MiB per expanded part and 16 MiB total expansion are enforced. Worksheet coordinates are bounded to 5,016 rows / 64 columns, XML complexity and cell text are bounded. Images are inert, verified ZIP parts. Formulas (even with cached values), macros, external relationships, encrypted archives, ZIP64, DTD/entity declarations and unsafe paths are rejected. This is a values-only SpreadsheetML subset, not arbitrary Excel execution.

Telemetry uses the eight canonical observation fields. `facility_id` in the outer request is the database UUID; an observation's optional `facility_id` is the selected facility **code** and must match. Omitted observation `facility_id` is filled from the selected facility; omitted `status` defaults to `raw`. Other fields are required. `value` may be a string (including lab annotations) or a finite JSON number; booleans, nested objects, unknown fields and duplicate JSON keys are rejected. The source hash covers UTF-8 JSON with sorted object keys, compact separators and preserved array order, including envelope metadata. CSV escaping preserves commas, quotes and newlines. This canonical JSON is an application format, not an RFC 8785/JCS signature standard.

### XLSX conversion `openxml-v3` and cross-engine parity

New API, web and Desktop XLSX imports are stored with `conversion_version=openxml-v3`. `openxml-v1`/`openxml-v2` imports keep replaying through their frozen converters (including their lenient quirks: a negative style index wrapping onto the last style, padded numbers, strict-OOXML sheets read as empty). `openxml-v3` is a reader specification implemented three times with identical accept/reject behaviour and byte-identical canonical CSV: `services/api/app/openxml_v2.py` (+ `ingestion_v3.py`), `apps/desktop/src/openxml-v3.cjs` (+ `xlsx-v2.cjs`) and `apps/web/lib/xlsx-v3.ts`.

- **Namespaces.** Element names are namespace-resolved. Workbook, worksheet, shared-strings and styles roots must be SpreadsheetML main (`http://schemas.openxmlformats.org/spreadsheetml/2006/main`); strict OOXML (`purl.oclc.org`) or any other namespace is rejected with an explicit error instead of being read as an empty sheet. Prefixed main-namespace documents are accepted. `r:id` must be bound to the officeDocument relationships namespace.
- **Strict numbers.** `r`, `s`, `numFmtId` and shared-string indexes accept ASCII digits only (no sign, space, underscore, non-ASCII digit); numeric `<v>` must match `[+-]?(digits[.digits*]|.digits)([eE][+-]?digits)?` exactly and be finite (`1e999` is rejected). A negative or malformed `s` is an error, never a wrapped index.
- **XML limits.** Nesting is limited to 64 levels, DTD/entity declarations, NUL, CDATA and malformed entities are rejected, and text length is measured in UTF-16 code units in every engine. Header matching trims with the ECMAScript whitespace set and lower-cases (not `casefold`).
- **Excel serial dates (B-01).** Excel stores no time zone, and no offset is supplied at upload. The value is still read as UTC (so existing files keep importing), but every canonical row whose `observed_at_utc` cell was an Excel date gets a row-level **warning `excel_date_assumed_utc`** on field `observed_at_utc` (record quality `valid` becomes `warning`; `summary.warnings` counts it). The warning is part of the stored findings, the integrity check re-derives it from the original workbook (dropping it is reported as a `findings` mismatch), remediation keeps it, and it appears in exports, the evidence manifest and the web report (ru/kk/en). A journal kept in local time (e.g. Asia/Aqtobe, UTC+5) is therefore shifted and must be corrected at the source: store timestamps as ISO-8601 text with `Z`, or use the Desktop `intake-v3` flow that requires an explicit UTC offset. Date cells outside the timestamp column or above the header are not flagged. Desktop's legacy XLSX import path (not intake-v3) adopts the stricter reader but does not yet add this warning.
- **Parity corpus.** `scripts/converter_acceptance.py` generates ~150 crafted workbooks in code (no binaries): the seven historical Python/JS disagreements, valid edge files, Excel-date cases, XML/ZIP structure cases and a seeded mutation loop. `scripts/check-validator-parity.py` runs every case through Python, Desktop and web (native and fallback inflater) and fails on any difference in accept/reject, canonical CSV or flagged rows, on a crash (an exception other than the platform's own rejection) or on a hang.
- **Replay closure.** `scripts/check-archive-imports.py` fails CI if an archived file imports/requires a local module that is not archived, apart from a reviewed allowlist (`ingestion.py` facade for `xlsx_csv`, `contracts.py`/`contracts.cjs` for the snapshot and hash helpers, active `data-contract.json` as a default-instance input). `ingestion.xlsx_csv` stays bound to the `openxml-v2` converter permanently; new code uses `xlsx_canonical`.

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

## Desktop plant-file intake (intake-v3)

Desktop reads plant CSV/XLSX files through an operator-confirmed column mapping and converts them to the canonical eight columns above; the conversion is stored and replayed exactly.

- **Identifiers.** Source, observation and site identifiers written in Cyrillic are transliterated in capital letters with one fixed Russian/Kazakh table (`ИЗА-1`, `иза-1` → `IZA-1`, `ИЗА №0001` → `IZA-0001`); valid Latin codes stay unchanged. Spellings of one name (case, ё/е, separators) are one source. A word made only of Cyrillic letters drawn like Latin ones (А В Е К М Н О Р С Т Х У І) is read as the Latin code typed in the wrong keyboard layout (`РС-1` → `PC-1`, `СО-1` → `CO-1`), so it matches limits and history of the Latin code. Latin letters with diacritics lose them (`Ünit-1` → `Unit-1`); a name in another script is kept as written and reported as `invalid_identifier`. Two different source names that would produce the same code stop the import. XLSX identifiers are read as their number format shows them (`0001`, `ИЗА-0002`). A bare row counter (`№`, `№ п/п`) is not a measurement ID: monthly journals restart it, so such files get per-file row IDs (`R12-1a2b3c4d`); intake-v2 layouts that used the counter switch to row IDs.
- **Nothing is reshaped silently.** CSV rows with more filled cells than the header, and in comma-separated files any sign of a decimal comma split into two cells (rows of different width, a row wider than the header, data in a column without a name after the value, or an integer value followed by digits in a comment column), stop the import. A quoted `1,234` is a thousand only in a comma file that writes decimals with a point and a fraction where decimals use a comma; otherwise the file is refused (`intake.ambiguousNumber`) with the plant-file row number. An unclosed quote that pulls following rows into one cell stops it too. A value merged over several XLSX rows, replacement marks or broken surrogate pairs in a mapped cell (damaged text) also stop it. Windows-1251 and UTF-8 with a damaged byte are told apart by how much of the file decodes to real characters; UTF-16 is read with or without a byte order mark. LF rows after a CRLF header are read as rows.
- **Matching.** Text is NFKC-normalized (`CO₂` → `CO2`) with Kazakh letters kept; Russian, Kazakh and English names for headers, substances, units and statuses are recognized. Text in brackets keeps its meaning: `Углерода оксид (IV)` is CO2, `Сера диоксид (Ангидрид сернистый)` is SO2, but `Пыль (PM10)` (two different classes) is unknown; header remarks in brackets are ignored for header matching. A status with a question mark (`OK?`) is never guessed. Unknown substance names can be mapped by the operator during review (`indicator_map`); otherwise they stay `unknown_indicator`. Nitrogen dioxide is not mapped to NOX automatically.
- **Layouts.** Separate date and time columns are combined (`time_column`); the time cell must hold a time of day of the row's date: an empty cell, a duration of a day or more (`[h]:mm` 24:00), an interval or a datetime of another day is an invalid timestamp, not midnight. A unit stated only in the value header ("Выброс, т", "Значение (кг)") applies to every row (`unit_default`). A row is a totals row when the source cell or the counter column (`№`) starts with a totals word ("Итого", "Всего", "Барлығы", "Total"), when a substance/ID/site cell does and the row has no time, or when any cell does and the row is dated by day only (a daily subtotal). Other rows with a totals word are loaded and listed for review (`totals_words`). Totals and repeated header rows are skipped and listed on the review screen. XLSX merged cells are filled (except values); a visible column is preferred over a hidden copy; hidden rows and selected hidden columns are listed for review; hidden sheets are used only when no visible sheet has a table; an unusable extra sheet does not block the file. A workbook with several data sheets is always reviewed; each import stores one sheet, and another sheet of an already stored file is saved as its own file.
- **Frozen.** intake-v3 and openxml-v2 are listed in `data/contracts/archive-sha256.json`; any later change in reading plant files is a new converter version. Databases written by pre-release builds of this branch are not supported.
- **Remembered layouts.** A layout is reused only for the same headers on a sheet with the same name in the same kind of file (CSV or XLSX); site codes confirmed with it come from the operator's site column. Skipped rows, hidden data and several data sheets are shown even for a remembered layout.
- **Row numbers.** Findings and records are shown with the row number of the plant file (`source_rows_json`).
- **Integrity.** Each import stores an `input_seal` over the stored inputs a replay depends on (history snapshot, contract digest, reporting offset, mapping, file rows, created_at); verification reports `mismatch` when any of them changes, even if today's result would not.


## Desktop gateway evidence boundary

Stage 6b adds explicit review/manual import of canonical acquisition-v1 JSON.
The separately frozen gateway-evidence-v1 converter preserves original JSON
SHA-256 and derives canonical CSV for existing validation/remediation/replay.
SQLite remains 15; existing archives and ledger hashes are unchanged. Only
all-good mass observations are eligible; other quantities/quality states remain
inspectable evidence. Duplicate overlapping pages and foreign sites are refused.
Package consistency is not device attestation or proof of the full external
journal. See [gateway workflow](READONLY_GATEWAY.md#desktop-evidence-review-stage-6b)
and [acceptance/gates](progress/STAGE6_GATEWAY_DESKTOP.md).
