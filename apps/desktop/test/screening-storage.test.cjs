"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { LocalStore } = require("../src/storage.cjs");
const { rawRun, raw, downgradeToV15 } = require("./helpers/import-guards.cjs");

const HEAD = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n";
const at = (day, h) => "2026-10-" + String(day).padStart(2, "0") + "T" + String(h).padStart(2, "0") + ":00:00Z";
// Synthetic day of hourly CO2 around 5 kg; `edit` swaps [value, unit] for chosen hours.
const day = (d, edit = () => null, prefix = "d" + d + "-") => Buffer.from(HEAD + Array.from({ length: 24 }, (_, h) => {
  const [value, unit] = edit(h) || [(5 + 0.3 * Math.sin(h * 1.3 + d)).toFixed(3), "kg"];
  return [prefix + h, "PLANTA", "S1", at(d, h), "CO2", value, unit, "raw"].join(",");
}).join("\n") + "\n");

async function withStore(t, fn) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-screening-"));
  const store = await LocalStore.open(folder);
  t.after(async () => { await store.close(); await fs.rm(folder, { recursive: true, force: true }); });
  const org = await store.addOrganization("Synthetic screening"), site = await store.addFacility(org.id, "PLANTA", "Synthetic site");
  return fn(store, site);
}

test("later imports are screened against the facility history and stay reproducible", async t => withStore(t, async (store, site) => {
  const first = await store.importCsv(site.id, "day1.csv", day(1));
  assert.equal(first.validation_ruleset, "unified-2026-10-14-v5");
  assert.equal(first.reporting_utc_offset_minutes, 300);
  assert.deepEqual(first.confirmable_codes, ["relative_outlier", "relative_drop", "scale_suspect", "flatline"]);
  // Two rows are too few for a file-only median; history still catches the spike.
  const small = await store.importCsv(site.id, "small.csv", Buffer.from(HEAD + "s1,PLANTA,S1," + at(3, 0) + ",CO2,5.1,kg,raw\ns2,PLANTA,S1," + at(3, 1) + ",CO2,17,kg,raw\n"));
  assert.deepEqual(small.issues.map(i => [i.row, i.code]), [[3, "relative_outlier"]]);
  assert.ok(Math.abs(small.issues[0].expected_kg - 5) < 0.3);
  // A whole file typed in tonnes looks consistent on its own; history exposes it.
  const tonnes = await store.importCsv(site.id, "day2.csv", day(2, h => [(5 + h / 100).toFixed(2), "t"]));
  assert.equal(tonnes.issues.filter(i => i.code === "scale_suspect").length, 24);
  assert.deepEqual(tonnes.totals, []);
  for (const report of [first, small, tonnes]) assert.equal(store.verifyImport(report.id).status, "verified");
  // Correcting one row and confirming another are both replayed from the ledger.
  const fixed = await store.remediateRow(tonnes.id, 2, "replace", "0.005", "Synthetic unit correction");
  assert.ok(!fixed.issues.some(i => i.row === 2));
  const confirmed = await store.remediateRow(tonnes.id, 3, "confirm", "", "Synthetic confirmed release");
  assert.ok(!confirmed.issues.some(i => i.row === 3));
  assert.equal(confirmed.summary.accepted_rows, 2);
  assert.equal(store.verifyImport(tonnes.id).status, "verified");
  // History is frozen with the import: later uploads do not change earlier results.
  await store.importCsv(site.id, "day4.csv", day(4, h => h === 5 ? ["90", "kg"] : null));
  assert.equal(store.verifyImport(small.id).status, "verified");
}));

test("overlapping files are flagged with the earlier file; overlap findings cannot be confirmed away", async t => withStore(t, async (store, site) => {
  await store.importCsv(site.id, "september.csv", day(1));
  const overlap = await store.importCsv(site.id, "export.csv", day(1, h => h === 7 ? ["9.9", "kg"] : null, "x"));
  const byCode = code => overlap.issues.filter(i => i.code === code);
  assert.equal(byCode("duplicate_import").length, 23);
  assert.deepEqual(byCode("conflicting_import").map(i => [i.row, i.related_file, i.severity]), [[9, "september.csv", "warning"]]);
  await assert.rejects(store.remediateRow(overlap.id, 2, "confirm", "", "Synthetic"), /Подтвердить можно только/);
  assert.equal(store.verifyImport(overlap.id).status, "verified");
}));

test("the reporting day offset is a facility setting frozen per import", async t => withStore(t, async (store, site) => {
  const rows = Buffer.from(HEAD + "a,PLANTA,S1,2026-10-01T18:00:00Z,CO2,1,kg,raw\nb,PLANTA,S1,2026-10-01T20:00:00Z,CO2,2,kg,raw\n");
  const local = await store.importCsv(site.id, "a.csv", rows);
  assert.deepEqual(local.timeline.map(x => x.date), ["2026-10-01", "2026-10-02"]);
  await assert.rejects(store.setReportingOffset(site.id, 17), /часовой пояс/);
  await assert.rejects(store.setReportingOffset(site.id, 900), /часовой пояс/);
  assert.equal((await store.setReportingOffset(site.id, 0)).reporting_utc_offset_minutes, 0);
  const utc = await store.importCsv(site.id, "b.csv", Buffer.from(HEAD + "c,PLANTA,S2,2026-10-01T18:00:00Z,CO2,1,kg,raw\nd,PLANTA,S2,2026-10-01T20:00:00Z,CO2,2,kg,raw\n"));
  assert.deepEqual(utc.timeline.map(x => x.date), ["2026-10-01"]);
  assert.equal(store.verifyImport(local.id).status, "verified");
  assert.equal(store.facilities().find(f => f.id === site.id).reporting_utc_offset_minutes, 0);
}));

test("a tampered or misplaced screening snapshot fails closed", async t => withStore(t, async (store, site) => {
  await store.importCsv(site.id, "day1.csv", day(1));
  const report = await store.importCsv(site.id, "day2.csv", day(2, h => h === 3 ? ["30", "kg"] : null));
  const stored = JSON.parse(store.db.exec("SELECT screening_options_json FROM imports WHERE id='" + report.id + "'")[0].values[0][0]);
  assert.ok(stored.history.baselines["S1|CO2"].n === 24);
  rawRun(store, "UPDATE imports SET screening_options_json=? WHERE id=?", [JSON.stringify({ ...stored, history: {} }), report.id]);
  assert.equal(store.verifyImport(report.id).status, "mismatch");
  rawRun(store, "UPDATE imports SET screening_options_json=NULL WHERE id=?", [report.id]);
  assert.equal(store.verifyImport(report.id).status, "mismatch");
  await assert.rejects(store.remediateRow(report.id, 5, "confirm", "", "Synthetic"), /Целостность импорта нарушена/);
  rawRun(store, "UPDATE imports SET screening_options_json=?, validation_ruleset='unified-2026-10-14-v3' WHERE id=?", [JSON.stringify(stored), report.id]);
  assert.equal(store.verifyImport(report.id).status, "mismatch");
}));

test("schema 13 databases upgrade to the current schema without changing stored imports", async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-v14-"));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  let store = await LocalStore.open(folder);
  const org = await store.addOrganization("Synthetic"), site = await store.addFacility(org.id, "PLANTA", "Synthetic site");
  const report = await store.importCsv(site.id, "day1.csv", day(1));
  const before = store.getImport(report.id);
  require("./helpers/import-guards.cjs").dropHub(store.db);
  store.db.run("PRAGMA user_version=13"); await store.close();
  store = await LocalStore.open(folder);
  try {
    assert.equal(store.db.exec("PRAGMA user_version")[0].values[0][0], 23);
    assert.deepEqual(store.getImport(report.id), before);
    assert.equal(store.verifyImport(report.id).status, "verified");
    assert.ok((await fs.readdir(store.backups)).some(name => name.startsWith("before-upgrade-v13-")));
  } finally { await store.close(); }
});
