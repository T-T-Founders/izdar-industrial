"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { LocalStore, SCHEMA_VERSION } = require("../src/storage.cjs");
const { legacyEdit } = require("./helpers/import-guards.cjs");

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

    for (const suffix of ["", "-wal", "-shm"]) {
      await assert.rejects(updatedVersion.backupTo(originalPath + suffix), /Нельзя перезаписать рабочую базу/);
    }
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
    assert.equal(SCHEMA_VERSION, 20);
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

test("facility profiles survive restart and old imports retain a limit snapshot", async () => {
  const folder = await tempDir();
  try {
    let store = await LocalStore.open(folder);
    const org = await store.addOrganization("Limit Test");
    const site = await store.addFacility(org.id,"PLANT_A","Main");
    assert.deepEqual(store.facilityLimits(site.id).limits,[]);
    const profile = [{indicator:"CO2",source_id:"S1",max_kg_per_observation:10}];
    await store.setFacilityLimits(site.id,profile);
    const initial = await store.importCsv(site.id,"a.csv",csv("PLANT_A",11));
    assert.equal(initial.issues.find(x=>x.code==="limit_exceeded")?.severity,"warning");
    assert.equal(initial.summary.accepted_rows,1);
    assert.equal(store.verifyImport(initial.id).status,"verified");
    await store.setFacilityLimits(site.id,[{indicator:"CO2",max_kg_per_observation:100}]);
    assert.equal(store.verifyImport(initial.id).status,"verified");
    const second = await store.importCsv(site.id,"b.csv",csv("PLANT_A",12));
    // The new threshold is not reached; the only finding is the overlap with a.csv.
    assert.deepEqual(second.issues.map(x=>[x.code,x.related_file]),[["conflicting_import","a.csv"]]);
    await store.close();
    store = await LocalStore.open(folder);
    assert.equal(store.facilityLimits(site.id).limits[0].max_kg_per_observation,100);
    assert.equal(store.verifyImport(initial.id).status,"verified");
    assert.equal(store.verifyImport(second.id).status,"verified");
    await assert.rejects(store.setFacilityLimits(site.id,[{indicator:"CO2",max_kg_per_observation:0}]), /Неверный порог/);
    await store.close();
  } finally { await fs.rm(folder,{recursive:true,force:true}); }
});

test("pre-migration import rulesets remain reproducible after upgrading validator", async () => {
  const { validateCsv: legacy } = require("../src/validation-legacy.cjs");
  const { validateCsv: modern } = require("../src/validation.cjs");
  const input = Buffer.from(CSV_HEAD +
    "a,PLANT_A,S1,2026-10-01T08:00:00Z,CO2,1,kg,raw\n" +
    "b,PLANT_A,S1,2026-10-01T08:00:00Z,CO2,2,kg,raw\n");
  assert.equal(legacy(input,"legacy.csv","PLANT_A").summary.accepted_rows,2);
  assert.equal(modern(input,"modern.csv","PLANT_A").summary.accepted_rows,1);
  const folder = await tempDir();
  try {
    const store = await LocalStore.open(folder);
    const org = await store.addOrganization("Migration Test");
    const site = await store.addFacility(org.id,"PLANT_A","Main");
    const newImport = await store.importCsv(site.id,"legacy.csv",input);
    const prior = legacy(input,"legacy.csv","PLANT_A");
    await store._mutate(() => {
      legacyEdit(store, "UPDATE imports SET validation_ruleset=NULL,contract_snapshot_json=NULL,contract_sha256=NULL,screening_options_json=NULL,input_seal=NULL, limit_profile_json=NULL, summary_json=?, records_json=?, issues_json=?, totals_json=?, timeline_json=? WHERE id=?",[
        JSON.stringify(prior.summary),JSON.stringify(prior.records),JSON.stringify(prior.issues),
        JSON.stringify(prior.totals),JSON.stringify(prior.timeline),newImport.id,
      ]);
    });
    assert.equal(store.verifyImport(newImport.id).status,"verified");
    await store.close();
  } finally { await fs.rm(folder,{recursive:true,force:true}); }
});


test("remediation is append-only, requires a reason and survives restart with source hash", async () => {
  const folder = await tempDir();
  try {
    let store = await LocalStore.open(folder);
    const org = await store.addOrganization("Environmental audit");
    const site = await store.addFacility(org.id, "PLANT_A", "Boiler");
    const imported = await store.importCsv(site.id, "problem.csv", csv("PLANT_A", -5));
    const originalDigest = imported.dataset.sha256;
    assert.equal(imported.summary.invalid_rows,1);
    await assert.rejects(store.remediateRow(imported.id,2,"replace","2"," "), /причин|причина/i);
    const changed = await store.remediateRow(imported.id,2,"replace","2.5","Сверено с лабораторным журналом");
    assert.equal(changed.dataset.sha256, originalDigest);
    assert.equal(changed.summary.accepted_rows,1);
    assert.equal(changed.records[0].value,"2.5");
    assert.equal(changed.remediations[0].old_value,"-5");
    assert.equal(changed.remediations[0].reason,"Сверено с лабораторным журналом");
    assert.equal(store.verifyImport(imported.id).status,"verified");
    assert.equal(store.auditTrail(site.id)[0].row_number,2);
    await store.close();
    store = await LocalStore.open(folder);
    assert.equal(store.verifyImport(imported.id).status,"verified");
    assert.equal(store.remediationHistory(imported.id).length,1);
    assert.equal(store.getImport(imported.id).summary.accepted_rows,1);
    await store.close();
  } finally { await fs.rm(folder,{recursive:true,force:true}); }
});

test("tampered remediation ledger is rejected and cannot accept new corrections", async () => {
  const folder = await tempDir();
  try {
    const store = await LocalStore.open(folder);
    const org = await store.addOrganization("Immutable ledger");
    const site = await store.addFacility(org.id,"PLANT_A","Facility");
    const imp = await store.importCsv(site.id,"tamper.csv",csv("PLANT_A",-1));
    await store.remediateRow(imp.id,2,"replace","1","Верифицировано");
    const entry = store.remediationHistory(imp.id)[0];
    entry.reason = "Несанкционированная подмена";
    assert.throws(() => store.db.run("UPDATE row_remediations SET sequence=sequence+1"), /append-only/);
    // A privileged attacker can disable local triggers; the chain still detects modified events.
    store.db.run("DROP TRIGGER row_remediations_no_update");
    store.db.run("UPDATE row_remediations SET payload_json=?", [JSON.stringify(entry)]);
    assert.equal(store.verifyImport(imp.id).status,"mismatch");
    await assert.rejects(store.remediateRow(imp.id,2,"replace","2","Перепроверка"), /целостност/i);
    await store.close();
  } finally { await fs.rm(folder,{recursive:true,force:true}); }
});

test("remediation creates durable audited correction, immutable SQLite ledger and verifiable chain",async()=>{
  const folder=await tempDir();
  try{
    let store=await LocalStore.open(folder);
    const org=await store.addOrganization("Remediation QA");
    const facility=await store.addFacility(org.id,"PLANT_A","Site");
    const source=csv("PLANT_A",-5);
    const original=await store.importCsv(facility.id,"broken.csv",source);
    assert.equal(original.summary.invalid_rows,1);
    await assert.rejects(store.remediateRow(original.id,2,"replace","5","  "),/причин/i);
    const corrected=await store.remediateRow(original.id,2,"replace","5","Сверено с журналом ПЭК");
    assert.equal(corrected.summary.invalid_rows,0);
    assert.equal(corrected.summary.accepted_rows,1);
    assert.equal(corrected.records[0].value,"5");
    assert.equal(corrected.dataset.sha256,original.dataset.sha256);
    assert.equal(corrected.remediations[0].old_value,"-5");
    assert.equal(corrected.remediations[0].reason,"Сверено с журналом ПЭК");
    assert.equal(store.auditTrail(facility.id).length,1);
    assert.equal(store.verifyImport(original.id).status,"verified");
    assert.throws(()=>store.db.run("DELETE FROM row_remediations"),/append-only/);
    assert.throws(()=>store.db.run("UPDATE row_remediations SET sequence=99"),/append-only/);
    await store.close();
    store=await LocalStore.open(folder);
    assert.equal(store.verifyImport(original.id).status,"verified");
    assert.equal(store.getImport(original.id).records[0].value,"5");
    const originalRow=store.db.exec("SELECT original_csv FROM imports WHERE id='"+original.id+"'");
    assert.ok(Buffer.from(originalRow[0].values[0][0]).equals(source));
    await store.close();
  }finally{await fs.rm(folder,{recursive:true,force:true});}
});
