"use strict";
const { writeWorkbook } = require("./openxml.cjs");
const DISCLAIMER="Производственная сводная ведомость контроля качества данных ПЭК (сформировано в IZDAR Industrial)";
const QUALIFICATION="Не государственный бланк, без ЭЦП. Лимиты — контроль качества в kg/замер, не нормативы ПДВ/НДВ.";
// Binary floats (1.005 t -> 1004.9999999999999 kg) are shown to nine decimals, never as noise.
const tidy=value=>typeof value==="number"&&Number.isFinite(value)?Number(value.toFixed(9)):value;
// Excel's cell limit. Like the report/finance/forecast exporters, refuse rather than truncate.
const MAX_CELL=32767;
// Raw source text is evidence and is never edited. Code points that XML 1.0 cannot
// carry (U+FFFE/U+FFFF, lone surrogates) are shown as U+FFFD in the XLSX copy only;
// the audit sheet keeps the source digest. C0 controls are dropped by the writer.
const xmlText=value=>typeof value==="string"?value.toWellFormed().replace(/[\uFFFE\uFFFF]/g,"\uFFFD"):value;
// Shortest round-trip digits of a finite number, never in exponent notation.
function plainDecimal(value){
  const text=String(value);
  if(!text.includes("e"))return text;
  const [mantissa,exponent]=text.split("e"),sign=mantissa.startsWith("-")?"-":"";
  const [whole,fraction=""]=mantissa.replace("-","").split("."),digits=whole+fraction,point=whole.length+Number(exponent);
  if(point<=0)return sign+"0."+"0".repeat(-point)+digits;
  if(point>=digits.length)return sign+digits+"0".repeat(point-digits.length);
  return sign+digits.slice(0,point)+"."+digits.slice(point);
}
const SUMMARY_HEADERS=["facility","source","pollutant/parameter","unit","measurement_count","total_mass_kg","mean_value","max_value","remediation_count","quality_limit_status"];
function appendToGroup(groups, key, value) {
  const group = groups.get(key);
  if (group) group.push(value);
  else groups.set(key, [value]);
}
function exportSheets(detail,contract,{summaryOnly=false}={}){
  const events=detail.remediations||[],profile=detail.limit_profile_snapshot,issues=new Map(),groups=new Map();
  // Keep each decision, not just one flag per row. Use canonical row numbers
  // throughout; map to the original file only when rendering the workbook.
  const decisions = new Map();
  for (const {row_number} of events) decisions.set(row_number, (decisions.get(row_number) || 0) + 1);
  for (const i of detail.issues) appendToGroup(issues, i.row, i.code);
  for(const row of detail.records){
    if(row.quality==="error"||row.status==="rejected"||row.value_kg===null)continue;
    const key=[row.facility_id,row.source_id,row.indicator,row.unit].join("\x00");
    appendToGroup(groups, key, row);
  }
  const summary=[[DISCLAIMER],[QUALIFICATION],SUMMARY_HEADERS];
  for(const key of [...groups.keys()].sort()){
    const rows=groups.get(key),group=key.split("\x00"),numbers=new Set(rows.map(r=>r.row));
    const codes=new Set(rows.flatMap(r=>issues.get(r.row)||[]));
    const configured=profile?.facility_id===group[0]&&profile.limits.some(l=>l.indicator===group[2]&&(l.source_id==null||l.source_id===group[1]));
    const status=codes.has("limit_exceeded")?"limit_exceeded":codes.has("approaching_limit")?"approaching_limit":configured?"within_profile":"not_configured";
    const values=rows.map(r=>r.value_kg/contract.units_kg[r.unit]);
    let count = 0;
    for (const row of numbers) count += decisions.get(row) || 0;
    summary.push([...group,rows.length,tidy(rows.reduce((sum,r)=>sum+r.value_kg,0)),tidy(values.reduce((a,b)=>a+b,0)/values.length),tidy(Math.max(...values)),count,status]);
  }
  if (summaryOnly) return [["Свод ПЭК", summary]];

  // Row numbers as the plant file shows them (intake-v3 keeps the file row of every canonical row).
  const fileRow=row=>Array.isArray(detail.source_rows)?detail.source_rows[row-2]??row:row;
  const columns=["row","observation_id","facility_id","source_id","observed_at_utc","indicator","value","unit","status","value_kg","quality"];
  const observations=[[DISCLAIMER],[QUALIFICATION],[...columns,"remediation","quality_findings"]];
  for(const row of detail.records)observations.push([...columns.map(c=>c==="value_kg"?tidy(row[c]):c==="row"?fileRow(row.row):row[c]),decisions.has(row.row)?"Remediated / Исправлено":"",(issues.get(row.row)||[]).sort().join("; ")]);
  const audit=[[DISCLAIMER],[QUALIFICATION],["import_id",detail.id],["contract_version",detail.validation_ruleset||"legacy-v0.1"],
    ["source_sha256",detail.dataset.sha256],["remediation_chain_sha256",detail.remediation_head||"0".repeat(64)],
    ["canonical_sha256",detail.dataset.canonical_sha256||""],["limit_profile_snapshot",JSON.stringify(profile??null)],
    ["row_number","old_value","new_value","reason","actor","timestamp","kind","sequence","previous_hash","hash"]];
  for(const e of events)audit.push(audit[8].map(c=>c==="row_number"?fileRow(e.row_number):e[c]));
  return [["Свод ПЭК",summary],["Записи наблюдений",observations],["Журнал аудита (Audit Trail)",audit]];
}
function exportPek(detail,contract,format){
  if(!["xlsx","csv"].includes(format))throw Error("Допустимы форматы xlsx и csv");
  const sheets=exportSheets(detail,contract,{summaryOnly:format==="csv"});
  if(sheets.some(([,rows])=>rows.some(row=>row.some(value=>String(value??"").length>MAX_CELL))))throw Error("intake.tooMuchData");
  if(format==="xlsx")return writeWorkbook(sheets.map(([name,rows])=>[name,rows.map(row=>row.map(xmlText))]));
  // The CSV uses ";" for Russian-locale Excel, so numbers carry a decimal comma
  // (15.04 would otherwise open as a date). Text cells are written unchanged.
  const cell=value=>{
    if(typeof value==="number"&&Number.isFinite(value))return plainDecimal(value).replace(".",",");
    let text=String(value??"");
    if(typeof value==="string"&&/^[\s]*[=+@-]/.test(text))text="'"+text;
    return /[;"\r\n]/.test(text)?'"'+text.replace(/"/g,'""')+'"':text;
  };
  return new TextEncoder().encode("\uFEFF"+sheets[0][1].map(row=>row.map(cell).join(";")).join("\n")+"\n");
}
module.exports={DISCLAIMER,MAX_CELL,exportSheets,exportPek,plainDecimal};
