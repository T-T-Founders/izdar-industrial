"use strict";
/** Strict rule-pack validation. Unknown fields or blocks are errors with a JSON path; nothing is silently ignored. */
const { canonicalJson, sha256Hex } = require("./canonical.cjs");
const { COLUMN_TYPES, DECIMAL_MODES, parseValue } = require("./table.cjs");

const BLOCKS = ["required", "type", "range", "pattern", "unique", "date_order", "within_interval", "expires_within", "when_then", "lookup_exists", "lookup_missing", "reconcile", "aggregate_equals", "count_at_least", "latest_due", "lookup_pick", "entitlement_coverage", "expression"];
const SEVERITIES = ["error", "warning", "info"];
const LANGS = ["ru", "kk", "en"];
const ID_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$/;
const NUMERIC = ["number", "integer"], DATEISH = ["date", "datetime"], ORDERED = ["number", "integer", "date", "datetime"];
const OPS = ["eq", "ne", "in", "not_in", "empty", "not_empty", "gt", "gte", "lt", "lte", "matches"];

const isObj = v => v !== null && typeof v === "object" && !Array.isArray(v);
const isParamRef = v => isObj(v) && Object.keys(v).length === 1 && typeof v.$param === "string";

class Ctx {
  constructor(errors, datasets, parameters) { this.errors = errors; this.datasets = datasets; this.parameters = parameters; }
  err(path, message) { this.errors.push({ path, message }); }
  strict(obj, path, required, optional) {
    if (!isObj(obj)) { this.err(path, "must be an object"); return false; }
    let ok = true;
    for (const k of required) if (!(k in obj)) { this.err(path + "." + k, "is required"); ok = false; }
    for (const k of Object.keys(obj)) if (!required.includes(k) && !optional.includes(k)) { this.err(path + "." + k, "unknown field"); ok = false; }
    return ok;
  }
  i18n(v, path) {
    if (!this.strict(v, path, LANGS, [])) return;
    for (const l of LANGS) if (typeof v[l] !== "string" || !v[l].trim()) this.err(path + "." + l, "must be a non-empty string");
  }
  id(v, path) { if (typeof v !== "string" || !ID_RE.test(v)) { this.err(path, "must match " + ID_RE); return false; } return true; }
  /** Finds a column; reports an error when the dataset or the column does not exist. */
  column(datasetId, id, path, types) {
    const ds = this.datasets.get(datasetId);
    if (!ds) return null;
    const col = typeof id === "string" ? ds.cols.get(id) : undefined;
    if (!col) { this.err(path, "unknown column " + JSON.stringify(id) + " in dataset " + datasetId); return null; }
    if (types && !types.includes(col.type)) { this.err(path, "column " + id + " has type " + col.type + ", expected one of " + types.join("/")); return null; }
    return col;
  }
  columns(datasetId, list, path, { types, min = 1 } = {}) {
    if (!Array.isArray(list) || list.length < min) { this.err(path, min ? "must be a non-empty array of column ids" : "must be an array of column ids"); return []; }
    if (new Set(list).size !== list.length) this.err(path, "duplicate column ids");
    return list.map((id, i) => this.column(datasetId, id, path + "[" + i + "]", types));
  }
  dataset(id, path) { if (typeof id !== "string" || !this.datasets.has(id)) { this.err(path, "unknown dataset " + JSON.stringify(id)); return false; } return true; }
  /** Numeric slot: literal or {"$param": name} whose default is a number satisfying the same constraints. */
  num(v, path, { int = false, min = 0 } = {}) {
    const ok = x => typeof x === "number" && Number.isFinite(x) && x >= min && (!int || Number.isInteger(x));
    const what = (int ? "integer" : "number") + " >= " + min;
    if (isParamRef(v)) {
      const p = this.parameters && this.parameters[v.$param];
      if (!p) this.err(path, "unknown parameter " + JSON.stringify(v.$param));
      else if (!ok(p.default)) this.err(path, "parameter " + v.$param + " default must be " + what);
    } else if (!ok(v)) this.err(path, "must be " + what + (this.parameters ? " or {\"$param\": name}" : ""));
  }
  /** Literal compared with a column of the given definition (range bounds, condition values). */
  literal(col, v, path) {
    if (isParamRef(v)) {
      const p = this.parameters && this.parameters[v.$param];
      if (!p) { this.err(path, "unknown parameter " + JSON.stringify(v.$param)); return; }
      v = p.default;
    }
    if (!col) return;
    let ok;
    if (NUMERIC.includes(col.type)) ok = typeof v === "number" && Number.isFinite(v) && (col.type === "number" || Number.isInteger(v));
    else if (col.type === "bool") ok = typeof v === "boolean";
    else if (typeof v === "string" && ["date", "datetime", "enum"].includes(col.type)) ok = parseValue(col, v).ok;
    else ok = col.type === "string" && typeof v === "string";
    if (!ok) this.err(path, "is not a valid " + col.type + " literal for column " + col.id);
  }
  interval(v, path, minValue = 0) {
    if (!this.strict(v, path, ["value", "unit"], [])) return;
    this.num(v.value, path + ".value", { int: true, min: minValue });
    if (v.unit !== "days" && v.unit !== "months") this.err(path + ".unit", 'must be "days" or "months"');
  }
  reference(v, ds, path) {
    if (v === undefined || v === "run_date") return;
    if (this.strict(v, path, ["column"], [])) this.column(ds, v.column, path + ".column", ["date"]);
  }
  condition(c, ds, path, depth = 0) {
    if (!isObj(c)) { this.err(path, "must be an object"); return; }
    if (depth > 8) { this.err(path, "condition nesting too deep"); return; }
    if ("all" in c || "any" in c) {
      const k = "all" in c ? "all" : "any";
      if (this.strict(c, path, [k], [])) {
        if (!Array.isArray(c[k]) || !c[k].length) this.err(path + "." + k, "must be a non-empty array");
        else c[k].forEach((x, i) => this.condition(x, ds, path + "." + k + "[" + i + "]", depth + 1));
      }
      return;
    }
    if (!this.strict(c, path, ["column", "op"], ["value", "values"])) return;
    const col = this.column(ds, c.column, path + ".column");
    if (!OPS.includes(c.op)) { this.err(path + ".op", "must be one of " + OPS.join("/")); return; }
    const wantsValue = ["eq", "ne", "gt", "gte", "lt", "lte", "matches"].includes(c.op), wantsValues = c.op === "in" || c.op === "not_in";
    if (wantsValue !== ("value" in c)) this.err(path + ".value", wantsValue ? "is required for op " + c.op : "not allowed for op " + c.op);
    if (wantsValues !== ("values" in c)) this.err(path + ".values", wantsValues ? "is required for op " + c.op : "not allowed for op " + c.op);
    if (col && ["gt", "gte", "lt", "lte"].includes(c.op) && !ORDERED.includes(col.type)) this.err(path + ".op", c.op + " needs an ordered column type");
    if (c.op === "matches") {
      if (col && !["string", "enum"].includes(col.type)) this.err(path + ".column", "matches needs a string or enum column");
      this.regex(c.value, undefined, path + ".value");
    } else if (wantsValue && "value" in c) this.literal(col, c.value, path + ".value");
    if (wantsValues && "values" in c) {
      if (!Array.isArray(c.values) || !c.values.length) this.err(path + ".values", "must be a non-empty array");
      else c.values.forEach((x, i) => this.literal(col, x, path + ".values[" + i + "]"));
    }
  }
  regex(source, flags, path) {
    if (typeof source !== "string" || !source) { this.err(path, "must be a non-empty regular expression string"); return; }
    if (flags !== undefined && flags !== "" && flags !== "i") this.err(path.replace(/regex$/, "flags"), 'flags must be "" or "i"');
    try { new RegExp(source, "u" + (flags === "i" ? "i" : "")); } catch { this.err(path, "invalid regular expression"); }
  }
}

const TOL = ["abs_tolerance", "rel_tolerance"];
/** Per-block params validators. `ds` is the rule's dataset id. */
const PARAMS = {
  required(c, p, ds, path) {
    if (!c.strict(p, path, [], ["columns"])) return;
    if ("columns" in p) c.columns(ds, p.columns, path + ".columns");
  },
  type(c, p, ds, path) {
    if (!c.strict(p, path, [], ["columns"])) return;
    if ("columns" in p) c.columns(ds, p.columns, path + ".columns");
  },
  range(c, p, ds, path) {
    if (!c.strict(p, path, ["column"], ["min", "max"])) return;
    const col = c.column(ds, p.column, path + ".column", ORDERED);
    if (!("min" in p) && !("max" in p)) c.err(path, "needs min and/or max");
    for (const k of ["min", "max"]) if (k in p) c.literal(col, p[k], path + "." + k);
  },
  pattern(c, p, ds, path) {
    if (!c.strict(p, path, ["column", "regex"], ["flags"])) return;
    c.column(ds, p.column, path + ".column", ["string", "enum"]);
    c.regex(p.regex, p.flags, path + ".regex");
  },
  unique(c, p, ds, path) {
    if (c.strict(p, path, ["columns"], [])) c.columns(ds, p.columns, path + ".columns");
  },
  date_order(c, p, ds, path) {
    if (!c.strict(p, path, ["first", "second"], ["allow_equal"])) return;
    const a = c.column(ds, p.first, path + ".first", DATEISH), b = c.column(ds, p.second, path + ".second", DATEISH);
    if (a && b && a.type !== b.type) c.err(path, "first and second must have the same type");
    if ("allow_equal" in p && typeof p.allow_equal !== "boolean") c.err(path + ".allow_equal", "must be boolean");
  },
  within_interval(c, p, ds, path) {
    if (!c.strict(p, path, ["date", "interval"], ["reference"])) return;
    c.column(ds, p.date, path + ".date", ["date"]);
    c.interval(p.interval, path + ".interval");
    c.reference(p.reference, ds, path + ".reference");
  },
  expires_within(c, p, ds, path) {
    if (!c.strict(p, path, ["date", "window"], ["valid_for", "reference", "include_expired"])) return;
    c.column(ds, p.date, path + ".date", ["date"]);
    c.interval(p.window, path + ".window");
    if ("valid_for" in p) c.interval(p.valid_for, path + ".valid_for");
    c.reference(p.reference, ds, path + ".reference");
    if ("include_expired" in p && typeof p.include_expired !== "boolean") c.err(path + ".include_expired", "must be boolean");
  },
  when_then(c, p, ds, path) {
    if (!c.strict(p, path, ["when", "then"], [])) return;
    c.condition(p.when, ds, path + ".when");
    if (Array.isArray(p.then)) { if (!p.then.length) c.err(path + ".then", "must not be empty"); p.then.forEach((x, i) => c.condition(x, ds, path + ".then[" + i + "]")); }
    else c.condition(p.then, ds, path + ".then");
  },
  lookup_exists(c, p, ds, path) { lookup(c, p, ds, path); },
  lookup_missing(c, p, ds, path) { lookup(c, p, ds, path); },
  reconcile(c, p, ds, path) {
    if (!c.strict(p, path, ["key", "with", "with_key"], ["compare", "unmatched"])) return;
    if (!c.dataset(p.with, path + ".with")) return;
    const a = c.columns(ds, p.key, path + ".key"), b = c.columns(p.with, p.with_key, path + ".with_key");
    if (Array.isArray(p.key) && Array.isArray(p.with_key) && p.key.length !== p.with_key.length) c.err(path + ".with_key", "must have as many columns as key");
    void a; void b;
    if ("unmatched" in p && !["both", "a_only", "b_only", "none"].includes(p.unmatched)) c.err(path + ".unmatched", "must be both/a_only/b_only/none");
    if ("compare" in p) {
      if (!Array.isArray(p.compare)) { c.err(path + ".compare", "must be an array"); return; }
      p.compare.forEach((x, i) => {
        const q = path + ".compare[" + i + "]";
        if (!c.strict(x, q, ["column", "with_column"], TOL)) return;
        c.column(ds, x.column, q + ".column", NUMERIC); c.column(p.with, x.with_column, q + ".with_column", NUMERIC);
        for (const t of TOL) if (t in x) c.num(x[t], q + "." + t);
      });
    }
  },
  aggregate_equals(c, p, ds, path) {
    if (!c.strict(p, path, ["group_by", "value", "with", "with_group_by", "with_value"], TOL)) return;
    if (!c.dataset(p.with, path + ".with")) return;
    c.columns(ds, p.group_by, path + ".group_by", { min: 0 }); c.columns(p.with, p.with_group_by, path + ".with_group_by", { min: 0 });
    if (Array.isArray(p.group_by) && Array.isArray(p.with_group_by) && p.group_by.length !== p.with_group_by.length) c.err(path + ".with_group_by", "must have as many columns as group_by");
    c.column(ds, p.value, path + ".value", NUMERIC); c.column(p.with, p.with_value, path + ".with_value", NUMERIC);
    for (const t of TOL) if (t in p) c.num(p[t], path + "." + t);
  },
  count_at_least(c, p, ds, path) {
    if (!c.strict(p, path, ["group_by"], ["min", "min_from", "where"])) return;
    c.columns(ds, p.group_by, path + ".group_by", { min: 0 });
    if (("min" in p) === ("min_from" in p)) c.err(path, "needs exactly one of min / min_from");
    if ("min" in p) c.num(p.min, path + ".min");
    if ("min_from" in p) {
      const m = p.min_from, q = path + ".min_from";
      if (c.strict(m, q, ["dataset", "key", "column"], []) && c.dataset(m.dataset, q + ".dataset")) {
        c.columns(m.dataset, m.key, q + ".key", { min: 0 }); c.column(m.dataset, m.column, q + ".column", NUMERIC);
        if (Array.isArray(m.key) && Array.isArray(p.group_by) && m.key.length !== p.group_by.length) c.err(q + ".key", "must have as many columns as group_by");
      }
    }
    if ("where" in p) c.condition(p.where, ds, path + ".where");
  }
};
const COMPARE_OPS = ["eq", "ne", "lt", "lte", "gt", "gte"];
PARAMS.latest_due = function latestDue(c, p, ds, path) {
  if (!c.strict(p, path, ["key", "with", "with_key", "date", "interval"], ["window", "due_column", "where", "with_where", "start", "grace", "report", "exclude_future"])) return;
  if (!c.dataset(p.with, path + ".with")) return;
  c.columns(ds, p.key, path + ".key"); c.columns(p.with, p.with_key, path + ".with_key");
  if (Array.isArray(p.key) && Array.isArray(p.with_key) && p.key.length !== p.with_key.length) c.err(path + ".with_key", "must have as many columns as key");
  c.column(p.with, p.date, path + ".date", ["date"]);
  c.interval(p.interval, path + ".interval");
  if ("window" in p) c.interval(p.window, path + ".window");
  if ("due_column" in p) c.column(p.with, p.due_column, path + ".due_column", ["date"]);
  if ("where" in p) c.condition(p.where, ds, path + ".where");
  if ("with_where" in p) c.condition(p.with_where, p.with, path + ".with_where");
  if (("start" in p) !== ("grace" in p)) c.err(path, "start and grace go together");
  if ("start" in p && "grace" in p) { c.column(ds, p.start, path + ".start", ["date"]); c.interval(p.grace, path + ".grace"); }
  if ("window" in p && ("start" in p || p.report !== undefined)) c.err(path, "window (expiring mode) cannot be combined with start/grace or report");
  if ("report" in p && !["both", "missing", "overdue"].includes(p.report)) c.err(path + ".report", "must be both/missing/overdue");
  if ("exclude_future" in p && typeof p.exclude_future !== "boolean") c.err(path + ".exclude_future", "must be true or false");
};
PARAMS.lookup_pick = function lookupPickParams(c, p, ds, path) {
  if (!c.strict(p, path, ["key", "with", "with_key", "pick"], ["where", "with_where", "then", "compare", "exclude_future"])) return;
  if (!c.dataset(p.with, path + ".with")) return;
  c.columns(ds, p.key, path + ".key"); c.columns(p.with, p.with_key, path + ".with_key");
  if (Array.isArray(p.key) && Array.isArray(p.with_key) && p.key.length !== p.with_key.length) c.err(path + ".with_key", "must have as many columns as key");
  if (c.strict(p.pick, path + ".pick", ["column", "which"], [])) {
    c.column(p.with, p.pick.column, path + ".pick.column", ORDERED);
    if (p.pick.which !== "earliest" && p.pick.which !== "latest") c.err(path + ".pick.which", "must be earliest or latest");
    if (p.exclude_future === true) c.column(p.with, p.pick.column, path + ".exclude_future", ["date"]);
  }
  if ("exclude_future" in p && typeof p.exclude_future !== "boolean") c.err(path + ".exclude_future", "must be true or false");
  if ("where" in p) c.condition(p.where, ds, path + ".where");
  if ("with_where" in p) c.condition(p.with_where, p.with, path + ".with_where");
  if (!("then" in p) && !("compare" in p)) c.err(path, "needs then and/or compare");
  if ("then" in p) c.condition(p.then, p.with, path + ".then");
  if ("compare" in p && c.strict(p.compare, path + ".compare", ["with_column", "op", "column"], [])) {
    // Text columns (string/enum) may be compared for equality only (eq/ne); ordering needs numbers or dates.
    const text = ["eq", "ne"].includes(p.compare.op) ? ["string"] : [];
    const a = c.column(ds, p.compare.column, path + ".compare.column", [...ORDERED, ...text]), b = c.column(p.with, p.compare.with_column, path + ".compare.with_column", [...ORDERED, ...text]);
    if (!COMPARE_OPS.includes(p.compare.op)) c.err(path + ".compare.op", "must be one of " + COMPARE_OPS.join("/"));
    const family = col => (NUMERIC.includes(col.type) ? "number" : col.type);
    if (a && b && family(a) !== family(b)) c.err(path + ".compare", "columns must be both dates, both datetimes or both numeric");
  }
};
PARAMS.entitlement_coverage = function entitlementCoverageParams(c, p, ds, path) {
  if (!c.strict(p, path, ["key", "match", "requirements", "supplies"], ["where"])) return;
  c.columns(ds, p.key, path + ".key"); c.columns(ds, p.match, path + ".match");
  if ("where" in p) c.condition(p.where, ds, path + ".where");
  const req = p.requirements, sup = p.supplies;
  let reqOk = false, supOk = false;
  if (c.strict(req, path + ".requirements", ["dataset", "match", "item", "amount"], []) && c.dataset(req.dataset, path + ".requirements.dataset")) {
    c.columns(req.dataset, req.match, path + ".requirements.match"); c.columns(req.dataset, req.item, path + ".requirements.item");
    c.column(req.dataset, req.amount, path + ".requirements.amount", NUMERIC);
    reqOk = true;
  }
  if (c.strict(sup, path + ".supplies", ["dataset", "key", "item", "amount"], ["date", "valid_for", "exclude_future"]) && c.dataset(sup.dataset, path + ".supplies.dataset")) {
    c.columns(sup.dataset, sup.key, path + ".supplies.key"); c.columns(sup.dataset, sup.item, path + ".supplies.item");
    c.column(sup.dataset, sup.amount, path + ".supplies.amount", NUMERIC);
    if ("date" in sup) c.column(sup.dataset, sup.date, path + ".supplies.date", ["date"]);
    if ("valid_for" in sup && c.strict(sup.valid_for, path + ".supplies.valid_for", ["column", "unit"], [])) {
      c.column(sup.dataset, sup.valid_for.column, path + ".supplies.valid_for.column", ["integer"]);
      if (sup.valid_for.unit !== "days" && sup.valid_for.unit !== "months") c.err(path + ".supplies.valid_for.unit", 'must be "days" or "months"');
      if (!("date" in sup)) c.err(path + ".supplies.valid_for", "needs supplies.date");
    }
    if ("exclude_future" in sup && typeof sup.exclude_future !== "boolean") c.err(path + ".supplies.exclude_future", "must be true or false");
    if (sup.exclude_future === true && !("date" in sup)) c.err(path + ".supplies.exclude_future", "needs supplies.date");
    supOk = true;
  }
  if (reqOk && Array.isArray(p.match) && Array.isArray(req.match) && p.match.length !== req.match.length) c.err(path + ".requirements.match", "must have as many columns as match");
  if (supOk && Array.isArray(p.key) && Array.isArray(sup.key) && p.key.length !== sup.key.length) c.err(path + ".supplies.key", "must have as many columns as key");
  if (reqOk && supOk && Array.isArray(req.item) && Array.isArray(sup.item) && req.item.length !== sup.item.length) c.err(path + ".supplies.item", "must have as many columns as requirements.item");
};
/** expression (rules-engine-1.3.0): bounded arithmetic over numeric columns; at most 8 levels and 32 nodes per side. */
PARAMS.expression = function expressionParams(c, p, ds, path) {
  if (!c.strict(p, path, ["left", "right"], ["op", "where", ...TOL])) return;
  let nodes = 0;
  const node = (e, q, depth) => {
    if (++nodes > 32) { if (nodes === 33) c.err(q, "expression has more than 32 nodes"); return; }
    if (depth > 8) { c.err(q, "expression nesting too deep"); return; }
    if (!isObj(e)) { c.err(q, "must be an expression object"); return; }
    if ("column" in e) { if (c.strict(e, q, ["column"], [])) c.column(ds, e.column, q + ".column", NUMERIC); return; }
    if ("value" in e) { if (c.strict(e, q, ["value"], [])) c.num(e.value, q + ".value", { min: -Number.MAX_VALUE }); return; }
    const scale = () => { if (!Number.isInteger(e.scale) || e.scale < 0 || e.scale > 12) c.err(q + ".scale", "must be an integer 0..12"); };
    if ("round" in e) { if (c.strict(e, q, ["round", "scale"], [])) { scale(); node(e.round, q + ".round", depth + 1); } return; }
    const op = ["add", "sub", "mul", "div"].find(k => k in e);
    if (!op) { c.err(q, "must have one of column/value/add/sub/mul/div/round"); return; }
    if (!c.strict(e, q, [op], op === "div" ? ["scale"] : [])) return;
    if (op === "div") { if (!("scale" in e)) c.err(q + ".scale", "is required for div"); else scale(); }
    const args = e[op], two = op === "sub" || op === "div";
    if (!Array.isArray(args) || (two ? args.length !== 2 : args.length < 2)) { c.err(q + "." + op, two ? "must have exactly 2 operands" : "must have at least 2 operands"); return; }
    args.forEach((x, i) => node(x, q + "." + op + "[" + i + "]", depth + 1));
  };
  node(p.left, path + ".left", 0); nodes = 0; node(p.right, path + ".right", 0);
  if ("op" in p && !COMPARE_OPS.includes(p.op)) c.err(path + ".op", "must be one of " + COMPARE_OPS.join("/"));
  if ("where" in p) c.condition(p.where, ds, path + ".where");
  for (const t of TOL) if (t in p) { c.num(p[t], path + "." + t); if ("op" in p && !["eq", "ne"].includes(p.op)) c.err(path + "." + t, "only for op eq/ne"); }
};
function lookup(c, p, ds, path) {
  if (!c.strict(p, path, ["key", "with", "with_key"], ["where", "with_where"])) return;
  if (!c.dataset(p.with, path + ".with")) return;
  c.columns(ds, p.key, path + ".key"); c.columns(p.with, p.with_key, path + ".with_key");
  if (Array.isArray(p.key) && Array.isArray(p.with_key) && p.key.length !== p.with_key.length) c.err(path + ".with_key", "must have as many columns as key");
  if ("where" in p) c.condition(p.where, ds, path + ".where");
  if ("with_where" in p) c.condition(p.with_where, p.with, path + ".with_where");
}

function validateParameters(c, parameters) {
  if (parameters === undefined) return {};
  const out = {};
  if (!isObj(parameters)) { c.err("parameters", "must be an object"); return out; }
  for (const [name, def] of Object.entries(parameters)) {
    const path = "parameters." + name;
    if (!ID_RE.test(name)) { c.err(path, "invalid parameter name"); continue; }
    if (isObj(def) && "default" in def) out[name] = def; // keep it known so one bad field does not cascade into "unknown parameter"
    if (!c.strict(def, path, ["default"], ["configure", "title", "unit"])) continue;
    if (!(typeof def.default === "number" && Number.isFinite(def.default)) && typeof def.default !== "string" && typeof def.default !== "boolean") c.err(path + ".default", "must be a finite number, string or boolean");
    if ("configure" in def && typeof def.configure !== "boolean") c.err(path + ".configure", "must be boolean");
    if ("title" in def) c.i18n(def.title, path + ".title");
    if ("unit" in def && typeof def.unit !== "string") c.err(path + ".unit", "must be a string");
  }
  return out;
}

/** validatePack(pack) -> { ok, errors: [{ path, message }] }. Never throws. */
function validatePack(pack) {
  const errors = [], datasets = new Map();
  const c = new Ctx(errors, datasets, {});
  c.strict(pack, "$", ["id", "version", "title", "datasets", "rules"], ["schema", "description", "parameters", "decimal"]);
  if (!isObj(pack) || ["id", "version", "title", "datasets", "rules"].some(k => !(k in pack))) return { ok: false, errors }; // unknown extra fields are reported but do not stop the walk
  if (pack.schema !== undefined && pack.schema !== "izdar.rule-pack/1") c.err("$.schema", 'must be "izdar.rule-pack/1"');
  c.id(pack.id, "$.id");
  if (typeof pack.version !== "string" || !VERSION_RE.test(pack.version)) c.err("$.version", "must match " + VERSION_RE);
  c.i18n(pack.title, "$.title");
  if (pack.description !== undefined) c.i18n(pack.description, "$.description");
  if (pack.decimal !== undefined && !DECIMAL_MODES.includes(pack.decimal)) c.err("$.decimal", "must be one of " + DECIMAL_MODES.join("/"));
  c.parameters = validateParameters(c, pack.parameters);

  if (!Array.isArray(pack.datasets) || !pack.datasets.length) c.err("$.datasets", "must be a non-empty array");
  else pack.datasets.forEach((d, i) => {
    const path = "$.datasets[" + i + "]";
    if (!c.strict(d, path, ["id", "title", "columns"], ["key"])) return;
    if (c.id(d.id, path + ".id")) { if (datasets.has(d.id)) c.err(path + ".id", "duplicate dataset id"); }
    c.i18n(d.title, path + ".title");
    const cols = new Map();
    if (!Array.isArray(d.columns) || !d.columns.length) c.err(path + ".columns", "must be a non-empty array");
    else d.columns.forEach((col, j) => {
      const q = path + ".columns[" + j + "]";
      if (!c.strict(col, q, ["id", "title", "type"], ["required", "enum", "format", "decimal"])) return;
      if (c.id(col.id, q + ".id")) { if (cols.has(col.id)) c.err(q + ".id", "duplicate column id"); else cols.set(col.id, col); }
      c.i18n(col.title, q + ".title");
      if (!COLUMN_TYPES.includes(col.type)) c.err(q + ".type", "must be one of " + COLUMN_TYPES.join("/"));
      if ("required" in col && typeof col.required !== "boolean") c.err(q + ".required", "must be boolean");
      if (col.type === "enum") {
        if (!Array.isArray(col.enum) || !col.enum.length || col.enum.some(x => typeof x !== "string" || !x.trim() || x !== x.trim()) || new Set(col.enum).size !== col.enum.length) c.err(q + ".enum", "must be a non-empty array of unique trimmed strings");
      } else if ("enum" in col) c.err(q + ".enum", "only allowed for type enum");
      if ("decimal" in col) {
        if (col.type !== "number" && col.type !== "integer") c.err(q + ".decimal", "only allowed for number/integer");
        else if (!DECIMAL_MODES.includes(col.decimal)) c.err(q + ".decimal", "must be one of " + DECIMAL_MODES.join("/"));
      }
      if ("format" in col) {
        if (!DATEISH.includes(col.type)) c.err(q + ".format", "only allowed for date/datetime");
        else if (!["iso", "dmy", "any"].includes(col.format)) c.err(q + ".format", "must be iso/dmy/any");
      }
    });
    if (typeof d.id === "string" && !datasets.has(d.id)) datasets.set(d.id, { def: d, cols });
    if ("key" in d) {
      if (!Array.isArray(d.key) || !d.key.length) c.err(path + ".key", "must be a non-empty array of column ids");
      else d.key.forEach((k, j) => { if (!cols.has(k)) c.err(path + ".key[" + j + "]", "unknown column " + JSON.stringify(k)); });
    }
  });

  const ruleIds = new Set();
  if (!Array.isArray(pack.rules)) c.err("$.rules", "must be an array");
  else pack.rules.forEach((r, i) => {
    const path = "$.rules[" + i + "]";
    if (!c.strict(r, path, ["id", "block", "severity", "dataset", "params", "message"], ["source"])) return;
    if (c.id(r.id, path + ".id")) { if (ruleIds.has(r.id)) c.err(path + ".id", "duplicate rule id"); ruleIds.add(r.id); }
    if (!SEVERITIES.includes(r.severity)) c.err(path + ".severity", "must be one of " + SEVERITIES.join("/"));
    c.i18n(r.message, path + ".message");
    if ("source" in r && c.strict(r.source, path + ".source", ["citation", "verified"], ["url"])) {
      if (typeof r.source.citation !== "string" || !r.source.citation.trim()) c.err(path + ".source.citation", "must be a non-empty string");
      if (typeof r.source.verified !== "boolean") c.err(path + ".source.verified", "must be boolean");
      if ("url" in r.source && (typeof r.source.url !== "string" || !/^https:\/\//.test(r.source.url))) c.err(path + ".source.url", "must be an https URL");
    }
    if (!BLOCKS.includes(r.block)) { c.err(path + ".block", "unknown block " + JSON.stringify(r.block) + "; allowed: " + BLOCKS.join(", ")); return; }
    if (!c.dataset(r.dataset, path + ".dataset")) return;
    PARAMS[r.block](c, r.params, r.dataset, path + ".params");
  });
  return { ok: errors.length === 0, errors };
}

/** Validates the params of one rule AFTER {"$param"} references were substituted (parameter overrides). Returns [{path,message}]. */
function validateResolvedParams(pack, rule) {
  const datasets = new Map(pack.datasets.map(d => [d.id, { def: d, cols: new Map(d.columns.map(x => [x.id, x])) }]));
  const errors = [], c = new Ctx(errors, datasets, null);
  PARAMS[rule.block](c, rule.params, rule.dataset, "$.rules[" + rule.id + "].params");
  return errors;
}

/**
 * lintPack(pack) -> [{ path, message }]: meaning checks for a pack that is about to be installed (the structure must already be valid).
 * Kept apart from validatePack so that a pack already installed and run keeps validating and replaying exactly as before.
 * Flags: a range whose min is above its max; a message placeholder the rule's findings never fill; a rule id that is a JS object key
 * ("__proto__", "constructor", ...).
 */
const ENGINE_PLACEHOLDERS = ["dataset", "key", "rows", "value", "column", "kind", "reason", "with_rows"];
const BLOCK_PLACEHOLDERS = {
  required: ["column"], type: ["column", "value", "type", "error"], range: ["column", "value", "min", "max"], pattern: ["column", "value", "regex"],
  unique: ["column", "value", "count"], date_order: ["first", "second", "first_value", "second_value"],
  within_interval: ["column", "date", "due", "reference", "days_overdue", "interval"], expires_within: ["column", "expires_on", "reference", "days_left", "window"],
  when_then: ["column"], lookup_exists: ["value", "with"], lookup_missing: ["value", "with"],
  reconcile: ["column", "with_column", "with_rows", "value", "a", "b", "diff", "allowed", "with"], aggregate_equals: ["value", "sum", "with_sum", "diff", "allowed"],
  count_at_least: ["value", "count", "min"], latest_due: ["value", "kind", "latest", "due", "reference", "days_overdue", "days_left", "interval", "window", "picked"],
  lookup_pick: ["value", "kind", "with_row", "picked", "column", "with_column", "a_value", "b_value", "op"],
  entitlement_coverage: ["value", "kind", "item", "required", "valid", "expired"], expression: ["left", "right", "diff", "op", "value"],
};
/**
 * Why a pack regular expression could backtrack catastrophically, or null. JavaScript cannot interrupt a running
 * match, so a hostile pattern such as (a+)+$ would hang the import worker on one crafted cell. Conservative subset:
 * at most 256 characters, no back-references or lookaround, and no repeating quantifier (*, +, {n,} / {n,m}) applied
 * to a group that itself repeats or alternates. "(kg|t)?" and "^\\d{12}$" are fine; "(a+)+", "(a|aa)*" are not.
 */
const REGEX_LIMIT = 256;
function unsafeRegex(source) {
  if (source.length > REGEX_LIMIT) return "regular expression longer than " + REGEX_LIMIT + " characters";
  if (/\\(?:[1-9]|k<)/.test(source)) return "back-references are not allowed";
  if (/\(\?<?[=!]/.test(source)) return "lookaround is not allowed";
  const groups = [{ risky: false }];
  let lastGroup = null, i = 0;
  // A quantifier at `at` that repeats (more than once); returns [repeats, length] or null.
  const quantifier = at => {
    const ch = source[at];
    if (ch === "*" || ch === "+") return [true, 1];
    if (ch === "?") return [false, 1];
    if (ch === "{") {
      const m = /^\{(\d+)(,(\d*))?\}/.exec(source.slice(at));
      if (!m) return null;
      const repeats = m[2] !== undefined && (m[3] === "" || Number(m[3]) > 1) || (m[2] === undefined && Number(m[1]) > 1);
      return [repeats, m[0].length];
    }
    return null;
  };
  while (i < source.length) {
    const ch = source[i];
    if (ch === "\\") { i += 2; lastGroup = null; continue; }
    if (ch === "[") {
      i++;
      while (i < source.length && source[i] !== "]") i += source[i] === "\\" ? 2 : 1;
      i++; lastGroup = null; continue;
    }
    if (ch === "(") {
      groups.push({ risky: false });
      i++;
      if (source[i] === "?") { const m = /^\?(?::|<[A-Za-z_][A-Za-z0-9_]*>)/.exec(source.slice(i)); i += m ? m[0].length : 1; }
      lastGroup = null; continue;
    }
    if (ch === ")") {
      // A risky group directly inside this one (e.g. the inner group of "((a+))+") makes it risky too.
      if (lastGroup && lastGroup.risky) groups[groups.length - 1].risky = true;
      lastGroup = groups.length > 1 ? groups.pop() : null;
      i++; continue;
    }
    if (ch === "|") { groups[groups.length - 1].risky = true; i++; lastGroup = null; continue; }
    const q = quantifier(i);
    if (q) {
      const [repeats, length] = q;
      if (repeats) {
        if (lastGroup && lastGroup.risky) return "nested repetition (for example (a+)+ or (a|b)*) is not allowed";
        groups[groups.length - 1].risky = true;
      }
      // An inner quantifier (or alternation) makes every enclosing group risky.
      if (lastGroup && lastGroup.risky) groups[groups.length - 1].risky = true;
      i += length;
      if (source[i] === "?") i++; // lazy
      lastGroup = null; continue;
    }
    if (lastGroup && lastGroup.risky) groups[groups.length - 1].risky = true;
    lastGroup = null; i++;
  }
  return null;
}
/** Every regular expression of a rule: params.regex (pattern) and the value of each "matches" condition. */
function ruleRegexes(node, path, out = []) {
  if (Array.isArray(node)) node.forEach((x, i) => ruleRegexes(x, path + "[" + i + "]", out));
  else if (node && typeof node === "object") {
    for (const [k, v] of Object.entries(node)) {
      if (k === "regex" && typeof v === "string") out.push([path + ".regex", v]);
      else if (k === "value" && node.op === "matches" && typeof v === "string") out.push([path + ".value", v]);
      else ruleRegexes(v, path + "." + k, out);
    }
  }
  return out;
}
function lintPack(pack) {
  const out = [];
  for (const [i, r] of (pack.rules || []).entries()) {
    const path = "$.rules[" + i + "]";
    for (const [where, source] of ruleRegexes(r.params, path + ".params")) {
      const problem = unsafeRegex(source);
      if (problem) out.push({ path: where, message: problem });
    }
    if (Object.prototype.hasOwnProperty.call(Object.prototype, r.id) || r.id === "__proto__") out.push({ path: path + ".id", message: "reserved name" });
    if (r.block === "range") {
      const resolve = v => (isParamRef(v) ? pack.parameters?.[v.$param]?.default : v);
      const lo = resolve(r.params.min), hi = resolve(r.params.max);
      if (lo !== undefined && hi !== undefined && lo > hi) out.push({ path: path + ".params", message: "min is greater than max" });
    }
    const known = new Set([...ENGINE_PLACEHOLDERS, ...(BLOCK_PLACEHOLDERS[r.block] || [])]);
    for (const lang of LANGS) {
      for (const m of String(r.message?.[lang] ?? "").matchAll(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) if (!known.has(m[1])) out.push({ path: path + ".message." + lang, message: "unknown placeholder {" + m[1] + "}" });
    }
  }
  return out;
}

class PackError extends Error {
  constructor(errors) { super("Invalid rule pack: " + errors.map(e => e.path + " " + e.message).join("; ")); this.name = "PackError"; this.errors = errors; }
}
function assertValidPack(pack) { const r = validatePack(pack); if (!r.ok) throw new PackError(r.errors); return pack; }
/** sha256 of canonical JSON (sorted keys, no whitespace) of the whole pack. */
const canonicalPackHash = pack => sha256Hex(canonicalJson(pack));

module.exports = { BLOCKS, SEVERITIES, lintPack, unsafeRegex, validatePack, assertValidPack, validateResolvedParams, canonicalPackHash, PackError, isParamRef };
