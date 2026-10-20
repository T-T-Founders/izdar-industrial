"use strict";
/**
 * Deterministic rule-pack evaluation. Same pack + tables + runDate + parameters + ENGINE_VERSION => byte-identical
 * findings and resultDigest. Any behaviour change (a block, parsing, ordering, digest layout) MUST bump ENGINE_VERSION.
 */
const { canonicalJson, sha256Hex, compareText } = require("./canonical.cjs");
const { validatePack, validateResolvedParams, canonicalPackHash, PackError, isParamRef } = require("./pack-schema.cjs");
const dates = require("./dates.cjs");
const blocks = require("./blocks.cjs");

const ENGINE_VERSION = "rules-engine-1.3.0";
/**
 * Behaviour of every engine version this build evaluates (new runs use ENGINE_VERSION; replay uses the stored one).
 * rules-engine-1.0.0 was shipped with two pickRow comparisons under the same label (binary doubles before 0e5668f, exact decimals after), so
 * replay of a 1.0.0 run accepts the variant that reproduces its stored digest; new runs never use 1.0.0.
 * rules-engine-1.1.0: exact decimals in pickRow; a column the pack marks optional and the file does not have is "not supplied", not a
 * missing-column finding (latest_due due_column falls back to date + interval, date_order skips the row).
 * rules-engine-1.2.0: a date that leaves the supported range (e.g. 31.12.9999 + grace) is a `date_out_of_range` finding on its row instead of
 * aborting the run; entitlement_coverage: a supply with an empty wear period does not cover a need (kind `unknown_wear_life`), and a missing
 * optional wear-period column gives one `wear_life_not_checked` notice (severity warning) while quantities are still checked; an unreadable
 * wear period counts as unknown like an empty one; `range`/`pattern` skip an optional column the file does not have; `lookup_pick` does
 * not judge a picked row whose `then` cell could not be read (the `type` rule reports that cell). A block may give a finding its own
 * severity (only 1.2.0 blocks do).
 * rules-engine-1.3.0 (`v13`): tables are built with numericCells + keepCells (see tableOptions: an XLSX numeric cell is its exact number,
 * no non-empty cell disappears) and their input digest covers the parse settings and cell kinds; keys compare as JSON arrays; records tied
 * on the picked date/value with different outcomes are a `conflicting_records` warning; unreadable inputs a conclusion depends on give an
 * `incomplete` warning instead of a pass or a violation; PPE issues without a readable date/quantity do not cover a need and an uncovered
 * need they might fill is a warning; the `expression` block; summary.coverage (per rule: status, checked, not_checked; per run: status,
 * empty datasets). 1.3.0 is the first version whose summary carries coverage.
 */
const SEMANTICS = Object.freeze({
  "rules-engine-1.0.0": [{ exactPick: true, optionalColumns: false }, { exactPick: false, optionalColumns: false }],
  "rules-engine-1.1.0": [{ exactPick: true, optionalColumns: true }],
  "rules-engine-1.2.0": [{ exactPick: true, optionalColumns: true, safeDates: true, unknownWear: true }],
  "rules-engine-1.3.0": [{ exactPick: true, optionalColumns: true, safeDates: true, unknownWear: true, v13: true }],
});
/** buildTable options a run of `engineVersion` was (or is) evaluated with, besides the pack's decimal setting. */
function tableOptions(engineVersion = ENGINE_VERSION) {
  const sem = SEMANTICS[engineVersion]?.[0];
  if (!sem) throw new RuleEngineError("engine_version_unsupported", "Unsupported engine version: " + engineVersion);
  return sem.v13 ? { numericCells: true, keepCells: true } : {};
}
const SUPPORTED_VERSIONS = Object.freeze(Object.keys(SEMANTICS));
const SEVERITY_RANK = { error: 0, warning: 1, info: 2 };

class RuleEngineError extends Error {
  constructor(code, message, details) { super(message); this.name = "RuleEngineError"; this.code = code; this.details = details; }
}

function resolveParameters(pack, overrides = {}) {
  const defs = pack.parameters || {}, out = {};
  for (const [name, def] of Object.entries(defs)) out[name] = def.default;
  if (overrides === null || typeof overrides !== "object" || Array.isArray(overrides)) throw new RuleEngineError("invalid_parameters", "parameters must be an object");
  for (const [name, value] of Object.entries(overrides)) {
    if (!Object.prototype.hasOwnProperty.call(defs, name)) throw new RuleEngineError("unknown_parameter", "Unknown parameter: " + name);
    if (typeof value !== typeof defs[name].default || (typeof value === "number" && !Number.isFinite(value))) throw new RuleEngineError("parameter_type", "Parameter " + name + " must be a " + typeof defs[name].default);
    out[name] = value;
  }
  return out;
}
const substitute = (value, params) => {
  if (isParamRef(value)) return params[value.$param];
  if (Array.isArray(value)) return value.map(v => substitute(v, params));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substitute(v, params)]));
  return value;
};

function normalizeTables(pack, tables) {
  const out = {}, known = new Set(pack.datasets.map(d => d.id));
  if (!tables || typeof tables !== "object") throw new RuleEngineError("missing_table", "tables must be an object keyed by dataset id");
  for (const id of Object.keys(tables)) if (!known.has(id)) throw new RuleEngineError("unknown_table", "Table for unknown dataset: " + id);
  for (const d of pack.datasets) {
    const t = tables[d.id];
    if (!t || !Array.isArray(t.rows) || !Array.isArray(t.present) || !Array.isArray(t.typeErrors)) throw new RuleEngineError("missing_table", "Missing or malformed table for dataset " + d.id);
    // Evaluation never depends on input order: rows are processed in original-row-number order.
    out[d.id] = { ...t, rows: [...t.rows].sort((a, b) => a.row - b.row), typeErrors: [...t.typeErrors].sort((a, b) => a.row - b.row || compareText(String(a.column), String(b.column)) || compareText(a.code, b.code)) };
  }
  return out;
}
const sortedObject = o => Object.fromEntries(Object.entries(o).sort(([a], [b]) => compareText(a, b)));
function inputDigest(table, sem) {
  if (!sem.v13) return sha256Hex(canonicalJson({ columns: [...table.present].sort(), mapping: table.mapping || {}, rows: table.rows.map(r => ({ row: r.row, raw: sortedObject(r.raw) })) }));
  // 1.3.0: the same text read with other settings (decimal mode, numeric cell) is other input; cell-level load errors are input too.
  return sha256Hex(canonicalJson({
    columns: [...table.present].sort(), mapping: table.mapping || {}, parse: table.parse || null,
    rows: table.rows.map(r => ({ row: r.row, raw: sortedObject(r.raw), typed: sortedObject(r.typed || {}) })),
    loadErrors: table.typeErrors.filter(e => e.column === null).map(e => ({ row: e.row, code: e.code, raw: e.raw }))
  }));
}

function compareFindings(a, b) {
  return SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || compareText(a.ruleId, b.ruleId) || compareText(a.dataset, b.dataset)
    || (a.rows[0] ?? Number.MAX_SAFE_INTEGER) - (b.rows[0] ?? Number.MAX_SAFE_INTEGER) || compareText(a.key ?? "", b.key ?? "") || compareText(canonicalJson(a.observed), canonicalJson(b.observed)) || compareText(canonicalJson(a.rows), canonicalJson(b.rows));
}

/**
 * evaluate(pack, tables, { runDate: "YYYY-MM-DD", parameters, engineVersion?, variant? }) -> result. Throws RuleEngineError / PackError for
 * unusable input only. engineVersion (default ENGINE_VERSION) and variant (index into SEMANTICS[engineVersion]) exist for replay.
 */
function evaluate(pack, tables, options = {}) {
  const engineVersion = options.engineVersion ?? ENGINE_VERSION, variants = SEMANTICS[engineVersion];
  if (!variants) throw new RuleEngineError("engine_version_unsupported", "Unsupported engine version: " + engineVersion);
  const sem = variants[options.variant ?? 0];
  if (!sem) throw new RuleEngineError("engine_version_unsupported", "Unsupported engine variant");
  const check = validatePack(pack);
  if (!check.ok) throw new PackError(check.errors);
  const runDate = options.runDate;
  if (typeof runDate !== "string" || !dates.parseIso(runDate)) throw new RuleEngineError("invalid_run_date", "runDate must be an ISO date YYYY-MM-DD");
  const parameters = resolveParameters(pack, options.parameters ?? {}), normalized = normalizeTables(pack, tables);
  // 1.3.0: the tables must be read the way this version reads them (tableOptions + the pack's decimal mode); the same file read otherwise
  // is other data. Earlier versions take tables as they always did (the store builds each run's tables with that run's own options).
  for (const d of pack.datasets) {
    const parse = normalized[d.id].parse;
    if (sem.v13 && !(parse && parse.numericCells && parse.keepCells && parse.decimal === (pack.decimal ?? "auto"))) throw new RuleEngineError("table_options", "Table " + d.id + " was not built with tableOptions(\"" + engineVersion + "\") and the pack's decimal mode");
  }
  const tally = { checked: 0, unknown: 0, skipped: 0 };
  const ctx = { runDate, table: id => normalized[id], sem, count: (what, n = 1) => { if (sem.v13 && what in tally) tally[what] += n; } };
  const findings = [], coverage = {};
  for (const rule of pack.rules) {
    if (rule.block === "expression" && !sem.v13) throw new RuleEngineError("block_unsupported", "Block expression needs rules-engine-1.3.0");
    const resolved = { ...rule, params: substitute(rule.params, parameters) };
    const errors = validateResolvedParams(pack, resolved);
    if (errors.length) throw new RuleEngineError("parameter_invalid", "Parameters make rule " + rule.id + " invalid: " + errors.map(e => e.path + " " + e.message).join("; "), errors);
    tally.checked = 0; tally.unknown = 0; tally.skipped = 0;
    const raw = blocks[rule.block](resolved, ctx);
    if (sem.v13) coverage[rule.id] = ruleCoverage(rule, raw, tally, normalized);
    for (const f of raw) {
      findings.push({
        ruleId: rule.id, block: rule.block, severity: f.severity ?? rule.severity, dataset: rule.dataset, rows: f.rows, key: f.key ?? null,
        observed: f.observed, expected: f.expected, messageKey: pack.id + ":" + rule.id,
        params: { ...f.params, dataset: rule.dataset, key: f.key ?? "", rows: f.rows.join(", ") }
      });
    }
  }
  findings.sort(compareFindings);
  const bySeverity = { error: 0, warning: 0, info: 0 }, byRule = sem.v13 ? new Map() : {};
  for (const f of findings) {
    bySeverity[f.severity]++;
    if (sem.v13) byRule.set(f.ruleId, (byRule.get(f.ruleId) || 0) + 1); else byRule[f.ruleId] = (byRule[f.ruleId] || 0) + 1;
  }
  const packHash = canonicalPackHash(pack), inputDigests = Object.fromEntries(pack.datasets.map(d => [d.id, inputDigest(normalized[d.id], sem)]));
  const summary = {
    total: findings.length, bySeverity, byRule: Object.fromEntries([...(sem.v13 ? byRule.entries() : Object.entries(byRule))].sort(([a], [b]) => compareText(a, b))),
    rulesEvaluated: pack.rules.length, rowsByDataset: Object.fromEntries(pack.datasets.map(d => [d.id, normalized[d.id].rows.length]))
  };
  if (sem.v13) summary.coverage = runCoverage(pack, coverage, normalized);
  const resultDigest = sha256Hex(canonicalJson({ engineVersion, packHash, runDate, parameters, inputDigests, findings }));
  return { engineVersion, packHash, runDate, parameters, inputDigests, findings, summary, resultDigest };
}

/** Datasets a rule reads: its own and every `with` / requirements / supplies / min_from table. */
function ruleDatasets(rule) {
  const p = rule.params || {}, ids = [rule.dataset, p.with, p.requirements?.dataset, p.supplies?.dataset, p.min_from?.dataset].filter(x => typeof x === "string");
  return [...new Set(ids)].sort(compareText);
}
/**
 * 1.3.0 coverage of one rule: status "not_run" (a column it needs is not mapped), "not_applicable" (it reads an optional column the file
 * does not have: nothing to check, by the pack's own definition), "no_data" (one of its tables has no rows), "incomplete" (some
 * subjects could not be judged: unreadable or contradictory input), else "complete". checked / not_checked count rows or groups.
 */
function ruleCoverage(rule, raw, tally, tables) {
  const empty = ruleDatasets(rule).filter(id => !tables[id].rows.length);
  const notRun = raw.some(f => Array.isArray(f.observed?.missing_columns));
  const status = notRun ? "not_run" : tally.skipped ? "not_applicable" : empty.length ? "no_data" : tally.unknown ? "incomplete" : "complete";
  return { status, checked: tally.checked, not_checked: tally.unknown, ...(empty.length ? { empty_datasets: empty } : {}) };
}
/** Run status: "no_data" when every table is empty, "incomplete" when any rule is not complete (not_applicable counts as complete), else "complete". */
function runCoverage(pack, byRule, tables) {
  const emptyDatasets = pack.datasets.map(d => d.id).filter(id => !tables[id].rows.length);
  const rules = Object.fromEntries(Object.entries(byRule).sort(([a], [b]) => compareText(a, b)));
  const counts = { complete: 0, incomplete: 0, not_run: 0, no_data: 0, not_applicable: 0 };
  for (const c of Object.values(rules)) counts[c.status]++;
  const status = emptyDatasets.length === pack.datasets.length ? "no_data" : counts.complete + counts.not_applicable === pack.rules.length ? "complete" : "incomplete";
  return { status, rules: counts, emptyDatasets, byRule: rules };
}

const INCOMPLETE = {
  unreadable_amount: { ru: "{value}: суммы не сверены — часть значений не удалось прочитать (строки {with_rows})", kk: "{value}: сомалар салыстырылмады — мәндердің бір бөлігі оқылмады (жолдар {with_rows})", en: "{value}: amounts not reconciled — some values could not be read (rows {with_rows})" },
  unreadable_record: { ru: "{value}: вывод не сделан — запись в строках {with_rows} не удалось прочитать, она может быть решающей", kk: "{value}: қорытынды жасалмады — {with_rows} жолдағы жазба оқылмады, ол шешуші болуы мүмкін", en: "{value}: no conclusion — the record in rows {with_rows} could not be read and may be the deciding one" },
  missing_operand: { ru: "Расчёт не проверен: не заполнено или не прочитано одно из значений", kk: "Есеп тексерілмеді: мәндердің бірі толтырылмаған немесе оқылмаған", en: "Calculation not checked: one of the values is empty or unreadable" },
  division_by_zero: { ru: "Расчёт не проверен: деление на ноль", kk: "Есеп тексерілмеді: нөлге бөлу", en: "Calculation not checked: division by zero" },
};
const CONFLICT = { ru: "{value}: противоречивые записи на одну дату ({picked}, строки {with_rows}) — какая верна, по данным не определить", kk: "{value}: бір күнге қарама-қайшы жазбалар ({picked}, жолдар {with_rows}) — қайсысы дұрыс екенін деректерден анықтау мүмкін емес", en: "{value}: contradictory records for the same date ({picked}, rows {with_rows}) — the data does not say which one holds" };
const UNKNOWN_ISSUE = { ru: "СИЗ «{item}»: выдачу не проверить — в строках {with_rows} не прочитаны дата, количество или срок носки", kk: "ЖҚҚ «{item}»: беруді тексеру мүмкін емес — {with_rows} жолдарда күні, саны немесе тозу мерзімі оқылмады", en: "PPE \"{item}\": issue cannot be checked — date, quantity or wear period unreadable in rows {with_rows}" };
const UNNAMED = { ru: "Ячейки без заголовка столбца: {value}. Эти данные не проверены — добавьте заголовок или удалите их", kk: "Баған тақырыбы жоқ ұяшықтар: {value}. Бұл деректер тексерілмеді — тақырып қосыңыз немесе жойыңыз", en: "Cells without a column header: {value}. This data was not checked — add a header or remove it" };
const fill = (text, params) => text.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(params, k) ? String(params[k]) : m));
const OUT_OF_RANGE = { ru: "Дата {value} вне поддерживаемого диапазона (1000–9999 гг.): строка не проверена", kk: "{value} күні қолдау көрсетілетін ауқымнан тыс (1000–9999 ж.): жол тексерілмеді", en: "Date {value} is outside the supported range (years 1000–9999): the row was not checked" };
const WEAR_NOT_CHECKED = { ru: "В таблице нет столбца {column}: сроки носки не проверены, проверено только количество", kk: "Кестеде {column} бағаны жоқ: тозу мерзімдері тексерілмеді, тек саны тексерілді", en: "The table has no column {column}: wear periods were not checked, only quantities" };
const MISSING_COLUMNS = { ru: "В загруженной таблице нет столбца: {column}. Проверка не выполнена", kk: "Жүктелген кестеде баған жоқ: {column}. Тексеру орындалмады", en: "The uploaded table has no column {column}. The check was not run" };
/** Message text of a finding in "ru" | "kk" | "en"; {placeholders} are filled from finding.params, unknown ones stay as written. */
function renderMessage(pack, finding, lang) {
  const rule = pack.rules.find(r => r.id === finding.ruleId);
  if (!rule || !rule.message[lang]) throw new RuleEngineError("unknown_message", "No message for " + finding.ruleId + "/" + lang);
  // A rule that could not run (column not mapped) has none of its own placeholders: say so instead of showing "{due}".
  if (Array.isArray(finding.observed?.missing_columns)) return MISSING_COLUMNS[lang].replace("{column}", finding.observed.missing_columns.join(", "));
  if (finding.observed?.kind === "date_out_of_range") return OUT_OF_RANGE[lang].replace("{value}", String(finding.observed.date));
  if (finding.observed?.kind === "wear_life_not_checked") return WEAR_NOT_CHECKED[lang].replace("{column}", String(finding.observed.column));
  if (finding.observed?.kind === "incomplete" && INCOMPLETE[finding.observed.reason]) return fill(INCOMPLETE[finding.observed.reason][lang], finding.params);
  if (finding.observed?.kind === "conflicting_records") return fill(CONFLICT[lang], finding.params);
  if (finding.block === "entitlement_coverage" && finding.severity === "warning" && Array.isArray(finding.observed?.unknown_rows)) return fill(UNKNOWN_ISSUE[lang], finding.params);
  if (finding.observed?.error === "unnamed_column") return fill(UNNAMED[lang], finding.params);
  return fill(rule.message[lang], localTerms(finding.params, lang));
}
const TERM_UNITS = { ru: { days: "дн.", months: "мес." }, kk: { days: "күн", months: "ай" }, en: { days: "days", months: "months" } };
/** {interval} / {window} ("5 days") in the reader's language ("5 дн."); the stored params stay as they are. */
function localTerms(params, lang) {
  const out = { ...params };
  for (const k of ["interval", "window"]) {
    const m = typeof out[k] === "string" && /^(\d+) (days|months)$/.exec(out[k]);
    if (m) out[k] = m[1] + " " + TERM_UNITS[lang][m[2]];
  }
  return out;
}

module.exports = { ENGINE_VERSION, SUPPORTED_VERSIONS, SEMANTICS, RuleEngineError, evaluate, renderMessage, tableOptions };
