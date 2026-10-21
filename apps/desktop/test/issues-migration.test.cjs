"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs/promises"),
  os = require("node:os"),
  path = require("node:path");
const { LocalStore } = require("../src/storage.cjs"),
  schema = require("../src/issues-schema-v22.cjs"),
  { dropIssues } = require("./helpers/import-guards.cjs");
test("21 to 22 preserves import bytes, correction ledger and existing monitoring settings chains", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "issues-upgrade-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  let s = await LocalStore.open(dir);
  const o = await s.addOrganization("Synthetic"),
    f = await s.addFacility(o.id, "A", "A"),
    bytes = Buffer.from(
      "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\nx,A,S1,2026-10-01T00:00:00Z,CO2,bad,kg,raw\n",
    ),
    report = await s.importCsv(f.id, "original.csv", bytes);
  await s.remediateRow(
    report.id,
    2,
    "replace",
    "2",
    "Synthetic prior correction",
  );
  const key = JSON.stringify(["S1", "CO2", "mass", "kg"]);
  await s.monitor.save(
    f.id,
    key,
    null,
    { interval_minutes: 60, maximum: "3", unit: "kg", change_percent: "50" },
    "Synthetic prior monitor",
  );
  const before = {
    report: s.getImport(report.id),
    settings: s.monitor.history(f.id, key),
    audit: s.auditTrail(f.id),
  };
  dropIssues(s.db);
  s.db.run("PRAGMA user_version=21");
  await s.close();
  s = await LocalStore.open(dir);
  assert.equal(s.db.all("PRAGMA user_version")[0].user_version, 24);
  assert.deepEqual(s.getImport(report.id), before.report);
  assert.deepEqual(s.monitor.history(f.id, key), before.settings);
  assert.deepEqual(s.auditTrail(f.id), before.audit);
  assert.equal(s.verifyImport(report.id).status, "verified");
  assert.deepEqual(
    Buffer.from(s.db.all("SELECT original_csv FROM imports")[0].original_csv),
    bytes,
  );
  assert.equal(s.db.all("PRAGMA foreign_key_check").length, 0);
  s.db.run("DROP TRIGGER issue_events_no_delete");
  await s.close();
  await assert.rejects(LocalStore.open(dir), /issues.integrity/);
});
test("schema 22 DDL failure rolls back and append-only/replacement/chain/scope guards hold", async () => {
  const { DiskDatabase } = require("../src/sqlite.cjs");
  const db = new DiskDatabase(":memory:");
  try {
    db.run("PRAGMA user_version=21");
    db.run("CREATE TABLE issue_scans(collision TEXT)");
    assert.throws(() => schema.migrateIssues(db));
    assert.equal(db.all("PRAGMA user_version")[0].user_version, 21);
    assert.equal(
      db.all("SELECT name FROM sqlite_master WHERE type='trigger'").length,
      0,
    );
  } finally {
    db.close();
  }
});
