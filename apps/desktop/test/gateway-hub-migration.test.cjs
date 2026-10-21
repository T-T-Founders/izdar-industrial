"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs/promises"),
  path = require("node:path"),
  os = require("node:os");
const { LocalStore } = require("../src/storage.cjs"),
  { DiskDatabase } = require("../src/sqlite.cjs"),
  schema = require("../src/gateway-handoff-schema-v24.cjs"),
  { dropGatewayHandoff } = require("./helpers/import-guards.cjs");
test("schema 23 to 24 preserves sources, corrections, readiness and old tabular folder permissions", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "gateway-migration-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  let s = await LocalStore.open(dir);
  const o = await s.addOrganization("Synthetic"),
    f = await s.addFacility(o.id, "A", "A");
  const r = await s.importCsv(
    f.id,
    "test.csv",
    Buffer.from(
      "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\nx,A,S1,2026-10-01T00:00:00Z,SO2,2,kg,raw\n",
    ),
  );
  await s.remediateRow(r.id, 2, "replace", "3", "Synthetic before migration");
  const folder = await s.hub.addFolder(f.id, {
    path: "/synthetic/approved",
    device: "1",
    inode: "1",
  });
  const x = await require("./helpers/core-fixture.cjs").setup(
    s,
    "READINESS",
    "interval-mass-v1",
    "kg",
  );
  const assessment = await s.readiness.assess(
    x.facility.id,
    {
      period_id: x.period.id,
      expectations: [
        { source_id: x.source.id, catalog_revision_id: x.catalog.id },
      ],
      reason: "Synthetic retained assessment before schema 24",
    },
    null,
  );
  const readinessBefore = s.readiness.detail(
    x.facility.id,
    assessment.id,
    "reasons",
    0,
  );
  const before = {
    report: s.getImport(r.id),
    audit: s.auditTrail(f.id),
    events: s.db.all("SELECT * FROM hub_folder_events"),
    readiness: s.db.all("SELECT * FROM readiness_events"),
  };
  dropGatewayHandoff(s.db);
  s.db.run("PRAGMA user_version=23");
  await s.close();
  s = await LocalStore.open(dir);
  assert.equal(s.db.all("PRAGMA user_version")[0].user_version, 24);
  assert.deepEqual(s.getImport(r.id), before.report);
  assert.deepEqual(s.auditTrail(f.id), before.audit);
  assert.deepEqual(s.db.all("SELECT * FROM hub_folder_events"), before.events);
  assert.deepEqual(
    s.db.all("SELECT * FROM readiness_events"),
    before.readiness,
  );
  assert.ok(before.readiness.length > 0);
  assert.deepEqual(
    s.readiness.detail(x.facility.id, assessment.id, "reasons", 0),
    readinessBefore,
  );
  assert.equal(s.hub.folder(folder.id).protocol, "tabular");
  assert.equal(s.verifyImport(r.id).status, "verified");
  assert.equal(s.db.all("PRAGMA foreign_key_check").length, 0);
  s.db.run("DROP TRIGGER hub_gateway_no_delete");
  await s.close();
  await assert.rejects(LocalStore.open(dir), /hub.integrityMismatch/);
});
test("schema 24 migration failure rolls back all DDL and preserves user_version 23", () => {
  const db = new DiskDatabase(":memory:");
  try {
    db.run("PRAGMA user_version=23");
    db.run("CREATE TABLE hub_folders(id TEXT PRIMARY KEY)");
    const run = db.run.bind(db);
    db.run = (sql, ...args) => {
      if (sql.startsWith("CREATE TRIGGER hub_gateway_no_delete"))
        throw Error("Synthetic DDL fault");
      return run(sql, ...args);
    };
    assert.throws(() => schema.migrate(db), /DDL fault/);
    assert.equal(db.all("PRAGMA user_version")[0].user_version, 23);
    assert.equal(
      db.all("SELECT * FROM sqlite_master WHERE name LIKE 'hub_gateway%'")
        .length,
      0,
    );
  } finally {
    db.close();
  }
});
test("Gateway folder approval is immutable, cannot upgrade a used tabular approval and detects changed approval hashes", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "gateway-approval-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const s = await LocalStore.open(dir);
  t.after(() => s.close());
  const o = await s.addOrganization("Synthetic"),
    f = await s.addFacility(o.id, "A", "A"),
    folder = await s.hub.addFolder(
      f.id,
      { path: "/synthetic", device: "1", inode: "1" },
      "gateway-evidence-v1",
    );
  const tabular = await s.hub.addFolder(f.id, {
    path: "/synthetic/tabular",
    device: "1",
    inode: "2",
  });
  await s.hub.enqueue(
    tabular.id,
    "source.csv",
    Buffer.from("Synthetic queued source"),
    "test",
  );
  assert.throws(
    () => require("../src/gateway-handoff.cjs").approve(s.hub, tabular),
    /new folder approval/,
  );
  assert.throws(() => s.db.run("DELETE FROM hub_gateway_folders"), /immutable/);
  assert.throws(
    () =>
      s.db.run(
        "INSERT OR REPLACE INTO hub_gateway_folders SELECT * FROM hub_gateway_folders",
      ),
    /replaced/,
  );
  s.db.run("DROP TRIGGER hub_gateway_no_update");
  s.db.run("UPDATE hub_gateway_folders SET approval_hash=?", ["0".repeat(64)]);
  s.db.run(schema.OBJECTS.hub_gateway_no_update);
  assert.throws(() => s.hub.folder(folder.id), /integrityMismatch/);
});
