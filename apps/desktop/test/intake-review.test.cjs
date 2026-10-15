"use strict";
const test=require("node:test"), assert=require("node:assert/strict"), fs=require("node:fs/promises"),os=require("node:os"),path=require("node:path");
const intake=require("../src/intake-v2.cjs"),{LocalStore}=require("../src/storage.cjs");
const head="source_id,observed_at_utc,indicator,value,unit\n";
const csv=time=>Buffer.from(head+"S1,"+time+",CO2,1,kg\n");
test("v2 generated IDs distinguish files while preserving deterministic replay",()=>{
 const a=intake.readSource(csv("2026-10-01T01:00:00Z"),"a.csv"),b=intake.readSource(csv("2026-10-01T02:00:00Z"),"b.csv");
 const map=s=>intake.suggest(s,"A").mapping;
 const first=intake.convert(a,map(a),"A");
 assert.deepEqual(first,intake.convert(a,map(a),"A"));
 assert.notEqual(first.toString().split("\n")[1].split(",")[0],intake.convert(b,map(b),"A").toString().split("\n")[1].split(",")[0]);
});
test("v2 rejects bounds, extra mapping fields, timezone omissions and invalid offsets",()=>{
 assert.throws(()=>intake.readSource(Buffer.from("a,b\n"+"1,2\n".repeat(100000)),"a.csv"),/intake.bounds/);
 const source=intake.readSource(csv("2026-10-01T01:00:00"),"a.csv"),m=intake.suggest(source,"A").mapping;
 assert.throws(()=>intake.convert(source,m,"A"),/timeZoneRequired/);
 assert.throws(()=>intake.convert(source,{...m,sql:"x"},"A"),/invalidMapping/);
 const invalid="2026-10-01T01:00:00+99:99";
 assert.equal(intake.normalizeTime(invalid,0),invalid);
 assert.equal(intake.normalizeTime("2026-10-01T01:00:00+14:01",0),"2026-10-01T01:00:00+14:01");
});
test("v2 will not collapse mixed sites through selected-facility override",()=>{
 const source=intake.readSource(Buffer.from("facility_id,"+head+"B,S1,2026-10-01T01:00:00Z,CO2,1,kg\nC,S1,2026-10-01T02:00:00Z,CO2,1,kg\n"),"a.csv");
 const m=intake.suggest(source,"A").mapping;
 assert.throws(()=>intake.convert(source,{...m,facility:"selected"},"A"),/mixedFacilities/);
});
test("mapped CSV with txt extension remains correct after Remediation and reopen",async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),"izdar-review-intake-"));let store;
 try{
  store=await LocalStore.open(dir);const org=await store.addOrganization("Synthetic"),site=await store.addFacility(org.id,"A","Synthetic");
  const bytes=csv("2026-10-01T01:00:00Z"),m=store.previewIntake(site.id,"a.txt",bytes).mapping;
  const result=await store.importMapped(site.id,"a.txt",bytes,m);assert.equal(store.verifyImport(result.id).status,"verified");
  const fixed=await store.remediateRow(result.id,2,"replace","2","Synthetic evidence");
  assert.equal(store.verifyImport(result.id).status,"verified");await store.close();store=await LocalStore.open(dir);
  assert.equal(store.getImport(result.id).remediation_head,fixed.remediation_head);assert.equal(store.verifyImport(result.id).status,"verified");
 }finally{if(store)await store.close();await fs.rm(dir,{recursive:true,force:true});}
});
