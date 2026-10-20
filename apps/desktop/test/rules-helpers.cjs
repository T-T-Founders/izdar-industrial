"use strict";
// Shared builders for the rule-engine tests (not a test file: the npm glob only runs *.test.cjs).
const { buildTable } = require("../src/rules/table.cjs");
const { evaluate, tableOptions } = require("../src/rules/engine.cjs");

const I18N = t => ({ ru: t, kk: t, en: t });
/** columns: { id: type | { type, enum, format, required } }  */
function dataset(id, columns, key) {
  const def = { id, title: I18N(id), columns: Object.entries(columns).map(([cid, spec]) => {
    const s = typeof spec === "string" ? { type: spec } : spec;
    return { id: cid, title: I18N(cid), ...s };
  }) };
  if (key) def.key = key;
  return def;
}
/** Table with identity mapping from an array of row objects (row numbers 2, 3, ...). */
function table(def, rows, mapping) {
  const m = mapping || Object.fromEntries(def.columns.map(c => [c.id, c.id]));
  const headers = def.columns.map(c => m[c.id]).filter(Boolean);
  return buildTable(def, { headers, rows }, m, tableOptions());
}
const rule = (id, block, dataset, params, severity = "error") => ({ id, block, severity, dataset, params, message: I18N(id + " {value}") });
function pack(datasets, rules, parameters) {
  return { id: "t", version: "1.0.0", title: I18N("t"), ...(parameters ? { parameters } : {}), datasets, rules };
}
/** Evaluates one rule over the given tables; returns findings. */
function run(datasets, tables, r, options = {}) {
  const p = pack(datasets, [r], options.defs);
  return evaluate(p, tables, { runDate: options.runDate || "2026-02-15", parameters: options.parameters, engineVersion: options.engineVersion });
}
module.exports = { I18N, dataset, table, rule, pack, run };
