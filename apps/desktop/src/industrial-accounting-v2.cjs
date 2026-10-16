"use strict";
const q = require("./quantity-v1.cjs"), a = require("./accounting.cjs");
const VERSION = "industrial-accounting-v2";
const reviewed = (revision,reviews) => reviews.some(r=>r.payload.target_id===revision?.id && r.payload.decision==="internally_reviewed");
const covers = (revision,period) => revision?.payload.valid_from<=period.start_utc && revision.payload.valid_to>=period.end_utc;
function calculate(manifest) {
  const {period,facts,methods,reviews,source_revision,catalog,period_revision,permits,limits}=manifest;
  const findings=[...manifest.blocked], intervals=[], quantities=new Map(), rawQuantities=[];
  const issue=(code,ids=[])=>findings.push({code,fact_ids:ids});
  const sourceReady=covers(source_revision,period) && reviewed(source_revision,reviews);
  if(!sourceReady) issue("source_validity_review_required");
  if(!period_revision || !reviewed(period_revision,reviews)) issue("period_review_required");
  let invalidCounter=false;
  const blockedSpans=[];
  const counters=[],identities=new Map(),ambiguous=new Set();
  for(const fact of facts)for(const key of ["id:"+fact.observation_id,"time:"+fact.observed_at_utc]) {
    if(!identities.has(key))identities.set(key,[]);identities.get(key).push(fact);
  }
  const emitted=new Set();
  for(const group of identities.values()) {
    const meanings=new Set(group.map(f=>{
      let quantity;try{const v=q.normalize(f.value_text,f.unit);quantity=[v.dimension,q.encode(v.value)];}catch{quantity=[f.value_text,f.unit];}
      return JSON.stringify([f.fact_type,f.start_utc,f.end_utc,quantity,f.method_revision_id,f.flow]);
    }));
    if(meanings.size>1){const ids=group.map(f=>f.id).sort(),key=ids.join();ids.forEach(id=>ambiguous.add(id));if(!emitted.has(key))issue("conflicting_observation",ids);emitted.add(key);}
  }
  for(const fact of facts) {
    if(fact.start_utc && fact.end_utc)blockedSpans.push({start:fact.start_utc,end:fact.end_utc,id:fact.id});
    if(ambiguous.has(fact.id)){if(fact.fact_type==="cumulative_meter")invalidCounter=true;continue;}
    const ids=[fact.id], method=methods.find(m=>m.id===fact.method_revision_id);
    if(!sourceReady || !period_revision || !reviewed(period_revision,reviews)) continue;
    try {
      const quantity=q.normalize(fact.value_text,fact.unit);
      rawQuantities.push({fact_id:fact.id,...quantity});
      if(fact.fact_type==="instantaneous") { issue("no_interval_semantics",ids); continue; }
      if(fact.fact_type==="estimated") { issue("estimate_excluded",ids); continue; }
      const algorithm=({interval_mass:"interval-mass-v1",interval_rate:"interval-rate-v1",interval_concentration:"concentration-flow-v1",cumulative_meter:"counter-delta-v1"})[fact.fact_type];
      if(method?.payload.algorithm!==algorithm || !reviewed(method,reviews)) { issue("method_review_required",ids); if(fact.fact_type==="cumulative_meter")invalidCounter=true; continue; }
      if(fact.fact_type==="cumulative_meter") {
        if(quantity.dimension!=="mass") { issue("incompatible_unit",ids); invalidCounter=true; continue; }
        counters.push({...fact,quantity:quantity.value}); continue;
      }
      const expected=({interval_mass:"mass",interval_rate:"mass_rate",interval_concentration:"concentration"})[fact.fact_type];
      if(quantity.dimension!==expected) { issue("incompatible_unit",ids); continue; }
      const duration=q.rational(BigInt(Date.parse(fact.end_utc)-Date.parse(fact.start_utc)),1000n);
      if(duration.n<=0n) { issue("outside_period",ids); continue; }
      let mass=quantity.value;
      if(fact.fact_type==="interval_rate") mass=q.mul(mass,duration);
      if(fact.fact_type==="interval_concentration") {
        if(!fact.flow) { issue("flow_evidence_required",ids); continue; }
        const flow=q.normalize(fact.flow.value,fact.flow.unit);
        if(flow.dimension!=="flow" || flow.value.n===0n) { issue("flow_evidence_required",ids); continue; }
        mass=q.mul(q.mul(mass,flow.value),duration);
      }
      quantities.set(fact.id,mass);
      intervals.push({...fact,value_text:JSON.stringify(q.encode(mass)),unit:"kg",fact_type:"interval_mass"});
    } catch { if(fact.fact_type==="cumulative_meter")invalidCounter=true; issue(fact.value_text?.startsWith("<")?"censored_observation":"invalid_quantity",ids); }
  }
  // A physical row sequence going backwards requires review, even though the
  // deterministic calculation sorts by UTC. Never infer a counter reset.
  const byImport=new Map();
  for(const f of counters) { if(!byImport.has(f.import_id)) byImport.set(f.import_id,[]); byImport.get(f.import_id).push(f); }
  let counterBlocked=invalidCounter;
  for(const group of byImport.values()) {
    group.sort((x,y)=>x.row_number-y.row_number);
    if(group.some((f,i)=>i && f.observed_at_utc<group[i-1].observed_at_utc)) { issue("out_of_order",group.map(f=>f.id)); counterBlocked=true; }
  }
  const readings=[];
  for(const f of [...counters].sort((x,y)=>x.observed_at_utc.localeCompare(y.observed_at_utc)||x.id.localeCompare(y.id))) {
    const prev=readings.at(-1);
    if(prev?.observed_at_utc===f.observed_at_utc) {
      if(q.compare(prev.quantity,f.quantity)!==0) { issue("conflicting_counter",[prev.id,f.id]); counterBlocked=true; }
      else issue("duplicate_interval",[prev.id,f.id]);
    } else readings.push(f);
  }
  if(!counterBlocked) for(let i=1;i<readings.length;i++) {
    const prior=readings[i-1], f=readings[i];
    if(prior.method_revision_id!==f.method_revision_id) { issue("counter_method_changed",[prior.id,f.id]); continue; }
    const mass=q.sub(f.quantity,prior.quantity);
    if(mass.n<0n) { issue("counter_reset",[prior.id,f.id]); continue; }
    quantities.set(f.id,mass);
    intervals.push({...f,value_text:JSON.stringify(q.encode(mass)),unit:"kg",fact_type:"interval_mass",
      start_utc:prior.observed_at_utc,end_utc:f.observed_at_utc,counter_input_ids:[prior.id,f.id]});
  }
  if(counters.length===1) issue("counter_baseline_required",[counters[0].id]);
  // Missing/ambiguous interval inputs are barriers, not holes that an
  // overlapping neighbor may silently fill. Exclude their entire transitive
  // overlap cluster, including the partial eligible-mass/coverage view.
  const successful=new Set(intervals.map(f=>f.id));
  const barriers=blockedSpans.filter(s=>!successful.has(s.id));
  const segments=[...barriers.map(s=>({...s,barrier:true})),...intervals.map(f=>({start:f.start_utc,end:f.end_utc,id:f.id,barrier:false}))]
    .sort((x,y)=>x.start.localeCompare(y.start)||x.end.localeCompare(y.end)||x.id.localeCompare(y.id));
  const excluded=new Set();
  for(let i=0;i<segments.length;) {
    let j=i+1,extent=segments[i].end,blocked=segments[i].barrier;
    while(j<segments.length && segments[j].start<extent){if(segments[j].end>extent)extent=segments[j].end;blocked ||= segments[j].barrier;j++;}
    if(blocked)for(let k=i;k<j;k++)if(!segments[k].barrier)excluded.add(segments[k].id);
    i=j;
  }
  if(excluded.size)issue("overlapping_blocked_interval",[...excluded].sort());
  const eligibleIntervals=intervals.filter(f=>!excluded.has(f.id));
  const coverage=a.calculateCoverage(period,eligibleIntervals,{},findings);
  const accepted=eligibleIntervals.filter(f=>coverage.covered_intervals.some(i=>i.start_utc===f.start_utc && i.end_utc===f.end_utc));
  const unique=new Map();
  for(const f of accepted) { const key=f.start_utc+":"+f.end_utc; if(!unique.has(key)) unique.set(key,f); }
  let total=q.rational(0n);
  const trace=[];
  for(const f of unique.values()) { const mass=quantities.get(f.id); total=q.add(total,mass); trace.push({fact_id:f.id,source_fact_ids:f.counter_input_ids||[f.id],start_utc:f.start_utc,end_utc:f.end_utc,mass_kg:q.encode(mass)}); }
  // A partial or blocked result never advertises a period total, including 0.
  const complete=coverage.status==="complete";
  const limitStatus=[];
  for(const limit of limits) {
    const p=limit.payload, permit=permits.find(x=>x.id===p.permit_revision_id);
    let status="review_required", value=null;
    if(covers(limit,period) && covers(permit,period) && reviewed(limit,reviews) && reviewed(permit,reviews) &&
      !manifest.permit_heads.some(h=>h.code===permit.code && h.id!==permit.id && h.payload.valid_from<period.end_utc)) {
      const bound=q.normalize(p.value,p.unit);
      if(p.basis==="period_mass" && complete) value=total;
      else if(p.basis!=="period_mass" && complete) {
        const dimension=p.basis==="mass_rate"?"mass_rate":"concentration";
        const values=rawQuantities.filter(x=>x.dimension===dimension).map(x=>x.value);
        if(values.length) value=values.reduce((x,y)=>q.compare(x,y)>0?x:y);
      }
      status=value===null?"insufficient_data":q.compare(value,bound.value)>0?"above_internal_limit":"within_internal_limit";
    }
    limitStatus.push({revision_id:limit.id,permit_revision_id:p.permit_revision_id,status,compared_value:value?q.encode(value):null,legal_compliance:"NOT_DETERMINED"});
  }
  return {algorithm_version:VERSION,quantity_version:q.VERSION,coverage_policy:a.POLICY,
    approval_state:"INTERNAL_CALCULATION_NOT_CERTIFIED",legal_compliance:"NOT_DETERMINED",status:coverage.status,
    accounted_mass_kg:complete?q.encode(total):null,accounted_mass_display:complete?q.display(total):null,
    eligible_mass_kg:unique.size?q.encode(total):null,coverage:{duration_ms:coverage.duration_ms,covered_ms:coverage.covered_ms,missing_ms:coverage.missing_ms,gaps:coverage.gaps},
    findings:coverage.findings,trace,limit_status:limitStatus,parameter_sha256:a.recordHash({version:VERSION,methods,catalog,source_revision,period_revision,permits,permit_heads:manifest.permit_heads,limits,reviews}),
    input_sha256:a.recordHash(manifest),input_manifest:manifest};
}
module.exports={VERSION,calculate,reviewed};
