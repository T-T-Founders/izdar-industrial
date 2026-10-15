"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path"),os=require("node:os"),{pathToFileURL}=require("node:url");
const {LocalStore}=require("../src/storage.cjs"),{guardIpc}=require("../src/security.cjs"),{METHODS,bindCoreIpc}=require("../src/core-ipc.cjs"),{setup,evidence}=require("./helpers/core-fixture.cjs");
async function open(t){const dir=await fs.mkdtemp(path.join(os.tmpdir(),"izdar-core-security-"));const s=await LocalStore.open(dir);t.after(async()=>{await s.close();await fs.rm(dir,{recursive:true,force:true});});return s;}
test("every Core IPC method rejects foreign windows, subframes, extra arguments and missing DTOs",async t=>{
 const store=await open(t),page=path.resolve(__dirname,"../ui/index.html"),frame={},sender={mainFrame:frame,getURL:()=>pathToFileURL(page).href},window={isDestroyed:()=>false,webContents:sender};
 const handlers=new Map();bindCoreIpc({handle:(name,fn)=>handlers.set(name,fn)},fn=>guardIpc(fn,()=>window,page),store.core);
 assert.equal(handlers.size,METHODS.length);
 for(const handler of handlers.values()){
  for(const event of [null,{sender:{...sender},senderFrame:frame},{sender,senderFrame:{}}])await assert.rejects(handler(event,{}),/Недоверенный/);
  await assert.rejects(handler({sender,senderFrame:frame}),/invalidRequest/);
  await assert.rejects(handler({sender,senderFrame:frame},{},{}),/invalidRequest/);
 }
});
test("strict configuration, references, aliases and facts cannot cross facility boundaries",async t=>{
 const s=await open(t),x=await setup(s,"A","interval-mass-v1"),y=await setup(s,"B","interval-mass-v1"),r=await x.imported([{value:"2"}]);
 for(const extra of [{actor:"admin"},{filename:"/etc/passwd"},{sql:"DROP TABLE imports"},{url:"https://example.invalid"}])await assert.rejects(async()=>s.core.createCoreRevision({facility_id:x.facility.id,kind:"method",code:"bad",payload:{algorithm:"interval-mass-v1",reference:"synthetic",evidence},...extra}),/invalidRequest/);
 await assert.rejects(x.bind(r,2,{catalog_revision_id:y.catalog.id}),/facilityMismatch/);
 await assert.rejects(x.bind(r,2,{period_id:y.period.id}),/facilityMismatch/);
 await assert.rejects(x.bind(r,2,{method_revision_id:y.method.id}),/facilityMismatch/);
 await assert.rejects(x.revision("catalog","OTHER",{name:"Other",aliases:["so2"],units:["kg"],reference:"synthetic"}),/ambiguousCatalog/);
 await assert.rejects(x.bind(r,2,{flow:{value:"2",unit:"m3/s",evidence}}),/incompatibleUnit/);
});
test("closure refuses stale inputs and partial intervals",async t=>{
 const s=await open(t),x=await setup(s,"A","interval-mass-v1"),r=await x.imported([{value:"2"}]),f=await x.bind(r,2,{end:"2026-10-01T00:30:00Z"});
 let run=await s.core.calculateCore(x.scope);assert.equal(run.result.status,"partial");assert.equal(run.result.accounted_mass_kg,null);assert.equal(run.result.coverage.missing_ms,1800000);
 await assert.rejects(s.core.closeCorePeriod({period_id:x.period.id,run_ids:[run.id],reason:"Incomplete"}),/incompletePeriod/);
 await x.bind(r,2,{supersedes_id:f.id});run=await s.core.calculateCore(x.scope);
 await s.remediateRow(r.id,2,"replace","3","Synthetic correction");await assert.rejects(s.core.closeCorePeriod({period_id:x.period.id,run_ids:[run.id],reason:"Stale"}),/staleRun/);
 assert.equal(s.core.getCorePeriodState(x.period.id).status,"open");
});
test("closed historical snapshot survives source correction, restart and detects current-source change",async t=>{
 const s=await open(t),x=await setup(s,"A","interval-mass-v1"),r=await x.imported([{value:"2"}]);await x.bind(r);const run=await s.core.calculateCore(x.scope);
 const closure=await s.core.closeCorePeriod({period_id:x.period.id,run_ids:[run.id],reason:"Internal snapshot"});await s.remediateRow(r.id,2,"replace","3","Later correction");
 const status=await s.core.verifyCoreClosure(x.period.id);assert.equal(status.source_state,"changed_since_closure");assert.equal(status.historical_replay,"verified");assert.equal(status.output_sha256,closure.output_sha256);
 assert.equal((await s.core.getCoreRun(run.id)).result.accounted_mass_display,"2");
 await assert.rejects(x.revision("period",x.period.id,x.periodRevision.payload,{supersedes_id:x.periodRevision.id}),/periodClosed/);
 const reopened=await LocalStore.open(s.directory);try{assert.equal((await reopened.core.verifyCoreClosure(x.period.id)).output_sha256,closure.output_sha256);}finally{await reopened.close();}
});
test("a closed period's own period and limit revisions cannot receive new review decisions",async t=>{
 const s=await open(t),x=await setup(s,"A","interval-mass-v1"),r=await x.imported([{value:"2"}]);await x.bind(r);
 const permit=await x.revision("permit","SYNTHETIC",{source_id:x.source.id,authority:"Synthetic internal authority",reference:"Not a legal permit",...x.validity,evidence});await x.review(permit);
 const limit=await x.revision("limit","SYNTHETIC",{permit_revision_id:permit.id,source_id:x.source.id,catalog_revision_id:x.catalog.id,basis:"period_mass",value:"10",unit:"kg",period_id:x.period.id,...x.validity,evidence});await x.review(limit);
 const run=await s.core.calculateCore(x.scope);
 await s.core.closeCorePeriod({period_id:x.period.id,run_ids:[run.id],reason:"Internal snapshot"});
 const reviewOf=target=>s.core.current(x.facility.id).find(v=>v.kind==="review"&&v.payload.target_id===target.id);
 const decide=(target,decision)=>x.revision("review",target.id,{target_id:target.id,decision,reason:"Late synthetic decision",evidence},{supersedes_id:reviewOf(target).id});
 for(const target of [x.periodRevision,limit])for(const decision of ["rejected","pending","internally_reviewed"])await assert.rejects(decide(target,decision),/core\.periodClosed/);
 assert.equal((await s.core.verifyCoreClosure(x.period.id)).source_state,"unchanged");
 // Revisions shared with other periods stay reviewable; the closure then reports the change.
 await decide(x.method,"rejected");
 assert.equal((await s.core.verifyCoreClosure(x.period.id)).source_state,"changed_since_closure");
});
test("unreviewed or expired source and unreviewed method never yield a period mass",async t=>{
 const s=await open(t),x=await setup(s,"A","interval-mass-v1"),r=await x.imported([{value:"2"}]);await x.bind(r);
 const revision=await x.revision("source",x.source.id,{...x.sourceRevision.payload,valid_to:"2026-09-01T00:00:00Z"},{supersedes_id:x.sourceRevision.id});await x.review(revision);
 const run=await s.core.calculateCore(x.scope);assert.equal(run.result.accounted_mass_kg,null);assert.ok(run.result.findings.some(f=>f.code==="source_validity_review_required"));
});
test("a correction period appends a successor without rewriting the closed snapshot",async t=>{
 const s=await open(t),x=await setup(s,"A","interval-mass-v1"),r=await x.imported([{value:"2"}]),fact=await x.bind(r),run=await s.core.calculateCore(x.scope);
 await s.core.closeCorePeriod({period_id:x.period.id,run_ids:[run.id],reason:"Synthetic internal closure"});
 await s.remediateRow(r.id,2,"replace","3","Correction after closure");
 const period=await s.accounting.createReportingPeriod({facility_id:x.facility.id,name:"Correction",start:x.period.start_original,end:x.period.end_original,time_zone:"UTC"});
 const metadata=await x.revision("period",period.id,{...x.periodRevision.payload,period_id:period.id,period_type:"correction",correction_of_period_id:x.period.id});await x.review(metadata);
 const next=await x.bind(r,2,{period_id:period.id,supersedes_id:fact.id});assert.equal(next.supersedes_id,fact.id);
 const corrected=await s.core.calculateCore({...x.scope,period_id:period.id});assert.equal(corrected.result.accounted_mass_display,"3");
 assert.equal((await s.core.getCoreRun(run.id)).result.accounted_mass_display,"2");assert.equal((await s.core.verifyCoreClosure(x.period.id)).historical_replay,"verified");
});
test("closure rejects selection of just one of two pollutant streams",async t=>{
 const s=await open(t),x=await setup(s,"A","interval-mass-v1"),r=await x.imported([{value:"2"}]);await x.bind(r);const run=await s.core.calculateCore(x.scope);
 const catalog=await x.revision("catalog","NO2",{name:"Nitrogen dioxide",aliases:["NO2"],units:["kg"],reference:"Synthetic"});
 const other=await x.imported([{id:"NO2",value:"1",indicator:"NO2"}]);await x.bind(other,2,{catalog_revision_id:catalog.id});
 await assert.rejects(s.core.closeCorePeriod({period_id:x.period.id,run_ids:[run.id],reason:"Cannot omit NO2"}),/incompletePeriod/);
});
test("closure serializes a concurrent correction and worker concurrency is bounded",async t=>{
 const s=await open(t),x=await setup(s,"A","interval-mass-v1"),r=await x.imported([{value:"2"}]);await x.bind(r);const run=await s.core.calculateCore(x.scope);
 const close=s.core.closeCorePeriod({period_id:x.period.id,run_ids:[run.id],reason:"Before queued correction"});
 const fix=s.remediateRow(r.id,2,"replace","3","Queued later");await Promise.all([close,fix]);
 assert.equal((await s.core.getCoreRun(run.id)).result.accounted_mass_display,"2");assert.equal((await s.core.verifyCoreClosure(x.period.id)).source_state,"changed_since_closure");
 const {runCore}=require("../src/core-worker.cjs"),one=runCore(s.path,x.scope),two=runCore(s.path,x.scope);
 await assert.rejects(runCore(s.path,x.scope),/core.busy/);await Promise.all([one,two]);
});
test("Core boundary v2 refuses future interval coverage as actual mass",async t=>{
 const s=await open(t),x=await setup(s,"A","interval-mass-v1"),now=new Date(),start=new Date(+now-3600000).toISOString(),end=new Date(+now+3600000).toISOString();
 const period=await s.accounting.createReportingPeriod({facility_id:x.facility.id,name:"Synthetic ongoing period",start,end,time_zone:"UTC"});
 const r=await x.imported([{id:"current",value:"1",time:now.toISOString()}]);
 await assert.rejects(x.bind(r,2,{period_id:period.id,start,end}),/futureCoverage/);
 assert.equal(s.verifyImport(r.id).status,"verified");
});
