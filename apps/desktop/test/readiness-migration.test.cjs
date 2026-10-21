"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs/promises"),
  path = require("node:path"),
  os = require("node:os");
const { LocalStore } = require("../src/storage.cjs"),
  { dropReadiness } = require("./helpers/import-guards.cjs"),
  schema = require("../src/readiness-schema-v23.cjs");
test("22 to 23 preserves populated issue decisions, original source hashes and correction ledgers", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "readiness-migration-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  let s = await LocalStore.open(dir);
  const org = await s.addOrganization("Synthetic"),
    f = await s.addFacility(org.id, "A", "A"),
    r = await s.importCsv(
      f.id,
      "evidence.csv",
      Buffer.from(
        "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\nx,A,S1,2026-10-01T00:00:00Z,CO2,bad,kg,raw\n",
      ),
    );
  await s.issues.scan(
    f.id,
    { start: "2026-10-01T00:00:00Z", end: "2026-10-01T01:00:00Z" },
    null,
  );
  const issue = [...s.issues.state(f.id).issues.values()][0];
  await s.issues.review(
    f.id,
    issue.id,
    issue.latest.hash,
    "status",
    "under_review",
    "Synthetic decision before upgrade",
  );
  await s.remediateRow(r.id, 2, "replace", "2", "Synthetic audited correction");
  const before = {
    report: s.getImport(r.id),
    audit: s.auditTrail(f.id),
    issues: s.db.all("SELECT * FROM issue_events ORDER BY issue_id,sequence"),
  };
  dropReadiness(s.db);
  s.db.run("PRAGMA user_version=22");
  await s.close();
  s = await LocalStore.open(dir);
  assert.equal(s.db.all("PRAGMA user_version")[0].user_version, 23);
  assert.deepEqual(s.getImport(r.id), before.report);
  assert.deepEqual(s.auditTrail(f.id), before.audit);
  assert.deepEqual(
    s.db.all("SELECT * FROM issue_events ORDER BY issue_id,sequence"),
    before.issues,
  );
  assert.equal(s.verifyImport(r.id).status, "verified");
  assert.equal(s.db.all("PRAGMA foreign_key_check").length, 0);
  s.db.run("DROP TRIGGER readiness_head_forward");
  await s.close();
  await assert.rejects(LocalStore.open(dir), /readiness.integrity/);
});
test("schema 23 DDL failure rolls back without altering schema 22", () => {
  const { DiskDatabase } = require("../src/sqlite.cjs"),
    db = new DiskDatabase(":memory:");
  try {
    db.run("PRAGMA user_version=22");
    db.run("CREATE TABLE readiness_events(collision TEXT)");
    assert.throws(() => schema.migrateReadiness(db));
    assert.equal(db.all("PRAGMA user_version")[0].user_version, 22);
    assert.equal(
      db.all("SELECT * FROM sqlite_master WHERE type='trigger'").length,
      0,
    );
  } finally {
    db.close();
  }
});
