"use strict";
// computeHistory keeps only the history_max_values most recent values per group while it reads (a bounded
// selection). It must give exactly what sorting the whole history gave: the earlier algorithm is written out
// here as the reference. Seeded generator with many equal times, unreadable times and long histories.
const test = require("node:test");
const assert = require("node:assert/strict");
const { computeHistory, historyAccumulator, median } = require("../src/import-history.cjs");

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
/** The whole-history algorithm computeHistory replaced (sort everything, then take the most recent). */
function reference(priors, records, historyMax) {
  const groups = new Set(records.map(r => r.source_id + "|" + r.indicator));
  const wanted = new Set(records.map(r => r.source_id + "|" + r.indicator + "|" + r.observed_at_utc));
  const measurements = new Map(), values = new Map();
  for (const prior of priors) {
    for (const [source, indicator, observed, valueKg] of prior.rows) {
      const group = source + "|" + indicator;
      if (!groups.has(group)) continue;
      const key = group + "|" + observed;
      if (wanted.has(key) && !measurements.has(key)) measurements.set(key, { value_kg: valueKg, filename: String(prior.filename).slice(0, 255) });
      if (!values.has(group)) values.set(group, []);
      values.get(group).push([Date.parse(observed), valueKg]);
    }
  }
  const baselines = new Map();
  for (const [group, list] of values) {
    const recent = list.sort((a, b) => (b[0] || 0) - (a[0] || 0)).slice(0, historyMax).map(x => x[1]);
    const center = median(recent);
    if (center > 0) baselines.set(group, { n: recent.length, median: center, mad: median(recent.map(v => Math.abs(v - center))) });
  }
  return { baselines: Object.fromEntries(baselines), measurements: Object.fromEntries(measurements) };
}

test("bounded history selection equals sorting the whole history (seeded)", () => {
  const next = rng(20261019);
  const stamps = ["2026-09-01T00:00:00Z", "2026-09-01T00:00:00.000Z", "2026-09-01T01:00:00Z", "2026-09-02T00:00:00Z", "not a time", "", "1970-01-01T00:00:00Z"];
  let compared = 0;
  for (let round = 0; round < 60; round++) {
    const historyMax = [1, 2, 3, 5, 8, 50, 500][Math.floor(next() * 7)];
    const sources = ["S1", "S2", "S3"], indicators = ["CO2", "SO2"];
    const time = () => next() < 0.5 ? stamps[Math.floor(next() * stamps.length)]
      : new Date(Date.UTC(2026, 8, 1) + Math.floor(next() * 400) * 3600000).toISOString().replace(".000Z", "Z");
    const priors = Array.from({ length: 1 + Math.floor(next() * 6) }, (_, p) => ({
      filename: "f" + p + ".csv",
      rows: Array.from({ length: Math.floor(next() * (next() < 0.3 ? 3000 : 80)) }, () =>
        [sources[Math.floor(next() * 3)], indicators[Math.floor(next() * 2)], time(), next() < 0.1 ? 0 : Math.round(next() * 1000) / 10]),
    }));
    const records = Array.from({ length: 1 + Math.floor(next() * 20) }, () => ({ source_id: sources[Math.floor(next() * 3)], indicator: indicators[Math.floor(next() * 2)], observed_at_utc: time() }));
    const actual = computeHistory(priors, records, historyMax), expected = reference(priors, records, historyMax);
    assert.equal(JSON.stringify(actual), JSON.stringify(expected), "round " + round + " historyMax " + historyMax);
    // Cached and cold replays may arrive in any order. Object property order
    // is part of the serialized history, not just the set of keys.
    const streaming = historyAccumulator(records, historyMax);
    for (let p = priors.length - 1; p >= 0; --p) streaming.add(p, priors[p].filename, priors[p].rows);
    assert.equal(JSON.stringify(streaming.finish()), JSON.stringify(expected), "reverse replay round " + round);
    compared++;
  }
  assert.equal(compared, 60);
});

test("duplicate evidence survives pruning even if its row is outside the recent baseline", () => {
  const time = day => "2026-09-0" + day + "T00:00:00Z";
  const row = (day, value) => ["Source", "CO2", time(day), value];
  const priors = [
    { filename: "first.csv", rows: [row(1, 5), row(1, 6), row(2, 20), row(3, 30)] },
    { filename: "latest.csv", rows: [row(1, 50), row(3, 35), row(4, 40)] },
  ];
  const record = day => ({ source_id: "Source", indicator: "CO2", observed_at_utc: time(day) });
  // The first pass has no overlapping dates. Reusing a summary must not
  // forget older matches when a later check asks about those dates.
  const disjoint = computeHistory(priors, [record(6)], 2);
  assert.deepEqual(disjoint.measurements, {});
  const stream = historyAccumulator([record(1)], 2);
  stream.add(1, priors[1].filename, priors[1].rows);
  stream.add(0, priors[0].filename, priors[0].rows);
  const result = stream.finish();
  assert.deepEqual(result.measurements["Source|CO2|" + time(1)], { value_kg: 5, filename: "first.csv" });
  assert.deepEqual(result.baselines["Source|CO2"], { n: 2, median: 35, mad: 5 });
  assert.equal(JSON.stringify(result), JSON.stringify(reference(priors, [record(1)], 2)));
});
