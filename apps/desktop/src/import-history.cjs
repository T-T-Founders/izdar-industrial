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
  const out = [];
  for (const r of records) {
    if (r.quality === "error" || r.status === "rejected" || typeof r.value_kg !== "number" || !Number.isFinite(r.value_kg) || r.value_kg < 0) continue;
    out.push([r.source_id, r.indicator, r.observed_at_utc, r.value_kg]);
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
  // order read): a group's list is cut back to them whenever it doubles, never the whole history held at once.
  const bounded = Number.isInteger(historyMax) && historyMax >= 1;
  const measurements = new Map(), values = new Map();
  let order = 0;
  for (const prior of priors) {
    for (const [source, indicator, observed, valueKg] of prior.rows) {
      const group = source + "|" + indicator;
      if (!groups.has(group)) continue;
      const key = group + "|" + observed;
      if (wanted.has(key) && !measurements.has(key)) measurements.set(key, { value_kg: valueKg, filename: String(prior.filename).slice(0, 255) });
      let list = values.get(group);
      if (!list) values.set(group, list = []);
      // An unreadable time sorts as 0, as it always has.
      list.push([Date.parse(observed) || 0, order++, valueKg]);
      if (bounded && list.length >= 2 * historyMax + 32) { list.sort(newestFirst); list.length = historyMax; }
    }
  }
  const baselines = new Map();
  for (const [group, list] of values) {
    const recent = list.sort(newestFirst).slice(0, historyMax).map(x => x[2]);
    const center = median(recent);
    // A history of zeros (a stopped source) says nothing about scale: the file screens itself.
    if (center > 0) baselines.set(group, { n: recent.length, median: center, mad: median(recent.map(v => Math.abs(v - center))) });
  }
  return { baselines: Object.fromEntries(baselines), measurements: Object.fromEntries(measurements) };
}
// Most recent first; equal times keep the order the values were read in (priors oldest first, rows in file order).
const newestFirst = (a, b) => b[0] - a[0] || a[1] - b[1];

module.exports = { median, compactRows, rowsDigest, computeHistory };
