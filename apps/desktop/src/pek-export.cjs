"use strict";
const { writeWorkbook } = require("./openxml.cjs");
const DISCLAIMER="Производственная сводная ведомость контроля качества данных ПЭК (сформировано в IZDAR Industrial)";
const QUALIFICATION="Не государственный бланк, без ЭЦП. Лимиты — контроль качества в kg/замер, не нормативы ПДВ/НДВ.";
// Binary floats (1.005 t -> 1004.9999999999999 kg) are shown to nine decimals, never as noise.
const tidy=value=>typeof value==="number"&&Number.isFinite(value)?Number(value.toFixed(9)):value;
const SUMMARY_HEADERS=["facility","source","pollutant/parameter","unit","measurement_count","total_mass_kg","mean_value","max_value","remediation_count","quality_limit_status"];
function exportSheets(detail,contract){
  const events=detail.remediations||[],profile=detail.limit_profile_snapshot,issues=new Map(),groups=new Map();
  for(const i of detail.issues)issues.set(i.row,[...(issues.get(i.row)||[]),i.code]);
  for(const row of detail.records){
    if(row.quality==="error"||row.status==="rejected"||row.value_kg===null)continue;
    const key=[row.facility_id,row.source_id,row.indicator,row.unit].join("\x00");
    groups.set(key,[...(groups.get(key)||[]),row]);
  }
  const summary=[[DISCLAIMER],[QUALIFICATION],SUMMARY_HEADERS];
  for(const key of [...groups.keys()].sort()){
    const rows=groups.get(key),group=key.split("\x00"),numbers=new Set(rows.map(r=>r.row));
    const codes=new Set(rows.flatMap(r=>issues.get(r.row)||[]));
    const configured=profile?.facility_id===group[0]&&profile.limits.some(l=>l.indicator===group[2]&&(l.source_id==null||l.source_id===group[1]));
    const status=codes.has("limit_exceeded")?"limit_exceeded":codes.has("approaching_limit")?"approaching_limit":configured?"within_profile":"not_configured";
    const values=rows.map(r=>r.value_kg/contract.units_kg[r.unit]);
    summary.push([...group,rows.length,tidy(rows.reduce((sum,r)=>sum+r.value_kg,0)),tidy(values.reduce((a,b)=>a+b,0)/values.length),tidy(Math.max(...values)),events.filter(e=>numbers.has(e.row_number)).length,status]);
  }
  const columns=["row","observation_id","facility_id","source_id","observed_at_utc","indicator","value","unit","status","value_kg","quality"];
  const observations=[[DISCLAIMER],[QUALIFICATION],[...columns,"remediation","quality_findings"]];
  for(const row of detail.records)observations.push([...columns.map(c=>c==="value_kg"?tidy(row[c]):row[c]),events.some(e=>e.row_number===row.row)?"Remediated / Исправлено":"",(issues.get(row.row)||[]).sort().join("; ")]);
  const audit=[[DISCLAIMER],[QUALIFICATION],["import_id",detail.id],["contract_version",detail.validation_ruleset||"legacy-v0.1"],
    ["source_sha256",detail.dataset.sha256],["remediation_chain_sha256",detail.remediation_head||"0".repeat(64)],
    ["canonical_sha256",detail.dataset.canonical_sha256||""],["limit_profile_snapshot",JSON.stringify(profile??null)],
    ["row_number","old_value","new_value","reason","actor","timestamp","kind","sequence","previous_hash","hash"]];
  for(const e of events)audit.push(audit[8].map(c=>e[c]));
  return [["Свод ПЭК",summary],["Записи наблюдений",observations],["Журнал аудита (Audit Trail)",audit]];
}
function exportPek(detail,contract,format){
  if(!["xlsx","csv"].includes(format))throw Error("Допустимы форматы xlsx и csv");
  const sheets=exportSheets(detail,contract);
  if(format==="xlsx")return writeWorkbook(sheets);
  const cell=value=>{
    let text=String(value??"");
    if(typeof value==="string"&&/^[\s]*[=+@-]/.test(text))text="'"+text;
    return /[;"\r\n]/.test(text)?'"'+text.replace(/"/g,'""')+'"':text;
  };
  return new TextEncoder().encode("\uFEFF"+sheets[0][1].map(row=>row.map(cell).join(";")).join("\n")+"\n");
}
module.exports={DISCLAIMER,exportSheets,exportPek};
