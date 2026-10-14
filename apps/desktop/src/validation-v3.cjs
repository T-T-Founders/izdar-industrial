"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { parse } = require("csv-parse/sync");
const { createHash } = require("node:crypto");

// Production installers include the same canonical contract as a resource.
const packagedContract = process.resourcesPath && path.join(process.resourcesPath, "data-contract.json");
const contractPath = packagedContract && fs.existsSync(packagedContract)
  ? packagedContract : path.resolve(__dirname, "../../../data/data-contract.json");
const defaultContract = JSON.parse(fs.readFileSync(contractPath, "utf8"));
// v3 algorithm: issue texts come from the bound contract snapshot and observation
// times later than the import reference time (+ contract buffer) are rejected.
function createValidator(contract) {
  const CONTRACT = JSON.parse(JSON.stringify(contract));
  const MESSAGES = CONTRACT.messages || {};
  if (Object.keys(CONTRACT.issues).some(code => typeof MESSAGES[code] !== "string")) throw Error("Contract lacks issue messages");
  const FUTURE_MS = CONTRACT.timestamps?.max_future_seconds * 1000;
  if (!Number.isFinite(FUTURE_MS) || FUTURE_MS < 0) throw Error("Contract lacks a future timestamp buffer");
  const LIMIT_BYTES = CONTRACT.max_bytes, LIMIT_ROWS = CONTRACT.max_rows;
  const FIELDS = Object.keys(CONTRACT.columns);
  const FACTOR = CONTRACT.units_kg;
  const INDICATORS = new Set(CONTRACT.indicators), STATUSES = new Set(CONTRACT.statuses);
  const ID = new RegExp(CONTRACT.identifier_pattern);
  const NUMBER = /^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)(?:[eE][+-]?\d+)?$/;
  const BELOW = new RegExp(CONTRACT.value.below_detection_pattern);
  const ALIAS = new Map(Object.entries(CONTRACT.columns).flatMap(([field, names]) =>
    names.map(name => [name.trim().toLocaleLowerCase(), field])));
  const round = n => Math.round((n + Number.EPSILON) * 1000) / 1000;

  class CSVInputError extends Error {
    constructor(message) { super(message); this.name = "CSVInputError"; }
  }
  const issue = (row, field, code) => ({
    row, field, code, severity: CONTRACT.issues[code], message: MESSAGES[code],
  });
  function isUtcTimestamp(input) {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|\+00:00)$/.test(input)) return false;
    const date = new Date(input);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0,19) === input.slice(0,19);
  }
  function normalizeTimestamp(input) {
    return isUtcTimestamp(input) ? new Date(input).toISOString().replace(".000Z", "Z") : null;
  }
  function median(values) {
    const sorted = [...values].sort((a,b) => a-b), m=Math.floor(sorted.length/2);
    return sorted.length%2 ? sorted[m] : (sorted[m-1]+sorted[m])/2;
  }
  function parseValue(raw, row) {
    const token = raw.trim().toLocaleLowerCase();
    if (BELOW.test(token)) return { value:null, issues:[issue(row,"value","below_detection_limit")] };
    if (CONTRACT.value.missing_tokens.includes(token)) return { value:null, issues:[issue(row,"value","not_detected")] };
    if (CONTRACT.value.offline_tokens.includes(token)) return { value:null, issues:[issue(row,"value","facility_offline")] };
    if (!NUMBER.test(token)) return { value:null, issues:[issue(row,"value","invalid_number")] };
    const n = Number(token.replace(",","."));
    if (!Number.isFinite(n)) return { value:n, issues:[issue(row,"value",n<0?"negative_value":"demo_range")] };
    if (n<CONTRACT.value.min) return { value:n, issues:[issue(row,"value","negative_value")] };
    if (n>CONTRACT.value.max) return { value:n, issues:[issue(row,"value","demo_range")] };
    return { value:n, issues:[] };
  }
  function decode(bytes) {
    try { return {text:new TextDecoder("utf-8",{fatal:true}).decode(bytes),fallback:false}; }
    catch { return {text:new TextDecoder("windows-1251",{fatal:true}).decode(bytes),fallback:true}; }
  }
  function parsedTable(text) {
    const line = text.split(/\r?\n/,1)[0];
    const delimiter = (line.match(/;/g)||[]).length > (line.match(/,/g)||[]).length ? ";" : ",";
    let rows;
    try { rows = parse(text, {
      bom:true,delimiter,columns:false,skip_empty_lines:true,
      relax_quotes:false,relax_column_count:true,max_record_size:262144,
    }); } catch { throw new CSVInputError("Нарушена структура CSV: проверьте кавычки и разделители"); }
    if (!rows.length) throw new CSVInputError("В файле нет строк");
    const headers = rows[0].map(h=>ALIAS.get(String(h).trim().toLocaleLowerCase()) || "");
    if (headers.length!==FIELDS.length || new Set(headers).size!==FIELDS.length ||
        FIELDS.some(field=>!headers.includes(field))) {
      const missing=FIELDS.filter(field=>!headers.includes(field));
      throw new CSVInputError("Столбцы не совпадают со схемой v0.1" + (missing.length ? ". Не хватает: " + missing.join(", ") : ": есть лишние или повторяющиеся столбцы"));
    }
    return {headers,rows:rows.slice(1).filter(row=>row.some(cell=>String(cell).trim()))};
  }
  function profileLimits(profile) {
    const map=new Map();
    if (!profile) return map;
    if (!ID.test(profile.facility_id||"") || !Array.isArray(profile.limits)) throw new Error("Invalid limit profile");
    for (const item of profile.limits) {
      if (!INDICATORS.has(item.indicator) || (item.source_id!=null && !ID.test(item.source_id)) ||
        typeof item.max_kg_per_observation!=="number" || !Number.isFinite(item.max_kg_per_observation) || item.max_kg_per_observation<=0) throw new Error("Invalid limit profile entry");
      const key=[item.indicator,item.source_id||""].join("\x00");
      if (map.has(key)) throw new Error("Duplicate limit profile key");
      map.set(key,item.max_kg_per_observation);
    }
    return map;
  }

  function referenceMs(referenceUtc) {
    const stamp = typeof referenceUtc === "string" ? normalizeTimestamp(referenceUtc) : null;
    if (!stamp) throw new Error("Import reference time must be an ISO-8601 UTC timestamp");
    return Date.parse(stamp);
  }
  function validateCsv(bytes,filename,facilityCode,limitProfile=null,referenceUtc=new Date().toISOString()) {
    const latest=referenceMs(referenceUtc)+FUTURE_MS;
    if(typeof filename==="string" && filename.toLowerCase().endsWith(".xlsx")){
      if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>LIMIT_BYTES||! /^[^/\\]+\.xlsx$/i.test(filename)||filename.length>255)
        throw new CSVInputError("Требуется XLSX размером до 2 МиБ без пути в имени");
      try {
        const csv=require("./xlsx-v1.cjs").xlsxCsv(bytes,CONTRACT);
        const report=validateCsv(csv,"canonical.csv",facilityCode,limitProfile,referenceUtc);
        report.dataset.filename=filename;
        report.dataset.sha256=createHash("sha256").update(bytes).digest("hex");
        return report;
      } catch(error){throw new CSVInputError(error instanceof CSVInputError ? error.message : "Не удалось прочитать XLSX: " + error.message);}
    }
    if (!Buffer.isBuffer(bytes) || bytes.length===0) throw new CSVInputError("Пустой CSV-файл");
    if (bytes.length>LIMIT_BYTES) throw new CSVInputError("Размер файла превышает 2 МиБ");
    if (bytes.includes(0)) throw new CSVInputError("Бинарные данные или NUL не поддерживаются");
    if (typeof filename!=="string" || !/^[^/\\]+\.csv$/i.test(filename) || filename.length>255) throw new CSVInputError("Требуется файл .csv");
    if (!ID.test(facilityCode||"")) throw new CSVInputError("Неверный код площадки");
    const decoded=decode(bytes), text=decoded.text.replace(/^\uFEFF/,"");
    if (!text.trim()) throw new CSVInputError("В файле нет измерений");
    let parsed;
    try { parsed=parsedTable(text); }
    catch (e) { if (decoded.fallback) throw new CSVInputError("Файл должен быть в кодировке UTF-8 или Windows-1251"); throw e; }
    const {headers,rows}=parsed;
    if (!rows.length) throw new CSVInputError("В файле нет измерений");
    if (rows.length>LIMIT_ROWS) throw new CSVInputError("Максимум 5000 строк на один импорт");
    const limits=profileLimits(limitProfile), records=[],issues=[],seenIds=new Set(),seenMeasurements=new Set();
    for (let i=0;i<rows.length;i++) {
      const row=i+2,cells=rows[i];
      if (cells.length!==headers.length) { issues.push(issue(row,"row","column_count")); continue; }
      const r=Object.fromEntries(headers.map((key,j)=>[key,String(cells[j]??"").trim()]));
      const rowIssues=[];
      for (const field of ["observation_id","facility_id","source_id"]) {
        if (!ID.test(r[field])) rowIssues.push(issue(row,field,"invalid_identifier"));
      }
      if (r.facility_id!==facilityCode) rowIssues.push(issue(row,"facility_id","wrong_facility"));
      const pair=[r.source_id,r.observation_id].join("\x00");
      if (seenIds.has(pair)) rowIssues.push(issue(row,"observation_id","duplicate_observation"));
      seenIds.add(pair);
      const time=normalizeTimestamp(r.observed_at_utc);
      if (!time) rowIssues.push(issue(row,"observed_at_utc","invalid_timestamp"));
      else if (Date.parse(time)>latest) rowIssues.push(issue(row,"observed_at_utc","future_timestamp"));
      const indicator=r.indicator.toUpperCase();
      if (!INDICATORS.has(indicator)) rowIssues.push(issue(row,"indicator","unknown_indicator"));
      if (time && INDICATORS.has(indicator)) {
        const key=[r.facility_id,r.source_id,indicator,time].join("\x00");
        if (seenMeasurements.has(key)) rowIssues.push(issue(row,"observed_at_utc","duplicate_measurement"));
        seenMeasurements.add(key);
      }
      const unit=r.unit.toLowerCase();
      if (!Object.hasOwn(FACTOR,unit)) rowIssues.push(issue(row,"unit","unsupported_unit"));
      const status=r.status.toLowerCase();
      if (!STATUSES.has(status)) rowIssues.push(issue(row,"status","unsupported_status"));
      const parsedValue=parseValue(r.value,row);
      rowIssues.push(...parsedValue.issues);
      if (status==="rejected") rowIssues.push(issue(row,"status","source_rejected"));
      const valid=!rowIssues.some(it=>it.severity==="error");
      const valueKg=valid && parsedValue.value!==null && Object.hasOwn(FACTOR,unit)?parsedValue.value*FACTOR[unit]:null;
      const rec={
        row,observation_id:r.observation_id,facility_id:r.facility_id,source_id:r.source_id,
        observed_at_utc:time||r.observed_at_utc,indicator,value:r.value,unit,status,value_kg:valueKg,
        quality:valid ? (rowIssues.length?"warning":"valid") : "error",
      };
      if (valid && status!=="rejected" && limitProfile?.facility_id===rec.facility_id && valueKg!==null) {
        const threshold=limits.get([indicator,rec.source_id].join("\x00")) ?? limits.get([indicator,""].join("\x00"));
        if (threshold!==undefined) {
          const code=valueKg>threshold?"limit_exceeded":valueKg>=threshold*CONTRACT.limits.approaching_fraction?"approaching_limit":null;
          if (code) {rowIssues.push(issue(row,"value",code));rec.quality="warning";}
        }
      }
      records.push(rec);issues.push(...rowIssues);
    }
    const groups=new Map();
    for (const r of records) {
      if (r.quality==="error" || r.status==="rejected" || r.value_kg===null) continue;
      const key=[r.facility_id,r.source_id,r.indicator].join("\x00");
      if (!groups.has(key)) groups.set(key,[]);
      groups.get(key).push(r);
    }
    for (const group of groups.values()) {
      if (group.length<CONTRACT.anomaly.min_samples) continue;
      const values=group.map(r=>r.value_kg),baseline=median(values);
      if (!(baseline>0)) continue;
      const mad=median(values.map(v=>Math.abs(v-baseline)));
      for (const r of group) {
        if (r.value_kg>baseline*CONTRACT.anomaly.median_ratio &&
            (mad===0 || (r.value_kg-baseline)/(1.4826*mad)>CONTRACT.anomaly.mad_z)) {
          issues.push(issue(r.row,"value","relative_outlier"));
          r.quality="warning";
        }
      }
    }
    const accepted=records.filter(r=>r.quality!=="error" && r.status!=="rejected");
    const totals=new Map(),timeline=new Map();
    for (const r of accepted) {
      const t=totals.get(r.indicator)||{indicator:r.indicator,total_kg:0,count:0};
      t.total_kg+=r.value_kg;t.count++;totals.set(r.indicator,t);
      const key=r.observed_at_utc.slice(0,10)+"\x00"+r.indicator;
      timeline.set(key,(timeline.get(key)||0)+r.value_kg);
    }
    return {
      dataset:{filename,sha256:createHash("sha256").update(bytes).digest("hex"),schema:CONTRACT.schema,mode:"local"},
      summary:{
        rows:records.length,accepted_rows:accepted.length,
        invalid_rows:records.filter(r=>r.quality==="error").length,
        errors:issues.filter(i=>i.severity==="error").length,warnings:issues.filter(i=>i.severity==="warning").length,
        facilities:new Set(records.map(r=>r.facility_id)).size,
      },
      totals:[...totals.values()].map(t=>({...t,total_kg:round(t.total_kg)})).sort((a,b)=>a.indicator.localeCompare(b.indicator)),
      timeline:[...timeline.entries()].map(([key,value])=>({
        date:key.split("\x00")[0],indicator:key.split("\x00")[1],total_kg:round(value),
      })).sort((a,b)=>a.date.localeCompare(b.date)||a.indicator.localeCompare(b.indicator)),
      records,issues,
      disclaimer:"Локальная проверка качества CSV. Не является сертифицированным расчётом выбросов или экологической отчётностью.",
    };
  }
  return {validateCsv,validateLimitProfile:profileLimits,CSVInputError,LIMIT_BYTES,LIMIT_ROWS,FIELDS,INDICATORS:[...INDICATORS],CONTRACT};

}
module.exports = {...createValidator(defaultContract), createValidator};
