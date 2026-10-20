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
/** 1.2.0 (ctx.sem.safeDates): calendar math that leaves the supported range returns null instead of throwing; earlier versions throw as they did. */
const addOr = (ctx, iso, value, unit) => { if (!ctx.sem.safeDates) return dates.addInterval(iso, value, unit); try { return dates.addInterval(iso, value, unit); } catch (error) { if (error instanceof RangeError) return null; throw error; } };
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
/** 1.2.0: an optional column the file does not have leaves a per-row check nothing to check. */
const optionalAbsent = (ctx, t, column) => Boolean(ctx.sem.unknownWear && !t.present.includes(column) && !t.columns[column]?.required);
const outOfRange = (t, r, date) => ({ rows: [r.row], key: rowKey(t, r), observed: { kind: "date_out_of_range", date }, expected: "date_in_range", params: { value: date, kind: "date_out_of_range" } });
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
  if (optionalAbsent(ctx, t, column)) return [];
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
  if (optionalAbsent(ctx, t, column)) return [];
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
  // 1.1.0: an optional column the file does not have leaves nothing to compare.
  if (ctx.sem.optionalColumns && [first, second].some(c => !t.present.includes(c) && !t.columns[c]?.required) && [first, second].every(c => t.present.includes(c) || !t.columns[c]?.required)) return [];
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
    const due = addOr(ctx, base, interval.value, interval.unit);
    if (due === null) { out.push(outOfRange(t, r, base)); continue; }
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
    const expiry = validFor ? addOr(ctx, base, validFor.value, validFor.unit) : base, limit = addOr(ctx, ref, window.value, window.unit);
    if (expiry === null || limit === null) { out.push(outOfRange(t, r, expiry === null ? base : ref)); continue; }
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

// ---- generic "latest record" and "entitlement" blocks (added after the first 14; additive, existing behaviour untouched) ----------------
/** The row of `rows` with the greatest (or smallest) value of date/number column `col`; ties go to the highest (lowest) original row. null when no row has a value. */
function pickRow(rows, col, which, exact = true) {
  let best = null;
  for (const r of rows) {
    const v = r.values[col];
    if (v === null || v === undefined) continue;
    if (!best) { best = { v, r }; continue; }
    // Numbers compare as exact decimals (r.dec), never as binary floats; dates/datetimes as ISO text.
    // rules-engine-1.0.0 variant 1 (exact = false) is the original double comparison, kept only so that old runs replay.
    const d = exact && r.dec[col] !== undefined && best.r.dec[col] !== undefined ? dec.cmp(decOf(r, col), decOf(best.r, col)) : v < best.v ? -1 : v > best.v ? 1 : 0;
    const later = which === "latest" ? d > 0 || (d === 0 && r.row > best.r.row) : d < 0 || (d === 0 && r.row < best.r.row);
    if (later) best = { v, r };
  }
  return best && best.r;
}

/**
 * latest_due: for each row of A (optionally filtered by `where`) the LATEST matching record of B (by `date`) must not be older than `interval`.
 * Overdue mode (no `window`): finding kind "missing" (no usable B record) and/or "overdue" (latest + interval < reference, or the `due_column` date of that record when it has one).
 * Expiring mode (`window`): finding kind "expiring" when the due date is between the reference date and reference + window (inclusive).
 * `start` + `grace` (overdue mode): an A row without a B record is "missing" only after start + grace has passed.
 * `exclude_future: true`: B records dated after the reference date are not completed events and are ignored (opt-in so that packs
 * evaluated before it existed replay to the same result).
 */
function latestDue(rule, ctx) {
  const a = ctx.table(rule.dataset), b = ctx.table(rule.params.with), p = rule.params;
  const { key, with_key: withKey, date, interval, window, where, with_where: withWhere, start, grace, report = "both", exclude_future: excludeFuture = false } = p;
  // 1.1.0: an optional due column the file does not have means "no own due date": date + interval applies to every record.
  const dueColumn = p.due_column && (ctx.sem.optionalColumns && !b.present.includes(p.due_column) && !b.columns[p.due_column]?.required ? null : p.due_column);
  const miss = missingColumns([[a, [...key, ...(where ? conditionColumns(where) : []), ...(start ? [start] : [])]], [b, [...withKey, date, ...(dueColumn ? [dueColumn] : []), ...(withWhere ? conditionColumns(withWhere) : [])]]]);
  if (miss) return miss;
  const known = index(b, withKey, withWhere), ref = ctx.runDate, out = [];
  for (const r of a.rows) {
    if (where && !holds(where, r, a)) continue;
    const k = keyOf(r, key);
    if (!k) continue;
    const group = known.get(k.join(SEP)), usable = group && (excludeFuture ? group.rows.filter(x => x.values[date] === null || x.values[date] === undefined || x.values[date] <= ref) : group.rows);
    const latest = usable && pickRow(usable, date, "latest", ctx.sem.exactPick);
    const base = { rows: [r.row], key: show(k) };
    if (!latest) {
      if (window || report === "overdue") continue;
      let due = null;
      if (start && grace && r.values[start] !== null) {
        due = addOr(ctx, r.values[start], grace.value, grace.unit);
        if (due === null) { out.push(outOfRange(a, r, r.values[start])); continue; }
        if (due >= ref) continue;
      }
      out.push({ ...base, observed: { kind: "missing", due, reference: ref }, expected: { record: "present" }, params: { value: show(k), kind: "missing", latest: "", due: due ?? "", reference: ref, days_overdue: due ? dates.diffDays(due, ref) : "", days_left: "", interval: interval.value + " " + interval.unit } });
      continue;
    }
    const last = latest.values[date], own = dueColumn ? latest.values[dueColumn] : null;
    const due = own ?? addOr(ctx, last, interval.value, interval.unit);
    if (due === null) { if (!window && report !== "missing") out.push({ ...outOfRange(a, r, last), observed: { kind: "date_out_of_range", date: last, with_rows: [latest.row] } }); continue; }
    const shared = { latest: last, due, reference: ref, with_rows: [latest.row] };
    if (!window) {
      if (due >= ref || report === "missing") continue;
      const days = dates.diffDays(due, ref);
      out.push({ ...base, observed: { kind: "overdue", ...shared, days_overdue: days }, expected: { due_on_or_after: ref }, params: { value: show(k), kind: "overdue", latest: last, due, reference: ref, days_overdue: days, days_left: "", interval: interval.value + " " + interval.unit } });
    } else {
      const limit = addOr(ctx, ref, window.value, window.unit);
      if (limit === null || due < ref || due > limit) continue;
      const left = dates.diffDays(ref, due);
      out.push({ ...base, observed: { kind: "expiring", ...shared, days_left: left }, expected: { due_after: limit }, params: { value: show(k), kind: "expiring", latest: last, due, reference: ref, days_overdue: "", days_left: left, interval: interval.value + " " + interval.unit, window: window.value + " " + window.unit } });
    }
  }
  return out;
}

const comparison = (op, k) => (op === "eq" ? k === 0 : op === "ne" ? k !== 0 : op === "lt" ? k < 0 : op === "lte" ? k <= 0 : op === "gt" ? k > 0 : k >= 0);
function compareCells(ra, ca, rb, cb, type) {
  if (type === "number" || type === "integer") { const x = decOf(ra, ca), y = decOf(rb, cb); return x && y ? dec.cmp(x, y) : null; }
  const x = ra.values[ca], y = rb.values[cb];
  return x === null || x === undefined || y === null || y === undefined ? null : x < y ? -1 : x > y ? 1 : 0;
}
/**
 * lookup_pick: for each A row (optionally filtered) pick ONE matching B row (the `earliest` or `latest` by `pick.column`, after `with_where`) and check it:
 * `then` is a condition on that B row; `compare` {with_column, op, column} requires B.with_column <op> A.column. A rows without any B row are not reported
 * (use lookup_exists). Findings: kind "then" and/or "compare". `exclude_future: true` (pick.column must be a date): B rows dated after the run date
 * are not picked (opt-in so that packs evaluated before it existed replay to the same result).
 */
function lookupPick(rule, ctx) {
  const a = ctx.table(rule.dataset), b = ctx.table(rule.params.with), p = rule.params;
  const { key, with_key: withKey, where, with_where: withWhere, pick, then, compare, exclude_future: excludeFuture = false } = p;
  const miss = missingColumns([[a, [...key, ...(where ? conditionColumns(where) : []), ...(compare ? [compare.column] : [])]],
    [b, [...withKey, pick.column, ...(withWhere ? conditionColumns(withWhere) : []), ...(then ? conditionColumns(then) : []), ...(compare ? [compare.with_column] : [])]]]);
  if (miss) return miss;
  const known = index(b, withKey, withWhere), out = [];
  for (const r of a.rows) {
    if (where && !holds(where, r, a)) continue;
    const k = keyOf(r, key), group = k && known.get(k.join(SEP));
    const usable = group && (excludeFuture ? group.rows.filter(x => x.values[pick.column] === null || x.values[pick.column] === undefined || x.values[pick.column] <= ctx.runDate) : group.rows);
    const picked = usable && pickRow(usable, pick.column, pick.which, ctx.sem.exactPick);
    if (!picked) continue;
    const base = { rows: [r.row], key: show(k) }, shared = { with: p.with, with_row: picked.row, picked: picked.values[pick.column] };
    // 1.2.0: a picked row whose `then` cell could not be read is not judged (an unreadable result is not a failed one).
    const unreadable = then && ctx.sem.unknownWear && conditionColumns(then).some(c => !blank(picked.raw[c]) && (picked.values[c] === null || picked.values[c] === undefined));
    if (then && !unreadable && !holds(then, picked, b)) {
      const cols = uniq(conditionColumns(then));
      out.push({ ...base, observed: { kind: "then", ...shared, values: Object.fromEntries(cols.map(c => [c, blank(picked.raw[c]) ? null : rawText(picked, c)])) }, expected: { then }, params: { value: show(k), kind: "then", with_row: picked.row, picked: shared.picked, column: cols.join(", ") } });
    }
    if (compare) {
      const kind = compareCells(picked, compare.with_column, r, compare.column, a.columns[compare.column].type);
      if (kind !== null && !comparison(compare.op, kind)) {
        const av = r.dec[compare.column] ?? r.values[compare.column], bv = picked.dec[compare.with_column] ?? picked.values[compare.with_column];
        out.push({ ...base, observed: { kind: "compare", ...shared, [compare.column]: av, ["with_" + compare.with_column]: bv }, expected: { relation: "with_" + compare.with_column + " " + compare.op + " " + compare.column },
          params: { value: show(k), kind: "compare", with_row: picked.row, picked: shared.picked, column: compare.column, with_column: compare.with_column, a_value: av, b_value: bv, op: compare.op } });
      }
    }
  }
  return out;
}

/**
 * entitlement_coverage: every A row (optionally filtered) is entitled to the items listed for its `match` value in `requirements`
 * (amount per item; duplicate (match, item) rows: the largest amount wins). The supplies of that A row (rows of `supplies` with the same key and item)
 * that are still valid at the run date (date + valid_for.column {days|months} >= run date; no date or no period = valid) must add up to at least the amount.
 * Finding per unmet entitlement, kind "not_issued" (nothing supplied), "invalid_wear_life" (a supply whose period cannot be applied, e.g. a date
 * out of the supported range: it is not counted and the run goes on), "expired" (only expired supplies short it) or "short".
 * `supplies.exclude_future: true`: supplies dated after the run date are not issued yet and are ignored (opt-in, see latest_due).
 */
function entitlementCoverage(rule, ctx) {
  const a = ctx.table(rule.dataset), p = rule.params, req = p.requirements, sup = p.supplies;
  const rt = ctx.table(req.dataset), st = ctx.table(sup.dataset);
  // 1.2.0: an optional wear-period column the file does not have is one notice; quantities are still checked (as if no period were set).
  const wearAbsent = Boolean(ctx.sem.unknownWear && sup.valid_for && !st.present.includes(sup.valid_for.column) && !st.columns[sup.valid_for.column]?.required);
  const validFor = wearAbsent ? null : sup.valid_for;
  const miss = missingColumns([[a, [...p.key, ...p.match, ...(p.where ? conditionColumns(p.where) : [])]], [rt, [...req.match, ...req.item, req.amount]],
    [st, [...sup.key, ...sup.item, sup.amount, ...(sup.date ? [sup.date] : []), ...(validFor ? [validFor.column] : [])]]]);
  if (miss) return miss;
  const needs = new Map();
  for (const r of rt.rows) {
    const m = keyOf(r, req.match), item = keyOf(r, req.item), n = decOf(r, req.amount);
    if (!m || !item || !n) continue;
    const id = m.join(SEP) + SEP + SEP + item.join(SEP), at = needs.get(id);
    if (!at || dec.cmp(n, at.n) > 0) needs.set(id, { match: m.join(SEP), item, n });
  }
  const byMatch = new Map();
  for (const need of needs.values()) { if (!byMatch.has(need.match)) byMatch.set(need.match, []); byMatch.get(need.match).push(need); }
  for (const list of byMatch.values()) list.sort((x, y) => compareText(show(x.item), show(y.item)));
  const supplied = new Map();
  for (const r of st.rows) {
    const k = keyOf(r, sup.key), item = keyOf(r, sup.item);
    if (!k || !item) continue;
    if (sup.exclude_future && sup.date && r.values[sup.date] !== null && r.values[sup.date] !== undefined && r.values[sup.date] > ctx.runDate) continue;
    const id = k.join(SEP) + SEP + SEP + item.join(SEP);
    if (!supplied.has(id)) supplied.set(id, []);
    supplied.get(id).push(r);
  }
  const out = [], ref = ctx.runDate;
  if (wearAbsent) out.push({ severity: "warning", rows: [], key: null, observed: { kind: "wear_life_not_checked", column: sup.dataset + "." + sup.valid_for.column }, expected: "column_mapped", params: { kind: "wear_life_not_checked", column: sup.valid_for.column } });
  for (const r of a.rows) {
    if (p.where && !holds(p.where, r, a)) continue;
    const k = keyOf(r, p.key), m = keyOf(r, p.match);
    if (!k || !m) continue;
    for (const need of byMatch.get(m.join(SEP)) || []) {
      const rows = supplied.get(k.join(SEP) + SEP + SEP + need.item.join(SEP)) || [], good = [], stale = [], invalid = [], unknown = [];
      for (const s of rows) {
        // 1.2.0: an issue whose wear period is empty does not cover the need: how long it lasts is unknown.
        if (ctx.sem.unknownWear && validFor && (blank(s.raw[validFor.column]) || s.values[validFor.column] === null || s.values[validFor.column] === undefined)) { unknown.push(s); continue; }
        const months = validFor ? s.values[validFor.column] : null, from = sup.date ? s.values[sup.date] : null;
        let until = null;
        if (from && months !== null && months !== undefined) {
          try { until = dates.addInterval(from, months, validFor.unit); } catch { invalid.push(s); continue; }
        }
        (until !== null && until < ref ? stale : good).push(s);
      }
      const valid = sumOf(good, sup.amount) ?? dec.ZERO, old = sumOf(stale, sup.amount) ?? dec.ZERO;
      if (dec.cmp(valid, need.n) >= 0) continue;
      const kind = !rows.length ? "not_issued" : invalid.length ? "invalid_wear_life" : unknown.length ? "unknown_wear_life" : stale.length ? "expired" : "short";
      const item = show(need.item), shown = { required: dec.toString(need.n), valid: dec.toString(valid), expired: dec.toString(old) };
      out.push({ rows: [r.row], key: show(k), observed: { kind, item, ...shown, with_rows: rowNums(rows) }, expected: { min_amount: shown.required }, params: { value: show(k), kind, item, ...shown } });
    }
  }
  return out;
}

module.exports = {
  required, type, range, pattern, unique, date_order: dateOrder, within_interval: withinInterval, expires_within: expiresWithin,
  when_then: whenThen, lookup_exists: lookupExists, lookup_missing: lookupMissing, reconcile, aggregate_equals: aggregateEquals, count_at_least: countAtLeast,
  latest_due: latestDue, lookup_pick: lookupPick, entitlement_coverage: entitlementCoverage
};
