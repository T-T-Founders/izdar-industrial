"use strict";
const FIXED_AT = "2026-10-01T00:00:00.000Z"; // frozen: fixtures must not depend on the clock
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), os = require("node:os"), path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { LocalStore } = require("../src/storage.cjs"), { DiskDatabase } = require("../src/sqlite.cjs");
const { forecastFixture } = require("./helpers/forecast-fixture.cjs");
const { downgradeToV15 } = require("./helpers/import-guards.cjs");

for (const fail of [false, true]) test(`schema 14→15 preserves corrected import/forecast bytes, WAL and restore${fail ? " after late rollback" : ""}`, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-v15-"));
  let store = await LocalStore.open(dir), writer;
  t.after(async () => { writer?.close(); await store?.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const x = await forecastFixture(store);
  const forecast = await store.forecasts.createForecastRun(x.forecastInput);
  await store.remediateRow(x.imported.id, 2, "replace", "1.1", "Synthetic pre-upgrade correction");
  const before = { source: store.getImport(x.imported.id), events: store.remediationHistory(x.imported.id),
    json: Buffer.from((await store.forecasts.buildForecastExport(forecast.manifest.id, "json")).bytes),
    xlsx: Buffer.from((await store.forecasts.buildForecastExport(forecast.manifest.id, "xlsx")).bytes) };
  downgradeToV15(store);
  store.db.run("ALTER TABLE imports DROP COLUMN input_seal; ALTER TABLE imports DROP COLUMN source_rows_json; PRAGMA user_version=14");
  writer = new DatabaseSync(store.path);
  writer.prepare("INSERT INTO organizations VALUES(?,?,?)").run("wal-v15", "Synthetic WAL witness", FIXED_AT);
  await store.close(); store = null;
  if (fail) {
    const run = DiskDatabase.prototype.run;
    DiskDatabase.prototype.run = function(sql, ...args) {
      if (sql === "ALTER TABLE imports ADD COLUMN input_seal TEXT") throw Error("synthetic late schema15 failure");
      return run.call(this, sql, ...args);
    };
    try { await assert.rejects(LocalStore.open(dir), /late schema15 failure/); }
    finally { DiskDatabase.prototype.run = run; }
    assert.equal(writer.prepare("PRAGMA user_version").get().user_version, 14);
    assert.ok(!writer.prepare("PRAGMA table_info(imports)").all().some(c => ["input_seal", "source_rows_json"].includes(c.name)));
  }
  const check = async s => {
    assert.equal(s.db.exec("PRAGMA user_version")[0].values[0][0], 19);
    assert.equal(s.verifyImport(x.imported.id).status, "verified");
    assert.deepEqual(s.getImport(x.imported.id), before.source);
    assert.deepEqual(s.remediationHistory(x.imported.id), before.events);
    assert.deepEqual(Buffer.from((await s.forecasts.buildForecastExport(forecast.manifest.id, "json")).bytes), before.json);
    assert.deepEqual(Buffer.from((await s.forecasts.buildForecastExport(forecast.manifest.id, "xlsx")).bytes), before.xlsx);
    assert.ok(s.organizations().some(o => o.id === "wal-v15"));
  };
  store = await LocalStore.open(dir); writer.close(); writer = null; await check(store);
  const backup = (await fs.readdir(store.backups)).find(n => n.startsWith("before-upgrade-v14-"));
  assert.ok(backup);
  const restored = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-v15-restore-"));
  try {
    await fs.copyFile(path.join(store.backups, backup), path.join(restored, "izdar-data.sqlite"));
    const s = await LocalStore.open(restored);
    try { await check(s); } finally { await s.close(); }
  } finally { await fs.rm(restored, { recursive: true, force: true }); }
});

test("schema15 refuses migration before DDL when its WAL snapshot fails", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-v15-backup-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = await LocalStore.open(dir);
  downgradeToV15(store);
  store.db.run("ALTER TABLE imports DROP COLUMN input_seal; ALTER TABLE imports DROP COLUMN source_rows_json; PRAGMA user_version=14");
  await store.close();
  const snapshot = LocalStore.prototype._snapshot;
  LocalStore.prototype._snapshot = async () => { throw Error("synthetic snapshot failure"); };
  try { await assert.rejects(LocalStore.open(dir), /synthetic snapshot failure/); }
  finally { LocalStore.prototype._snapshot = snapshot; }
  const db = new DatabaseSync(path.join(dir, "izdar-data.sqlite"));
  try {
    assert.equal(db.prepare("PRAGMA user_version").get().user_version, 14);
    assert.ok(!db.prepare("PRAGMA table_info(imports)").all().some(c => c.name === "source_rows_json"));
  } finally { db.close(); }
});
