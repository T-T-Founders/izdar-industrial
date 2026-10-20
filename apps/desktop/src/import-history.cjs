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
  const groups = new Set(records.map(r => r.source_id + "|" + r.indicator));
  const wanted = new Set(records.map(r => r.source_id + "|" + r.indicator + "|" + r.observed_at_utc));
  // Only the historyMax most recent values of a group are used (most recent by time, equal times in the
  // order read: priors oldest first, rows in file order), so each prior contributes at most its own
  // historyMax most recent values per group; those are kept per prior (summarize) instead of re-reading
  // and sorting the whole history of the site for every file.
  const limit = Number.isInteger(historyMax) && historyMax >= 1 ? historyMax : Infinity;
  const measurements = new Map(), values = new Map();
  priors.forEach((prior, p) => {
    const summary = summarize(prior.rows, limit);
    for (const [key, valueKg] of summary.firsts)
      if (wanted.has(key) && !measurements.has(key)) measurements.set(key, { value_kg: valueKg, filename: String(prior.filename).slice(0, 255) });
    for (const [group, list] of summary.groups) {
      if (!groups.has(group)) continue;
      if (!values.has(group)) values.set(group, []);
      const into = values.get(group);
      for (const [time, row, valueKg] of list) into.push([time, p * 4294967296 + row, valueKg]);
    }
  });
  const baselines = new Map();
  for (const [group, list] of values) {
    const recent = list.sort(newestFirst).slice(0, historyMax).map(x => x[2]);
    const center = median(recent);
    // A history of zeros (a stopped source) says nothing about scale: the file screens itself.
    if (center > 0) baselines.set(group, { n: recent.length, median: center, mad: median(recent.map(v => Math.abs(v - center))) });
  }
  return { baselines: Object.fromEntries(baselines), measurements: Object.fromEntries(measurements) };
}
// Most recent first; equal times keep the order the values were read in.
const newestFirst = (a, b) => b[0] - a[0] || a[1] - b[1];
/**
 * One prior's rows as the history reads them: per source|indicator its `limit` most recent values
 * ([time, row, value_kg], groups in order of first appearance) and per source|indicator|time the value of
 * its first row. Compact row arrays are cached and never changed, so this is computed once per array.
 */
const summaries = new WeakMap();
function summarize(rows, limit) {
  let byLimit = summaries.get(rows);
  if (!byLimit) summaries.set(rows, byLimit = new Map());
  if (byLimit.has(limit)) return byLimit.get(limit);
  const groups = new Map(), firsts = new Map();
  rows.forEach(([source, indicator, observed, valueKg], row) => {
    const group = source + "|" + indicator, key = group + "|" + observed;
    if (!firsts.has(key)) firsts.set(key, valueKg);
    let list = groups.get(group);
    if (!list) groups.set(group, list = []);
    // An unreadable time sorts as 0, as it always has.
    list.push([Date.parse(observed) || 0, row, valueKg]);
    if (list.length >= 2 * limit + 32) { list.sort(newestFirst); list.length = limit; }
  });
  for (const list of groups.values()) { list.sort(newestFirst); if (list.length > limit) list.length = limit; }
  const summary = { groups, firsts };
  byLimit.set(limit, summary);
  return summary;
}

module.exports = { median, compactRows, rowsDigest, computeHistory };
