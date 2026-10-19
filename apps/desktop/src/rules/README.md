# Rule-pack engine (platform phase 1)

Pure, deterministic CommonJS modules. No storage, IPC, UI, clock, locale, timezone or network. Plan: `docs/platform/PLATFORM_PLAN.md`.
Everything here is demo-grade until a pack carries verified sources; findings are data-quality checks, not legal conclusions.

| Module | Purpose |
|---|---|
| `pack-schema.cjs` | `validatePack`, `assertValidPack`, `canonicalPackHash` |
| `table.cjs` | value parsing, `buildTable`, `suggestMapping`, `loadCsv`, `loadXlsx` |
| `blocks.cjs` | the 14 phase-1 rule blocks plus 3 generic blocks added for the HSE pack |
| `builtin-packs.cjs` | packs shipped with the app (`packs/hse-kz-v1.json`, `packs/acc-esf-kz-v1.json`), installed by id via `rulesEnsureBuiltinPack` |
| `engine.cjs` | `evaluate`, `renderMessage`, `ENGINE_VERSION`, the version resolver `ENGINES` / `isSupportedEngine` |
| `canonical.cjs`, `decimal.cjs`, `dates.cjs` | canonical JSON/SHA-256, exact BigInt decimals, calendar math |

Typical flow: `loadCsv(bytes)` / `loadXlsx(bytes)` -> `buildTable(datasetDef, source, mapping, { decimal: pack.decimal })` per dataset -> `evaluate(pack, {datasetId: table}, {runDate, parameters})`.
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

### Generic blocks added with the HSE pack (additive: the 14 blocks above are unchanged; behaviour changes since are versioned, see Versioning)

| Block | params | Finding when |
|---|---|---|
| `latest_due` | `key[]`, `with`, `with_key[]`, `date` (col of B), `interval`, `where?`, `with_where?`, `report?`=both/missing/overdue, `start?`+`grace?`, `due_column?`, `window?` | Per A row only the LATEST B record (by `date`, ties: higher row) counts. Overdue mode: `missing` (no usable B record; with `start`+`grace` only once start+grace has passed) or `overdue` (latest + interval < run date, or the record's own `due_column` date; equal passes). With `window` (expiring mode): `expiring` when due is within [run date, run date + window], inclusive |
| `lookup_pick` | `key[]`, `with`, `with_key[]`, `pick{column,which:earliest/latest}`, `where?`, `with_where?`, `then?` (condition on the picked B row), `compare?{with_column,op,column}` (B.with_column op A.column must hold; string columns only with `eq`/`ne`, e.g. a BIN mismatch) | the picked B row fails `then` (kind `then`) or the comparison (kind `compare`); A rows without B rows or with blank compared values are not reported |
| `entitlement_coverage` | `key[]`, `match[]`, `where?`, `requirements{dataset,match[],item[],amount}`, `supplies{dataset,key[],item[],amount,date?,valid_for?{column,unit}}` | the amounts supplied to an A row that are still valid on the run date (date + valid_for >= run date; no date/period = valid) add up to less than a requirement of its `match`: kind `not_issued`, `expired` or `short`; duplicate requirement rows: the largest wins |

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

`ENGINE_VERSION` (`engine.cjs`) is the version new evaluations use and record; the version is part of every `resultDigest`. Any behaviour change (a block,
parsing, ordering, tolerance or digest layout) is a NEW version; never edit a released evaluator in place (AGENTS.md "Historical compatibility").
Golden tests pin findings and digests so an accidental change fails loudly. Packs carry their own `version`; changing a pack changes `packHash`.

Resolver: `ENGINES` maps every version this build can evaluate to a frozen behaviour profile (flags). `evaluate(..., { engineVersion })` resolves the
profile (unknown version: `RuleEngineError` `engine_version_unsupported`) and hands it to the blocks as `ctx.engine`; the code of an earlier version stays
in `blocks.cjs` unchanged behind its flag. Pack options a version did not have are refused under it (`engine_feature_unsupported`), never ignored.
`replayRun` evaluates a stored run with the version the run recorded, so a run keeps the behaviour it was computed with; a run that claims another
version than it was computed with does not reproduce its digest (`result_mismatch`).

| Version | Behaviour |
|---|---|
| `rules-engine-1.0.0` | phase 1 + HSE blocks as first built (never on main/released; pinned digest `0fd3b770…` of the example pack is still reproduced) |
| `rules-engine-1.1.0` | `exactPick`: `latest_due`/`lookup_pick` order number pick values as exact decimals (1.0.0: JS doubles, so `0.30000000000000001` tied with `0.3`); `invalidWearLife`: `entitlement_coverage` reports kind `invalid_wear_life` instead of aborting the run; `excludeFuture`: option `exclude_future` on `latest_due`, `lookup_pick`, `entitlement_coverage.supplies` |

To add a version: add a flag to a NEW `ENGINES` entry (copying the previous flags), branch on it in the block, bump `ENGINE_VERSION`, refresh the golden
digests of the current version and keep a test that the previous version still reproduces its own.

## Storage and workflow (phase 2, outside this folder)

Schema 18 (`src/rules-schema-v18.cjs`), store `src/rules-store.cjs` (`LocalStore.rules`), IPC `src/rules-ipc.cjs` (`izdar:rules*`), worker operations `rules.*` in `import-worker.cjs`.
Tables `rule_packs`, `rule_datasets` (original bytes, never changed), `rule_runs` (immutable), `rule_corrections` (append-only, hash-chained per dataset) are guarded by triggers.
A run records, per dataset, the number of corrections it used and the chain head; `replayRun(id)` re-evaluates from stored pack + bytes + those corrections and
reports `verified` or what no longer holds (`findings_tampered`, `dataset_tampered`, `corrections_tampered`, `pack_tampered`, `result_mismatch`, `run_tampered`, `engine_version_unsupported`).
The tables are `WITHOUT ROWID` (an implicit rowid would let `INSERT OR REPLACE` delete a stored row through a fresh key, no DELETE trigger firing) and
the open refuses any missing, edited or additional trigger/index on them. Replay compares everything the run depends on: pack hash, content, id and
version; per dataset the bytes digest, a digest of every metadata column (`record_digest`: site, pack, dataset, file name, format, mapping, parse options,
author, time), the correction count and chain head; the findings digest under the recorded engine version, the re-evaluated findings and summary; and
finally `record_hash`, a hash of every column of the run row (author, time, site). Export refuses anything but `verified`.

## Second pack: ESF reconciliation (platform phase 4)

`packs/acc-esf-kz-v1.json` (datasets `esf_register`, `purchase_ledger`; demo data `scripts/esf-demo-data.cjs`, golden `test/fixtures/rules/esf/`) runs on the same engine with no new block.
Only `lookup_pick.compare` accepts text columns for `eq`/`ne` (schema validation; evaluation already compared them). The check "total = net + VAT" is NOT in the pack: no block adds two columns of one row.
Messages of `R_AMT_DIFF` carry no amounts (a `value_missing` finding has none); the values are in `finding.observed`.
UI: the HSE screens (`ui/hse.js`) are tied to employees (`tab_no`, people, `LEGAL_RULES`), so they do not run this pack yet; `rulesEnsureBuiltinPack("acc-esf-kz-v1")` installs it and the store/worker/XLSX export work for any pack. A generic module UI is later work.
XLSX export renders `{column}`/`{with_column}` as column titles in the report language (`rules-store.cjs`); stored findings and `resultDigest` keep ids.
