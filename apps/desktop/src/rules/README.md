# Rule-pack engine (platform phase 1)

Pure, deterministic CommonJS modules. No storage, IPC, UI, clock, locale, timezone or network. Plan: `docs/platform/PLATFORM_PLAN.md`.
Everything here is demo-grade until a pack carries verified sources; findings are data-quality checks, not legal conclusions.

| Module | Purpose |
|---|---|
| `pack-schema.cjs` | `validatePack`, `assertValidPack`, `canonicalPackHash` |
| `table.cjs` | value parsing, `buildTable`, `suggestMapping`, `loadCsv`, `loadXlsx` |
| `blocks.cjs` | the 14 phase-1 rule blocks plus 3 generic blocks added for the HSE pack |
| `builtin-packs.cjs` | packs shipped with the app (`packs/hse-kz-v1..v4.json`, `packs/acc-esf-kz-v1..v2.json`), installed by id via `rulesEnsureBuiltinPack` |
| `engine.cjs` | `evaluate`, `renderMessage`, `tableOptions`, `ENGINE_VERSION` |
| `xlsx-kinds.cjs` | which XLSX cells are numeric (`<c t="n">`), read next to the frozen openxml-v4 reader |
| `canonical.cjs`, `decimal.cjs`, `dates.cjs` | canonical JSON/SHA-256, exact BigInt decimals, calendar math |

Typical flow: `loadCsv(bytes)` / `loadXlsx(bytes)` -> `buildTable(datasetDef, source, mapping, { decimal: pack.decimal, ...tableOptions() })` per dataset -> `evaluate(pack, {datasetId: table}, {runDate, parameters})`.
Since 1.3.0 `evaluate` refuses (`table_options`) a table not built with `tableOptions(engineVersion)` and the pack's decimal mode.
XLSX goes through the frozen `openxml-v4.cjs` reader (values only; formulas, macros and external links are rejected there).

## Pack format (`izdar.rule-pack/1`)

```
{ schema?, id, version, decimal?: auto|comma|dot, title{ru,kk,en}, description?{ru,kk,en},
  parameters?: { name: { default: number|string|boolean, configure?: bool, title?{ru,kk,en}, unit? } },
  datasets: [ { id, title{ru,kk,en}, key?: [columnId], columns: [ { id, title{ru,kk,en},
               type: string|number|integer|date|datetime|bool|enum, required?: bool, enum?: [..], format?: iso|dmy|any, decimal?: auto|comma|dot } ] } ],
  rules: [ { id, block, severity: error|warning|info, dataset, params, message{ru,kk,en}, source?: { citation, verified, url? } } ] }
```

Validation is strict: unknown fields, unknown blocks, unknown columns/datasets/parameters and wrong-typed params are errors
`{path, message}` (e.g. `$.rules[3].params.step | unknown field`). `dataset.key` only labels findings (`key` = key values joined by `|`).
`message` texts may use `{placeholders}` taken from `finding.params`. A numeric/literal slot in a rule may be `{"$param": "name"}`;
overrides are re-validated after substitution. `source.verified:false` marks an unverified legal reference (see AGENTS.md: no invented regulation).

## Value parsing (table.cjs)

Blank (`null`, `undefined`, whitespace) is empty, never a type error. A bad value is a `type` finding and `null` for every other block.
* **number**: trimmed; optional sign (`+ - U+2212`); option `decimal` per column, default from the pack (`decimal`, default `"auto"`).
  `auto`: at most ONE separator `.` or `,` (`12,5`); a single separator followed by exactly 3 digits where the integer part could be a thousands group
  (`1,234`, `1.234`, `12,500`) = `ambiguous_number` (RU decimal or EN thousands, never guessed; `0,125` and `12345,678` stay decimal). Thousands grouping by
  spaces/NBSP in groups of 3 (`1 234 567,5`). Both separators or a repeated one (`1,234.5`, `1.234,5`, `1,234,567`) = `ambiguous_number`.
  `comma`: `,` decimal, `.` or space group thousands (`1,234` = 1.234, `1.234.567,5`). `dot`: `.` decimal, `,` or space group thousands (`1,234` = 1234).
  A JS number (XLSX cell) is never ambiguous. Exponents, `.5`, `5.`, `NaN` = `invalid_number`. Canonical text is exact (`dec`), arithmetic uses BigInt decimals.
* **integer**: number whose fraction is all zeros (`5,0` ok, `5,1` = `not_integer`), safe-integer range.
* **date**: `yyyy-mm-dd` or `d.m.yyyy`, calendar-validated, years 1000-9999; `yyyy-mm-ddT00:00:00Z` (XLSX serial dates) accepted. `format` iso/dmy narrows it.
* **datetime**: `yyyy-mm-dd[T ]hh:mm[:ss]` or `d.m.yyyy hh:mm[:ss]`; wall clock, a trailing `Z` is accepted and NOT converted; offsets are rejected.
* **bool**: true/false/1/0/yes/no/да/нет/иә/жоқ (case-insensitive). **enum**: exact match after trim. **string**: trimmed.

Row numbers: CSV = record position with header = 1 (blank lines count but are skipped); XLSX = sheet row; arrays = `firstRowNumber` (default 2) + index.
Rows with more cells than headers keep their data and produce a `type` finding with `column: null`, `code: extra_cells`. CSV: UTF-8 only, BOM tolerated,
delimiter `;` or `,` chosen from the first line. Duplicate headers throw (the file is unusable).

## Blocks

Row findings carry the original row numbers of `rule.dataset`; cross-table findings put the other table's rows in `observed.with_rows`.
A referenced column that is not mapped yields ONE finding `observed.missing_columns: ["dataset.column"]`, `rows: []` instead of per-row noise.

| Block | params | Finding when |
|---|---|---|
| `required` | `columns?` (default: columns with `required:true`) | a cell is blank (one finding per row, lists the blank columns) |
| `type` | `columns?` | a cell failed to parse (value, code) |
| `range` | `column`, `min?`, `max?` | value < min or > max (inclusive bounds); blank/invalid skipped |
| `pattern` | `column`, `regex`, `flags?` ("i") | trimmed text does not match (`RegExp.test`, unanchored unless you anchor) |
| `unique` | `columns[]` | rows share the same key (one finding per group, all rows listed); rows with a blank key part are skipped |
| `date_order` | `first`, `second`, `allow_equal?`=true | first > second (or >= when `allow_equal:false`) |
| `within_interval` | `date`, `interval{value,unit}`, `reference?`="run_date" or `{column}` | `date + interval < reference` (equal passes) |
| `expires_within` | `date`, `window{value,unit}`, `valid_for?`, `reference?`, `include_expired?` | `reference <= expiry <= reference + window` (inclusive), expiry = date (+ valid_for); already expired only with `include_expired` |
| `when_then` | `when`, `then` (condition or list = all) | `when` holds and `then` does not. Conditions: `{column, op, value/values}`, ops `eq ne in not_in empty not_empty gt gte lt lte matches`, combinators `{all:[..]}` `{any:[..]}`. `ne`/`not_in` are true for blank cells; ordering ops are false for blank/invalid |
| `lookup_exists` | `key[]`, `with`, `with_key[]`, `where?`, `with_where?` | an A row has NO match in B |
| `lookup_missing` | same | an A row HAS a match in B |
| `reconcile` | `key[]`, `with`, `with_key[]`, `compare?[{column,with_column,abs_tolerance?,rel_tolerance?}]`, `unmatched?`=both/a_only/b_only/none | `observed.kind`: `mismatch`, `value_missing`, `unmatched_a`, `unmatched_b` |
| `aggregate_equals` | `group_by[]`, `value`, `with`, `with_group_by[]`, `with_value`, tolerances | group sums differ (a group on one side only compares with 0; empty `group_by` = grand total) |
| `count_at_least` | `group_by[]`, `min` or `min_from{dataset,key[],column}`, `where?` | rows per group < minimum (with `min_from`: groups = the norm table's keys, count 0 when absent; duplicate norms: largest wins; keys without a norm are ignored) |

Tolerance (reconcile, aggregate_equals): `diff = |a - b|`, `allowed = max(abs_tolerance, rel_tolerance * max(|a|,|b|))`, both default 0; a finding only when `diff > allowed`
(exactly at the limit passes). Sides with repeated keys are summed. Keys/groups compare as normalised text: numbers by canonical value (`1` = `1,0`), strings
case-sensitively after trim. Lookup/reconcile skip rows with a blank key part; aggregate/count group blank parts together as `""`.

### Generic blocks added with the HSE pack (additive: the 14 blocks above and `ENGINE_VERSION` are unchanged)

| Block | params | Finding when |
|---|---|---|
| `latest_due` | `key[]`, `with`, `with_key[]`, `date` (col of B), `interval`, `where?`, `with_where?`, `report?`=both/missing/overdue, `start?`+`grace?`, `due_column?`, `window?` | Per A row only the LATEST B record (by `date`, ties: higher row) counts. Overdue mode: `missing` (no usable B record; with `start`+`grace` only once start+grace has passed) or `overdue` (latest + interval < run date, or the record's own `due_column` date; equal passes). With `window` (expiring mode): `expiring` when due is within [run date, run date + window], inclusive |
| `lookup_pick` | `key[]`, `with`, `with_key[]`, `pick{column,which:earliest/latest}`, `where?`, `with_where?`, `then?` (condition on the picked B row), `compare?{with_column,op,column}` (B.with_column op A.column must hold; string columns only with `eq`/`ne`, e.g. a BIN mismatch) | the picked B row fails `then` (kind `then`) or the comparison (kind `compare`); A rows without B rows or with blank compared values are not reported |
| `entitlement_coverage` | `key[]`, `match[]`, `where?`, `requirements{dataset,match[],item[],amount}`, `supplies{dataset,key[],item[],amount,date?,valid_for?{column,unit}}` | the amounts supplied to an A row that are still valid on the run date (date + valid_for >= run date; no date/period = valid) add up to less than a requirement of its `match`: kind `not_issued`, `expired` or `short`; duplicate requirement rows: the largest wins |

### `expression` (rules-engine-1.3.0)

| Block | params | Finding when |
|---|---|---|
| `expression` | `left`, `right` (expressions), `op?`=eq (eq ne lt lte gt gte), `where?`, `abs_tolerance?`/`rel_tolerance?` (eq/ne only) | `left op right` does not hold, in exact decimals (kind `mismatch`, `observed {left, right, diff}`). All referenced cells blank: not checked. Some blank/unreadable or a division by zero: warning `incomplete` |

Expressions: `{column}` (number/integer), `{value}` (number or `{"$param"}`), `{add:[e, e, ..]}`, `{sub:[a, b]}`, `{mul:[e, e, ..]}`, `{div:[a, b], scale}`, `{round: e, scale}`
(scale 0..12, rounding half away from zero). At most 8 levels and 32 nodes per side. Example: `{"left": {"column": "total"}, "right": {"add": [{"column": "net"}, {"column": "vat"}]}}`.

## Completeness (rules-engine-1.3.0)

A result says what was checked, not only what was found.
* **Import.** An XLSX numeric cell is its exact number whatever the pack's decimal mode (only typed-in text follows it; a corrected cell is text).
  A non-empty cell under an empty header is a `type` finding `unnamed_column`; a row whose only content lies outside the named columns is kept
  with its `extra_cells` finding. `table.parse` (decimal mode, numericCells, keepCells), cell kinds and load errors are in the input digest.
* **No conclusion is a warning of its own** (engine message, `observed.kind`): `incomplete` (`reason`: `unreadable_record` — a record of this
  subject whose date/result/filter column could not be read might decide; `unreadable_amount` — a group sum has an unreadable part; `missing_operand`,
  `division_by_zero`) and `conflicting_records` (records tied on the picked date/value with different outcomes, e.g. «годен» and «не годен»
  the same day; identical duplicates are not a conflict). Row order never decides. `latest_due` reports it once (the overdue rule when a readable
  record exists, the missing rule when none does; window rules only count it). `entitlement_coverage`: an issue without a readable date or quantity
  does not cover a need, and a shortfall such issues might fill is a warning `unknown_issue` / `unknown_wear_life`, not a violation.
* **Coverage** `summary.coverage = { status, rules: {complete, incomplete, not_run, no_data, not_applicable}, emptyDatasets, byRule: { id: { status, checked, not_checked, empty_datasets? } } }`.
  Rule status: `not_run` (a needed column is not mapped), `not_applicable` (it reads an optional column the file does not have), `no_data`
  (one of its tables is empty), `incomplete` (some subjects not judged), `complete`. Run status: `no_data` (all tables empty), `complete`
  (every rule complete or not applicable), else `incomplete`. Zero findings on empty tables is `no_data`, never «all fine».
* Keys and groups compare as JSON arrays (a value holding the internal separator cannot merge two keys); `summary.byRule` is safe for any rule id.
* `lintPack(pack)` (install only; installed packs are never re-judged): range min > max, unknown message placeholders, reserved rule ids.
* `renderMessage` shows `{interval}` / `{window}` in the reader's language ("5 дн."). `previewDataset` returns `sample` (first rows: each mapped
  cell as written, as read, `numericCell`, `error`) and `outside` (cells outside the named columns) so a person sees how the file was understood.

## Dates

Timezone-free `YYYY-MM-DD`. Days are exact. Months: keep the day when the target month has it, otherwise the LAST day of the target month
(2026-01-31 + 1 month = 2026-02-28; 2024-01-31 + 1 month = 2024-02-29; 2026-02-28 + 1 month = 2026-03-28, no sticky month end).
`runDate` is an explicit input; the engine never reads the clock.

## Determinism and digests

* `evaluate` sorts table rows by original row number; shuffled rows give identical output.
* Findings order: severity (error, warning, info), `ruleId`, `dataset`, first row (row-less findings last), `key`, canonical `observed`, `rows`; plain code-unit string comparison.
* `packHash` = SHA-256 of canonical JSON (sorted keys, no whitespace) of the pack. `inputDigests[dataset]` = SHA-256 of canonical JSON of present columns, mapping and `{row, raw}` cells.
* `resultDigest` = SHA-256 of canonical JSON of `{engineVersion, packHash, runDate, parameters, inputDigests, findings}`.
* Result: `{engineVersion, packHash, runDate, parameters, inputDigests, findings, summary, resultDigest}`; a finding is
  `{ruleId, block, severity, dataset, rows, key, observed, expected, messageKey: "<packId>:<ruleId>", params}`.
* Unusable input throws (`PackError`, `RuleEngineError` with `code`: `unknown_parameter`, `parameter_type`, `parameter_invalid`, `invalid_run_date`, `missing_table`, `unknown_table`); bad data never throws.

## Versioning

Current engine: `rules-engine-1.3.0` (new runs; see «Completeness» above). `engine.cjs` `SEMANTICS` lists every version this build evaluates; `replayRun` uses the run's own
version. `rules-engine-1.0.0` shipped with two `pickRow` comparisons under one label (doubles before `0e5668f`, exact decimals after); a 1.0.0 run is
verified when either reproduces its stored digest; `replayRun` returns `variant` (0 = exact decimals, 1 = doubles). Limitation: a "verified"
1.0.0 run proves only that its findings equal ONE of the two shipped behaviours for its inputs, which is weaker than for later versions. 1.1.0 differences: exact decimals in `pickRow`; an optional column (not `required`) that the file
does not have is "not supplied": `latest_due.due_column` falls back to date + interval, `date_order` skips. Golden tests pin 1.0.0 digests.
A missing-column finding renders a generic "column not in the table" text (`renderMessage`), never the rule's own `{placeholders}`.
1.2.0 adds: a date that leaves 1000–9999 (e.g. 31.12.9999 + grace) is a `date_out_of_range` finding on its row instead of aborting the run;
`entitlement_coverage`: an empty or unreadable wear period does not cover a need (`unknown_wear_life`), a missing optional wear column is
one `wear_life_not_checked` notice with severity `warning` while quantities are still checked; `range`/`pattern` skip an optional column
the file does not have; `lookup_pick` does not judge a picked row whose `then` cell is unreadable. A block may set a finding's severity.
`RulesStore.carryDataset(id, packHash)` (IPC `rulesCarryDataset`, UI «Перенести реестры») copies a stored register to a pack with an identical
dataset definition: same bytes and mapping, every correction replayed in a new hash chain with its reason plus `[pack version, author, time]`;
refused for the same pack. A repeat reuses only a copy with matching file, format, sheet, column mapping and ordered corrections
(including reasons and provenance). The latest upload/check follows local insertion order even when two timestamps coincide or
the workstation clock moves back. Old runs keep their own records and replay.

Since 1.3.0 a table is built per engine version: `RulesStore._table(..., engineVersion)` uses `tableOptions(run.engine_version)`, so a stored
1.0.0–1.2.0 run rebuilds and replays exactly as it was evaluated.

HSE packs: `hse-kz-v4` (UI default) = v3 + `W_HZ` (warning: active employee whose hazards are blank — whether a checkup is needed cannot be
told; «нет» confirms none, so blank, «нет» and a value are three different states). `hse-kz-v3` = v2 + `R3F` (latest knowledge check by date is «не сдал», `lookup_pick`) + `R4N` (warning: active employee's
position has no PPE norms, `lookup_exists`; their PPE was not checked, so Home shows «Проверено не полностью» instead of green). v1/v2 stay unchanged.

`ENGINE_VERSION` (`engine.cjs`) is part of every `resultDigest`. Any behaviour change (a block, parsing, ordering, tolerance or digest layout) is a NEW version with
a new resolver; never edit a released evaluator in place (AGENTS.md "Historical compatibility"). Golden tests pin findings and digests so an accidental change fails loudly.
Packs carry their own `version`; changing a pack changes `packHash`.

## Storage and workflow (phase 2, outside this folder)

Schema 18 (`src/rules-schema-v18.cjs`), store `src/rules-store.cjs` (`LocalStore.rules`), IPC `src/rules-ipc.cjs` (`izdar:rules*`), worker operations `rules.*` in `import-worker.cjs`.
Tables `rule_packs`, `rule_datasets` (original bytes, never changed), `rule_runs` (immutable), `rule_corrections` (append-only, hash-chained per dataset) are guarded by triggers.
A run records, per dataset, the number of corrections it used and the chain head; `replayRun(id)` re-evaluates from stored pack + bytes + those corrections and
reports `verified` or what no longer holds (`findings_tampered`, `dataset_tampered`, `corrections_tampered`, `pack_tampered`, `result_mismatch`, `engine_version_unsupported`,
`run_unreadable`, `dataset_missing`). `getDatasetRows(datasetId, { runId })` reads the recorded ledger prefix, whereas
`getDatasetRows(datasetId, null)` reads the latest cells. A correction citing a run must address an actual input of that
verified run, not just a register with the same filename or facility.

## Second pack: ESF reconciliation (platform phase 4)

`packs/acc-esf-kz-v2.json` = v1 + `E_ESF_TOTAL` / `E_LED_TOTAL` (`expression`: total = net + VAT within `amount_tolerance`, in each register, so the same
wrong total in both registers is found) and a `W_ESF_LATE` text that names the configured term first. The ESF status is still only required: which
statuses take part in the reconciliation is not in the pack (not invented here). `packs/acc-esf-kz-v1.json` (datasets `esf_register`, `purchase_ledger`; demo data `scripts/esf-demo-data.cjs`, golden `test/fixtures/rules/esf/`) runs on the same engine with no new block.
Only `lookup_pick.compare` accepts text columns for `eq`/`ne` (schema validation; evaluation already compared them). The check "total = net + VAT" is NOT in the pack: no block adds two columns of one row.
Messages of `R_AMT_DIFF` carry no amounts (a `value_missing` finding has none); the values are in `finding.observed`.
UI: the HSE screens (`ui/hse.js`) are tied to employees (`tab_no`, people, `LEGAL_RULES`), so they do not run this pack yet; `rulesEnsureBuiltinPack("acc-esf-kz-v1")` installs it and the store/worker/XLSX export work for any pack. A generic module UI is later work.
XLSX export renders `{column}`/`{with_column}` as column titles in the report language (`rules-store.cjs`); stored findings and `resultDigest` keep ids.
