"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),os=require("node:os"),path=require("node:path");
const {LocalStore}=require("../src/storage.cjs"),q=require("../src/quantity-v1.cjs"),{setup,evidence}=require("./helpers/core-fixture.cjs");
async function open(t){const dir=await fs.mkdtemp(path.join(os.tmpdir(),"izdar-core-"));const store=await LocalStore.open(dir);t.after(async()=>{await store.close();await fs.rm(dir,{recursive:true,force:true});});return store;}
test("exact physical units and explicit decimal display; hostile and nonfinite inputs refused",()=>{
 assert.deepEqual(q.encode(q.normalize("3600","kg/h").value),{numerator:"1",denominator:"1"});
 assert.equal(q.display(q.add(q.decimal("0.1"),q.decimal("0,2"))),"0.3");
 assert.equal(q.display(q.normalize("5","mg/m³").value),"0.000005");
 for(const v of ["NaN","Infinity","-1","<0.001","1e99","9".repeat(100)])assert.throws(()=>q.decimal(v),/invalidQuantity/);
 assert.throws(()=>q.normalize("1","ppm"),/incompatibleUnit/);
});
test("three synthetic facilities: explicit mass, rate integration and concentration with flow; no float drift",async t=>{
 const s=await open(t);
 for(const [code,algorithm,unit,type,value,expected,extra]of[
  ["MASS","interval-mass-v1","t","interval_mass","0.001","1",{}],
  ["RATE","interval-rate-v1","g/s","interval_rate","1","3.6",{}],
  ["FLOW","concentration-flow-v1","mg/m3","interval_concentration","5","0.036",{flow:{value:"2",unit:"m3/s",evidence}}]
 ]){
  const x=await setup(s,code,algorithm,unit),r=await x.imported([{value}]);await x.bind(r,2,{fact_type:type,...extra});
  const run=await s.core.calculateCore(x.scope);assert.equal(run.result.status,"complete");assert.equal(run.result.accounted_mass_display,expected);
  assert.equal((await s.core.getCoreRun(run.id)).output_sha256,run.output_sha256);assert.equal(s.verifyImport(r.id).status,"verified");
  assert.equal((await s.core.calculateCore(x.scope)).output_sha256,run.output_sha256);
 }
});
test("concentration without flow is blocked, a gap is missing rather than zero, source rejection and unknown pollutants fail",async t=>{
 const s=await open(t),x=await setup(s,"A","concentration-flow-v1","mg/m3"),r=await x.imported([{value:"5"}]);await x.bind(r,2,{fact_type:"interval_concentration"});
 const run=await s.core.calculateCore(x.scope);assert.equal(run.result.accounted_mass_kg,null);assert.equal(run.result.eligible_mass_kg,null);assert.ok(run.result.findings.some(f=>f.code==="flow_evidence_required"));
 const rejected=await x.imported([{id:"reject",value:"5",status:"rejected"}]);await assert.rejects(x.bind(rejected),/invalidObservation/);
 const unknown=await x.imported([{id:"unknown",indicator:"NO2",value:"5"}]);await assert.rejects(x.bind(unknown),/unknownPollutant/);
 const censored=await x.imported([{id:"censor",value:"<0.001"}]);await assert.rejects(x.bind(censored),/censoredObservation/);
});
test("two files sharing an interval collapse once; conflicting overlaps block the entire period total",async t=>{
 const s=await open(t),x=await setup(s,"A","interval-mass-v1"),r1=await x.imported([{id:"a",value:"2"}]),r2=await x.imported([{id:"b",value:"2"}]);
 await x.bind(r1);await x.bind(r2);const first=await s.core.calculateCore(x.scope);
 assert.equal(first.result.accounted_mass_display,"2");assert.ok(first.result.findings.some(f=>f.code==="duplicate_interval"));
 const r3=await x.imported([{id:"c",value:"3",time:"2026-10-01T00:30:00Z"}]);await x.bind(r3,2,{start:"2026-10-01T00:30:00Z"});
 const second=await s.core.calculateCore(x.scope);assert.equal(second.result.accounted_mass_kg,null);assert.ok(second.result.findings.some(f=>f.code==="overlapping_interval"));
});
test("counter differences require baseline, detect resets and out-of-order physical rows",async t=>{
 const s=await open(t);
 for(const [code,values,expected,finding]of[["OK",["1000","3000"],"2",null],["RESET",["3000","1000"],null,"counter_reset"],["ORDER",["1000","3000"],null,"out_of_order"]]){
  const x=await setup(s,code,"counter-delta-v1","g");
  const times=code==="ORDER"?["2026-10-01T01:00:00Z","2026-10-01T00:00:00Z"]:["2026-10-01T00:00:00Z","2026-10-01T01:00:00Z"];
  const r=await x.imported(values.map((value,i)=>({id:"meter"+i,value,time:times[i]})));
  for(const row of [2,3])await x.bind(r,row,{fact_type:"cumulative_meter",start:null,end:null});
  const run=await s.core.calculateCore(x.scope);assert.equal(run.result.accounted_mass_display,expected);
  if(finding)assert.ok(run.result.findings.some(f=>f.code===finding));
 }
});
test("permit revisions and review decisions are separate, effective and never claim legal compliance",async t=>{
 const s=await open(t),x=await setup(s,"A","interval-mass-v1"),r=await x.imported([{value:"2"}]);await x.bind(r);
 const permit=await x.revision("permit","P1",{source_id:x.source.id,authority:"Synthetic authority",reference:"Synthetic permit",...x.validity,evidence});
 const limit=await x.revision("limit","L1",{permit_revision_id:permit.id,source_id:x.source.id,catalog_revision_id:x.catalog.id,basis:"period_mass",value:"1",unit:"kg",period_id:x.period.id,...x.validity,evidence});
 let run=await s.core.calculateCore(x.scope);assert.equal(run.result.limit_status[0].status,"review_required");assert.equal(run.result.legal_compliance,"NOT_DETERMINED");
 await x.review(permit);await x.review(limit);run=await s.core.calculateCore(x.scope);assert.equal(run.result.limit_status[0].status,"above_internal_limit");
 assert.equal(run.result.limit_status[0].legal_compliance,"NOT_DETERMINED");
 const revised=await x.revision("permit","P1",{...permit.payload,valid_to:"2026-09-01T00:00:00Z"},{supersedes_id:permit.id});
 assert.equal(revised.version,2);assert.equal((await s.core.getCoreRun(run.id)).output_sha256,run.output_sha256);
 const expired=await x.revision("limit","EXPIRED",{...limit.payload,permit_revision_id:revised.id,valid_to:"2026-09-01T00:00:00Z"});await x.review(revised);await x.review(expired);
 const latest=await s.core.calculateCore(x.scope);assert.equal(latest.result.limit_status.find(l=>l.revision_id===limit.id).status,"review_required");assert.equal(latest.result.limit_status.find(l=>l.revision_id===expired.id).status,"review_required");
});
test("corrections stale current bindings; explicit successor rebinds while historical runs and SHA persist",async t=>{
 const s=await open(t),x=await setup(s,"A","interval-mass-v1"),r=await x.imported([{value:"2"}]),f=await x.bind(r),old=await s.core.calculateCore(x.scope);
 await s.remediateRow(r.id,2,"replace","3","Synthetic correction");const stale=await s.core.calculateCore(x.scope);
 assert.equal(stale.result.accounted_mass_kg,null);assert.ok(stale.result.findings.some(f=>f.code==="stale_measurement"));
 await x.bind(r,2,{supersedes_id:f.id});const updated=await s.core.calculateCore(x.scope);assert.equal(updated.result.accounted_mass_display,"3");
 assert.equal((await s.core.getCoreRun(old.id)).result.accounted_mass_display,"2");assert.equal(s.getImport(r.id).dataset.sha256,r.dataset.sha256);
 for(const table of ["core_facts","core_revisions","core_runs"])assert.throws(()=>s.db.run("DELETE FROM "+table),/append-only/);
});
test("immutable closure covers every stream, rejects stale and incomplete results, locks later facts",async t=>{
 const s=await open(t),x=await setup(s,"A","interval-mass-v1"),r=await x.imported([{value:"2"}]);await x.bind(r);const run=await s.core.calculateCore(x.scope);
 const closed=await s.core.closeCorePeriod({period_id:x.period.id,run_ids:[run.id],reason:"Synthetic internal closure"});assert.equal(closed.period_id,x.period.id);
 await assert.rejects(x.bind(await x.imported([{id:"new",value:"5"}])),/periodClosed/);
 await assert.rejects(s.core.closeCorePeriod({period_id:x.period.id,run_ids:[run.id],reason:"Again"}),/periodClosed/);
 assert.throws(()=>s.db.run("DELETE FROM period_closures"),/append-only/);
});
test("ambiguous interval identities block overlapping neighbors, including partial mass and coverage",async t=>{
 const s=await open(t),x=await setup(s,"A","interval-mass-v1");
 const reports=[];
 for(const row of [{id:"reused",value:"1"},{id:"reused",value:"2",time:"2026-10-01T00:30:00Z"},{id:"neighbor",value:"3",time:"2026-10-01T00:45:00Z"}])reports.push(await x.imported([row]));
 await x.bind(reports[0],2,{end:"2026-10-01T00:30:00Z"});
 await x.bind(reports[1],2,{start:"2026-10-01T00:30:00Z",end:"2026-10-01T00:45:00Z"});
 await x.bind(reports[2]);
 const run=await s.core.calculateCore(x.scope);assert.equal(run.result.accounted_mass_kg,null);assert.equal(run.result.eligible_mass_kg,null);assert.equal(run.result.coverage.covered_ms,0);
 assert.ok(run.result.findings.some(f=>f.code==="overlapping_blocked_interval"));
});
test("a frozen v1 run remains replayable after selecting industrial-accounting-v2 for new runs",async t=>{
 const s=await open(t),x=await setup(s,"A","interval-mass-v1"),report=await x.imported([{value:"2"}]);await x.bind(report);
 const current=await s.core.calculateCore(x.scope),result=require("../src/industrial-accounting-v1.cjs").calculate(current.result.input_manifest);
 const {recordHash}=require("../src/accounting.cjs"),id=require("node:crypto").randomUUID();
 await s._mutate(()=>s.db.run(`INSERT INTO core_runs(id,facility_id,source_id,period_id,catalog_revision_id,algorithm_version,parameter_sha256,input_sha256,output_sha256,result_json,actor,created_at)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,[id,x.facility.id,x.source.id,x.period.id,x.catalog.id,result.algorithm_version,result.parameter_sha256,result.input_sha256,recordHash(result),JSON.stringify(result),"synthetic-old-run","2026-10-01T02:00:00Z"]));
 assert.equal((await s.core.getCoreRun(id)).result.algorithm_version,"industrial-accounting-v1");assert.equal((await s.core.getCoreRun(id)).result.accounted_mass_display,"2");assert.equal(current.algorithm_version,"industrial-accounting-v2");
});
