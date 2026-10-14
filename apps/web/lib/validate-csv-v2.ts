// Portable validation semantics driven by data/data-contract.json.
// This mock-mode parser is deliberately not a regulatory emissions engine.
import defaultContract from "../../../data/data-contract.json";
import type { ImportReport, Issue, MeasurementRecord, Severity } from "./types";
import { xlsxCsv } from "./xlsx-v2";

export interface LimitProfile {
  facility_id: string;
  limits: { indicator: string; source_id?: string | null; max_kg_per_observation: number }[];
}

export class CsvValidationError extends Error {
  constructor(message: string) { super(message); this.name = "CsvValidationError"; }
}

export function createValidator(snapshot: typeof defaultContract) {
  const contract = JSON.parse(JSON.stringify(snapshot)) as typeof defaultContract;
  const MAX_BYTES = contract.max_bytes;
  const MAX_ROWS = contract.max_rows;
  const REQUIRED_COLUMNS = Object.keys(contract.columns);
  const UNIT_TO_KG: Record<string, number> = contract.units_kg;
  const INDICATORS = new Set<string>(contract.indicators);
  const STATUSES = new Set<string>(contract.statuses);
  const IDENTIFIER = new RegExp(contract.identifier_pattern);
  const NUMBER = /^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)(?:[eE][+-]?\d+)?$/;
  const DETECTION = new RegExp(contract.value.below_detection_pattern);
  const ALIAS = new Map<string, string>(Object.entries(contract.columns).flatMap(([name, labels]) =>
    labels.map(label => [label.trim().toLocaleLowerCase(), name] as [string, string])
  ));

  function issue(row: number, field: string, code: keyof typeof contract.issues, message: string): Issue {
    return { row, field, code, severity: contract.issues[code] as Severity, message };
  }

  /** RFC4180-compatible quoted cells, including multiline and escaped quotes. */
  function parseCsv(text: string, delimiter = ","): string[][] {
    const rows: string[][] = [];
    let row: string[] = [], cell = "", quoted = false, closed = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (quoted) {
        if (ch === '"') {
          if (text[i + 1] === '"') { cell += '"'; i++; } else { quoted = false; closed = true; }
        } else cell += ch;
      } else if (ch === '"') {
        if (cell || closed) throw new CsvValidationError("Malformed CSV structure");
        quoted = true;
      } else if (ch === delimiter) { row.push(cell); cell = ""; closed = false; }
      else if (ch === "\n" || ch === "\r") {
        if (ch === "\r" && text[i + 1] === "\n") i++;
        row.push(cell); rows.push(row); row = []; cell = ""; closed = false;
      } else {
        if (closed) throw new CsvValidationError("Malformed CSV structure");
        cell += ch;
      }
    }
    if (quoted) throw new CsvValidationError("Malformed CSV structure");
    if (cell.length || row.length || closed) { row.push(cell); rows.push(row); }
    return rows.filter(r => r.some(cell => cell.trim() !== ""));
  }

  function parseUtc(value: string): string | null {
    const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?)(Z|\+00:00)$/.exec(value);
    if (!m) return null;
    const date = new Date(m[1] + "T" + m[2] + "Z");
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 19) !== (m[1] + "T" + m[2]).slice(0, 19)) return null;
    return date.toISOString().replace(".000Z", "Z");
  }
  function median(values: number[]): number {
    const a = [...values].sort((x,y) => x-y), m = Math.floor(a.length/2);
    return a.length%2 ? a[m] : (a[m-1]+a[m])/2;
  }
  async function sha256Hex(data: Uint8Array): Promise<string> {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", data as BufferSource);
    return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2,"0")).join("");
  }
  function interpretValue(raw: string, row: number): { n: number | null; findings: Issue[] } {
    const token = raw.trim().toLocaleLowerCase();
    if (DETECTION.test(token)) return { n: null, findings: [issue(row,"value","below_detection_limit","Below laboratory detection limit; not substituted into totals")] };
    if (contract.value.missing_tokens.includes(token)) return { n: null, findings: [issue(row,"value","not_detected","No quantified laboratory result; review required")] };
    if (contract.value.offline_tokens.includes(token)) return { n: null, findings: [issue(row,"value","facility_offline","Facility offline or under maintenance; review required")] };
    if (!NUMBER.test(token)) return { n: null, findings: [issue(row,"value","invalid_number","Value must be a finite decimal number")] };
    const n = Number(token.replace(",", "."));
    if (!Number.isFinite(n)) return { n, findings: [issue(row,"value",n < 0 ? "negative_value" : "demo_range","Mass exceeds the demo validation range; confirm units")] };
    if (n < contract.value.min) return { n, findings: [issue(row,"value","negative_value","Negative mass is not accepted")] };
    if (n > contract.value.max) return { n, findings: [issue(row,"value","demo_range","Mass exceeds the demo validation range; confirm units")] };
    return { n, findings: [] };
  }
  function profiles(profile?: LimitProfile): Map<string, number> {
    const limits = new Map<string, number>();
    if (!profile) return limits;
    if (!IDENTIFIER.test(profile.facility_id) || !Array.isArray(profile.limits)) throw new Error("Invalid limit profile");
    for (const item of profile.limits) {
      if (!INDICATORS.has(item.indicator) || (item.source_id != null && !IDENTIFIER.test(item.source_id)) ||
          !Number.isFinite(item.max_kg_per_observation) || item.max_kg_per_observation <= 0) throw new Error("Invalid limit profile entry");
      const key = [item.indicator,item.source_id || ""].join("\u0000");
      if (limits.has(key)) throw new Error("Duplicate limit profile key");
      limits.set(key,item.max_kg_per_observation);
    }
    return limits;
  }

  async function validateCsvBytes(
    data: Uint8Array, filename: string, limitProfile?: LimitProfile
  ): Promise<Omit<ImportReport, "id" | "tenant_id" | "facility_id" | "created_at">> {
    if (filename.toLowerCase().endsWith(".xlsx")) {
      if (filename.includes("/") || filename.includes("\\") || !data.length || data.length > MAX_BYTES) throw new CsvValidationError("XLSX requires a bare filename and 1 byte–2 MiB input");
      try {
        const report = await validateCsvBytes(await xlsxCsv(data), "canonical.csv", limitProfile);
        report.dataset.filename = filename;
        report.dataset.sha256 = await sha256Hex(data);
        return report;
      } catch (error) { throw new CsvValidationError(error instanceof Error ? error.message : "Invalid XLSX"); }
    }
    if (!filename.toLowerCase().endsWith(".csv") || filename.includes("/") || filename.includes("\\")) throw new CsvValidationError("Only .csv filenames without paths are accepted");
    if (!data.length) throw new CsvValidationError("The CSV file is empty");
    if (data.length > MAX_BYTES) throw new CsvValidationError("CSV exceeds the 2 MiB demo upload limit");
    if (data.includes(0)) throw new CsvValidationError("NUL bytes are not supported in CSV");
    let text: string, fallback = false;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(data); }
    catch { fallback = true; text = new TextDecoder("windows-1251", { fatal: true }).decode(data); }
    text = text.replace(/^\uFEFF/, "");
    if (!text.trim()) throw new CsvValidationError("CSV contains no rows");
    const headerLine = text.split(/\r?\n/,1)[0];
    const delimiter = (headerLine.match(/;/g) || []).length > (headerLine.match(/,/g) || []).length ? ";" : ",";
    const table = parseCsv(text, delimiter);
    const headers = (table[0] || []).map(h => ALIAS.get(h.trim().toLocaleLowerCase()) || "");
    const required = new Set(REQUIRED_COLUMNS);
    if (headers.length !== required.size || new Set(headers).size !== required.size ||
        REQUIRED_COLUMNS.some(x => !headers.includes(x))) {
      if (fallback) throw new CsvValidationError("CSV must be UTF-8 or Windows-1251 encoded");
      const missing = REQUIRED_COLUMNS.filter(x => !headers.includes(x));
      throw new CsvValidationError("CSV columns do not match the v0.1 schema. Missing: " + missing.join(", "));
    }
    if (table.length <= 1) throw new CsvValidationError("CSV has no data rows");
    if (table.length-1 > MAX_ROWS) throw new CsvValidationError("CSV exceeds the 5,000-row demo limit");
    const limits = profiles(limitProfile);
    const records: MeasurementRecord[] = [], issues: Issue[] = [];
    const seenIds = new Set<string>(), seenMeasurements = new Set<string>();
    for (let idx=1; idx<table.length; idx++) {
      const line=idx+1, cells=table[idx];
      if (cells.length !== headers.length) { issues.push(issue(line,"row","column_count","Row has too many or too few columns")); continue; }
      const clean: Record<string,string>={};
      headers.forEach((h,i)=>{clean[h]=(cells[i] || "").trim();});
      const rowIssues: Issue[]=[];
      for (const field of ["observation_id","facility_id","source_id"]) {
        if (!IDENTIFIER.test(clean[field])) rowIssues.push(issue(line,field,"invalid_identifier","Use 1–64 letters, digits, underscores or hyphens"));
      }
      const pair=[clean.source_id,clean.observation_id].join("\u0000");
      if (seenIds.has(pair)) rowIssues.push(issue(line,"observation_id","duplicate_observation","Duplicate observation ID for this source"));
      seenIds.add(pair);
      const dateUtc=parseUtc(clean.observed_at_utc);
      if (!dateUtc) rowIssues.push(issue(line,"observed_at_utc","invalid_timestamp","Expected valid ISO-8601 UTC timestamp"));
      const indicator=clean.indicator.toUpperCase();
      if (!INDICATORS.has(indicator)) rowIssues.push(issue(line,"indicator","unknown_indicator","Unsupported pollutant/indicator"));
      if (dateUtc && INDICATORS.has(indicator)) {
        const key=[clean.facility_id,clean.source_id,indicator,dateUtc].join("\u0000");
        if (seenMeasurements.has(key)) rowIssues.push(issue(line,"observed_at_utc","duplicate_measurement","Duplicate facility/source/indicator/timestamp"));
        seenMeasurements.add(key);
      }
      const unit=clean.unit.toLowerCase();
      if (!Object.hasOwn(UNIT_TO_KG,unit)) rowIssues.push(issue(line,"unit","unsupported_unit","Supported mass units: kg, g, t"));
      const status=clean.status.toLowerCase();
      if (!STATUSES.has(status)) rowIssues.push(issue(line,"status","unsupported_status","Expected raw, reviewed or rejected"));
      const value=interpretValue(clean.value,line); rowIssues.push(...value.findings);
      if (status==="rejected") rowIssues.push(issue(line,"status","source_rejected","Source marked this observation as rejected"));
      const valid=!rowIssues.some(i=>i.severity==="error");
      const valueKg=valid && value.n!==null && Object.hasOwn(UNIT_TO_KG,unit) ? value.n*UNIT_TO_KG[unit] : null;
      const rec: MeasurementRecord={
        row:line,observation_id:clean.observation_id,facility_id:clean.facility_id,source_id:clean.source_id,
        observed_at_utc:dateUtc || clean.observed_at_utc,indicator,value:clean.value,unit,status,value_kg:valueKg,
        quality:valid ? (rowIssues.length?"warning":"valid") : "error"
      };
      if (valid && status!=="rejected" && limitProfile?.facility_id===rec.facility_id && valueKg!==null) {
        const threshold=limits.get([indicator,rec.source_id].join("\u0000")) ?? limits.get([indicator,""].join("\u0000"));
        if (threshold!==undefined) {
          const code=valueKg>threshold?"limit_exceeded":valueKg>=threshold*contract.limits.approaching_fraction?"approaching_limit":null;
          if (code) {rowIssues.push(issue(line,"value",code,"Operator-configured per-observation screen; NOT a regulatory violation"));rec.quality="warning";}
        }
      }
      records.push(rec);issues.push(...rowIssues);
    }
    if (!records.length && !issues.length) throw new CsvValidationError("CSV has no data rows");
    const groups=new Map<string,MeasurementRecord[]>();
    for (const rec of records) {
      if (rec.quality==="error" || rec.status==="rejected" || rec.value_kg===null) continue;
      const key=[rec.facility_id,rec.source_id,rec.indicator].join("\u0000");
      if (!groups.has(key)) groups.set(key,[]);
      groups.get(key)!.push(rec);
    }
    for (const group of groups.values()) {
      if (group.length<contract.anomaly.min_samples) continue;
      const values=group.map(x=>x.value_kg as number),base=median(values);
      if (base<=0) continue;
      const mad=median(values.map(v=>Math.abs(v-base)));
      for (const rec of group) {
        const v=rec.value_kg as number;
        if (v>base*contract.anomaly.median_ratio && (mad===0 || (v-base)/(1.4826*mad)>contract.anomaly.mad_z)) {
          issues.push(issue(rec.row,"value","relative_outlier","Source-specific median/MAD anomaly; not a legal alarm"));
          rec.quality="warning";
        }
      }
    }
    const accepted=records.filter(r=>r.quality!=="error" && r.status!=="rejected");
    const totals=new Map<string,{indicator:string;total_kg:number;count:number}>(),timeline=new Map<string,number>();
    for (const rec of accepted) {
      const t=totals.get(rec.indicator)||{indicator:rec.indicator,total_kg:0,count:0};
      t.total_kg+=rec.value_kg || 0;t.count++;totals.set(rec.indicator,t);
      const key=rec.observed_at_utc.slice(0,10)+"|"+rec.indicator;
      timeline.set(key,(timeline.get(key)||0)+(rec.value_kg||0));
    }
    const round3=(n:number)=>Math.round((n+Number.EPSILON)*1000)/1000;
    return {
      dataset:{filename,sha256:await sha256Hex(data),schema:contract.schema,mode:"ephemeral"},
      summary:{
        rows:records.length,accepted_rows:accepted.length,invalid_rows:records.filter(r=>r.quality==="error").length,
        errors:issues.filter(i=>i.severity==="error").length,warnings:issues.filter(i=>i.severity==="warning").length,
        facilities:new Set(records.map(r=>r.facility_id)).size
      },
      totals:[...totals.values()].map(t=>({...t,total_kg:round3(t.total_kg)})).sort((a,b)=>a.indicator.localeCompare(b.indicator)),
      timeline:[...timeline.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([key,value])=>{
        const [date,indicator]=key.split("|");return {date,indicator,total_kg:round3(value)};
      }),
      issues,records,
      disclaimer:"Demo data quality checks only. No certified measurement, emission-factor or regulatory calculation is performed."
    };
  }

  return {MAX_BYTES,MAX_ROWS,REQUIRED_COLUMNS,parseCsv,validateCsvBytes};
}
export const {MAX_BYTES,MAX_ROWS,REQUIRED_COLUMNS,parseCsv,validateCsvBytes} = createValidator(defaultContract);
