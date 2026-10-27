"use strict";
const {randomUUID} = require('node:crypto'), os = require('node:os');
const d = require('./core-domain.cjs'), q = require('./quantity-v1.cjs');
const {canonicalJson,sha256Hex} = require('./rules/canonical.cjs');
const {verifyMonitoring} = require('./monitoring-schema-v21.cjs');
const m = require('./monitoring-v3.cjs');
const ZERO = '0'.repeat(64), PAGE=25, MAX_ROWS=100000, MAX_IMPORTS=2000, MAX_REVISIONS=10000;
const fail = code => {throw Error('monitor.'+code);};
const need = v => {if(!v) fail('invalidRequest');};
const hash = entry => sha256Hex(canonicalJson(Object.fromEntries(Object.entries(entry).filter(([k])=>k!=='hash'))));
function object(v, keys) {need(v && Object.getPrototypeOf(v)===Object.prototype && Object.keys(v).length===keys.length && keys.every(k=>Object.hasOwn(v,k)));}
function stream(value) {
  need(typeof value==='string' && value.length<=1000);
  let parts;try{parts=JSON.parse(value);}catch{fail('invalidRequest');}
  need(Array.isArray(parts) && parts.length===4 && parts.every(p=>typeof p==='string' && p.length<=160 && d.safeText(p)) && JSON.stringify(parts)===value);
  return parts;
}
function settings(value, dimension, unit) {
  object(value,['interval_minutes','maximum','unit','change_percent']);
  need(value.unit===unit && Object.hasOwn(q.UNITS,unit) && q.UNITS[unit][0]===dimension);
  need(value.interval_minutes===null || Number.isInteger(value.interval_minutes) && value.interval_minutes>=1 && value.interval_minutes<=525600);
  need(value.maximum===null || typeof value.maximum==='string' && m.normalized(value.maximum,unit));
  need(value.change_percent===null || typeof value.change_percent==='string');
  if(value.change_percent!==null) {let n;try{n=q.decimal(value.change_percent);}catch{fail('invalidRequest');}need(q.compare(n,q.rational(0n))>0 && q.compare(n,q.rational(1000000n))<=0);}
  return value;
}
class MonitoringStore {
  get version() {return m.VERSION;}
  constructor(store) {this.store=store;this.db=store.db;}
  facility(id) {try{d.id(id);}catch{fail('invalidRequest');}const f=this.db.all('SELECT id,code FROM facilities WHERE id=?',[id])[0];if(!f)fail('notFound');return f;}
  history(facility, key) {
    this.facility(facility); stream(key); verifyMonitoring(this.db);
    const rows=this.db.all('SELECT * FROM monitoring_revisions WHERE facility_id=? AND stream=? ORDER BY sequence LIMIT 10001',[facility,key]);
    if(rows.length>MAX_REVISIONS)fail('tooMuchData');
    let previous=ZERO;
    return rows.map((r,i)=>{
      if(r.sequence!==i+1 || r.previous_hash!==previous || hash(r)!==r.hash)fail('integrity');
      let payload;try{payload=JSON.parse(r.payload_json);settings(payload,...stream(key).slice(2));}catch{fail('integrity');}
      previous=r.hash; return {...r,payload};
    });
  }
  save(facility,key,expected,payload,reason) {
    this.facility(facility);const parts=stream(key);payload={...settings(payload,parts[2],parts[3])};
    need(expected===null || typeof expected==='string' && /^[a-f0-9]{64}$/.test(expected));
    need(typeof reason==='string' && reason.replace(/[\s\p{Cf}]/gu,'').length>=3 && reason.length<=1000 && d.safeText(reason) && !/[\u202a-\u202e\u2066-\u2069]/.test(reason));
    return this.store._mutate(()=>{
      const history=this.history(facility,key),prior=history.at(-1);
      if((prior?.hash??null)!==expected)fail('stale');
      if(this.db.all('SELECT count(*) AS n FROM monitoring_revisions')[0].n>=MAX_REVISIONS)fail('tooMuchData');
      const row={id:randomUUID(),facility_id:facility,stream:key,sequence:history.length+1,payload_json:canonicalJson(payload),reason:reason.trim(),actor:os.userInfo().username,created_at:new Date().toISOString(),previous_hash:prior?.hash??ZERO};row.hash=hash(row);
      this.db.run('INSERT INTO monitoring_revisions('+Object.keys(row).join(',')+') VALUES('+Object.keys(row).map(()=>'?').join(',')+')',Object.values(row));
      return {...row,payload};
    });
  }
  query(facility,filter,now=Date.now(),capture=false) {
    this.facility(facility);object(filter,['source','substance','parameter','start','end','quality','page','gap_page']);
    for(const key of ['source','substance','parameter'])need(typeof filter[key]==='string' && filter[key].length<=160);
    need(['all','ok','warning','error','duplicate'].includes(filter.quality));
    for(const key of ['page','gap_page'])need(Number.isInteger(filter[key]) && filter[key]>=0 && filter[key]<=100000);
    need((filter.start===null)===(filter.end===null));
    let start=filter.start===null?null:Date.parse(d.time(filter.start)),end=filter.end===null?null:Date.parse(d.time(filter.end));
    if(start!==null)need(end>start && end-start<=366*86400000);
    this.db.run('SAVEPOINT monitor_read');
    try {const result=this._query(facility,filter,start,end,now,capture);this.db.run('RELEASE monitor_read');return result;}
    catch(error){this.db.run('ROLLBACK TO monitor_read');this.db.run('RELEASE monitor_read');throw error;}
  }
  _query(facility,filter,start,end,now,capture=false) {
    verifyMonitoring(this.db);
    const imports=this.db.all('SELECT id,conversion_version FROM imports WHERE facility_id=? ORDER BY created_at,id LIMIT 2001',[facility]);
    if(imports.length>MAX_IMPORTS)fail('tooMuchData');
    const rows=[], excluded=[],manifest=[],options=new Map(),validation=[];
    for(const {id,conversion_version} of imports) {
      let report;try{report=this.store.getImport(id);}catch{excluded.push(id);continue;}
      if(report.integrity.status!=='verified') {excluded.push(id);continue;}
      manifest.push({id,sha256:report.dataset.sha256,canonical_sha256:report.dataset.canonical_sha256,remediation_head:report.remediation_head,contract_sha256:report.contract_sha256,validation_ruleset:report.validation_ruleset});
      if(capture) validation.push({import_id:id,filename:report.dataset.filename,source_format:report.dataset.source_format,source_rows:report.source_rows,conversion_version,sha256:report.dataset.sha256,contract_sha256:report.contract_sha256,validation_ruleset:report.validation_ruleset,remediation_head:report.remediation_head,findings:report.issues});
      const byRow=new Map(), corrected=new Set(report.remediations.map(e=>e.row_number));
      for(const issue of report.issues){if(!byRow.has(issue.row))byRow.set(issue.row,[]);byRow.get(issue.row).push(issue);}
      for(const rec of report.records) {
        if(rows.length>=MAX_ROWS)fail('tooMuchData');
        const n=m.normalized(rec.value,rec.unit),definition=Object.hasOwn(q.UNITS,rec.unit)?q.UNITS[rec.unit]:null,dimension=definition?.[0]??'unclassified',unit=definition?.[1]??String(rec.unit),key=m.streamOf(rec.source_id,rec.indicator,dimension,unit);
        options.set(key,{key,source:rec.source_id,substance:rec.indicator,parameter:dimension,unit});
        const at=Date.parse(rec.observed_at_utc),issues=byRow.get(rec.row)??[];
        const mapped=report.source_rows?.[rec.row-2];
        // Direct CSV row references need no conversion; converted sources without saved mappings stay unmapped.
        const fileRow=Array.isArray(report.source_rows)?(Number.isInteger(mapped)&&mapped>=1?mapped:null):(report.dataset.source_format==='csv'&&conversion_version===null?rec.row:null);
        rows.push({import_id:id,filename:report.dataset.filename,row:rec.row,file_row:fileRow,observation_id:rec.observation_id,observed_at_utc:rec.observed_at_utc,at:Number.isFinite(at)?at:null,
          source:rec.source_id,substance:rec.indicator,parameter:dimension,stream:key,value:String(rec.value),unit:rec.unit,
          normalized:n?{dimension:n.dimension,unit:n.unit,value:q.display(n.value),exact:q.encode(n.value)}:null,
          accepted:rec.quality!=='error' && rec.status!=='rejected',flags:[...issues.map(i=>i.code),...(!n?['not_exact']:[])],issues,
          remediated:corrected.has(rec.row),source_sha256:report.dataset.sha256,remediation_head:report.remediation_head});
      }
    }
    const times=rows.filter(r=>r.at!==null).map(r=>r.at),latest=times.length?times.reduce((a,b)=>Math.max(a,b),-Infinity):now;
    if(start===null) {end=Math.min(now,Math.floor(latest/86400000)*86400000+86400000);start=end-30*86400000;}
    const selected=rows.filter(r=>(!filter.source||r.source===filter.source)&&(!filter.substance||r.substance===filter.substance)&&(!filter.parameter||r.parameter===filter.parameter) && (r.at===null || r.at>=start&&r.at<end));
    if(options.size>512)fail("tooMuchData");
    const configs=new Map();
    for(const [key,option] of options){if((filter.source&&option.source!==filter.source)||(filter.substance&&option.substance!==filter.substance)||(filter.parameter&&option.parameter!==filter.parameter))continue;const history=this.history(facility,key);if(history.length)configs.set(key,history.at(-1));}
    // Missing intervals include only completed historical buckets. Invalid/duplicate points do not cover one.
    const screened=m.screen(selected,configs,start,Math.min(end,now));
    const matchesQuality=row=>filter.quality==='all' ? true : filter.quality==='duplicate' ? row.flags.includes('duplicate') : row.status===filter.quality;
    const visible=selected.filter(matchesQuality)
      .sort((a,b)=>(a.at??Infinity)-(b.at??Infinity)||a.import_id.localeCompare(b.import_id)||a.row-b.row);
    const page=Math.min(filter.page,Math.max(0,Math.ceil(visible.length/PAGE)-1)),gapPage=Math.min(filter.gap_page,Math.max(0,Math.ceil(screened.gaps.length/PAGE)-1));
    const streams=[...options.values()].sort((a,b)=>a.key.localeCompare(b.key));
    const matching=streams.filter(s=>(!filter.source||s.source===filter.source)&&(!filter.substance||s.substance===filter.substance)&&(!filter.parameter||s.parameter===filter.parameter));
    // No hidden averaging/downsampling: chart the first 500 eligible filtered points, with explicit coverage.
    const plotted=visible.filter(r=>r.eligible),points=matching.length===1?plotted.slice(0,500):[];
    const result={version:m.VERSION,quantity_version:q.VERSION,rules_engine_version:screened.engine_version,facility_id:facility,range:{start:new Date(start).toISOString(),end:new Date(end).toISOString()},streams,
      rows:visible.slice(page*PAGE,(page+1)*PAGE),count:visible.length,page,gap_page:gapPage,gaps:screened.gaps.slice(gapPage*PAGE,(gapPage+1)*PAGE),gap_ranges:screened.gaps.length,
      summary:{observations:selected.length,eligible:selected.filter(r=>r.eligible).length,errors:selected.filter(r=>r.status==='error').length,warnings:selected.filter(r=>r.status==='warning').length,duplicate_groups:screened.duplicate_groups,missing_intervals:screened.missing,unknown_times:selected.filter(r=>r.at===null).length},
      chart:{stream:matching.length===1?matching[0]:null,points,total:plotted.length,shown:points.length},settings:[...configs.values()],excluded_imports:excluded,manifest};
    result.snapshot_sha256=sha256Hex(canonicalJson(result));
    if(capture) result.capture={effective_end:Math.min(end,now),rows,gaps:screened.gaps,validation,selected};
    return result;
  }
}
module.exports={MonitoringStore,MAX_ROWS,MAX_IMPORTS,MAX_REVISIONS};
