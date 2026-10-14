"use strict";
const { createHash } = require("node:crypto");
const { validateCsv } = require("./validation.cjs");
const { validateCsv: validateLegacy } = require("./validation-legacy.cjs");
const GENESIS = "0".repeat(64);
const HEAD = ["observation_id","facility_id","source_id","observed_at_utc","indicator","value","unit","status"];
const hash = value => createHash("sha256").update(value).digest("hex");
const payloadHash = entry => {
  const { hash: _digest, ...fields } = entry;
  return hash(JSON.stringify(fields));
};
function verifyChain(events, head, source) {
  let previous=GENESIS;
  for (let i=0; i<events.length; i++) {
    const e=events[i];
    if (e.sequence!==i+1 || e.previous_hash!==previous || e.source_sha256!==source || e.hash!==payloadHash(e)) return false;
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
    source_sha256:sha,previous_hash:events.at(-1)?.hash||GENESIS,
  };
  event.hash=payloadHash(event);
  return event;
}
function baseline(bytes,filename,facility,profile,ruleset) {
  if (ruleset===null) return validateLegacy(bytes,filename,facility);
  if (ruleset==="unified-2026-10-14") return validateCsv(bytes,filename,facility,profile);
  throw Error("Unknown validation ruleset");
}
function replay(bytes,filename,facility,profile,ruleset,events) {
  const source=baseline(bytes,filename,facility,profile,ruleset);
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
  const effective=baseline(Buffer.from(csv),filename,facility,profile,ruleset);
  const oldRows=[...rows.keys()].sort((a,b)=>a-b);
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
module.exports={GENESIS,payloadHash,verifyChain,newEvent,replay};
