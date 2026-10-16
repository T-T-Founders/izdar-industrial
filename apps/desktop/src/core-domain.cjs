"use strict";
const accounting = require("./accounting.cjs"), q = require("./quantity-v1.cjs");
const VERSION = "industrial-core-v2";
const METHODS = Object.freeze(["interval-mass-v1","interval-rate-v1","concentration-flow-v1","counter-delta-v1"]);
const KINDS = Object.freeze(["catalog","source","permit","limit","method","period","review"]);
const fail = (code = "invalidRequest") => { throw new Error("core."+code); };
function object(v, keys, required = keys) {
  if (!v || Object.getPrototypeOf(v) !== Object.prototype || Object.keys(v).some(k=>!keys.includes(k)) || required.some(k=>!Object.hasOwn(v,k))) fail();
  return v;
}
// Free text reaches XLSX/XML exports. Reject C0/C1 controls, the XML-invalid
// noncharacters U+FFFE/U+FFFF and lone surrogates on entry, so an export can
// never fail or produce invalid XML later. Stored records are never re-checked.
const UNSAFE_TEXT = /[\u0000-\u001f\u007f-\u009f\uFFFE\uFFFF]/;
const safeText = v => typeof v==="string" && !UNSAFE_TEXT.test(v) && v.isWellFormed();
function text(v,max=160) {
  if (typeof v!=="string" || !v.trim() || v.length>max || !safeText(v)) fail();
  return v.trim();
}
const id = v => { try { return accounting.id(v); } catch { fail(); } };
const code = v => { if (typeof v!=="string" || !/^[A-Za-z0-9_.-]{1,64}$/.test(v)) fail(); return v; };
function time(v) {
  if (typeof v!=="string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(v)) fail("invalidTime");
  const p = v.match(/^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)/).slice(1).map(Number);
  const d = new Date(Date.UTC(p[0],p[1]-1,...p.slice(2)));
  if (p[0]<1970 || p[0]>2200 || [d.getUTCFullYear(),d.getUTCMonth()+1,d.getUTCDate(),d.getUTCHours(),d.getUTCMinutes(),d.getUTCSeconds()].some((n,i)=>n!==p[i])) fail("invalidTime");
  const offset = v.match(/([+-])(\d\d):(\d\d)$/);
  if (offset && (+offset[2]>14 || +offset[3]>59 || (+offset[2]===14 && +offset[3]!==0) || offset[0]==="-00:00")) fail("invalidTime");
  const date = new Date(v); if (!Number.isFinite(+date) || date.getUTCFullYear()<1970 || date.getUTCFullYear()>2200) fail("invalidTime");
  return date.toISOString();
}
const enumOf = (v,items) => { if (!items.includes(v)) fail(); return v; };
const hash = v => { if(typeof v!=="string" || !/^[a-f0-9]{64}$/.test(v)) fail(); return v; };
// Holes in an array ([,"kg"]) are not values: every index must be present.
function strings(v,max=32) { if (!Array.isArray(v) || !v.length || v.length>max || Object.keys(v).length!==v.length) fail(); const s=[...v].map(x=>text(x)); if (new Set(s).size!==s.length) fail(); return s; }
function validity(v) { const start=time(v.valid_from), end=time(v.valid_to); if(start>=end) fail("invalidTime"); return {valid_from:start,valid_to:end}; }
function evidence(v) { object(v,["reference","sha256"]); return {reference:text(v.reference,1000),sha256:hash(v.sha256)}; }
function payload(kind,p) {
  if(kind==="catalog") {
    object(p,["name","aliases","units","reference"]);
    const units=strings(p.units); if(units.some(u=>!q.UNITS[u] || q.UNITS[u][0]==="flow")) fail("incompatibleUnit");
    return {name:text(p.name),aliases:strings(p.aliases),units,reference:text(p.reference,1000)};
  }
  if(kind==="source") {
    object(p,["source_id","category","source_type","owner","valid_from","valid_to","evidence"]);
    return {source_id:id(p.source_id), category:enumOf(p.category,["I","II","III","IV","unclassified"]),
      source_type:enumOf(p.source_type,["stationary","fugitive","mobile"]),owner:text(p.owner),...validity(p),evidence:evidence(p.evidence)};
  }
  if(kind==="permit") {
    object(p,["source_id","authority","reference","valid_from","valid_to","evidence"]);
    return {source_id:id(p.source_id),authority:text(p.authority),reference:text(p.reference,1000),...validity(p),evidence:evidence(p.evidence)};
  }
  if(kind==="method") {
    object(p,["algorithm","reference","evidence"]);
    return {algorithm:enumOf(p.algorithm,METHODS),reference:text(p.reference,1000),evidence:evidence(p.evidence)};
  }
  if(kind==="limit") {
    object(p,["permit_revision_id","source_id","catalog_revision_id","basis","value","unit","period_id","valid_from","valid_to","evidence"]);
    const n=q.normalize(p.value,p.unit); enumOf(p.basis,["period_mass","mass_rate","concentration"]);
    if(n.dimension!==({period_mass:"mass",mass_rate:"mass_rate",concentration:"concentration"})[p.basis]) fail("incompatibleUnit");
    return {permit_revision_id:id(p.permit_revision_id),source_id:id(p.source_id),catalog_revision_id:id(p.catalog_revision_id),
      basis:p.basis,value:text(p.value,80),unit:p.unit,period_id:id(p.period_id),...validity(p),evidence:evidence(p.evidence)};
  }
  if(kind==="period") {
    object(p,["period_id","period_type","calendar","regulatory_version","evidence","correction_of_period_id"],["period_id","period_type","calendar","regulatory_version","evidence"]);
    return {period_id:id(p.period_id),period_type:enumOf(p.period_type,["month","quarter","year","custom","correction"]),calendar:enumOf(p.calendar,["gregorian"]),
      regulatory_version:text(p.regulatory_version),evidence:evidence(p.evidence),
      correction_of_period_id:p.period_type==="correction"?id(p.correction_of_period_id):p.correction_of_period_id==null?null:fail()};
  }
  if(kind==="review") {
    object(p,["target_id","decision","reason","evidence"]);
    return {target_id:id(p.target_id),decision:enumOf(p.decision,["pending","internally_reviewed","rejected"]),reason:text(p.reason,1000),evidence:evidence(p.evidence)};
  }
  fail();
}
function revision(input) {
  object(input,["facility_id","kind","code","payload","supersedes_id"],["facility_id","kind","code","payload"]);
  enumOf(input.kind,KINDS);
  return {facility_id:id(input.facility_id),kind:input.kind,code:code(input.code),payload:payload(input.kind,input.payload),supersedes_id:input.supersedes_id==null?null:id(input.supersedes_id)};
}
function fact(input) {
  object(input,["source_id","period_id","import_id","row_number","fact_type","start","end","reason","supersedes_id","catalog_revision_id","method_revision_id","flow","uncertainty"],
    ["source_id","period_id","import_id","row_number","fact_type","reason","catalog_revision_id","uncertainty"]);
  const type=enumOf(input.fact_type,["instantaneous","interval_mass","interval_rate","interval_concentration","cumulative_meter","estimated"]);
  if(!Number.isInteger(input.row_number) || input.row_number<2 || input.row_number>5001) fail();
  const interval=type.startsWith("interval_"); const start=interval?time(input.start):null, end=interval?time(input.end):null;
  if(interval ? start>=end : input.start!=null || input.end!=null) fail("invalidTime");
  let flow=null;
  if(input.flow!=null) {
    object(input.flow,["value","unit","evidence"]);
    if(type!=="interval_concentration" || q.normalize(input.flow.value,input.flow.unit).dimension!=="flow") fail("incompatibleUnit");
    flow={value:text(input.flow.value,80),unit:input.flow.unit,evidence:evidence(input.flow.evidence)};
  }
  return {source_id:id(input.source_id),period_id:id(input.period_id),import_id:id(input.import_id),row_number:input.row_number,fact_type:type,
    start_utc:start,end_utc:end,start_original:interval?input.start:null,end_original:interval?input.end:null,reason:text(input.reason,1000),
    supersedes_id:input.supersedes_id==null?null:id(input.supersedes_id),catalog_revision_id:id(input.catalog_revision_id),
    method_revision_id:input.method_revision_id==null?null:id(input.method_revision_id),flow,uncertainty:text(input.uncertainty,500)};
}
function scope(input) { object(input,["source_id","period_id","catalog_revision_id"]); return {source_id:id(input.source_id),period_id:id(input.period_id),catalog_revision_id:id(input.catalog_revision_id)}; }
module.exports = {VERSION,METHODS,KINDS,fail,object,text,safeText,id,code,time,hash,evidence,revision,fact,scope};
