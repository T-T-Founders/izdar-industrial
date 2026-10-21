"use strict";
const { GENESIS } = require("./remediation.cjs");
const {randomUUID}=require("node:crypto"), os=require("node:os");
const d=require("./core-domain.cjs"), a=require("./accounting.cjs"), q=require("./quantity-v1.cjs");
const engine=require("./industrial-accounting-v2.cjs");
const engines=Object.freeze({"industrial-accounting-v1":require("./industrial-accounting-v1.cjs"),[engine.VERSION]:engine});
// Input-manifest (snapshot) definitions. A run records its definition in
// input_manifest.schema_version and its currentness is always re-derived with
// that same definition, so a stored input_sha256 never changes meaning.
//  1: every current review decision of the facility (historical; any later
//     review anywhere at the site makes such a run stale).
//  2: only current review decisions whose target is a revision this manifest
//     itself contains (catalog, source, period, methods, limits, permits and
//     permit heads), and only coverage mappings of rows the run's facts use.
//     Reviews and mappings unrelated to the run do not change it.
//  3: as 2, and a fact is stale only when its own row changed (record or findings,
//     including a re-evaluation caused by a correction of another row). Each import
//     pins the ledger head of the last correction of a row the run uses, so a
//     correction of an unused row does not change the run.
const SNAPSHOT_VERSION=3, SNAPSHOT_VERSIONS=Object.freeze([1,2,3]);
// Ledger head after the last correction of one of `rows`; the genesis head when none was corrected.
const usedHead=(report,rows)=>[...(report.remediations||[])].reverse().find(e=>rows.has(e.row_number))?.hash||GENESIS;
function all(db,sql,args=[]) {const s=db.prepare(sql);try{s.bind(args);const rows=[];while(s.step())rows.push(s.getAsObject());return rows;}finally{s.free();}}
const one=(db,sql,args)=>all(db,sql,args)[0]||null;
const stamp=()=>({id:randomUUID(),actor:os.userInfo().username,created_at:new Date().toISOString()});
function insert(db,table,entry) {const keys=Object.keys(entry);db.run(`INSERT INTO ${table}(${keys.join(",")}) VALUES(${keys.map(()=>"?").join(",")})`,Object.values(entry));}
function revisionRow(row) {
  if(!row) d.fail("notFound");
  const {payload_json,payload_sha256,source_id,period_id,catalog_revision_id,permit_revision_id,target_revision_id,correction_of_period_id,...fields}=row;
  const result={...fields,payload:JSON.parse(payload_json)};
  if(source_id!==(result.payload.source_id||null) || period_id!==(result.payload.period_id||null) ||
    catalog_revision_id!==(result.payload.catalog_revision_id||null) || permit_revision_id!==(result.payload.permit_revision_id||null) ||
    correction_of_period_id!==(result.payload.correction_of_period_id||null) || target_revision_id!==(result.payload.target_id||null) || a.recordHash(result)!==payload_sha256) d.fail("integrityMismatch");
  return result;
}
function factRow(row) {
  const value=JSON.parse(row.payload_json);
  if(a.recordHash(value)!==row.payload_sha256 || ["id","facility_id","source_id","period_id","import_id","row_number","catalog_revision_id","method_revision_id","supersedes_id","actor","created_at"].some(k=>value[k]!==row[k])) d.fail("integrityMismatch");
  return value;
}
class CoreStore {
  constructor(store) {this.store=store;this.db=store.db;this.accounting=store.accounting;}
  ref(id,kind,facility) {
    const revision=revisionRow(one(this.db,"SELECT * FROM core_revisions WHERE id=?",[d.id(id)]));
    if(revision.kind!==kind || revision.facility_id!==facility) d.fail("facilityMismatch");
    return revision;
  }
  /** A revision that is still current: a superseded catalog or method version is not used for new work. */
  head(id,kind,facility) {
    const revision=this.ref(id,kind,facility);
    if(one(this.db,"SELECT id FROM core_revisions WHERE supersedes_id=?",[revision.id]))d.fail("supersededRevision");
    return revision;
  }
  listCoreRevisions(facilityId) {
    this.accounting.facility(facilityId);
    const rows=all(this.db,"SELECT * FROM core_revisions WHERE facility_id=? ORDER BY kind,code,version LIMIT 2001",[facilityId]);
    if(rows.length>2000) d.fail("tooMuchData");
    return rows.map(revisionRow);
  }
  current(facility) {
    const rows=this.listCoreRevisions(facility), replaced=new Set(rows.map(r=>r.supersedes_id));
    return rows.filter(r=>!replaced.has(r.id));
  }
  openPeriod(periodId) {if(one(this.db,"SELECT id FROM period_closures WHERE period_id=?",[periodId]))d.fail("periodClosed");}
  createCoreRevision(input) {
    const v=d.revision(input);
    return this.store._mutate(()=>{
      this.accounting.facility(v.facility_id);
      if(this.listCoreRevisions(v.facility_id).length>=2000)d.fail("tooMuchData");
      const active=this.current(v.facility_id), prior=active.find(r=>r.kind===v.kind && r.code===v.code);
      if(prior ? prior.id!==v.supersedes_id : v.supersedes_id!==null) d.fail("revisionRequired");
      const p=v.payload, sameFacility=sourceId=>{if(this.accounting.source(sourceId).facility_id!==v.facility_id)d.fail("facilityMismatch");};
      if(p.source_id) sameFacility(p.source_id);
      if(prior && p.source_id && prior.payload.source_id!==p.source_id) d.fail("revisionRequired");
      if(v.kind==="source" && v.code!==p.source_id) d.fail();
      if(v.kind==="period") {
        const period=this.accounting.period(p.period_id);
        if(period.facility_id!==v.facility_id || v.code!==p.period_id) d.fail("facilityMismatch");
        this.openPeriod(period.id);
        if(p.period_type==="correction") {
          const original=this.accounting.period(p.correction_of_period_id);
          if(original.id===period.id || original.facility_id!==period.facility_id || original.start_utc!==period.start_utc || original.end_utc!==period.end_utc ||
            original.time_zone!==period.time_zone || this.getCorePeriodState(original.id).status!=="closed_snapshot")d.fail("correctionPeriodRequired");
        }
        if(!["custom","correction"].includes(p.period_type)) {
          const local=t=>Object.fromEntries(new Intl.DateTimeFormat("en-GB",{timeZone:period.time_zone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"}).formatToParts(new Date(t)).map(x=>[x.type,x.value]));
          const start=local(period.start_utc),end=local(period.end_utc);
          const months=12*(+end.year-+start.year)+ +end.month-+start.month;
          if(start.day!=="01" || end.day!=="01" || [start,end].some(x=>x.hour!=="00"||x.minute!=="00"||x.second!=="00") ||
            months!==({month:1,quarter:3,year:12})[p.period_type] || (p.period_type==="quarter" && (+start.month-1)%3) || (p.period_type==="year" && start.month!=="01") || Date.parse(period.start_utc)%1000 || Date.parse(period.end_utc)%1000) d.fail("invalidPeriod");
        }
      }
      if(v.kind==="catalog") {
        const aliases=new Set([v.code,...p.aliases].map(x=>x.toLowerCase()));
        for(const other of active.filter(r=>r.kind==="catalog" && r.code!==v.code)) {
          if([other.code,...other.payload.aliases].some(alias=>aliases.has(alias.toLowerCase()))) d.fail("ambiguousCatalog");
        }
      }
      if(v.kind==="limit") {
        this.openPeriod(p.period_id);
        const period=this.accounting.period(p.period_id),permit=this.ref(p.permit_revision_id,"permit",v.facility_id);
        this.ref(p.catalog_revision_id,"catalog",v.facility_id);
        if(period.facility_id!==v.facility_id || permit.payload.source_id!==p.source_id || p.valid_from<permit.payload.valid_from || p.valid_to>permit.payload.valid_to) d.fail("facilityMismatch");
      }
      if(v.kind==="review") {
        const target=revisionRow(one(this.db,"SELECT * FROM core_revisions WHERE id=?",[p.target_id]));
        if(target.facility_id!==v.facility_id || target.kind==="review" || v.code!==p.target_id) d.fail("facilityMismatch");
        // Period and limit revisions of a closed period are closure evidence, like the revisions themselves.
        if(target.payload.period_id) this.openPeriod(target.payload.period_id);
      }
      const entry={...stamp(),facility_id:v.facility_id,kind:v.kind,code:v.code,version:prior?prior.version+1:1,supersedes_id:v.supersedes_id,payload:p};
      const {payload,...fields}=entry;
      insert(this.db,"core_revisions",{...fields,payload_json:JSON.stringify(payload),payload_sha256:a.recordHash(entry),
        source_id:p.source_id||null,period_id:p.period_id||null,catalog_revision_id:p.catalog_revision_id||null,permit_revision_id:p.permit_revision_id||null,target_revision_id:p.target_id||null,correction_of_period_id:p.correction_of_period_id||null});
      return entry;
    });
  }
  listCoreFacts(input) {
    const v=d.scope(input);this.accounting.context(v);this.ref(v.catalog_revision_id,"catalog",this.accounting.source(v.source_id).facility_id);
    const rows=all(this.db,`SELECT f.* FROM core_facts f WHERE source_id=? AND period_id=? AND catalog_revision_id=?
      AND NOT EXISTS(SELECT 1 FROM core_facts n WHERE n.supersedes_id=f.id) ORDER BY f.id LIMIT 5001`,[v.source_id,v.period_id,v.catalog_revision_id]);
    if(rows.length>5000)d.fail("tooMuchData");
    return rows.map(factRow);
  }
  getCoreBinding(input) {
    d.object(input,["facility_id","import_id","row_number"]);d.id(input.import_id);d.id(input.facility_id);
    if(!Number.isInteger(input.row_number) || input.row_number<2 || input.row_number>5001)d.fail();
    if(this.store.getImport(input.import_id).facility_id!==input.facility_id)d.fail("facilityMismatch");
    const row=one(this.db,`SELECT f.* FROM core_facts f WHERE import_id=? AND row_number=?
      AND NOT EXISTS(SELECT 1 FROM core_facts n WHERE n.supersedes_id=f.id)`,[input.import_id,input.row_number]);
    return row?factRow(row):null;
  }
  createCoreFact(input) {
    const v=d.fact(input);
    return this.store._mutate(()=>this._createCoreFact(v));
  }
  // Internal transaction composition: the public route still owns its normal mutation.
  _createCoreFact(v) {
      const {source,period}=this.accounting.context(v);this.openPeriod(period.id);
      const catalog=this.head(v.catalog_revision_id,"catalog",source.facility_id);
      if(v.method_revision_id)this.head(v.method_revision_id,"method",source.facility_id);
      const report=this.store.getImport(v.import_id);
      if(report.facility_id!==source.facility_id)d.fail("facilityMismatch");
      if(this.store.verifyImport(report.id).status!=="verified")d.fail("integrityMismatch");
      const row=report.records.find(r=>r.row===v.row_number);
      if(!row || row.status==="rejected" || row.source_id!==source.code || !row.observed_at_utc)d.fail("invalidObservation");
      // A new dimensional domain can resolve ONLY these two legacy screening
      // errors; the original validation report and every other error stay intact.
      if(row.value.startsWith("<"))d.fail("censoredObservation");
      const errors=report.issues.filter(i=>i.row===row.row && i.severity==="error");
      if(errors.some(i=>!["unsupported_unit","unknown_indicator"].includes(i.code)) || (row.quality==="error" && !errors.length))d.fail("invalidObservation");
      if(![catalog.code,...catalog.payload.aliases].some(x=>x.toLowerCase()===row.indicator.toLowerCase()))d.fail("unknownPollutant");
      if(!catalog.payload.units.includes(row.unit))d.fail("incompatibleUnit");
      // Censored measurements remain in the QC import and can be remediated;
      // they cannot silently become exact quantities in the new domain.
      q.normalize(row.value,row.unit);
      const observed=d.time(row.observed_at_utc);
      if(v.fact_type!=="estimated" && (observed>new Date().toISOString() || v.end_utc>new Date().toISOString()))d.fail("futureCoverage");
      if(observed<period.start_utc || observed>period.end_utc || (observed===period.end_utc && v.fact_type!=="cumulative_meter" && v.end_utc!==period.end_utc) ||
        (v.start_utc && (v.start_utc<period.start_utc || v.end_utc>period.end_utc)))d.fail("outsidePeriod");
      const prior=one(this.db,`SELECT f.* FROM core_facts f WHERE import_id=? AND row_number=? AND NOT EXISTS(SELECT 1 FROM core_facts n WHERE n.supersedes_id=f.id)`,[v.import_id,v.row_number]);
      if(prior ? prior.id!==v.supersedes_id : v.supersedes_id!==null)d.fail("revisionRequired");
      if(prior && this.getCorePeriodState(prior.period_id).status!=="open") {
        const metadata=this.current(source.facility_id).find(r=>r.kind==="period" && r.payload.period_id===period.id);
        if(period.id===prior.period_id || metadata?.payload.correction_of_period_id!==prior.period_id)d.fail("correctionPeriodRequired");
      }
      if(one(this.db,"SELECT count(*) AS n FROM core_facts WHERE period_id=?",[period.id]).n>=5000)d.fail("tooMuchData");
      const entry={...stamp(),...v,facility_id:source.facility_id,indicator:row.indicator,observation_id:row.observation_id,
        observed_at_utc:observed,observed_at_original:row.observed_at_utc,value_text:row.value,unit:row.unit,
        quality:row.quality,source_status:row.status,quality_flags:report.issues.filter(i=>i.row===row.row),
        domain_version:d.VERSION,normalization_version:q.VERSION,source_sha256:report.dataset.sha256,canonical_sha256:report.dataset.canonical_sha256||null,
        remediation_head:report.remediation_head,record_sha256:a.recordHash(row)};
      const fields=Object.fromEntries(["id","facility_id","source_id","period_id","import_id","row_number","supersedes_id","catalog_revision_id","method_revision_id","actor","created_at"].map(k=>[k,entry[k]]));
      insert(this.db,"core_facts",{...fields,payload_json:JSON.stringify(entry),payload_sha256:a.recordHash(entry)});
      return entry;
  }
  // Used only by the worker-backed readiness transaction after explicit acceptance.
  // Reuses the exact fact validation and existing accounting engine; no finalized rows change.
  createReviewedDraft(inputs) {
    if(!this.db.native?.isTransaction || !Array.isArray(inputs) || !inputs.length || inputs.length>100)d.fail();
    const facts=inputs.map(input=>this._createCoreFact(d.fact(input)));
    const scopes=new Map(facts.map(f=>[f.source_id+":"+f.catalog_revision_id,{source_id:f.source_id,period_id:f.period_id,catalog_revision_id:f.catalog_revision_id}]));
    const runs=[...scopes.values()].map(scope=>this._persistRun(engine.calculate(this.snapshot(scope))));
    return {facts:facts.map(f=>({id:f.id,import_id:f.import_id,row_number:f.row_number,sha256:a.recordHash(f)})),runs:runs.map(r=>({id:r.id,source_id:r.source_id,period_id:r.period_id,catalog_revision_id:r.catalog_revision_id,output_sha256:r.output_sha256,status:r.result.status,mass:r.result.accounted_mass_display}))};
  }
  snapshot(input,schemaVersion=SNAPSHOT_VERSION) {
    if(!SNAPSHOT_VERSIONS.includes(schemaVersion))d.fail("integrityMismatch");
    const v=d.scope(input),{source,period}=this.accounting.context(v),catalog=this.ref(v.catalog_revision_id,"catalog",source.facility_id);
    const current=this.current(source.facility_id),facts=this.listCoreFacts(v),blocked=[],valid=[];
    const ids=[...new Set(facts.map(f=>f.import_id))].sort();if(ids.length>24)d.fail("tooMuchData");
    const imports=ids.map(id=>{
      let report=null,verified=false;
      try{verified=this.store.verifyImport(id).status==="verified";report=this.store.getImport(id);}catch{/* blocked, never 0 */}
      const own=facts.filter(f=>f.import_id===id);
      for(const fact of own) {
        const row=report?.records.find(r=>r.row===fact.row_number);
        const changed=!row || a.recordHash(row)!==fact.record_sha256 || (schemaVersion>=3
          ? a.recordHash(report.issues.filter(i=>i.row===row.row))!==a.recordHash(fact.quality_flags||[])
          : fact.remediation_head!==report.remediation_head);
        let code=null;
        if(!verified || fact.source_sha256!==report?.dataset.sha256)code="integrity_mismatch";
        else if(changed)code="stale_measurement";
        if(code)blocked.push({code,fact_ids:[fact.id]});else valid.push(fact);
      }
      const head=!report?null:schemaVersion>=3?usedHead(report,new Set(own.map(f=>f.row_number))):report.remediation_head;
      return {id,verified,source_sha256:report?.dataset.sha256||null,canonical_sha256:report?.dataset.canonical_sha256||null,
        remediation_head:head,contract_sha256:report?.contract_sha256||null,validation_ruleset:report?.validation_ruleset||null};
    });
    const catalogRevisions=this.listCoreRevisions(source.facility_id).filter(r=>r.kind==="catalog" && r.code===catalog.code);
    // No second independent domain total for rows already mapped by Task 0B.
    // Coverage-v1 itself still never computes mass and remains unchanged.
    const allLegacy=all(this.db,`SELECT m.id,m.import_id,m.row_number,m.period_id,m.source_id FROM period_measurements m
      WHERE m.import_id IN (SELECT import_id FROM core_facts WHERE period_id=?)
      AND NOT EXISTS(SELECT 1 FROM period_measurements n WHERE n.supersedes_id=m.id) LIMIT 5001`,[period.id]);
    if(allLegacy.length>5000)d.fail("tooMuchData");
    // Version 2 pins only the coverage mappings of rows this run's own facts use; a mapping
    // of an unrelated row (another source or period) cannot change this run.
    const factRows=new Set(facts.map(f=>f.import_id+":"+f.row_number));
    const legacy=schemaVersion===1?allLegacy:allLegacy.filter(l=>factRows.has(l.import_id+":"+l.row_number));
    for(const fact of facts)if(legacy.some(l=>l.import_id===fact.import_id && l.row_number===fact.row_number && (l.period_id!==period.id || l.source_id!==source.id)))blocked.push({code:"conflicting_allocation",fact_ids:[fact.id]});
    const methods=[...new Set(facts.map(f=>f.method_revision_id).filter(Boolean))].sort().map(id=>this.ref(id,"method",source.facility_id));
    const limits=current.filter(r=>r.kind==="limit" && r.payload.source_id===source.id && r.payload.period_id===period.id && catalogRevisions.some(c=>c.id===r.payload.catalog_revision_id));
    const permits=[...new Set(limits.map(r=>r.payload.permit_revision_id))].sort().map(id=>this.ref(id,"permit",source.facility_id));
    const source_revision=current.find(r=>r.kind==="source" && r.payload.source_id===source.id)||null,
      period_revision=current.find(r=>r.kind==="period" && r.payload.period_id===period.id)||null,
      permit_heads=current.filter(r=>r.kind==="permit" && permits.some(p=>p.code===r.code));
    const used=new Set([catalog,source_revision,period_revision,...methods,...limits,...permits,...permit_heads].filter(Boolean).map(r=>r.id));
    const reviews=current.filter(r=>r.kind==="review" && (schemaVersion===1 || used.has(r.payload.target_id)));
    // Version 3: superseding the catalog or a method version used by the run makes the run stale.
    const heads=schemaVersion>=3?{revision_heads:[catalog,...methods].map(r=>current.find(c=>c.kind===r.kind && c.code===r.code)?.id||null)}:{};
    return {schema_version:schemaVersion,source,period,catalog,...heads,source_revision,period_revision,methods,limits,permits,permit_heads,
      reviews,facts:valid.sort((x,y)=>x.id.localeCompare(y.id)),excluded_facts:facts.filter(f=>!valid.includes(f)),imports,legacy_allocations:legacy,blocked};
  }
  // Recomputes the run's own snapshot definition against current data.
  // `run` must come from readRun (verified result and input manifest).
  isCurrentRun(run) {
    const version=run.result.input_manifest.schema_version;
    return a.recordHash(this.snapshot({source_id:run.source_id,period_id:run.period_id,catalog_revision_id:run.catalog_revision_id},version))===run.input_sha256;
  }
  async calculateCore(input) {
    const v=d.scope(input);this.head(v.catalog_revision_id,"catalog",this.accounting.context(v).source.facility_id);
    const result=await require("./core-worker.cjs").runCore(this.store.path,v);
    return this.store._mutate(()=>this._persistRun(result));
  }
  _persistRun(result) {
    const {source,period,catalog}=result.input_manifest;
    const entry={...stamp(),facility_id:source.facility_id,source_id:source.id,period_id:period.id,catalog_revision_id:catalog.id,
      algorithm_version:engine.VERSION,parameter_sha256:result.parameter_sha256,input_sha256:result.input_sha256,output_sha256:a.recordHash(result),result_json:JSON.stringify(result)};
    insert(this.db,"core_runs",entry);
    return {...entry,result_json:undefined,result};
  }
  getCoreRun(runId) { return require("./core-worker.cjs").runCore(this.store.path,d.id(runId),"replay"); }
  readRun(runId) {
    const row=one(this.db,"SELECT * FROM core_runs WHERE id=?",[d.id(runId)]);if(!row)d.fail("notFound");
    const result=JSON.parse(row.result_json);
    if(!engines[row.algorithm_version] || row.algorithm_version!==result.algorithm_version || row.output_sha256!==a.recordHash(result) || row.input_sha256!==a.recordHash(result.input_manifest) ||
      row.output_sha256!==a.recordHash(engines[row.algorithm_version].calculate(result.input_manifest)) || row.parameter_sha256!==result.parameter_sha256 ||
      row.facility_id!==result.input_manifest.source.facility_id || row.source_id!==result.input_manifest.source.id || row.period_id!==result.input_manifest.period.id || row.catalog_revision_id!==result.input_manifest.catalog.id)d.fail("integrityMismatch");
    return {...row,result_json:undefined,result};
  }
  prepareClosure(input) {
    const period=this.accounting.period(input.period_id);this.openPeriod(period.id);
    const runs=input.run_ids.map(id=>this.readRun(id)),keys=new Set();
    for(const run of runs) {
      if(run.period_id!==period.id || run.result.status!=="complete")d.fail("incompletePeriod");
      const m=run.result.input_manifest,key=run.source_id+":"+m.catalog.code;
      if(keys.has(key))d.fail("conflictingAllocation");keys.add(key);
      if(!this.isCurrentRun(run))d.fail("staleRun");
    }
    const streams=all(this.db,`SELECT DISTINCT f.source_id,f.catalog_revision_id FROM core_facts f WHERE period_id=?
      AND NOT EXISTS(SELECT 1 FROM core_facts n WHERE n.supersedes_id=f.id)`,[period.id]);
    if(!streams.length || streams.some(s=>!runs.some(r=>r.source_id===s.source_id && r.catalog_revision_id===s.catalog_revision_id)))d.fail("incompletePeriod");
    return {period,run_ids:runs.map(r=>r.id).sort(),outputs:runs.map(r=>({id:r.id,output_sha256:r.output_sha256})).sort((x,y)=>x.id.localeCompare(y.id)),closure_class:"INTERNAL_NOT_REGULATORY_APPROVAL"};
  }
  async closeCorePeriod(input) {
    d.object(input,["period_id","run_ids","reason"]);d.id(input.period_id);const reason=d.text(input.reason,1000);
    if(!Array.isArray(input.run_ids) || !input.run_ids.length || input.run_ids.length>24 || new Set(input.run_ids).size!==input.run_ids.length)d.fail();
    input.run_ids.forEach(d.id);
    // Serialize the entire closure. BEGIN IMMEDIATE prevents other connections
    // writing while a bounded read-only worker verifies a consistent snapshot.
    // Regular UI reads continue; no heavy source replay runs on the main thread.
    const run=async()=>{
      await this.store._dailyBackup();this.db.run("BEGIN IMMEDIATE");
      try {
        const manifest=await require("./core-worker.cjs").runCore(this.store.path,input,"closure");
        const entry={...stamp(),facility_id:manifest.period.facility_id,period_id:manifest.period.id,manifest_json:JSON.stringify(manifest),output_sha256:a.recordHash(manifest),reason};
        insert(this.db,"period_closures",entry);this.db.run("COMMIT");return entry;
      }catch(error){this.db.run("ROLLBACK");throw error;}
    };
    const pending=this.store.tail.then(run);this.store.tail=pending.catch(()=>{});return pending;
  }
  getCorePeriodState(periodId) {
    this.accounting.period(periodId);
    const row=one(this.db,"SELECT * FROM period_closures WHERE period_id=?",[periodId]);
    if(!row)return {period_id:periodId,status:"open"};
    const manifest=JSON.parse(row.manifest_json);
    if(a.recordHash(manifest)!==row.output_sha256 || manifest.period.id!==periodId || manifest.period.facility_id!==row.facility_id)d.fail("integrityMismatch");
    return {...row,manifest_json:undefined,manifest,status:"closed_snapshot"};
  }
  verifyCoreClosure(periodId) {return require("./core-worker.cjs").runCore(this.store.path,d.id(periodId),"verifyClosure");}
  closureStatus(periodId) {
    const state=this.getCorePeriodState(periodId);
    if(state.status==="open")return state;
    let current=true;
    for(const pin of state.manifest.outputs) {
      const run=this.readRun(pin.id);
      if(run.output_sha256!==pin.output_sha256)d.fail("integrityMismatch");
      if(!this.isCurrentRun(run))current=false;
    }
    return {...state,source_state:current?"unchanged":"changed_since_closure",historical_replay:"verified"};
  }
  listCoreRuns(periodId) {
    this.accounting.period(periodId);
    const rows=all(this.db,"SELECT id,source_id,period_id,catalog_revision_id,algorithm_version,output_sha256,actor,created_at FROM core_runs WHERE period_id=? ORDER BY created_at DESC,id LIMIT 101",[periodId]);
    return rows.slice(0,100);
  }
}
module.exports={CoreStore,SNAPSHOT_VERSION};
