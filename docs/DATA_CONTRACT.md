# IZDAR CSV data contract — schema v0.1, parser rules 2026-10-14

This is a **research/testing schema**, not a Kazakhstan government emissions form, a certified PDV/NDV methodology, or an EU CBAM declaration. Environmental professionals must review any regulatory methodology separately.

## Single source of truth

`data/data-contract.json` defines the current intake configuration. New Desktop imports store a full contract snapshot and portable `contract_sha256`, separately from `validation_ruleset="unified-2026-10-14-v5"`, the import-time operator profile and the import-time screening snapshot (`screening_options_json`). Replay binds the snapshot, the screening snapshot and the import's own `created_at` to the archived v5 algorithm (v4 imports keep their archived v4 algorithm); it does not use today's JSON, today's database or today's clock. New server API imports use v5 as well (`services/api/app/validation_v5.py`, the Python reference of Desktop v5), with the same two-pass screening against the facility history and the facility reporting-day offset; the snapshot is stored in `import_batches.screening_options` and finding evidence (`related_file`, `expected_kg`, `run_length`) in `validation_findings.details` (Alembic `20261018_0009`). API and Desktop imports of the same CSV sequence give identical findings, totals and timeline (`data/synthetic/api-desktop-parity-v5.json`, `services/api/tests/test_api_desktop_parity.py`). The web edition's in-browser validator (`apps/web/lib/validate-csv-v5.ts`, used by mock mode and tests; live uploads are judged by the API) follows the same v5 ruleset and the Python reference, and is part of the parity check; API and Desktop v3 imports keep replaying through the frozen v3 engine. Imports tagged `unified-2026-10-14-v2` keep replaying through the frozen v2 engine with their original English finding texts. Ordinary configuration changes reuse the engine. Algorithm changes require a new tag and immutable archive, described in `data/contracts/README.md`. Historical unified imports bind the archived October JSON/v1 algorithms; pre-unified imports retain legacy behavior. CI verifies archive checksums and Python/Desktop/Web parity on a synthetic golden corpus.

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

## Accepted input profile (`input-profile-v1`)

The frozen v5 engines (Python `validation_v5.py`, Desktop `validation-v5.cjs`, Web `validate-csv-v5.ts`) parse a few inputs differently, and they cannot change because stored imports replay through them. A file that falls into one of these gaps is therefore refused **as a whole, at import time, before any engine reads it** (never at replay), with the same Russian message and row number on every engine (translated into kk/en by Desktop `ui/i18n.js` and the Web locales). Modules: `services/api/app/input_profile.py` (API `create_import`, telemetry canonical CSV, demo `/api/v1/validate`), `apps/desktop/src/input-profile.cjs` (`importCsv` plain CSV and XLSX canonical CSV, mapped intake output named by the plant-file row, gateway canonical CSV) and `apps/web/lib/input-profile.ts` (the same JavaScript module, wired into the `validate-csv.ts` facade and the mock data source). The shared corpus `data/contracts/input-profile-cases.json` (also pinning the character sets below) is run by `services/api/tests/test_input_profile.py`, `apps/desktop/test/input-profile.test.cjs` and `apps/web/lib/__tests__/input-profile.test.ts`.

Rules, in the order they are checked (rows are numbered as the validators number them: header = 1, blank rows skipped):

1. `encoding` - not UTF-8 and a byte `0x98` (undefined in Python's cp1251, U+0098 for WHATWG windows-1251): the encoding message. A file must never become an HTTP 500 (the API engine wrapper also maps `UnicodeDecodeError` to 422).
2. `ambiguous_delimiter` - the header line ends at a different place for Python (`str.splitlines`: also VT, FF, FS/GS/RS, NEL, LS, PS, a lone CR) and JavaScript (`\r?\n`) and the two lines give a different delimiter (for example a CR-only file whose data commas outnumber the header's semicolons).
3. One pass in reading order, the first finding wins: `mixed_line_endings` (two of CRLF/LF/CR outside quoted fields), `whitespace_character` (FS, GS, RS, US, NEL or BOM anywhere: whitespace for exactly one of Python `str.isspace`/`str.strip` and ECMAScript `\s`/`trim`, computed across every code point by the tests), `quote_in_field` (a `"` inside a field that does not start with one; Python keeps it as text, csv-parse and the Web parser refuse), `field_too_long` (more than 131,072 characters, Python's csv limit) and `record_too_long` (a record of more than 262,144 UTF-8 bytes, Desktop csv-parse `max_record_size`). An unclosed quote or text after a closing quote is left to the engines, which all refuse it.
4. `leading_blank_lines` - blank records before the header (empty, whitespace-only, `,,,`, `""`).
5. Per data row of the header's width: `non_ascii_digits` (a Unicode decimal digit other than 0-9 in `observed_at_utc` or `value`: Desktop reads ASCII digits only, Python and Web any digit, and Node 22 knows Unicode 16 digits Python 3.12 does not; the pinned ranges are the union) and `year_zero` (`observed_at_utc` in the year 0000: Python's datetime has no year 0, JavaScript reads it as a stale date; refused rather than kept as a reason-code difference because the stored text differed too).

Also part of the profile: the CSV name `.csv` without a stem is refused everywhere (the frozen Desktop engine requires a stem); the API storage bounds of `persist_import` (`observation_id`/`facility_id`/`source_id`/`value` 128, `observed_at_utc` 64, `indicator`/`unit`/`status` 32 characters, filename 255) refuse the whole file on Desktop and Web too (checked on the validated records); a row without a site code refuses a Desktop CSV/XLSX import as it does on the API and Web; the Desktop and Web value-literal guards read only rows of the header's width, like the API. The file the engines refuse anyway (empty, over 2 MiB, NUL, a header that is not the contract's) is left to them.

**Corrections.** A remediation's new value is replayed through the frozen engine like a file cell, so the value-cell rules apply to it as typed, before it is trimmed, with the same message and the corrected row's number on every product (`input_profile.correction_value_problem`, `input-profile.cjs` `correctionValueProblem`; API `POST /imports/{id}/remediations`, Desktop `remediateRow`, Web mock), in the API's order and before any other correction rule: the 128-character `value` bound for any action (the API request model refuses a longer text before its handler runs; Desktop stored longer literals), then for a replacement `whitespace_character` (`12\u0085` was 12 kg on the API and refused on Desktop; `﻿12` the reverse; checked before the empty-value rule, which trims) and `non_ascii_digits` (`١٢`, `１２` were 12 kg on the API). The empty value, the row, the confirmable finding or unchanged value, the value-literal guard (lossy, range) and the malformed-row refusal follow in that order; a replacement that leaves any error on the row (not only a value code: `scale_suspect`, a duplicate, a timestamp) is refused on every product. `data/contracts/input-profile-cases.json` (`corrections`) pins the rule itself. `data/contracts/stage-meaning-cases.json` pins these refusals and, for one row per value literal, unit and time, the meaning the import, the correction, its replay and the PEK export must share on API, Desktop (with the plant-file preview and mapped import, whose converter normalizations are listed there) and Web.

**Review and retry.** Desktop still accepts the original reason string as
the fifth `remediateRow` argument. The built-in editor supplies
`{ reason, expectedHead }` instead. SQLite compares the reviewed head
inside the write transaction. For a batch, each accepted row advances the
head, and a failed row does not roll back earlier corrections. A worker
reply lost after a commit triggers one verified read-back, not another
write. Only the matching next ledger event from the same operator counts
as a receipt. If the outcome remains uncertain, reopen the file and check
History before resubmitting. [The Web/API precondition](V03_BACKEND.md)
uses `expected_remediation_head`; Desktop and Web do not synchronize.

The differential test `scripts/differential` (all three import paths, generated inputs) must show the same meaning on every engine; `intentional-differences.json` lists the one remaining difference (the Desktop XLSX cell-type pre-check names a different reason for a workbook every engine refuses).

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

New ingestion uses the current ruleset (`unified-2026-10-14-v5`; API imports made before the switch keep `unified-2026-10-14-v3`). Existing CSV/legacy replay semantics and migration revisions 0001–0004 are unchanged. XLSX and telemetry have two immutable representations: `original_bytes` with the **source SHA-256**, and `canonical_csv` with a separate SHA-256. `source_format` and `conversion_version` identify the boundary conversion. Integrity checks regenerate the canonical representation from the source and replay the original ruleset/profile plus ordered remediation events. Historical CSV imports have NULL conversion fields and keep their original verifier.

- Accept bare `.csv` or `.xlsx` filenames, at most 2 MiB of input and 5,000 observations. No SheetJS or new spreadsheet dependencies are used.
- XLSX reads workbook sheet order and selects the **first nonempty worksheet**. All eight contract headers, including their Russian aliases, must occur in one of its first **15 physical rows**. Titles and blank rows before that header are omitted. A nonempty sheet without that header is rejected rather than silently selecting another sheet.
- Shared strings, inline/rich strings, numeric cells and style-marked Excel dates are supported. Sparse cells become explicit empty fields. Date styles use the 1900/1904 date system; Excel's fictional 1900-02-29 is rejected. Excel serial dates have no timezone: this boundary interprets them as **UTC** and flags each such row with the `excel_date_assumed_utc` warning (see `openxml-v3` below); the source operator must supply UTC data. Plain timestamp strings keep the existing strict UTC validation.
- The stored canonical table starts at header row 1, so `row_number=2` is its first observation, regardless of its worksheet position. These canonical row numbers are the remediation identifiers; they are not Excel row coordinates.
- Decimal commas and laboratory strings such as `<0.001` remain verbatim values; duplicates, invalid readings and configured screening limits use the same validator as CSV. No detection-limit substitution occurs.
- ZIP bounds/CRC, maximum 256 entries, 8 MiB per expanded part and 16 MiB total expansion are enforced. Worksheet coordinates are bounded to 5,016 rows / 64 columns, XML complexity and cell text are bounded. Images are inert, verified ZIP parts. Formulas (even with cached values), macros, external relationships, encrypted archives, ZIP64, DTD/entity declarations and unsafe paths are rejected. This is a values-only SpreadsheetML subset, not arbitrary Excel execution.

Telemetry uses the eight canonical observation fields. `facility_id` in the outer request is the database UUID; an observation's optional `facility_id` is the selected facility **code** and must match. Omitted observation `facility_id` is filled from the selected facility; omitted `status` defaults to `raw`. Other fields are required. `value` may be a string (including lab annotations) or a finite JSON number; booleans, nested objects, unknown fields and duplicate JSON keys are rejected. The source hash covers UTF-8 JSON with sorted object keys, compact separators and preserved array order, including envelope metadata. CSV escaping preserves commas, quotes and newlines. This canonical JSON is an application format, not an RFC 8785/JCS signature standard.

### XLSX conversion `openxml-v4` (typed cells)

New API XLSX imports are stored with `conversion_version=openxml-v4` (`services/api/app/openxml_v3.py` reader + `ingestion_v4.py`); Desktop intake-v4 reads cells with the same rules and the parity check compares them on the same bytes (class "typed cells" in `scripts/check-validator-parity.py`). Both API modules are frozen in `data/contracts/archive-sha256.json` (their `contracts.batch_contract` edge is allowlisted in `scripts/check-archive-imports.py`, like `ingestion_v3`); a reader change needs a new conversion version. Differences from `openxml-v3`, which keeps replaying its own imports:

- A boolean cell (`t="b"`) is the text `TRUE`/`FALSE`, never the number 1/0; an error cell (`t="e"`) stays its Excel error text (`#DIV/0!`, …). Either one in the value column is `invalid_number`, so it never becomes a mass. A boolean other than 0/1, or an error cell without `#`, rejects the workbook as damaged.
- A numeric literal that cannot be represented without changing its value (`1e-400` underflowing to 0, `1e999` overflowing, `5e-324`) becomes `unrepresentable:<literal>` and is `invalid_number`. The archived readers recognise exponent forms and plain forms up to 400 digits with an integer part; any other literal the engine reads as a number that would become 0 or infinity (`.000…1` with 324 zeros, a fraction longer than 400 digits) is caught by the import-time guards below and refuses the file. API CSV and telemetry uploads with such literals are refused as a whole (422 with row numbers), because the API replays the client's bytes and cannot mark one row; Desktop intake marks the row. Desktop direct CSV import refuses such a file the same way, and Desktop direct XLSX imports are stored as `openxml-v4` (`apps/desktop/src/openxml-v4.cjs`, frozen). The API guard reads the file exactly as the v5 validator does (UTF-8 or Windows-1251, any Unicode digit the validator accepts); a workbook whose converted table still holds such a literal is refused with 422. A correction (remediation) with such a value is refused on API and Desktop.
- A canonical row wider than the header (a non-empty cell right of the table) is `column_count` on every engine (Desktop `openxml-v4.cjs` no longer refuses the workbook), and an Excel date in the 1904 system beyond 9999-12-31 refuses the workbook as `Malformed XLSX workbook` on every engine (Python's datetime ends there).
- Accepted cell types are `n` (or absent/empty `t`), `s`, `inlineStr`, `b`, `e`, `str`, `d`. A workbook with any other cell type in any worksheet is refused (API: `Unsupported XLSX cell type`; Desktop: `intake.unsupportedCellType`, checked before mapped intake and direct XLSX import). Stored imports replay through the archived readers unchanged.
- **Exact range bounds.** `value.min`/`value.max` are compared with the exact decimal value as written, in the unit of the row (not kg). The archived Desktop v5 engine compares the IEEE-754 double, so a value whose exact decimal and nearest double fall on different sides of a bound (e.g. `1000000000000.0000000000000000001`, whose double is exactly 1e12) is refused at import on Desktop: plain CSV, direct XLSX and mapped intake refuse the whole file before storing (rows listed), and a correction with such a value is refused. Screening limits and duplicate checks compare `value_kg` = double × unit factor on every implementation, so they are unaffected.
- **List integrity (Desktop).** The import list's quick check also verifies that the stored summary counts and per-substance totals match the stored rows; an inconsistency is shown as a failed check without a replay. Imports not yet replayed in the session are marked "not checked".

### XLSX conversion `openxml-v3` and cross-engine parity

New API, web and Desktop XLSX imports are stored with `conversion_version=openxml-v3`. `openxml-v1`/`openxml-v2` imports keep replaying through their frozen converters (including their lenient quirks: a negative style index wrapping onto the last style, padded numbers, strict-OOXML sheets read as empty). `openxml-v3` is a reader specification implemented three times with identical accept/reject behaviour and byte-identical canonical CSV: `services/api/app/openxml_v2.py` (+ `ingestion_v3.py`), `apps/desktop/src/openxml-v3.cjs` (+ `xlsx-v2.cjs`) and `apps/web/lib/xlsx-v3.ts`.

- **Namespaces.** Element names are namespace-resolved. Workbook, worksheet, shared-strings and styles roots must be SpreadsheetML main (`http://schemas.openxmlformats.org/spreadsheetml/2006/main`); strict OOXML (`purl.oclc.org`) or any other namespace is rejected with an explicit error instead of being read as an empty sheet. Prefixed main-namespace documents are accepted. `r:id` must be bound to the officeDocument relationships namespace.
- **Strict numbers.** `r`, `s`, `numFmtId` and shared-string indexes accept ASCII digits only (no sign, space, underscore, non-ASCII digit); numeric `<v>` must match `[+-]?(digits[.digits*]|.digits)([eE][+-]?digits)?` exactly and be finite (`1e999` is rejected). A negative or malformed `s` is an error, never a wrapped index.
- **XML limits.** Nesting is limited to 64 levels, DTD/entity declarations, NUL, CDATA and malformed entities are rejected, and text length is measured in UTF-16 code units in every engine. Header matching trims with the ECMAScript whitespace set and lower-cases (not `casefold`).
- **Excel serial dates (B-01).** Excel stores no time zone, and no offset is supplied at upload. The value is still read as UTC (so existing files keep importing), but every canonical row whose `observed_at_utc` cell was an Excel date gets a row-level **warning `excel_date_assumed_utc`** on field `observed_at_utc` (record quality `valid` becomes `warning`; `summary.warnings` counts it). The warning is part of the stored findings, the integrity check re-derives it from the original workbook (dropping it is reported as a `findings` mismatch), remediation keeps it, and it appears in exports, the evidence manifest and the web report (ru/kk/en). A journal kept in local time (e.g. Asia/Aqtobe, UTC+5) is therefore shifted and must be corrected at the source: store timestamps as ISO-8601 text with `Z`, or use the Desktop `intake-v3` flow that requires an explicit UTC offset. Date cells outside the timestamp column or above the header are not flagged. Desktop direct XLSX imports (`openxml-v4.cjs`) add the same warning at import, at every replay and after every correction.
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

## Desktop plant-file intake (intake-v4; intake-v3 replay)

Desktop reads plant CSV/XLSX files through an operator-confirmed column mapping and converts them to the canonical eight columns above; the conversion is stored and replayed exactly. New imports use `intake-v4` (`apps/desktop/src/intake-v4.cjs`); imports stored with `intake-v1`/`v2`/`v3` replay through their own frozen converters (`CONVERTERS` in `storage.cjs`, by `conversion_version`). The bullets below describe intake-v3; intake-v4 keeps them except where this list says otherwise. Nothing in intake-v4 changes the meaning of a value without an operator decision stored in the mapping (and sealed with the import):

- **Ambiguous numbers (`ambiguous_numbers`).** A value `1,234` (optional sign, 1–3 digits, comma, exactly 3 digits) may be a thousand or a decimal fraction. intake-v3 decided it from other rows (a point elsewhere in a comma file made it a thousand, silently); intake-v4 never does. Any such value in a CSV or XLSX text cell makes the review list it (`ambiguous_numbers` note with plant-file rows) and the import is refused (`intake.ambiguousNumber:<row>`) until the mapping says `"decimal"` or `"thousands"`. `"decimal"` keeps the text, so the v5 validator reads it exactly as it reads the same bytes in a canonical file, including its `ambiguous_thousands_separator` warning (Desktop v5 and API `validation_v5.py` give the same masses and findings; tested). `"thousands"` writes `1234`. A remembered layout pre-selects the earlier choice but the rows are still listed for review. `1,234.5` and `1,234,567` can only be thousands and need no choice.
- **Every declared sheet (`excluded_sheets`).** Each sheet in `workbook.xml` is accounted for. A chart sheet holds no cells. A sheet whose relationship or part is missing (`intake.missingSheet`), of an unknown kind or whose XML cannot be read (`intake.invalidWorkbook`, `intake.sheetTooLong`, `intake.sheetTooWide`) is listed (`unreadableSheets`, `unreadable_sheets` note) and the import is refused (`intake.unreadableSheets`) until `excluded_sheets` lists exactly those sheet indices; the suggested mapping leaves it `null` so the operator must choose. intake-v3 dropped such a sheet silently.
- **Source identity (`source_map`, `source_names`).** Transliteration can give two names one code (`Ель-1` and `Эль-1` are both `EL-1`). Within a file this stops the import as before, now with the colliding names listed (`source_collision` note, `sourceCollisions`). Between imports of one site, every intake-v4 import stores `source_names` (one `[code, name]` per spelling-independent name) in its sealed mapping; a replay re-derives them and fails (`intake.sourceNamesChanged`) if they differ. Before a new import, Desktop compares the file's names with the names earlier imports of the site gave each code (intake-v4: `source_names`; intake-v3: re-read from the stored file once per import; older converters and canonical CSV/XLSX/gateway: the code itself). A name that would join a code another name already has is listed (`source_identity` note, `sourceConflicts`), and preview and import are refused (`intake.sourceConflict`) until the operator gives that name a code in `source_map` (spelling-independent name → code `^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$`): the same code to merge explicitly, another code to keep the sources apart. A name the site's operator already mapped gets that code again in the next proposal. Spellings of one name (case, ё/е, separators, keyboard look-alikes) remain one source and are not a conflict.
- **Excel cell types.** A boolean cell is read as `TRUE`/`FALSE` and an error cell as its text (`#DIV/0!`), never as the `1`/`0` it is stored as; in the value column the validator rejects the row (`invalid_number`).
- **Fractional seconds.** A separate time cell keeps its fraction (`08:00:00.987`, an Excel time with milliseconds), and `dd.mm.yyyy hh:mm:ss.fff` is read, so split and combined timestamps give the same instant (`…T03:00:00.987Z`). More than three fractional digits stay an invalid timestamp instead of being cut.
- **Reading the file.** The file is read through one handle and its size, modification time and identity are compared before and after the read, also against the path; a short read or any change refuses the file (`intake.fileChanged`) instead of importing part of it. Plant files and gateway packages share this boundary (`intake-boundary.cjs`).
- **Skipped rows (`skipped_rows`).** Rows the converter leaves out (`totals`, a repeated `header`, a merged `text` line) are stored in the sealed mapping: `{ count, rows: [{ row, reason, cells }] }` with the plant-file row, the reason and the cells as shown (at most 200 rows, 16 cells, 100 characters each; `count` is always the full number). The import card lists them; a replay skips the same rows again and fails (`intake.skippedRowsChanged`) if the stored list differs. Remembered layouts do not carry them.
- **Numbers that lose their value.** A numeric literal whose digits do not survive conversion to a double (`1e-400` would become 0, `1e999` infinity, a denormal loses precision) is written to the canonical row as `unrepresentable:<literal>`; the validator reads it as `invalid_number` (the row is held out of totals) and the operator decides the real value by a recorded correction. True zeros (`0e5`, `0,25`) and ordinary exponents are unchanged.
- **Remembered layouts.** intake-v3 layouts are reused under the same rules as intake-v4 layouts; intake-v2 layouts as before. Source names and source decisions belong to the site, not to a layout.

- **Identifiers.** Source, observation and site identifiers written in Cyrillic are transliterated in capital letters with one fixed Russian/Kazakh table (`ИЗА-1`, `иза-1` → `IZA-1`, `ИЗА №0001` → `IZA-0001`); valid Latin codes stay unchanged. Spellings of one name (case, ё/е, separators) are one source. A word made only of Cyrillic letters drawn like Latin ones (А В Е К М Н О Р С Т Х У І) is read as the Latin code typed in the wrong keyboard layout (`РС-1` → `PC-1`, `СО-1` → `CO-1`), so it matches limits and history of the Latin code. Latin letters with diacritics lose them (`Ünit-1` → `Unit-1`); a name in another script is kept as written and reported as `invalid_identifier`. Two different source names that would produce the same code stop the import. XLSX identifiers are read as their number format shows them (`0001`, `ИЗА-0002`). A bare row counter (`№`, `№ п/п`) is not a measurement ID: monthly journals restart it, so such files get per-file row IDs (`R12-1a2b3c4d`); intake-v2 layouts that used the counter switch to row IDs.
- **Nothing is reshaped silently.** CSV rows with more filled cells than the header, and in comma-separated files any sign of a decimal comma split into two cells (rows of different width, a row wider than the header, data in a column without a name after the value, or an integer value followed by digits in a comment column), stop the import. A quoted `1,234` is a thousand only in a comma file that writes decimals with a point and a fraction where decimals use a comma; otherwise the file is refused (`intake.ambiguousNumber`) with the plant-file row number. An unclosed quote that pulls following rows into one cell stops it too. A value merged over several XLSX rows, replacement marks or broken surrogate pairs in a mapped cell (damaged text) also stop it. Windows-1251 and UTF-8 with a damaged byte are told apart by how much of the file decodes to real characters; UTF-16 is read with or without a byte order mark. LF rows after a CRLF header are read as rows.
- **Matching.** Text is NFKC-normalized (`CO₂` → `CO2`) with Kazakh letters kept; Russian, Kazakh and English names for headers, substances, units and statuses are recognized. Text in brackets keeps its meaning: `Углерода оксид (IV)` is CO2, `Сера диоксид (Ангидрид сернистый)` is SO2, but `Пыль (PM10)` (two different classes) is unknown; header remarks in brackets are ignored for header matching. A status with a question mark (`OK?`) is never guessed. Unknown substance names can be mapped by the operator during review (`indicator_map`); otherwise they stay `unknown_indicator`. Nitrogen dioxide is not mapped to NOX automatically.
- **Layouts.** Separate date and time columns are combined (`time_column`); the time cell must hold a time of day of the row's date: an empty cell, a duration of a day or more (`[h]:mm` 24:00), an interval or a datetime of another day is an invalid timestamp, not midnight. A unit stated only in the value header ("Выброс, т", "Значение (кг)") applies to every row (`unit_default`). A row is a totals row when the source cell or the counter column (`№`) starts with a totals word ("Итого", "Всего", "Барлығы", "Total"), when a substance/ID/site cell does and the row has no time, or when any cell does and the row is dated by day only (a daily subtotal). Other rows with a totals word are loaded and listed for review (`totals_words`). Totals and repeated header rows are skipped and listed on the review screen. XLSX merged cells are filled (except values); a visible column is preferred over a hidden copy; hidden rows and selected hidden columns are listed for review; hidden sheets are used only when no visible sheet has a table; an unusable extra sheet does not block the file. A workbook with several data sheets is always reviewed; each import stores one sheet, and another sheet of an already stored file is saved as its own file.
- **Frozen.** intake-v3, intake-v4 and openxml-v2 are listed in `data/contracts/archive-sha256.json`; any later change in reading plant files is a new converter version. Databases written by pre-release builds of this branch are not supported.
- **Remembered layouts.** A layout is reused only for the same headers on a sheet with the same name in the same kind of file (CSV or XLSX); site codes confirmed with it come from the operator's site column. Skipped rows, hidden data and several data sheets are shown even for a remembered layout.
- **Row numbers.** Findings and records are shown with the row number of the plant file (`source_rows_json`).
- **Integrity.** Each import stores an `input_seal` over the stored inputs a replay depends on (history snapshot, contract digest, reporting offset, mapping, file rows, created_at); verification reports `mismatch` when any of them changes, even if today's result would not.


## API evidence manifest

`GET /api/v1/imports/{id}/evidence` returns `izdar-evidence-manifest-v2`. It binds the
facility (id, code, tenant), the original and canonical source hashes, the ruleset and
the digests of the contract snapshot, screening snapshot and limit profile, the
remediation chain head, the timeline and a digest of the effective records. Any change
to the data a reader would see (for example a correction from `[1, 3]` to `[2, 2]` kg)
changes `manifest_sha256`; exporting an unchanged state twice gives the same digest.
The retired `izdar-evidence-manifest-v1` covered only the import identity, source hashes,
summary and totals, so two different corrected states could share one digest; it is kept
in `services/api/app/integrity.py` for reference only. Evidence, PEK export, remediation
and comparison are refused while the import fails its integrity check, including the
`facility_binding` check (tenant, facility, facility code in the rows and the import's
stored facility must agree).

### Check an evidence download offline

Open the saved import in Web, expand **More**, verify the file, then download
the evidence JSON. Keep that file unchanged. For example, after uploading
[the sample CSV](../data/synthetic/first-import.csv), save the download as
`evidence.json` in the repository root and run with Python 3.11 or later:

```sh
python scripts/check-evidence.py evidence.json --source data/synthetic/first-import.csv
```

The [reader](../scripts/check-evidence.py) uses only the standard library. It
checks the SHA-256 of the `manifest` object, not a hash of the wrapper file.
The API canonicalizes with `json.dumps(sort_keys=True, separators=(",", ":"),
ensure_ascii=False)` and UTF-8. Re-encoding numbers (for example `4.0` as `4`)
can change the digest. If a previous Web download fails, keep the old file,
download again and compare **the same import state** against its audit record.
Do not edit the old file or replace its expected digest.

Omit `--source` to check the manifest alone. With `--source` the reader also
compares the original byte count and SHA-256; use the exact file uploaded, not
a later export. Add `--expected-sha256 HEX` to compare against a separately
trusted `manifest_sha256` (for example from the corresponding `evidence.exported`
audit event). Exit code 0 means the requested comparisons matched. A party
able to replace both the manifest and its digest can change both consistently.
This check is not a replay, a signature, or an assessment of measurement quality.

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
