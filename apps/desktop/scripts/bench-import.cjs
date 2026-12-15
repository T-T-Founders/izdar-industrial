"use strict";
/**
 * Import benchmark (synthetic data only): one site with 4 sources, N imports of R valid rows each
 * (data/data-contract.json columns, timestamps in the past, every import its own interval).
 * Per import: importCsv time, the longest 10 ms timer delay while it ran (event-loop block), verifyImport
 * and homeSummary time, database size (with WAL) and RSS of this process.
 *
 * With --worker the import and verifyImport run in the import worker (as the application does) and the lag is
 * that of this (main) thread; home_ms then also includes the list the screens read after an import.
 *
 *   node scripts/bench-import.cjs [--imports 40] [--rows 5000] [--worker] [--json out.json]
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const { LocalStore } = require("../src/storage.cjs");

const arg = (name, fallback) => {
  const i = process.argv.indexOf("--" + name);
  return i > 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
};
const WORKER = process.argv.includes("--worker");
const IMPORTS = Number(arg("imports", 40)), ROWS = Number(arg("rows", 5000)), JSON_OUT = arg("json", null);
const SOURCES = ["S1", "S2", "S3", "S4"];
const SITE = "BENCH-01";
const HOUR = 3600000;
const START = Date.UTC(2020, 0, 1), END = Date.UTC(2026, 0, 1);

// The standard 40 × 5000 fixture still uses hourly readings, byte for byte.
// On longer runs keep every interval distinct and in the past: continuing
// hourly through import 250 would be benchmarking rejected rows from 2055.
function intervalFor(imports, rows) {
  if (!Number.isSafeInteger(imports) || imports < 1) throw new Error("--imports must be a positive integer");
  if (!Number.isInteger(rows) || rows < 1 || rows > 5000) throw new Error("--rows must be an integer from 1 to 5000");
  const slots = imports * Math.ceil(rows / SOURCES.length);
  const interval = Math.min(HOUR, Math.floor((END - START) / slots / 1000) * 1000);
  if (!interval) throw new Error("Too many readings for distinct one-second intervals");
  return interval;
}
// Deterministic values around 100 kg: no outliers, no flat runs, no scale jumps.
function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function csv(index, rows, interval) {
  const random = rng(1000 + index), perSource = Math.ceil(rows / SOURCES.length);
  // Oldest import first, all of them years in the past.
  const start = START + index * perSource * interval;
  const lines = ["observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status"];
  for (let n = 0; n < rows; n++) {
    const source = SOURCES[n % SOURCES.length], at = new Date(start + Math.floor(n / SOURCES.length) * interval).toISOString().replace(".000Z", "Z");
    lines.push(["b" + index + "-" + n, SITE, source, at, "CO2", (95 + random() * 10).toFixed(3), "kg", "raw"].join(","));
  }
  return Buffer.from(lines.join("\n") + "\n", "utf8");
}
const size = file => { try { return fs.statSync(file).size; } catch { return 0; } };
const mb = bytes => (bytes / 1048576).toFixed(1);

async function main() {
  const interval = intervalFor(IMPORTS, ROWS);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "izdar-bench-"));
  const store = await LocalStore.open(folder);
  const worker = WORKER ? new (require("../src/import-worker.cjs").ImportWorker)(store) : null;
  try {
    const org = await store.addOrganization("Bench");
    const site = await store.addFacility(org.id, SITE, "Bench site");
    const rows = [];
    console.log("  #  import_ms  max_lag_ms  verify_ms  home_ms  db_mb  rss_mb  status");
    for (let i = 0; i < IMPORTS; i++) {
      const bytes = csv(i, ROWS, interval);
      let lag = 0, last = performance.now();
      const timer = setInterval(() => { const t = performance.now(); lag = Math.max(lag, t - last - 10); last = t; }, 10);
      const t0 = performance.now();
      const name = "bench-" + String(i + 1).padStart(3, "0") + ".csv";
      const imported = worker ? await worker.run("importCsv", [site.id, name, bytes]) : await store.importCsv(site.id, name, bytes);
      const importMs = performance.now() - t0;
      // One more tick so a block at the very end is measured too.
      await new Promise(resolve => setTimeout(resolve, 12));
      clearInterval(timer);
      lag = Math.max(lag, performance.now() - last - 10);
      const t1 = performance.now();
      const verified = worker ? await worker.run("verifyImport", [imported.id]) : store.verifyImport(imported.id);
      const verifyMs = performance.now() - t1;
      const t2 = performance.now();
      store.homeSummary(site.id, null);
      if (worker) store.imports(site.id);
      const homeMs = performance.now() - t2;
      const row = { n: i + 1, import_ms: Math.round(importMs), max_lag_ms: Math.round(lag), verify_ms: Math.round(verifyMs), home_ms: Math.round(homeMs),
        db_mb: Number(mb(size(store.path) + size(store.path + "-wal"))), rss_mb: Number(mb(process.memoryUsage().rss)), status: verified.status,
        accepted: imported.summary.accepted_rows };
      rows.push(row);
      console.log([String(row.n).padStart(3), String(row.import_ms).padStart(9), String(row.max_lag_ms).padStart(11), String(row.verify_ms).padStart(10),
        String(row.home_ms).padStart(8), String(row.db_mb).padStart(6), String(row.rss_mb).padStart(7), " " + row.status].join(""));
      if (verified.status !== "verified" || row.accepted !== ROWS) throw new Error("benchmark import " + row.n + " not verified or rows refused");
    }
    if (JSON_OUT) fs.writeFileSync(JSON_OUT, JSON.stringify({ imports: IMPORTS, rows: ROWS, interval_ms: interval, node: process.version, results: rows }, null, 2));
  } finally {
    await worker?.close();
    await store.close();
    fs.rmSync(folder, { recursive: true, force: true });
  }
}
module.exports = { csv, intervalFor };
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
