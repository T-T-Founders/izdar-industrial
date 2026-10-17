"use strict";
const { createHash } = require("node:crypto");
const { createValidator: createV5 } = require("./validation-v5.cjs");
const { createValidator: createV4 } = require("./validation-v4.cjs");
const { createValidator } = require("./validation-v3.cjs");
const { validateCsv: validateV2, createValidator: createV2 } = require("./validation-v2.cjs");
const { validateCsv: validateLegacy } = require("./validation-legacy.cjs");
const { validateCsv: validateV1 } = require("./validation-v1.cjs");
const RULESET = "unified-2026-10-14-v5";
const RULESET_V4 = "unified-2026-10-14-v4";
const RULESET_V3 = "unified-2026-10-14-v3";
const RULESET_V2 = "unified-2026-10-14-v2";
const GENESIS = "0".repeat(64);
const HEAD = ["observation_id","facility_id","source_id","observed_at_utc","indicator","value","unit","status"];
const hash = value => createHash("sha256").update(value).digest("hex");
const payloadHash = entry => {
  const { hash: _digest, ...fields } = entry;
  if (fields.hash_version !== undefined && fields.hash_version !== "sorted-json-v1") throw Error("Unknown remediation hash version");
  const canonical = fields.hash_version ? Object.fromEntries(Object.keys(fields).sort().map(k => [k, fields[k]])) : fields;
  return hash(JSON.stringify(canonical));
};
// Each event must belong to the import being verified: a chain copied from another import fails.
function verifyChain(events, head, source, importId) {
  let previous=GENESIS;
  for (let i=0; i<events.length; i++) {
    const e=events[i];
    let digest;
    try { digest=payloadHash(e); } catch { return false; }
    if (e.sequence!==i+1 || e.previous_hash!==previous || e.source_sha256!==source || e.import_id!==importId || e.hash!==digest) return false;
    previous=e.hash;
  }
  return previous===(head || GENESIS);
}
function newEvent(importId,row,oldValue,newValue,reason,actor,stamp,kind,events,sha) {
  if (!Number.isInteger(row) || row<2 || typeof reason!=="string" || !reason.trim() ||
      reason.trim().length>1000 || !["replace","confirm"].includes(kind)) throw Error("Причина правки обязательна");
  const event={
    sequence:events.length+1,import_id:importId,row_number:row,field:"value",
    old_value:oldValue,new_value:newValue,reason:reason.trim(),actor,timestamp:stamp,kind,
    source_sha256:sha,previous_hash:events.at(-1)?.hash||GENESIS,hash_version:"sorted-json-v1",
  };
  event.hash=payloadHash(event);
  return event;
}
// v3 depends on the import's own reference time; replay never substitutes "now".
// v4/v5 also depend on the screening snapshot (history, reporting offset) stored with the import.
function baseline(bytes,filename,facility,profile,ruleset,contract=null,reference=null,screening=null) {
  if (ruleset===null) return validateLegacy(bytes,filename,facility);
  if (ruleset==="unified-2026-10-14") return validateV1(bytes,filename,facility,profile);
  if (ruleset===RULESET_V2) return (contract ? createV2(contract).validateCsv : validateV2)(bytes,filename,facility,profile);
  if (ruleset===RULESET_V3) {
    if (!contract || typeof reference!=="string") throw Error("Import contract snapshot and reference time are required");
    return createValidator(contract).validateCsv(bytes,filename,facility,profile,reference);
  }
  if (ruleset===RULESET_V4 || ruleset===RULESET) {
    if (!contract || typeof reference!=="string" || !screening || typeof screening!=="object")
      throw Error("Import contract, reference time and screening snapshot are required");
    // Each tag binds its own frozen module; v5 never replays a v4 import or the reverse.
    const create = ruleset===RULESET ? createV5 : createV4;
    return create(contract).validateCsv(bytes,filename,facility,profile,reference,screening);
  }
  throw Error("Unknown validation ruleset");
}
function replay(bytes,filename,facility,profile,ruleset,events,contract=null,reference=null,screening=null) {
  const source=baseline(bytes,filename,facility,profile,ruleset,contract,reference,screening);
  if (!events.length) return source;
  if (source.issues.some(x=>x.code==="column_count")) throw Error("Невозможно исправить CSV с повреждённой структурой строк");
  const rows=new Map(source.records.map(x=>[x.row,{...x}]));
  const confirmations=new Set();
  for (const e of events) {
    const item=rows.get(e.row_number);
    if (!item || item.value!==e.old_value || e.field!=="value") throw Error("Несоответствие журнала исправлений исходным данным");
    if (e.kind==="confirm") {
      if (e.new_value!==item.value) throw Error("Подтверждение не может изменить значение");
      confirmations.add(e.row_number);
    } else if (e.kind==="replace") {
      item.value=e.new_value;confirmations.delete(e.row_number);
    } else throw Error("Неизвестное действие в журнале");
  }
  const escape=s => /[",\r\n]/.test(String(s)) ? '"'+String(s).replace(/"/g,'""')+'"' : String(s);
  const csv=[HEAD.join(","),...[...rows.values()].sort((a,b)=>a.row-b.row).map(row=>HEAD.map(key=>escape(row[key])).join(","))].join("\n")+"\n";
  const oldRows=[...rows.keys()].sort((a,b)=>a-b);
  if (ruleset===RULESET_V4 || ruleset===RULESET) {
    // v4/v5: confirmations are an engine input (rebuilt CSV row = position + 2), so every
    // screening finding, quality and total is recomputed by the same code path.
    const confirmed=oldRows.map((row,i)=>confirmations.has(row)?i+2:null).filter(row=>row!==null);
    const result=baseline(Buffer.from(csv),filename,facility,profile,ruleset,contract,reference,{...screening,confirmed});
    for(const row of result.records)row.row=oldRows[row.row-2];
    for(const issue of result.issues)issue.row=oldRows[issue.row-2]??issue.row;
    result.dataset=source.dataset;
    return result;
  }
  const effective=baseline(Buffer.from(csv),filename,facility,profile,ruleset,contract,reference);
  const index=new Map(effective.records.map((row,i)=>[row.row,oldRows[i]]));
  for(const row of effective.records)row.row=index.get(row.row);
  for(const issue of effective.issues)issue.row=index.get(issue.row)||issue.row;
  effective.issues=effective.issues.filter(x=>!(x.code==="relative_outlier"&&confirmations.has(x.row)));
  for(const row of effective.records)if(confirmations.has(row.row)){
    const issues=effective.issues.filter(x=>x.row===row.row);
    row.quality=issues.some(x=>x.severity==="error")?"error":issues.length?"warning":"valid";
  }
  effective.summary.errors=effective.issues.filter(x=>x.severity==="error").length;
  effective.summary.warnings=effective.issues.filter(x=>x.severity==="warning").length;
  effective.summary.invalid_rows=effective.records.filter(x=>x.quality==="error").length;
  effective.summary.accepted_rows=effective.records.filter(x=>x.quality!=="error"&&x.status!=="rejected").length;
  effective.dataset=source.dataset;
  return effective;
}
module.exports={RULESET,RULESET_V3,RULESET_V4,baseline,GENESIS,payloadHash,verifyChain,newEvent,replay};
