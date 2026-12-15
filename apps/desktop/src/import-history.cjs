"use strict";
/**
 * Screening history of a facility: what earlier imports contributed to the baselines of a later one.
 * Pure functions over compact rows so the same code builds the snapshot at import time and rebuilds
 * it when the import is verified.
 */
const { createHash } = require("node:crypto");

function median(values) {
  const sorted = [...values].sort((a, b) => a - b), m = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2;
}

// Only accepted, finite, non-negative measurements take part in a baseline.
function compactRows(records) {
  const out = [], codes = new Map();
  // Compact rows stay cached for whole site histories: rows naming the same source or indicator share one
  // string instead of each keeping the copy its record was parsed with (equal strings, so nothing else changes).
  const shared = text => { if (typeof text !== "string") return text; const known = codes.get(text); if (known !== undefined) return known; codes.set(text, text); return text; };
  for (const r of records) {
    if (r.quality === "error" || r.status === "rejected" || typeof r.value_kg !== "number" || !Number.isFinite(r.value_kg) || r.value_kg < 0) continue;
    out.push([shared(r.source_id), shared(r.indicator), r.observed_at_utc, r.value_kg]);
  }
  return out;
}
const rowsDigest = (filename, rows) => createHash("sha256").update(JSON.stringify([String(filename), rows])).digest("hex");

/**
 * @param priors  [{ filename, rows }] earlier imports of the facility, oldest first
 * @param records the records of the file being screened (only source, indicator and time are read)
 * @param historyMax contract.screening.history_max_values of the contract the import is screened with
 */
function computeHistory(priors, records, historyMax) {
  const history = historyAccumulator(records, historyMax);
  priors.forEach(({ filename, rows }, position) => history.add(position, filename, rows));
  return history.finish();
}

// A file contributes at most historyMax values to each baseline. Merge the
// two already sorted runs without retaining all earlier files until the end.
// Equal timestamps still use the original file position, then row position.
function mergeRecent(kept, incoming, base, limit) {
  const before = (a, b) => a[0] > b[0] || (a[0] === b[0] && a[1] <= base + b[1]);
  if (kept.length === limit && before(kept.at(-1), incoming[0])) return kept;
  const merged = [];
  let i = 0, j = 0;
  while (merged.length < limit && (i < kept.length || j < incoming.length)) {
    if (j === incoming.length || (i < kept.length && before(kept[i], incoming[j]))) {
      merged.push(kept[i++]);
    } else {
      const [time, row, valueKg] = incoming[j++];
      merged.push([time, base + row, valueKg]);
    }
  }
  return merged;
}

// The store may replay cached files first. Their original positions determine
// both tie-breaking and property order, including in old serialized snapshots.
const ordered = map => [...map].sort(([, a], [, b]) => a.order - b.order);
function historyAccumulator(records, historyMax) {
  const groups = new Set(), wanted = new Set();
  let earliest = Infinity, latest = -Infinity;
  for (const record of records) {
    const group = record.source_id + "|" + record.indicator;
    groups.add(group);
    wanted.add(group + "|" + record.observed_at_utc);
    const time = Date.parse(record.observed_at_utc) || 0;
    earliest = Math.min(earliest, time);
    latest = Math.max(latest, time);
  }
  const limit = Number.isInteger(historyMax) && historyMax >= 1 ? historyMax : Infinity;
  const measurements = new Map(), values = new Map();

  function add(position, filename, rows) {
    const summary = summarize(rows, limit), base = position * 4294967296;
    // An exact source/indicator/time match cannot come from a disjoint
    // interval. Do not build a second string index for every historical row.
    if (summary.earliest <= latest && summary.latest >= earliest) {
      let order = base;
      for (const [key, valueKg] of firstMeasurements(summary, rows)) {
        const previous = measurements.get(key);
        if (wanted.has(key) && (!previous || order < previous.order)) {
          measurements.set(key, { order, value_kg: valueKg, filename: String(filename).slice(0, 255) });
        }
        order++;
      }
    }
    let order = base;
    for (const [group, list] of summary.groups) {
      if (groups.has(group)) {
        const series = values.get(group) ?? { order, recent: [] };
        series.order = Math.min(series.order, order);
        series.recent = mergeRecent(series.recent, list, base, limit);
        values.set(group, series);
      }
      order++;
    }
  }

  function finish() {
    const baselines = new Map();
    for (const [group, series] of ordered(values)) {
      const recent = series.recent.slice(0, historyMax).map(x => x[2]);
      const center = median(recent);
      // A history of zeros (a stopped source) says nothing about scale: the file screens itself.
      if (center > 0) baselines.set(group, { n: recent.length, median: center, mad: median(recent.map(v => Math.abs(v - center))) });
    }
    return {
      baselines: Object.fromEntries(baselines),
      measurements: Object.fromEntries(ordered(measurements).map(([key, { value_kg, filename }]) => [key, { value_kg, filename }])),
    };
  }
  return { add, finish };
}
// Most recent first; equal times keep the order the values were read in.
const newestFirst = (a, b) => b[0] - a[0] || a[1] - b[1];
/**
 * One prior's rows as the history reads them: per source|indicator its `limit` most recent values
 * ([time, row, value_kg], groups in order of first appearance) and its overall time span.
 * Compact row arrays are cached and never changed, so this is computed once per array.
 */
const summaries = new WeakMap();
function summarize(rows, limit) {
  let byLimit = summaries.get(rows);
  if (!byLimit) summaries.set(rows, byLimit = new Map());
  if (byLimit.has(limit)) return byLimit.get(limit);
  const groups = new Map();
  let earliest = Infinity, latest = -Infinity;
  rows.forEach(([source, indicator, observed, valueKg], row) => {
    const group = source + "|" + indicator;
    let list = groups.get(group);
    if (!list) groups.set(group, list = []);
    // An unreadable time sorts as 0, as it always has.
    const time = Date.parse(observed) || 0;
    earliest = Math.min(earliest, time);
    latest = Math.max(latest, time);
    list.push([time, row, valueKg]);
    if (list.length >= 2 * limit + 32) { list.sort(newestFirst); list.length = limit; }
  });
  for (const list of groups.values()) { list.sort(newestFirst); if (list.length > limit) list.length = limit; }
  const summary = { groups, earliest, latest, firsts: null };
  byLimit.set(limit, summary);
  return summary;
}

function firstMeasurements(summary, rows) {
  if (summary.firsts) return summary.firsts;
  const firsts = new Map();
  for (const [source, indicator, observed, valueKg] of rows) {
    const key = source + "|" + indicator + "|" + observed;
    if (!firsts.has(key)) firsts.set(key, valueKg);
  }
  summary.firsts = firsts;
  return firsts;
}

module.exports = { median, compactRows, rowsDigest, computeHistory, historyAccumulator };
