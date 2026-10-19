"use strict";
/**
 * Rule block implementations. Each block is a pure function (rule, ctx) -> raw findings
 * { rows, key, observed, expected, params }.  ctx = { table(id), runDate }. rule.params are already
 * parameter-resolved and validated.  Findings are sorted/finished by the engine.
 */
const dates = require("./dates.cjs");
const dec = require("./decimal.cjs");
const { blank, parseValue } = require("./table.cjs");
const { compareText } = require("./canonical.cjs");

const SEP = "\u001f";
const show = parts => parts.join("|");

// ---- cell helpers ---------------------------------------------------------------------------------------------
const rawText = (r, c) => (blank(r.raw[c]) ? "" : String(r.raw[c]).trim());
/** Normalised text of a cell for matching/grouping, "" when blank, null when the cell holds an unparseable value. */
function norm(r, c) {
  if (r.dec[c] !== undefined) return r.dec[c];
  const v = r.values[c];
  if (v !== null && v !== undefined) return String(v);
  return blank(r.raw[c]) ? "" : null;
}
/** Key parts of a row or null when any part is blank/unparseable (such rows never match anything). */
function keyOf(r, cols) {
  const parts = [];
  for (const c of cols) { const t = norm(r, c); if (t === null || t === "") return null; parts.push(t); }
  return parts;
}
/** Group parts: blank/unparseable parts group together as "". */
const groupOf = (r, cols) => cols.map(c => norm(r, c) ?? "");
const rowKey = (table, r) => { const cols = table.key.filter(c => table.present.includes(c)); return cols.length ? show(cols.map(c => norm(r, c) ?? rawText(r, c))) : null; };
const decOf = (r, c) => (r.dec[c] === undefined ? null : dec.parseDecimal(r.dec[c]));
const rowNums = rows => rows.map(r => r.row).sort((a, b) => a - b);
const uniq = list => [...new Set(list)].sort();

function missingColumns(entries) {
  const miss = [];
  for (const [table, cols] of entries) for (const c of cols) if (!table.present.includes(c)) miss.push(table.datasetId + "." + c);
  if (!miss.length) return null;
  return [{ rows: [], key: null, observed: { missing_columns: uniq(miss) }, expected: "columns_mapped", params: { column: uniq(miss).join(", ") } }];
}

// ---- literals and conditions --------------------------------------------------------------------------------------
function literal(col, v) {
  if (typeof v === "number") return { value: v, dec: dec.fromNumber(v) };
  if (typeof v === "string" && (col.type === "date" || col.type === "datetime")) return { value: parseValue({ ...col, format: "any" }, v).value };
  return { value: v };
}
function cmpCell(r, c, col, lit) {
  if (lit.dec) { const d = decOf(r, c); return d ? dec.cmp(d, lit.dec) : null; }
  const v = r.values[c];
  if (v === null || v === undefined) return null;
  return v < lit.value ? -1 : v > lit.value ? 1 : 0;
}
const regexCache = new Map();
const regex = (source, flags = "") => { const k = flags + "/" + source; if (!regexCache.has(k)) regexCache.set(k, new RegExp(source, "u" + flags)); return regexCache.get(k); };

function holds(cond, r, table) {
  if (cond.all) return cond.all.every(x => holds(x, r, table));
  if (cond.any) return cond.any.some(x => holds(x, r, table));
  const c = cond.column, col = table.columns[c];
  if (!table.present.includes(c)) return false;
  const isBlank = blank(r.raw[c]);
  switch (cond.op) {
    case "empty": return isBlank;
    case "not_empty": return !isBlank;
    case "matches": return !isBlank && regex(cond.value).test(rawText(r, c));
    case "in": return cond.values.some(v => cmpCell(r, c, col, literal(col, v)) === 0);
    case "not_in": return !cond.values.some(v => cmpCell(r, c, col, literal(col, v)) === 0);
    default: {
      const k = cmpCell(r, c, col, literal(col, cond.value));
      switch (cond.op) {
        case "eq": return k === 0;
        case "ne": return k !== 0;
        case "gt": return k !== null && k > 0;
        case "gte": return k !== null && k >= 0;
        case "lt": return k !== null && k < 0;
        case "lte": return k !== null && k <= 0;
        default: return false;
      }
    }
  }
}
const conditionColumns = cond => (cond.all || cond.any ? (cond.all || cond.any).flatMap(conditionColumns) : [cond.column]);

// ---- row-level blocks ---------------------------------------------------------------------------------------------
function required(rule, ctx) {
  const t = ctx.table(rule.dataset);
  const cols = rule.params.columns || Object.values(t.columns).filter(c => c.required).map(c => c.id);
  const miss = missingColumns([[t, cols]]);
  if (miss) return miss;
  const out = [];
  for (const r of t.rows) {
    const empty = cols.filter(c => blank(r.raw[c]));
    if (empty.length) out.push({ rows: [r.row], key: rowKey(t, r), observed: { empty_columns: empty }, expected: "not_empty", params: { column: empty.join(", ") } });
  }
  return out;
}

function type(rule, ctx) {
  const t = ctx.table(rule.dataset), cols = rule.params.columns;
  if (cols) { const miss = missingColumns([[t, cols]]); if (miss) return miss; }
  const byRow = new Map(t.rows.map(r => [r.row, r]));
  return t.typeErrors.filter(e => e.column === null ? !cols : !cols || cols.includes(e.column)).map(e => ({
    rows: [e.row], key: byRow.has(e.row) ? rowKey(t, byRow.get(e.row)) : null,
    observed: { column: e.column, raw: e.raw, error: e.code }, expected: { type: e.expected }, params: { column: e.column ?? "", value: e.raw, type: e.expected, error: e.code }
  }));
}

function range(rule, ctx) {
  const t = ctx.table(rule.dataset), { column, min, max } = rule.params, col = t.columns[column];
  const miss = missingColumns([[t, [column]]]); if (miss) return miss;
  const lo = min === undefined ? null : literal(col, min), hi = max === undefined ? null : literal(col, max), out = [];
  for (const r of t.rows) {
    if (r.values[column] === null) continue;
    const below = lo && cmpCell(r, column, col, lo) < 0, above = hi && cmpCell(r, column, col, hi) > 0;
    if (below || above) {
      const shown = r.dec[column] ?? String(r.values[column]);
      out.push({ rows: [r.row], key: rowKey(t, r), observed: { column, value: shown }, expected: { min: lo ? String(lo.dec ? dec.toString(lo.dec) : lo.value) : null, max: hi ? String(hi.dec ? dec.toString(hi.dec) : hi.value) : null }, params: { column, value: shown, min: min ?? "", max: max ?? "" } });
    }
  }
  return out;
}

function pattern(rule, ctx) {
  const t = ctx.table(rule.dataset), { column, regex: source, flags } = rule.params;
  const miss = missingColumns([[t, [column]]]); if (miss) return miss;
  const re = regex(source, flags || ""), out = [];
  for (const r of t.rows) {
    if (blank(r.raw[column]) || r.values[column] === null) continue;
    const v = rawText(r, column);
    if (!re.test(v)) out.push({ rows: [r.row], key: rowKey(t, r), observed: { column, value: v }, expected: { regex: source }, params: { column, value: v, regex: source } });
  }
  return out;
}

function unique(rule, ctx) {
  const t = ctx.table(rule.dataset), { columns } = rule.params;
  const miss = missingColumns([[t, columns]]); if (miss) return miss;
  const groups = new Map();
  for (const r of t.rows) {
    const k = keyOf(r, columns);
    if (!k) continue;
    const id = k.join(SEP);
    if (!groups.has(id)) groups.set(id, { parts: k, rows: [] });
    groups.get(id).rows.push(r);
  }
  const out = [];
  for (const g of groups.values()) if (g.rows.length > 1) out.push({ rows: rowNums(g.rows), key: show(g.parts), observed: { count: g.rows.length }, expected: { max_count: 1 }, params: { column: columns.join(", "), value: show(g.parts), count: g.rows.length } });
  return out;
}

function dateOrder(rule, ctx) {
  const t = ctx.table(rule.dataset), { first, second, allow_equal: allowEqual = true } = rule.params;
  const miss = missingColumns([[t, [first, second]]]); if (miss) return miss;
  const out = [];
  for (const r of t.rows) {
    const a = r.values[first], b = r.values[second];
    if (a === null || b === null) continue;
    if (allowEqual ? a > b : a >= b) out.push({ rows: [r.row], key: rowKey(t, r), observed: { [first]: a, [second]: b }, expected: { relation: allowEqual ? first + " <= " + second : first + " < " + second }, params: { first, second, first_value: a, second_value: b } });
  }
  return out;
}

const refDate = (reference, ctx, r) => (reference === undefined || reference === "run_date" ? ctx.runDate : r.values[reference.column]);
const refColumns = reference => (reference && reference !== "run_date" ? [reference.column] : []);

function withinInterval(rule, ctx) {
  const t = ctx.table(rule.dataset), { date, interval, reference } = rule.params;
  const miss = missingColumns([[t, [date, ...refColumns(reference)]]]); if (miss) return miss;
  const out = [];
  for (const r of t.rows) {
    const base = r.values[date], ref = refDate(reference, ctx, r);
    if (base === null || ref === null) continue;
    const due = dates.addInterval(base, interval.value, interval.unit);
    if (due < ref) out.push({ rows: [r.row], key: rowKey(t, r), observed: { [date]: base, due, reference: ref, days_overdue: dates.diffDays(due, ref) }, expected: { due_on_or_after: ref }, params: { column: date, date: base, due, reference: ref, days_overdue: dates.diffDays(due, ref), interval: interval.value + " " + interval.unit } });
  }
  return out;
}

function expiresWithin(rule, ctx) {
  const t = ctx.table(rule.dataset), { date, window, valid_for: validFor, reference, include_expired: includeExpired = false } = rule.params;
  const miss = missingColumns([[t, [date, ...refColumns(reference)]]]); if (miss) return miss;
  const out = [];
  for (const r of t.rows) {
    const base = r.values[date], ref = refDate(reference, ctx, r);
    if (base === null || ref === null) continue;
    const expiry = validFor ? dates.addInterval(base, validFor.value, validFor.unit) : base, limit = dates.addInterval(ref, window.value, window.unit);
    if (expiry > limit || (expiry < ref && !includeExpired)) continue;
    const left = dates.diffDays(ref, expiry);
    out.push({ rows: [r.row], key: rowKey(t, r), observed: { [date]: base, expires_on: expiry, reference: ref, days_left: left }, expected: { expires_after: limit }, params: { column: date, expires_on: expiry, reference: ref, days_left: left, window: window.value + " " + window.unit } });
  }
  return out;
}

function whenThen(rule, ctx) {
  const t = ctx.table(rule.dataset), { when } = rule.params, then = Array.isArray(rule.params.then) ? rule.params.then : [rule.params.then];
  const cols = uniq([...conditionColumns(when), ...then.flatMap(conditionColumns)]);
  const miss = missingColumns([[t, cols]]); if (miss) return miss;
  const thenCols = uniq(then.flatMap(conditionColumns)), out = [];
  for (const r of t.rows) {
    if (!holds(when, r, t) || then.every(c => holds(c, r, t))) continue;
    const observed = Object.fromEntries(thenCols.map(c => [c, blank(r.raw[c]) ? null : rawText(r, c)]));
    out.push({ rows: [r.row], key: rowKey(t, r), observed, expected: { then: rule.params.then }, params: { column: thenCols.join(", ") } });
  }
  return out;
}

// ---- two-table blocks -----------------------------------------------------------------------------------------------
function index(table, cols, where) {
  const map = new Map();
  for (const r of table.rows) {
    if (where && !holds(where, r, table)) continue;
    const k = keyOf(r, cols);
    if (!k) continue;
    const id = k.join(SEP);
    if (!map.has(id)) map.set(id, { parts: k, rows: [] });
    map.get(id).rows.push(r);
  }
  return map;
}
function lookupCommon(rule, ctx, wantMatch) {
  const a = ctx.table(rule.dataset), b = ctx.table(rule.params.with), { key, with_key: withKey, where, with_where: withWhere } = rule.params;
  const miss = missingColumns([[a, [...key, ...(where ? conditionColumns(where) : [])]], [b, [...withKey, ...(withWhere ? conditionColumns(withWhere) : [])]]]);
  if (miss) return miss;
  const known = index(b, withKey, withWhere), out = [];
  for (const [, g] of index(a, key, where)) {
    const hit = known.get(g.parts.join(SEP));
    if (Boolean(hit) === wantMatch) continue;
    for (const r of g.rows) out.push({ rows: [r.row], key: show(g.parts), observed: { matched: Boolean(hit), with: rule.params.with, with_rows: hit ? rowNums(hit.rows) : [] }, expected: { matched: wantMatch }, params: { value: show(g.parts), with: rule.params.with } });
  }
  return out;
}
const lookupExists = (rule, ctx) => lookupCommon(rule, ctx, true);
const lookupMissing = (rule, ctx) => lookupCommon(rule, ctx, false);

/** Sum of the exact decimals of a column over rows; null when no row has a numeric value. */
function sumOf(rows, col) {
  let total = null;
  for (const r of rows) { const d = decOf(r, col); if (d) total = total ? dec.add(total, d) : d; }
  return total;
}
/** diff <= max(abs, rel * max(|a|, |b|)); both tolerances default to 0 (exact equality). Boundary is inclusive. */
function tolerance(a, b, absTol = 0, relTol = 0) {
  const diff = dec.abs(dec.sub(a, b));
  const allowed = dec.max(dec.fromNumber(absTol), dec.mul(dec.fromNumber(relTol), dec.max(dec.abs(a), dec.abs(b))));
  return { ok: dec.cmp(diff, allowed) <= 0, diff: dec.toString(diff), allowed: dec.toString(allowed) };
}

function reconcile(rule, ctx) {
  const a = ctx.table(rule.dataset), b = ctx.table(rule.params.with), { key, with_key: withKey, compare = [], unmatched = "both" } = rule.params;
  const miss = missingColumns([[a, [...key, ...compare.map(x => x.column)]], [b, [...withKey, ...compare.map(x => x.with_column)]]]);
  if (miss) return miss;
  const ia = index(a, key, null), ib = index(b, withKey, null), out = [];
  for (const id of [...new Set([...ia.keys(), ...ib.keys()])].sort(compareText)) {
    const ga = ia.get(id), gb = ib.get(id), parts = (ga || gb).parts;
    if (ga && gb) {
      for (const cmp of compare) {
        const sa = sumOf(ga.rows, cmp.column), sb = sumOf(gb.rows, cmp.with_column);
        const base = { rows: rowNums(ga.rows), key: show(parts) };
        const info = { column: cmp.column, with_column: cmp.with_column, with_rows: rowNums(gb.rows) };
        if (!sa || !sb) {
          out.push({ ...base, observed: { kind: "value_missing", ...info, a: sa && dec.toString(sa), b: sb && dec.toString(sb) }, expected: "numeric_values_on_both_sides", params: { ...info, with_rows: info.with_rows.join(", "), value: show(parts) } });
          continue;
        }
        const tol = tolerance(sa, sb, cmp.abs_tolerance, cmp.rel_tolerance);
        if (!tol.ok) out.push({ ...base, observed: { kind: "mismatch", ...info, a: dec.toString(sa), b: dec.toString(sb), diff: tol.diff }, expected: { max_diff: tol.allowed }, params: { ...info, with_rows: info.with_rows.join(", "), value: show(parts), a: dec.toString(sa), b: dec.toString(sb), diff: tol.diff, allowed: tol.allowed } });
      }
    } else if (ga && (unmatched === "both" || unmatched === "a_only")) {
      out.push({ rows: rowNums(ga.rows), key: show(parts), observed: { kind: "unmatched_a", with: rule.params.with }, expected: { matched: true }, params: { value: show(parts), with: rule.params.with } });
    } else if (gb && (unmatched === "both" || unmatched === "b_only")) {
      out.push({ rows: [], key: show(parts), observed: { kind: "unmatched_b", with: rule.params.with, with_rows: rowNums(gb.rows) }, expected: { matched: true }, params: { value: show(parts), with: rule.params.with, with_rows: rowNums(gb.rows).join(", ") } });
    }
  }
  return out;
}

function groups(table, cols, where) {
  const map = new Map();
  for (const r of table.rows) {
    if (where && !holds(where, r, table)) continue;
    const parts = groupOf(r, cols), id = parts.join(SEP);
    if (!map.has(id)) map.set(id, { parts, rows: [] });
    map.get(id).rows.push(r);
  }
  return map;
}

function aggregateEquals(rule, ctx) {
  const a = ctx.table(rule.dataset), b = ctx.table(rule.params.with), p = rule.params;
  const miss = missingColumns([[a, [...p.group_by, p.value]], [b, [...p.with_group_by, p.with_value]]]); if (miss) return miss;
  const ga = groups(a, p.group_by), gb = groups(b, p.with_group_by), out = [];
  if (!p.group_by.length) { if (!ga.size) ga.set("", { parts: [], rows: [] }); if (!gb.size) gb.set("", { parts: [], rows: [] }); }
  for (const id of [...new Set([...ga.keys(), ...gb.keys()])].sort(compareText)) {
    const x = ga.get(id), y = gb.get(id), parts = (x || y).parts;
    const sa = (x && sumOf(x.rows, p.value)) || dec.ZERO, sb = (y && sumOf(y.rows, p.with_value)) || dec.ZERO;
    const tol = tolerance(sa, sb, p.abs_tolerance, p.rel_tolerance);
    if (tol.ok) continue;
    out.push({ rows: x ? rowNums(x.rows) : [], key: parts.length ? show(parts) : null, observed: { sum: dec.toString(sa), with_sum: dec.toString(sb), diff: tol.diff, with_rows: y ? rowNums(y.rows) : [] }, expected: { max_diff: tol.allowed }, params: { value: show(parts), sum: dec.toString(sa), with_sum: dec.toString(sb), diff: tol.diff, allowed: tol.allowed } });
  }
  return out;
}

function countAtLeast(rule, ctx) {
  const a = ctx.table(rule.dataset), { group_by: groupBy, min, min_from: minFrom, where } = rule.params;
  const b = minFrom ? ctx.table(minFrom.dataset) : null;
  const miss = missingColumns([[a, [...groupBy, ...(where ? conditionColumns(where) : [])]], ...(b ? [[b, [...minFrom.key, minFrom.column]]] : [])]);
  if (miss) return miss;
  const counted = groups(a, groupBy, where), norms = new Map();
  if (b) {
    // A norm table may repeat a key: the largest norm applies (documented). Blank/invalid key or norm rows are ignored.
    for (const r of b.rows) {
      const k = keyOf(r, minFrom.key), n = decOf(r, minFrom.column);
      if (!k || !n) continue;
      const id = k.join(SEP);
      if (!norms.has(id) || dec.cmp(n, norms.get(id).n) > 0) norms.set(id, { parts: k, n });
    }
  }
  if (!b && !groupBy.length && !counted.size) counted.set("", { parts: [], rows: [] });
  const ids = b ? [...norms.keys()] : [...counted.keys()], out = [];
  for (const id of ids.sort(compareText)) {
    const g = counted.get(id), need = b ? norms.get(id).n : dec.fromNumber(min), parts = b ? norms.get(id).parts : g.parts;
    const count = g ? g.rows.length : 0;
    if (dec.cmp(dec.fromNumber(count), need) >= 0) continue;
    out.push({ rows: g ? rowNums(g.rows) : [], key: parts.length ? show(parts) : null, observed: { count }, expected: { min_count: dec.toString(need) }, params: { value: show(parts), count, min: dec.toString(need) } });
  }
  return out;
}

module.exports = {
  required, type, range, pattern, unique, date_order: dateOrder, within_interval: withinInterval, expires_within: expiresWithin,
  when_then: whenThen, lookup_exists: lookupExists, lookup_missing: lookupMissing, reconcile, aggregate_equals: aggregateEquals, count_at_least: countAtLeast
};
