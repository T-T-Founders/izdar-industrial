"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { LocalStore } = require("../src/storage.cjs");
const { CONTRACT } = require("../src/validation.cjs");
const { validateCsv: v1 } = require("../src/validation-v1.cjs");
const { createHash } = require("node:crypto");
const head="observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n";
const csv=Buffer.from(head+"o1,PLANTA,s,2026-10-01T10:00:00.1Z,CO2,0.0005,kg,raw\n");

test("v4 import, original event digest and fractional timestamps survive disk upgrade",async()=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),"izdar-v4-"));let store;
  try {
    store=await LocalStore.open(folder);
    const org=await store.addOrganization("Synthetic archive"), site=await store.addFacility(org.id,"PLANTA","Synthetic site");
    const report=await store.importCsv(site.id,"before.csv",csv);
    const frozen=v1(csv,"before.csv","PLANTA");
    store.db.run("UPDATE imports SET validation_ruleset='unified-2026-10-14', summary_json=?,records_json=?,issues_json=?,totals_json=?,timeline_json=? WHERE id=?",
      [JSON.stringify(frozen.summary),JSON.stringify(frozen.records),JSON.stringify(frozen.issues),JSON.stringify(frozen.totals),JSON.stringify(frozen.timeline),report.id]);
    for(const name of ["contract_snapshot_json","contract_sha256"])store.db.run("ALTER TABLE imports DROP COLUMN "+name);
    store.db.run("PRAGMA user_version=4");await store.close();
    store=await LocalStore.open(folder);
    assert.equal(store.verifyImport(report.id).status,"verified");
    assert.deepEqual(store.getImport(report.id).records,frozen.records);
    assert.equal(store.getImport(report.id).dataset.sha256,report.dataset.sha256);
    assert.ok((await fs.readdir(store.backups)).some(name=>name.startsWith("before-upgrade-v4-")));
    const updated=await store.remediateRow(report.id,2,"replace","0.1","Synthetic historical correction");
    assert.equal(updated.records[0].observed_at_utc,frozen.records[0].observed_at_utc);
    assert.equal(store.verifyImport(report.id).status,"verified");
  } finally {if(store)await store.close();await fs.rm(folder,{recursive:true,force:true});}
});

test("contract edits leave persisted replay intact, tampering is blocked",async()=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),"izdar-snapshot-"));let store;
  const ratio=CONTRACT.anomaly.median_ratio;
  try {
    store=await LocalStore.open(folder);
    const org=await store.addOrganization("Synthetic snapshots"), site=await store.addFacility(org.id,"PLANTA","Synthetic site");
    const bytes=Buffer.from(head+Array.from({length:6},(_,i)=>`o${i},PLANTA,s,2026-10-01T10:0${i}:00Z,CO2,${i===5?100:1},kg,raw\n`).join(""));
    const report=await store.importCsv(site.id,"before.csv",bytes);
    assert.equal(report.summary.warnings,1);
    CONTRACT.anomaly.median_ratio=1000;
    assert.equal(store.verifyImport(report.id).status,"verified");
    assert.equal((await store.remediateRow(report.id,7,"replace","80","Synthetic snapshot test")).summary.warnings,1);
    store.db.run("UPDATE imports SET contract_sha256=? WHERE id=?",["0".repeat(64),report.id]);
    assert.equal(store.verifyImport(report.id).status,"mismatch");
    assert.throws(()=>store.exportPek(report.id,"xlsx"),/целостност|integrity/i);
  } finally {CONTRACT.anomaly.median_ratio=ratio;if(store)await store.close();await fs.rm(folder,{recursive:true,force:true});}
});

test("large SQLite payload stays on disk during open, listing, writes and backup",async()=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),"izdar-volume-"));let store;
  const readFile=fs.readFile;
  try {
    store=await LocalStore.open(folder);
    const org=await store.addOrganization("Synthetic volume"), site=await store.addFacility(org.id,"PLANTA","Synthetic site");
    const report=await store.importCsv(site.id,"volume.csv",csv);
    // Volume fixture only: not a valid source. SQLite allocates pages without a JS blob.
    await store._mutate(()=>store.db.run("UPDATE imports SET original_csv=zeroblob(33554432) WHERE id=?",[report.id]));
    await store.close();
    fs.readFile=async(filename,...args)=>{
      if(String(filename).endsWith(".sqlite"))throw Error("Whole-file SQLite read is forbidden");
      return readFile(filename,...args);
    };
    store=await LocalStore.open(folder);
    assert.equal(store.db.export,undefined);
    assert.equal(store.imports(site.id).length,1);
    assert.equal(store.getImport(report.id).records.length,1);
    await store.addOrganization("Another bounded write");
    const backup=path.join(folder,"consistent.sqlite");
    await store.backupTo(backup);
    assert.ok((await fs.stat(backup)).size>33554432);
    assert.equal(store.db.exec("PRAGMA cache_size")[0].values[0][0],-8192);
  } finally {fs.readFile=readFile;if(store)await store.close();await fs.rm(folder,{recursive:true,force:true});}
});

test("selected-facility policy rejects a mixed intake without partial persistence",async()=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),"izdar-facility-"));let store;
  try {
    store=await LocalStore.open(folder);
    const org=await store.addOrganization("Synthetic facilities"), site=await store.addFacility(org.id,"PLANTA","Synthetic site");
    await assert.rejects(store.importCsv(site.id,"mixed.csv",Buffer.from(head+"a,PLANTA,s,2026-10-01T10:00:00Z,CO2,1,kg,raw\nb,PLANTB,s,2026-10-01T10:01:00Z,CO2,1,kg,raw\n")),/selected facility/);
    assert.equal(store.imports(site.id).length,0);
  } finally {if(store)await store.close();await fs.rm(folder,{recursive:true,force:true});}
});

test("historical insertion-order hashes remain readable without rewriting",()=>{
  const { payloadHash,verifyChain }=require("../src/remediation.cjs");
  const event={sequence:1,import_id:"synthetic",row_number:2,field:"value",old_value:"1",new_value:"2",reason:"old",actor:"qa",timestamp:"2026-10-14T00:00:00Z",kind:"replace",source_sha256:"a".repeat(64),previous_hash:"0".repeat(64)};
  event.hash=createHash("sha256").update(JSON.stringify(event)).digest("hex");
  assert.equal(payloadHash(event),event.hash);
  assert.ok(verifyChain([event],event.hash,event.source_sha256));
  assert.equal(verifyChain([{...event,hash_version:"unknown"}],event.hash,event.source_sha256),false);
});
