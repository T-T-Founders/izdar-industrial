"use strict";
/**
 * Deterministic rule-pack evaluation. Same pack + tables + runDate + parameters + ENGINE_VERSION => byte-identical
 * findings and resultDigest. Any behaviour change (a block, parsing, ordering, digest layout) MUST bump ENGINE_VERSION.
 */
const { canonicalJson, sha256Hex, compareText } = require("./canonical.cjs");
const { validatePack, validateResolvedParams, canonicalPackHash, PackError, isParamRef } = require("./pack-schema.cjs");
const dates = require("./dates.cjs");
const blocks = require("./blocks.cjs");

/**
 * Resolver: every engine version this build can still evaluate, mapped to the behaviour profile of that version (read by blocks.cjs).
 * A profile is frozen once a run may have been stored with it: a behaviour change adds a flag and a NEW version, never edits an entry.
 * - rules-engine-1.0.0: phase-1 blocks + HSE blocks as first shipped (pickRow compares JS values, an unusable wear life aborts the run,
 *   no exclude_future option).
 * - rules-engine-1.1.0: pickRow orders numbers as exact decimals (exactPick); entitlement_coverage reports an unusable wear life as
 *   kind "invalid_wear_life" instead of aborting (invalidWearLife); latest_due / lookup_pick / entitlement_coverage.supplies accept
 *   exclude_future (excludeFuture).
 */
const ENGINES = Object.freeze({
  "rules-engine-1.0.0": Object.freeze({ exactPick: false, invalidWearLife: false, excludeFuture: false }),
  "rules-engine-1.1.0": Object.freeze({ exactPick: true, invalidWearLife: true, excludeFuture: true }),
});
/** The version new evaluations are computed and recorded with. */
const ENGINE_VERSION = "rules-engine-1.1.0";
const isSupportedEngine = version => typeof version === "string" && Object.hasOwn(ENGINES, version);
const SEVERITY_RANK = { error: 0, warning: 1, info: 2 };

class RuleEngineError extends Error {
  constructor(code, message, details) { super(message); this.name = "RuleEngineError"; this.code = code; this.details = details; }
}

function resolveEngine(version) {
  if (!isSupportedEngine(version)) throw new RuleEngineError("engine_version_unsupported", "Unknown engine version: " + String(version));
  return ENGINES[version];
}
/** Pack options a version did not know are refused under it (its validator rejected them as unknown fields), never silently ignored. */
function checkFeatures(pack, engine, version) {
  if (engine.excludeFuture) return;
  for (const rule of pack.rules) {
    const p = rule.params || {};
    if (Object.hasOwn(p, "exclude_future") || (p.supplies && Object.hasOwn(p.supplies, "exclude_future")))
      throw new RuleEngineError("engine_feature_unsupported", "Rule " + rule.id + " uses exclude_future, which " + version + " does not have");
  }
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
function inputDigest(table) {
  return sha256Hex(canonicalJson({ columns: [...table.present].sort(), mapping: table.mapping || {}, rows: table.rows.map(r => ({ row: r.row, raw: Object.fromEntries(Object.entries(r.raw).sort(([a], [b]) => compareText(a, b))) })) }));
}

function compareFindings(a, b) {
  return SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || compareText(a.ruleId, b.ruleId) || compareText(a.dataset, b.dataset)
    || (a.rows[0] ?? Number.MAX_SAFE_INTEGER) - (b.rows[0] ?? Number.MAX_SAFE_INTEGER) || compareText(a.key ?? "", b.key ?? "") || compareText(canonicalJson(a.observed), canonicalJson(b.observed)) || compareText(canonicalJson(a.rows), canonicalJson(b.rows));
}

/**
 * evaluate(pack, tables, { runDate: "YYYY-MM-DD", parameters, engineVersion? }) -> result. Throws RuleEngineError / PackError for unusable input only.
 * `engineVersion` (default ENGINE_VERSION) selects the behaviour through the resolver; replay passes the version a run recorded.
 */
function evaluate(pack, tables, options = {}) {
  const engineVersion = options.engineVersion ?? ENGINE_VERSION, engine = resolveEngine(engineVersion);
  const check = validatePack(pack);
  if (!check.ok) throw new PackError(check.errors);
  checkFeatures(pack, engine, engineVersion);
  const runDate = options.runDate;
  if (typeof runDate !== "string" || !dates.parseIso(runDate)) throw new RuleEngineError("invalid_run_date", "runDate must be an ISO date YYYY-MM-DD");
  const parameters = resolveParameters(pack, options.parameters ?? {}), normalized = normalizeTables(pack, tables);
  const ctx = { runDate, engine, table: id => normalized[id] };
  const findings = [];
  for (const rule of pack.rules) {
    const resolved = { ...rule, params: substitute(rule.params, parameters) };
    const errors = validateResolvedParams(pack, resolved);
    if (errors.length) throw new RuleEngineError("parameter_invalid", "Parameters make rule " + rule.id + " invalid: " + errors.map(e => e.path + " " + e.message).join("; "), errors);
    for (const f of blocks[rule.block](resolved, ctx)) {
      findings.push({
        ruleId: rule.id, block: rule.block, severity: rule.severity, dataset: rule.dataset, rows: f.rows, key: f.key ?? null,
        observed: f.observed, expected: f.expected, messageKey: pack.id + ":" + rule.id,
        params: { ...f.params, dataset: rule.dataset, key: f.key ?? "", rows: f.rows.join(", ") }
      });
    }
  }
  findings.sort(compareFindings);
  const bySeverity = { error: 0, warning: 0, info: 0 }, byRule = {};
  for (const f of findings) { bySeverity[f.severity]++; byRule[f.ruleId] = (byRule[f.ruleId] || 0) + 1; }
  const packHash = canonicalPackHash(pack), inputDigests = Object.fromEntries(pack.datasets.map(d => [d.id, inputDigest(normalized[d.id])]));
  const summary = {
    total: findings.length, bySeverity, byRule: Object.fromEntries(Object.entries(byRule).sort(([a], [b]) => compareText(a, b))),
    rulesEvaluated: pack.rules.length, rowsByDataset: Object.fromEntries(pack.datasets.map(d => [d.id, normalized[d.id].rows.length]))
  };
  const resultDigest = sha256Hex(canonicalJson({ engineVersion, packHash, runDate, parameters, inputDigests, findings }));
  return { engineVersion, packHash, runDate, parameters, inputDigests, findings, summary, resultDigest };
}

/** Message text of a finding in "ru" | "kk" | "en"; {placeholders} are filled from finding.params, unknown ones stay as written. */
function renderMessage(pack, finding, lang) {
  const rule = pack.rules.find(r => r.id === finding.ruleId);
  if (!rule || !rule.message[lang]) throw new RuleEngineError("unknown_message", "No message for " + finding.ruleId + "/" + lang);
  return rule.message[lang].replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(finding.params, k) ? String(finding.params[k]) : m));
}

module.exports = { ENGINE_VERSION, ENGINES, isSupportedEngine, RuleEngineError, evaluate, renderMessage };
