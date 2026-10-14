"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { LocalStore, SCHEMA_VERSION } = require("../src/storage.cjs");

const CSV_HEAD = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n";
const csv = (code, n = 2) => Buffer.from(CSV_HEAD +
  "obs1," + code + ",S1,2026-10-01T10:00:00Z,CO2," + n + ",kg,reviewed\n");

async function tempDir() { return fs.mkdtemp(path.join(os.tmpdir(), "izdar-local-first-test-")); }

test("all organizations, CSV data, findings and originals survive restart/update", async () => {
  const folder = await tempDir();
  try {
    const first = await LocalStore.open(folder);
    const org = await first.addOrganization("Industrial Test Company");
    const site = await first.addFacility(org.id, "PLANT_A", "Workshop A");
    const report = await first.importCsv(site.id, "original.csv", csv("PLANT_A", 2));
    assert.equal(report.summary.accepted_rows, 1);
    assert.equal(first.verifyImport(report.id).status, "verified");
    const originalPath = first.getLocation().dataFile;
    assert.ok(originalPath.startsWith(folder));
    await first.close();

    // A new application release opens the SAME OS userData directory.
    const updatedVersion = await LocalStore.open(folder);
    assert.equal(updatedVersion.organizations()[0].id, org.id);
    assert.equal(updatedVersion.facilities(org.id)[0].id, site.id);
    const stored = updatedVersion.imports(site.id);
    assert.equal(stored.length, 1);
    assert.equal(stored[0].id, report.id);
    assert.equal(updatedVersion.getImport(report.id).records[0].value, "2");
    assert.equal(updatedVersion.verifyImport(report.id).status, "verified");
    assert.equal(updatedVersion.getLocation().dataFile, originalPath);

    const customBackup = path.join(folder, "portable-backup.sqlite");
    const backup = await updatedVersion.backupTo(customBackup);
    assert.equal(backup.success, true);
    assert.ok((await fs.stat(customBackup)).size > 0);
    assert.ok((await fs.stat(originalPath)).size > 0);
    await updatedVersion.close();

    const thirdRun = await LocalStore.open(folder);
    assert.equal(thirdRun.imports(site.id).length, 1);
    assert.equal(thirdRun.verifyImport(report.id).status, "verified");
    await thirdRun.close();
  } finally { await fs.rm(folder, { recursive: true, force: true }); }
});

test("invalid CSV and duplicate imports do not delete or alter existing data", async () => {
  const folder = await tempDir();
  try {
    const store = await LocalStore.open(folder);
    const org = await store.addOrganization("Test Client");
    const site = await store.addFacility(org.id, "PLANT_B", "Smelter B");
    const successful = await store.importCsv(site.id, "sample.csv", csv("PLANT_B"));
    await assert.rejects(store.importCsv(site.id, "sample.csv", csv("PLANT_B")), /уже сохранён/);
    await assert.rejects(store.importCsv(site.id, "different.csv", Buffer.from("not,a,valid,schema\nx\n")), /столбцы|CSV/);
    assert.equal(store.imports(site.id).length, 1);
    assert.equal(store.verifyImport(successful.id).status, "verified");
    await store.close();
  } finally { await fs.rm(folder, { recursive: true, force: true }); }
});

test("organizations are isolated by selected facility and backups are separate", async () => {
  const folder = await tempDir();
  try {
    const db = await LocalStore.open(folder);
    const a = await db.addOrganization("First Facility Group");
    const b = await db.addOrganization("Second Facility Group");
    const siteA = await db.addFacility(a.id, "PLANT_A", "Alpha");
    const siteB = await db.addFacility(b.id, "PLANT_B", "Bravo");
    const first = await db.importCsv(siteA.id, "a.csv", csv("PLANT_A"));
    await db.importCsv(siteB.id, "b.csv", csv("PLANT_B", 8));
    assert.deepEqual(db.imports(siteA.id).map(x => x.id), [first.id]);
    assert.equal(db.imports(siteB.id).length, 1);
    assert.equal(db.imports().length, 2);
    const backupFile = path.join(folder, "outside-user-installer.sqlite");
    await db.backupTo(backupFile);
    assert.ok((await fs.readFile(backupFile)).subarray(0, 15).toString().startsWith("SQLite format"));
    const files = await fs.readdir(path.join(folder, "backups"));
    assert.ok(files.some(name => name.startsWith("backup-")));
    assert.equal(SCHEMA_VERSION, 1);
    await db.close();
  } finally { await fs.rm(folder, { recursive: true, force: true }); }
});

test("newer schema is refused without overwriting the customer's disk file", async () => {
  const folder = await tempDir();
  try {
    const first = await LocalStore.open(folder);
    const org = await first.addOrganization("Never-delete-test");
    const pathToData = first.getLocation().dataFile;
    await first.close();
    const SQL = await require("sql.js")({ locateFile: f => require.resolve("sql.js/dist/" + f) });
    const bytes = await fs.readFile(pathToData);
    const db = new SQL.Database(bytes);
    db.run("PRAGMA user_version = 999");
    await fs.writeFile(pathToData, Buffer.from(db.export()));
    db.close();
    const original = await fs.readFile(pathToData);
    await assert.rejects(LocalStore.open(folder), /более новой версией/);
    assert.deepEqual(await fs.readFile(pathToData), original);
    assert.ok(org.id);
  } finally { await fs.rm(folder, { recursive: true, force: true }); }
});
