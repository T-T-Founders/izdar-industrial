"use strict";
// QA finding: memory grew by about 2.6 MB per 5000-row import during long import sessions. The per-import caches
// (replays, home compacts) were bounded by entry count only, so 5000-row imports could fill about 2 GB in the
// import worker (above its 1 GB heap limit) and 400 MB in the main process. They are bounded by rows now; a
// smaller budget must only cost replays, never change a result. Synthetic data only.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { BoundedCache } = require("../src/bounded-cache.cjs");
const { LocalStore } = require("../src/storage.cjs");

test("BoundedCache keeps total weight within budget, oldest dropped first, newest always kept", () => {
  const cache = new BoundedCache(10, 100, value => value.rows);
  cache.set("a", { rows: 40 }).set("b", { rows: 40 });
  assert.deepEqual([...cache.keys()], ["a", "b"]);
  assert.equal(cache.weight, 80);
  cache.set("c", { rows: 30 });
  assert.deepEqual([...cache.keys()], ["b", "c"], "the oldest entry goes when the budget is exceeded");
  assert.equal(cache.weight, 70);
  // Storing a key again makes it the newest and replaces its weight.
  cache.set("b", { rows: 10 });
  assert.deepEqual([...cache.keys()], ["c", "b"]);
  assert.equal(cache.weight, 40);
  // An entry heavier than the whole budget stays alone (the caller just computed it), and is dropped next.
  cache.set("huge", { rows: 500 });
  assert.deepEqual([...cache.keys()], ["huge"]);
  assert.equal(cache.weight, 500);
  cache.set("d", { rows: 1 });
  assert.deepEqual([...cache.keys()], ["d"]);
  assert.equal(cache.weight, 1);
  assert.equal(cache.delete("d"), true);
  assert.equal(cache.delete("d"), false);
  assert.equal(cache.weight, 0);
  cache.set("e", { rows: 5 }); cache.clear();
  assert.equal(cache.size, 0); assert.equal(cache.weight, 0);
});

test("BoundedCache also keeps the entry count bound; unusable weights count as 0", () => {
  const cache = new BoundedCache(3, Infinity, value => value);
  for (const [key, weight] of [["a", 1], ["b", NaN], ["c", -5], ["d", "x"], ["e", 2]]) cache.set(key, weight);
  assert.deepEqual([...cache.keys()], ["c", "d", "e"]);
  assert.equal(cache.weight, 2);
});

const HEAD = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n";
const at = (day, h) => "2026-09-" + String(day).padStart(2, "0") + "T" + String(h).padStart(2, "0") + ":00:00Z";
// 24 hourly rows of two sources per day; day 5 repeats day 4's hours (duplicate measurements across files).
const day = d => Buffer.from(HEAD + Array.from({ length: 24 }, (_, h) => {
  const hourDay = d === 5 ? 4 : d;
  return ["d" + d + "-" + h, "PLANTB", h % 2 ? "S2" : "S1", at(hourDay, h), "CO2", (5 + 0.4 * Math.sin(h * 1.7 + d)).toFixed(3), "kg", "raw"].join(",");
}).join("\n") + "\n");

async function openStore(t) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-bounded-"));
  const store = await LocalStore.open(folder);
  t.after(async () => { await store.close(); await fs.rm(folder, { recursive: true, force: true }); });
  const org = await store.addOrganization("Synthetic bounded"), site = await store.addFacility(org.id, "PLANTB", "Synthetic site");
  return { store, site };
}
const screening = (store, id) => {
  const history = JSON.parse(store.db.native.prepare("SELECT screening_options_json FROM imports WHERE id=?").get(id).screening_options_json).history;
  return { baselines: history.baselines, measurements: history.measurements, sources: history.sources.length };
};

test("replays are bounded by records: a budget of one import gives the same histories and verdicts", async t => {
  const full = await openStore(t), small = await openStore(t);
  const seen = { baselines: 0, measurements: 0 };
  for (let d = 1; d <= 6; d++) {
    const a = await full.store.importCsv(full.site.id, "day" + d + ".csv", day(d));
    const b = await small.store.importCsv(small.site.id, "day" + d + ".csv", day(d));
    if (d === 1) {
      full.store.verifyImport(a.id); small.store.verifyImport(b.id);
      // The production cache weighs each replay by its records, under a finite budget.
      assert.ok(small.store._localCache instanceof BoundedCache);
      assert.ok(Number.isFinite(small.store._localCache.budget));
      assert.equal(small.store._localCache.weight, 24);
      // Room for one 24-row replay: every history has to replay the imports it no longer holds.
      small.store._localCache.budget = 30;
    }
    const history = screening(full.store, a.id);
    assert.deepEqual(screening(small.store, b.id), history, "day " + d + " screened against the same history");
    seen.baselines += Object.keys(history.baselines).length; seen.measurements += Object.keys(history.measurements).length;
    assert.deepEqual(small.store.verifyImport(b.id).checks, full.store.verifyImport(a.id).checks);
    assert.equal(small.store.verifyImport(b.id).status, "verified");
    assert.ok(small.store._localCache.weight <= 30 && small.store._localCache.size === 1, "budget kept after day " + d);
  }
  assert.equal(full.store._localCache.size, 6);
  // The comparison covered real baselines and cross-file duplicate measurements (day 5 repeats day 4).
  assert.ok(seen.baselines > 0 && seen.measurements > 0, JSON.stringify(seen));
});

test("home compacts are bounded by rows: a budget of one import gives the same answer", async t => {
  const { store, site } = await openStore(t);
  for (let d = 1; d <= 4; d++) await store.importCsv(site.id, "day" + d + ".csv", day(d));
  const now = Date.parse("2026-09-20T00:00:00Z");
  const expected = store.home.homeSummary(site.id, null, now);
  assert.ok(store.home.compacts instanceof BoundedCache);
  assert.ok(Number.isFinite(store.home.compacts.budget));
  assert.equal(store.home.compacts.weight, 4 * 24);
  store.home.compacts.clear(); store.home.answers.clear();
  store.home.compacts.budget = 30;
  assert.deepEqual(store.home.homeSummary(site.id, null, now), expected);
  assert.ok(store.home.compacts.weight <= 30 && store.home.compacts.size === 1);
});

// 24 hourly rows of S1/S2 on one day of a month, values varying per file.
const dayOf = (month, d) => Buffer.from(HEAD + Array.from({ length: 24 }, (_, h) => ["m" + month + "d" + d + "-" + h, "PLANTB", h % 2 ? "S2" : "S1",
  "2026-" + String(month).padStart(2, "0") + "-" + String(d).padStart(2, "0") + "T" + String(h).padStart(2, "0") + ":00:00Z", "CO2",
  (5 + 0.4 * Math.sin(h * 1.3 + d + month)).toFixed(3), "kg", "raw"].join(",")).join("\n") + "\n");

test("the Главная reads the rows of files with rows in its period only, with the same answer", async t => {
  const { store, site } = await openStore(t);
  for (const [month, d] of [[7, 3], [8, 10], [8, 11], [9, 2], [9, 3]]) await store.importCsv(site.id, "f" + month + "-" + d + ".csv", dayOf(month, d));
  const now = Date.parse("2026-09-20T00:00:00Z"), imports = store.imports(site.id), epoch = store._epoch();
  // Reference: every file's rows read.
  for (const item of imports) store.home._compact(item.id, epoch);
  const expected = store.home.homeSummary(site.id, null, now);
  assert.equal(expected.files.length, 5);
  assert.ok(expected.range && expected.equipment.length === 2);
  store.home.compacts.clear(); store.home.heads.clear(); store.home.answers.clear();
  assert.deepEqual(store.home.homeSummary(site.id, null, now), expected);
  // Only the two September files had their rows read; every file has a head.
  assert.equal(store.home.compacts.size, 2);
  assert.equal(store.home.heads.size, 5);
  // Reading history (the «Исправить» chart) skips nothing it would show, also when only one file's rows fit.
  const newest = imports.find(i => i.dataset.filename === "f9-3.csv").id, rows = Array.from({ length: 24 }, (_, i) => i + 2);
  const history = store.home.readingHistory(newest, rows);
  assert.ok(Object.values(history).some(list => list.length >= 2), "earlier readings found");
  store.home.compacts.clear(); store.home.heads.clear(); store.home.compacts.budget = 30;
  assert.deepEqual(store.home.readingHistory(newest, rows), history);
  assert.ok(store.home.compacts.weight <= 30);
});

test("a site history larger than the replay budget replays only what does not fit, not every earlier import", async t => {
  const { store, site } = await openStore(t);
  const first = await store.importCsv(site.id, "h1.csv", dayOf(8, 1));
  store.verifyImport(first.id);
  store._localCache.budget = 3 * 24; // three 24-row replays
  const replay = store._verifyLocal.bind(store);
  let replays = 0;
  store._verifyLocal = (...args) => { replays++; return replay(...args); };
  const counts = [];
  for (let d = 2; d <= 9; d++) {
    replays = 0;
    const imported = await store.importCsv(site.id, "h" + d + ".csv", dayOf(8, d));
    counts.push(replays);
    assert.equal(store.verifyImport(imported.id).status, "verified");
    assert.ok(store._localCache.weight <= 3 * 24);
  }
  // An import reads the earlier replays three times (its screening, the newest earlier import's snapshot check,
  // its own verification), each with three cached: only the ones that do not fit are replayed. Reading in one
  // fixed order replays all of them every time once the history no longer fits (3 per earlier import: 24 here).
  counts.forEach((n, i) => {
    const earlier = i + 1;
    assert.ok(n <= 3 * Math.max(0, earlier - 3) + 2, "import " + (i + 2) + ": " + counts.join(","));
  });
  assert.ok(counts.at(-1) < 3 * 8, counts.join(","));
});

test("under memory pressure a verified import is not fully replayed on every pass over the site", async t => {
  const { store, site } = await openStore(t);
  const first = await store.importCsv(site.id, "first.csv", day(1));
  store.verifyImport(first.id);
  store._localCache.budget = 2 * 24;
  const verify = store._verifyLocal.bind(store);
  let runs = 0;
  store._verifyLocal = (...args) => { runs++; return verify(...args); };
  for (let d = 2; d <= 9; d++) {
    const report = await store.importCsv(site.id, "day" + d + ".csv", day(d));
    assert.equal(store.verifyImport(report.id).status, "verified");
    assert.ok(store._localCache.weight <= 2 * 24);
  }
  assert.ok(runs <= 10, "eight new files should not require " + runs + " full replays");
  const cold = store._localCache.cold;
  const [id] = cold.keys();
  assert.ok(id && !store._localCache.has(id));
  assert.ok(cold.weight > 0 && cold.weight <= cold.budget);
  assert.equal(store.verifyImport(id).status, "verified");

  // A legitimate correction through another connection changes the fingerprint.
  const other = await LocalStore.open(path.dirname(store.path));
  try {
    await other.remediateRow(id, 2, "replace", "7.25", "Synthetic recheck");
  } finally {
    await other.close();
  }
  const before = runs;
  assert.equal(store.verifyImport(id).status, "verified");
  assert.equal(store.getImport(id).records[0].value_kg, 7.25);
  assert.ok(runs > before, "a new ledger head requires a fresh replay");
  assert.equal(cold.has(id), false);
  store._localCache.clear();
  assert.equal(cold.size, 0);
});

test("the optional cold tier is bounded, lossless and disposable", () => {
  const { ReplayCache } = require("../src/replay-cache.cjs");
  const cache = new ReplayCache(2, 1, () => 1);
  const entry = key => ({ key, value: { key, inputsOk: true, checks: { inputs: true },
    rows: [["S", "CO2", "2025-01-01T00:00:00Z", -0]], shape: [["S", "CO2", undefined]] } });
  cache.set("a", entry("sha-a")).set("b", entry("sha-b"));
  assert.deepEqual(cache.readCold("a", "sha-a"), entry("sha-a").value);
  cache.cold.get("a").bytes.fill(0);
  assert.equal(cache.readCold("a", "sha-a"), null);
  assert.equal(cache.cold.size, 0);
  cache.set("c", entry("sha-c")).set("d", entry("sha-d")).set("e", entry("sha-e"));
  assert.equal(cache.cold.size, 2);
  assert.equal(cache.readCold("b", "sha-b"), null);
  assert.equal(cache.readCold("c", "changed"), null);
  cache.cold.budget = 1;
  cache.cold.clear();
  cache.set("f", entry("sha-f"));
  assert.equal(cache.cold.weight, 0, "an individual entry cannot exceed the byte budget");
  assert.ok(cache.has("f"));
});
