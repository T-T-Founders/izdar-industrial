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
// v5 algorithm = v4 plus three audit fixes (everything else is unchanged from v4):
// - B-03: a value such as "1,000" (comma + exactly three digits, optional further groups) is
//   still parsed with the comma as decimal separator, but now carries the warning
//   ambiguous_thousands_separator so the operator sees the 1000x ambiguity;
// - C-02: totals and the timeline are sorted in binary (Unicode code point) order, not by
//   ICU/locale collation, so the order cannot depend on the process locale or ICU data;
// - C-04: case folding is locale independent (toLowerCase/toUpperCase, never toLocale*) and
//   header aliases are compared as NFC + lower case, the rule the Python reference uses too.
// v4 algorithm = v3 plus screening that does not trust a single file:
// - per-source median/MAD against the facility history frozen at import time
//   (falls back to the file itself), for spikes, drops and unit/scale jumps;
// - flat-lined sensors, observations before timestamps.min_utc;
// - measurements already stored by earlier imports of the facility (with that file);
// - operator confirmations are an input, so a replay reproduces them exactly;
// - the timeline groups by the facility's reporting day, not the UTC day.
// Everything that changes the result is an explicit argument stored with the import.
function createValidator(contract) {
  const CONTRACT = JSON.parse(JSON.stringify(contract));
  const MESSAGES = CONTRACT.messages || {};
  if (Object.keys(CONTRACT.issues).some(code => typeof MESSAGES[code] !== "string")) throw Error("Contract lacks issue messages");
  const FUTURE_MS = CONTRACT.timestamps?.max_future_seconds * 1000;
  if (!Number.isFinite(FUTURE_MS) || FUTURE_MS < 0) throw Error("Contract lacks a future timestamp buffer");
  const MIN_MS = Date.parse(CONTRACT.timestamps?.min_utc);
  if (!Number.isFinite(MIN_MS)) throw Error("Contract lacks a minimum observation time");
  const SCREEN = CONTRACT.screening;
  if (typeof CONTRACT.issues.ambiguous_thousands_separator !== "string") throw Error("Contract lacks the ambiguous thousands separator finding");
  if (!SCREEN || ["min_samples","spike_ratio","drop_ratio","robust_z","scale_ratio","scale_min_samples","flatline_min_run","history_max_values"]
    .some(key => !Number.isFinite(SCREEN[key]) || SCREEN[key] <= 0) || !Number.isInteger(SCREEN.default_reporting_utc_offset_minutes) ||
    !Array.isArray(SCREEN.confirmable)) throw Error("Contract lacks screening settings");
  const LIMIT_BYTES = CONTRACT.max_bytes, LIMIT_ROWS = CONTRACT.max_rows;
  const FIELDS = Object.keys(CONTRACT.columns);
  const FACTOR = CONTRACT.units_kg;
  const INDICATORS = new Set(CONTRACT.indicators), STATUSES = new Set(CONTRACT.statuses);
  const ID = new RegExp(CONTRACT.identifier_pattern);
  const NUMBER = /^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)(?:[eE][+-]?\d+)?$/;
  const BELOW = new RegExp(CONTRACT.value.below_detection_pattern);
  // Locale independent: NFC, then default Unicode lower casing (same as Python str.lower()).
  const foldAlias = text => text.trim().normalize("NFC").toLowerCase();
  const AMBIGUOUS = /^[0-9]{1,3}(?:,[0-9]{3})+$/;
  const ALIAS = new Map(Object.entries(CONTRACT.columns).flatMap(([field, names]) =>
    names.map(name => [foldAlias(name), field])));
  // Binary order: by Unicode code point, identical to Python's sorted() on str.
  const compareCodePoints = (a, b) => {
    const x = Array.from(a, c => c.codePointAt(0)), y = Array.from(b, c => c.codePointAt(0));
    for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
    return x.length === y.length ? 0 : x.length < y.length ? -1 : 1;
  };
  const round = n => Math.round((n + Number.EPSILON) * 1000) / 1000;

  class CSVInputError extends Error {
    constructor(message) { super(message); this.name = "CSVInputError"; }
  }
  const issue = (row, field, code, extra = null) => ({
    row, field, code, severity: CONTRACT.issues[code], message: MESSAGES[code], ...extra,
  });
  const measurementKey = (source, indicator, time) => source + "|" + indicator + "|" + time;
  const sameKg = (a, b) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b));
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
    const token = raw.trim().toLowerCase();
    if (BELOW.test(token)) return { value:null, issues:[issue(row,"value","below_detection_limit")] };
    if (CONTRACT.value.missing_tokens.includes(token)) return { value:null, issues:[issue(row,"value","not_detected")] };
    if (CONTRACT.value.offline_tokens.includes(token)) return { value:null, issues:[issue(row,"value","facility_offline")] };
    if (!NUMBER.test(token)) return { value:null, issues:[issue(row,"value","invalid_number")] };
    const n = Number(token.replace(",","."));
    // v5: "1,000" is read as 1.000 as before, but the reader is told it may mean one thousand.
    const note = AMBIGUOUS.test(token) ? [issue(row,"value","ambiguous_thousands_separator")] : [];
    if (!Number.isFinite(n)) return { value:n, issues:[issue(row,"value",n<0?"negative_value":"demo_range"),...note] };
    if (n<CONTRACT.value.min) return { value:n, issues:[issue(row,"value","negative_value"),...note] };
    if (n>CONTRACT.value.max) return { value:n, issues:[issue(row,"value","demo_range"),...note] };
    return { value:n, issues:note };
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
    const headers = rows[0].map(h=>ALIAS.get(foldAlias(String(h))) || "");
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

  // Untrusted input boundary: options are stored with the import and replayed.
  function screeningOptions(options) {
    if (options === null || typeof options !== "object" || Array.isArray(options)) throw new Error("Invalid screening options");
    const offset = options.reporting_utc_offset_minutes ?? SCREEN.default_reporting_utc_offset_minutes;
    if (!Number.isInteger(offset) || offset < -720 || offset > 840) throw new Error("Invalid reporting UTC offset");
    const confirmed = options.confirmed ?? [];
    if (!Array.isArray(confirmed) || confirmed.some(row => !Number.isInteger(row) || row < 2)) throw new Error("Invalid confirmed rows");
    const history = options.history ?? {};
    if (history === null || typeof history !== "object" || Array.isArray(history)) throw new Error("Invalid screening history");
    const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
    const finite = value => typeof value === "number" && Number.isFinite(value) && value >= 0;
    const baselines = new Map(), measurements = new Map();
    for (const [key, item] of Object.entries(history.baselines ?? {})) {
      if (!object(item) || !Number.isInteger(item.n) || item.n < 1 || !finite(item.median) || !finite(item.mad)) throw new Error("Invalid history baseline");
      baselines.set(key, item);
    }
    for (const [key, item] of Object.entries(history.measurements ?? {})) {
      if (!object(item) || !finite(item.value_kg) || typeof item.filename !== "string" || !item.filename || item.filename.length > 255)
        throw new Error("Invalid history measurement");
      measurements.set(key, item);
    }
    return { offset, confirmed: new Set(confirmed), baselines, measurements };
  }
  function referenceMs(referenceUtc) {
    const stamp = typeof referenceUtc === "string" ? normalizeTimestamp(referenceUtc) : null;
    if (!stamp) throw new Error("Import reference time must be an ISO-8601 UTC timestamp");
    return Date.parse(stamp);
  }
  function validateCsv(bytes,filename,facilityCode,limitProfile=null,referenceUtc=new Date().toISOString(),options={}) {
    const latest=referenceMs(referenceUtc)+FUTURE_MS;
    const screen=screeningOptions(options);
    if(typeof filename==="string" && filename.toLowerCase().endsWith(".xlsx")){
      if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>LIMIT_BYTES||! /^[^/\\]+\.xlsx$/i.test(filename)||filename.length>255)
        throw new CSVInputError("Требуется XLSX размером до 2 МиБ без пути в имени");
      try {
        const csv=require("./xlsx-v1.cjs").xlsxCsv(bytes,CONTRACT);
        const report=validateCsv(csv,"canonical.csv",facilityCode,limitProfile,referenceUtc,options);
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
      else if (Date.parse(time)<MIN_MS) rowIssues.push(issue(row,"observed_at_utc","stale_timestamp"));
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
      // A measurement already stored by an earlier import of this facility is flagged
      // with that file; Core/accounting collapse exact duplicates and block conflicts.
      if (status!=="rejected" && time && INDICATORS.has(indicator) && Object.hasOwn(FACTOR,unit) && parsedValue.value!==null &&
          !rowIssues.some(it=>it.severity==="error")) {
        const prior=screen.measurements.get(measurementKey(r.source_id,indicator,time));
        if (prior) rowIssues.push(issue(row,"observed_at_utc",sameKg(parsedValue.value*FACTOR[unit],prior.value_kg)?"duplicate_import":"conflicting_import",{related_file:prior.filename}));
      }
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
    const flag=(r,code,extra)=>{
      issues.push(issue(r.row,"value",code,extra));
      r.quality=CONTRACT.issues[code]==="error" ? "error" : r.quality==="error" ? "error" : "warning";
    };
    for (const group of groups.values()) {
      const history=screen.baselines.get(group[0].source_id+"|"+group[0].indicator);
      const values=group.map(r=>r.value_kg);
      const fileMedian=group.length>=Math.min(SCREEN.min_samples,SCREEN.scale_min_samples) ? median(values) : null;
      const fileMad=group.length>=SCREEN.min_samples ? median(values.map(v=>Math.abs(v-fileMedian))) : null;
      // History frozen at import time wins over the file: a whole file in the wrong unit is still caught.
      const useHistory=Boolean(history) && history.n>=SCREEN.min_samples;
      const center=useHistory ? history.median : fileMad!==null ? fileMedian : null;
      const spread=useHistory ? history.mad : fileMad;
      const scale=history && history.n>=SCREEN.scale_min_samples ? history.median : group.length>=SCREEN.scale_min_samples ? fileMedian : null;
      const flagged=new Set();
      for (const r of group) {
        if (screen.confirmed.has(r.row)) continue;
        const v=r.value_kg;
        if (scale!==null && scale>0 && (v>=scale*SCREEN.scale_ratio || (v>0 && v*SCREEN.scale_ratio<=scale))) {
          flag(r,"scale_suspect",{expected_kg:scale});flagged.add(r.row);
        } else if (center!==null && center>0) {
          const z=spread===0 ? null : Math.abs(v-center)/(1.4826*spread);
          if (v>center*SCREEN.spike_ratio && (z===null || z>SCREEN.robust_z)) {flag(r,"relative_outlier",{expected_kg:center});flagged.add(r.row);}
          else if (v*SCREEN.drop_ratio<center && (z===null || z>SCREEN.robust_z)) {flag(r,"relative_drop",{expected_kg:center});flagged.add(r.row);}
        }
      }
      // A stuck sensor: the source normally varies, yet one value repeats many times in a row.
      if (center===null || !(center>0) || !(spread>0)) continue;
      const ordered=[...group].sort((a,b)=>Date.parse(a.observed_at_utc)-Date.parse(b.observed_at_utc)||a.row-b.row);
      for (let start=0;start<ordered.length;) {
        let end=start+1;
        while (end<ordered.length && ordered[end].value_kg===ordered[start].value_kg) end++;
        if (end-start>=SCREEN.flatline_min_run) {
          for (const r of ordered.slice(start,end)) {
            if (!screen.confirmed.has(r.row) && !flagged.has(r.row)) flag(r,"flatline",{run_length:end-start});
          }
        }
        start=end;
      }
    }
    const accepted=records.filter(r=>r.quality!=="error" && r.status!=="rejected");
    const totals=new Map(),timeline=new Map();
    for (const r of accepted) {
      const t=totals.get(r.indicator)||{indicator:r.indicator,total_kg:0,count:0};
      t.total_kg+=r.value_kg;t.count++;totals.set(r.indicator,t);
      // Reporting day of the facility (default UTC+5, Kazakhstan), not the UTC day.
      const day=new Date(Date.parse(r.observed_at_utc)+screen.offset*60000).toISOString().slice(0,10);
      const key=day+"\x00"+r.indicator;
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
      totals:[...totals.values()].map(t=>({...t,total_kg:round(t.total_kg)})).sort((a,b)=>compareCodePoints(a.indicator,b.indicator)),
      timeline:[...timeline.entries()].map(([key,value])=>({
        date:key.split("\x00")[0],indicator:key.split("\x00")[1],total_kg:round(value),
      })).sort((a,b)=>compareCodePoints(a.date,b.date)||compareCodePoints(a.indicator,b.indicator)),
      records,issues,
      disclaimer:"Локальная проверка качества CSV. Не является сертифицированным расчётом выбросов или экологической отчётностью.",
    };
  }
  return {validateCsv,validateLimitProfile:profileLimits,validateScreeningOptions:screeningOptions,CSVInputError,LIMIT_BYTES,LIMIT_ROWS,FIELDS,INDICATORS:[...INDICATORS],CONTRACT};

}
module.exports = {...createValidator(defaultContract), createValidator};
