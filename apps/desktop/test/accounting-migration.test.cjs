"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const { LocalStore } = require("../src/storage.cjs");
const { newEvent, replay } = require("../src/remediation.cjs");
const { CONTRACT } = require("../src/validation-v1.cjs");

async function folder(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-migrate-accounting-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}
async function fixture(directory, version) {
  const filename = path.join(directory, "izdar-data.sqlite"), db = new DatabaseSync(filename);
  db.exec(await fs.readFile(path.join(__dirname, "fixtures/desktop-v3.sql"), "utf8"));
  if (version >= 4) db.exec("ALTER TABLE imports ADD COLUMN canonical_csv BLOB; ALTER TABLE imports ADD COLUMN canonical_sha256 TEXT; ALTER TABLE imports ADD COLUMN source_format TEXT; ALTER TABLE imports ADD COLUMN conversion_version TEXT; PRAGMA user_version=4");
  if (version >= 5) db.exec("ALTER TABLE imports ADD COLUMN contract_snapshot_json TEXT; ALTER TABLE imports ADD COLUMN contract_sha256 TEXT; PRAGMA user_version=5");
  const source = Buffer.from("observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\nold,PLANTA,S1,2026-10-01T01:00:00Z,SO2,-1,kg,raw\n");
  const sha256 = createHash("sha256").update(source).digest("hex"), organizationId = randomUUID(), facilityId = randomUUID(), importId = randomUUID();
  const event = newEvent(importId, 2, "-1", "2", "Synthetic historical evidence", "synthetic-operator", "2026-10-02T00:00:00Z", "replace", [], sha256);
  // Preserve an actual pre-sorted-json JS event body/hash, not a rewritten one.
  delete event.hash; delete event.hash_version;
  event.hash = createHash("sha256").update(JSON.stringify(event)).digest("hex");
  const report = replay(source, "original.csv", "PLANTA", null, "unified-2026-10-14", [event], CONTRACT);
  db.prepare("INSERT INTO organizations VALUES(?,?,?)").run(organizationId, "Synthetic archive", "2026-10-01T00:00:00Z");
  db.prepare("INSERT INTO facilities(id,organization_id,code,name,created_at) VALUES(?,?,?,?,?)").run(facilityId, organizationId, "PLANTA", "Synthetic", "2026-10-01T00:00:00Z");
  db.prepare(`INSERT INTO imports(id,facility_id,filename,sha256,original_csv,summary_json,records_json,issues_json,totals_json,timeline_json,created_at,validation_ruleset,remediation_head)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(importId, facilityId, "original.csv", sha256, source,
  ...[report.summary, report.records, report.issues, report.totals, report.timeline].map(JSON.stringify), "2026-10-02T00:00:00Z", "unified-2026-10-14", event.hash);
  db.prepare("INSERT INTO row_remediations VALUES(?,?,?,?)").run(randomUUID(), importId, 1, JSON.stringify(event));
  db.close();
  return { filename, importId, facilityId, source, sha256, eventJson: JSON.stringify(event), head: event.hash };
}
function assertEvidence(db, expected) {
  const row = db.prepare("SELECT original_csv,sha256,remediation_head FROM imports WHERE id=?").get(expected.importId);
  assert.deepEqual(Buffer.from(row.original_csv), expected.source); assert.equal(row.sha256, expected.sha256);
  assert.equal(row.remediation_head, expected.head);
  assert.equal(db.prepare("SELECT payload_json FROM row_remediations WHERE import_id=?").get(expected.importId).payload_json, expected.eventJson);
  assert.throws(() => db.exec("DELETE FROM row_remediations"), /append-only/);
}

for (const version of [3, 4, 5]) test(`real schema-v${version} fixture upgrades with unchanged bytes, hashes, ledger and restorable snapshot`, async t => {
  const directory = await folder(t), expected = await fixture(directory, version);
  let store = await LocalStore.open(directory);
  try {
    assert.equal(store.db.exec("PRAGMA user_version")[0].values[0][0], 7);
    assertEvidence(store.db.native, expected);
    assert.equal(store.verifyImport(expected.importId).status, "verified");
    assert.equal(store.accounting.listEmissionSources(expected.facilityId).length, 0);
    assert.equal(store.db.exec("SELECT count(*) FROM period_measurements")[0].values[0][0], 0); // no invented backfill
    const snapshots = (await fs.readdir(store.backups)).filter(name => name.startsWith(`before-upgrade-v${version}-`));
    assert.equal(snapshots.length, 1);
    const backup = path.join(store.backups, snapshots[0]), original = new DatabaseSync(backup);
    assert.equal(original.prepare("PRAGMA user_version").get().user_version, version); assertEvidence(original, expected); original.close();
    const restoredDirectory = await folder(t);
    await fs.copyFile(backup, path.join(restoredDirectory, "izdar-data.sqlite"));
    const restored = await LocalStore.open(restoredDirectory);
    try { assertEvidence(restored.db.native, expected); assert.equal(restored.verifyImport(expected.importId).status, "verified"); }
    finally { await restored.close(); }
    await store.close(); store = await LocalStore.open(directory);
    assert.equal(store.verifyImport(expected.importId).status, "verified");
  } finally { await store.close(); }
});

test("pre-upgrade snapshot includes committed WAL data while another connection is open", async t => {
  const directory = await folder(t), expected = await fixture(directory, 5);
  const writer = new DatabaseSync(expected.filename);
  writer.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0");
  writer.prepare("INSERT INTO organizations VALUES(?,?,?)").run(randomUUID(), "Committed only in WAL", "2026-10-03T00:00:00Z");
  assert.ok((await fs.stat(expected.filename + "-wal")).size > 0);
  let store;
  try {
    store = await LocalStore.open(directory);
    const file = (await fs.readdir(store.backups)).find(f => f.startsWith("before-upgrade-v5-"));
    const backup = new DatabaseSync(path.join(store.backups, file), { readOnly: true });
    assert.equal(backup.prepare("SELECT count(*) AS n FROM organizations").get().n, 2);
    assert.equal(backup.prepare("PRAGMA integrity_check").get().integrity_check, "ok"); backup.close();
    assert.equal(store.verifyImport(expected.importId).status, "verified");
  } finally { if (store) await store.close(); writer.close(); }
});

test("backup failure prevents every structural write and closes the handle", async t => {
  const directory = await folder(t), expected = await fixture(directory, 5);
  const original = await fs.readFile(expected.filename);
  // A file at the backup directory blocks snapshot creation without patching implementation.
  await fs.writeFile(path.join(directory, "backups"), "synthetic obstruction");
  await assert.rejects(LocalStore.open(directory));
  assert.deepEqual(await fs.readFile(expected.filename), original);
  const check = new DatabaseSync(expected.filename);
  assert.equal(check.prepare("PRAGMA user_version").get().user_version, 5); assertEvidence(check, expected); check.close();
  await fs.rm(path.join(directory, "backups"));
  const recovered = await LocalStore.open(directory);
  assert.equal(recovered.verifyImport(expected.importId).status, "verified"); await recovered.close();
});

test("partial migration conflict rolls back, leaves a valid original snapshot and supports restore", async t => {
  const directory = await folder(t), expected = await fixture(directory, 5);
  const collision = new DatabaseSync(expected.filename);
  // Fail late, after earlier new tables/indexes were created in the transaction.
  collision.exec("CREATE TABLE coverage_runs(synthetic_conflict TEXT)"); collision.close();
  await assert.rejects(LocalStore.open(directory), /already exists/);
  const check = new DatabaseSync(expected.filename);
  assert.equal(check.prepare("PRAGMA user_version").get().user_version, 5);
  assert.equal(check.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='period_measurements'").get().n, 0);
  assert.equal(check.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='emission_sources'").get().n, 0);
  assertEvidence(check, expected); check.close();
  const snapshotName = (await fs.readdir(path.join(directory, "backups"))).find(f => f.startsWith("before-upgrade-v5-"));
  const backup = new DatabaseSync(path.join(directory, "backups", snapshotName));
  assertEvidence(backup, expected); assert.equal(backup.prepare("PRAGMA integrity_check").get().integrity_check, "ok"); backup.close();
});

for (const version of [6, 999]) test(`unintegrated/future schema ${version} is refused without disk rewrite`, async t => {
  const directory = await folder(t), expected = await fixture(directory, 5);
  const other = new DatabaseSync(expected.filename); other.exec("PRAGMA user_version=" + version); other.close();
  const original = await fs.readFile(expected.filename);
  await assert.rejects(LocalStore.open(directory), version === 6 ? /unintegratedSchema/ : /более новой версией/);
  assert.deepEqual(await fs.readFile(expected.filename), original);
});

test("corrupt SQLite fails without deleting the original", async t => {
  const directory = await folder(t), filename = path.join(directory, "izdar-data.sqlite"), original = Buffer.from("synthetic corrupt database");
  await fs.writeFile(filename, original); await assert.rejects(LocalStore.open(directory));
  assert.deepEqual(await fs.readFile(filename), original);
});

test("a schema-7 file missing an evidence guard is refused on reopen", async t => {
  const directory = await folder(t), store = await LocalStore.open(directory);
  store.db.run("DROP TRIGGER period_measurements_no_delete");
  const filename = store.path; await store.close();
  const before = await fs.readFile(filename);
  await assert.rejects(LocalStore.open(directory), /schemaMismatch/);
  assert.deepEqual(await fs.readFile(filename), before);
});

test("v5 XLSX canonical bytes, contract snapshot and corrected ledger survive upgrade", async t => {
  const directory = await folder(t);
  let store = await LocalStore.open(directory);
  try {
    const org = await store.addOrganization("Synthetic XLSX archive"), site = await store.addFacility(org.id, "PLANTA", "Synthetic");
    const source = await fs.readFile(path.resolve(__dirname, "../../../data/synthetic/xlsx-fixture.xlsx"));
    const imported = await store.importCsv(site.id, "archive.xlsx", source);
    const changed = await store.remediateRow(imported.id, 3, "replace", "2,5", "Synthetic pre-upgrade correction");
    const before = store.db.native.prepare("SELECT original_csv,canonical_csv,canonical_sha256,contract_snapshot_json,contract_sha256,remediation_head FROM imports WHERE id=?").get(imported.id);
    const events = store.remediationHistory(imported.id);
    require("./helpers/legacy-schema.cjs").removeAccountingFixture(store.db);
    store.db.run("PRAGMA user_version=5"); await store.close();
    store = await LocalStore.open(directory);
    const after = store.db.native.prepare("SELECT original_csv,canonical_csv,canonical_sha256,contract_snapshot_json,contract_sha256,remediation_head FROM imports WHERE id=?").get(imported.id);
    assert.deepEqual(after, before); assert.deepEqual(store.remediationHistory(imported.id), events);
    assert.equal(store.getImport(imported.id).remediation_head, changed.remediation_head);
    assert.equal(store.verifyImport(imported.id).status, "verified");
  } finally { await store.close(); }
});
