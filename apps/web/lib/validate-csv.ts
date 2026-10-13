// Клиентский порт services/api/app/validation.py для mock-режима.
// Используется только пока серверный POST /api/v1/imports недоступен.
// Правила и коды ошибок повторяют backend; это не сертифицированный расчёт.

import type { ImportReport, Issue, MeasurementRecord, Severity } from "./types";

export const MAX_BYTES = 2 * 1024 * 1024;
export const MAX_ROWS = 5000;
export const REQUIRED_COLUMNS = ["observation_id", "facility_id", "source_id", "observed_at_utc", "indicator", "value", "unit", "status"] as const;
const UNIT_TO_KG: Record<string, number> = { kg: 1, g: 0.001, t: 1000 };
const INDICATORS = new Set(["CO2", "SO2", "NOX"]);
const STATUSES = new Set(["raw", "reviewed", "rejected"]);
const IDENTIFIER = /^[A-Za-z0-9_-]{1,64}$/;

export class CsvValidationError extends Error {
  constructor(message: string) { super(message); this.name = "CsvValidationError"; }
}

function issue(row: number, field: string, code: string, severity: Severity, message: string): Issue {
  return { row, field, code, severity, message };
}

/** Простой разбор CSV с поддержкой кавычек (RFC 4180). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += ch;
  }
  if (quoted) throw new CsvValidationError("Malformed CSV structure");
  if (cell.length || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => !(r.length === 1 && r[0] === ""));
}

function parseUtc(value: string): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(Z|[+-]\d{2}:?\d{2})?$/.exec(value);
  if (!m || !m[3]) return null;
  const offset = m[3];
  if (!(offset === "Z" || offset === "+00:00" || offset === "+0000" || offset === "-00:00")) return null;
  const date = new Date(`${m[1]}T${m[2]}Z`);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().replace(".000Z", "Z");
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

async function sha256Hex(data: Uint8Array): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", data as BufferSource);
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, "0")).join("");
}

export async function validateCsvBytes(data: Uint8Array, filename: string): Promise<Omit<ImportReport, "id" | "tenant_id" | "facility_id" | "created_at">> {
  if (!filename.toLowerCase().endsWith(".csv") || filename.includes("/") || filename.includes("\\")) throw new CsvValidationError("Only .csv filenames without paths are accepted");
  if (!data.length) throw new CsvValidationError("The CSV file is empty");
  if (data.length > MAX_BYTES) throw new CsvValidationError("CSV exceeds the 2 MiB demo upload limit");
  if (data.includes(0)) throw new CsvValidationError("NUL bytes are not supported in CSV");
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(data); } catch { throw new CsvValidationError("CSV must be UTF-8 encoded"); }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (!text.trim()) throw new CsvValidationError("CSV contains no rows");
  const table = parseCsv(text);
  const headers = (table[0] || []).map(h => h.trim());
  if (new Set(headers).size !== headers.length) throw new CsvValidationError("Duplicate column names are not supported");
  const required = new Set<string>(REQUIRED_COLUMNS);
  const headerSet = new Set(headers);
  if (headerSet.size !== required.size || [...required].some(c => !headerSet.has(c))) {
    const missing = [...required].filter(c => !headerSet.has(c)).sort();
    const extra = headers.filter(c => !required.has(c)).sort();
    throw new CsvValidationError(`CSV columns do not match the v0.1 schema. Missing: [${missing.join(", ")}]; unexpected: [${extra.join(", ")}]`);
  }
  const records: MeasurementRecord[] = [];
  const issues: Issue[] = [];
  const seen = new Set<string>();
  for (let idx = 1; idx < table.length; idx++) {
    const line = idx + 1;
    if (line > MAX_ROWS + 1) throw new CsvValidationError("CSV exceeds the 5,000-row demo limit");
    const cells = table[idx];
    if (cells.length !== headers.length) { issues.push(issue(line, "row", "column_count", "error", "Row has too many or too few columns")); continue; }
    const clean: Record<string, string> = {};
    headers.forEach((h, i) => { clean[h] = (cells[i] || "").trim(); });
    const rowIssues: Issue[] = [];
    for (const field of ["observation_id", "facility_id", "source_id"]) {
      if (!IDENTIFIER.test(clean[field])) rowIssues.push(issue(line, field, "invalid_identifier", "error", "Use 1–64 letters, digits, underscores or hyphens"));
    }
    const pair = clean.source_id + "\u0000" + clean.observation_id;
    if (seen.has(pair)) rowIssues.push(issue(line, "observation_id", "duplicate_observation", "error", "Duplicate observation ID for this source"));
    seen.add(pair);
    const dateUtc = parseUtc(clean.observed_at_utc);
    if (!dateUtc) rowIssues.push(issue(line, "observed_at_utc", "invalid_timestamp", "error", "Expected ISO-8601 UTC timestamp"));
    const indicator = clean.indicator.toUpperCase();
    if (!INDICATORS.has(indicator)) rowIssues.push(issue(line, "indicator", "unknown_indicator", "error", "Supported demo indicators: CO2, SO2, NOX"));
    const unit = clean.unit;
    if (!(unit in UNIT_TO_KG)) rowIssues.push(issue(line, "unit", "unsupported_unit", "error", "Supported demo mass units: kg, g, t"));
    const status = clean.status.toLowerCase();
    if (!STATUSES.has(status)) rowIssues.push(issue(line, "status", "unsupported_status", "error", "Expected raw, reviewed or rejected"));
    let value: number | null = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(clean.value) ? Number(clean.value) : NaN;
    if (!Number.isFinite(value)) { value = null; rowIssues.push(issue(line, "value", "invalid_number", "error", "Value must be a finite decimal number")); }
    else {
      if (value < 0) rowIssues.push(issue(line, "value", "negative_value", "error", "Negative mass is not accepted in this demo"));
      if (value > 1e12) rowIssues.push(issue(line, "value", "demo_range", "error", "Mass exceeds the demo validation range; confirm units"));
    }
    if (status === "rejected") rowIssues.push(issue(line, "status", "source_rejected", "warning", "Source marked this observation as rejected"));
    const valid = !rowIssues.some(x => x.severity === "error");
    const valueKg = valid && value !== null && unit in UNIT_TO_KG ? value * UNIT_TO_KG[unit] : null;
    records.push({
      row: line, observation_id: clean.observation_id, facility_id: clean.facility_id, source_id: clean.source_id,
      observed_at_utc: dateUtc || clean.observed_at_utc, indicator, value: clean.value, unit, status,
      value_kg: valueKg, quality: !valid ? "error" : rowIssues.length ? "warning" : "valid"
    });
    issues.push(...rowIssues);
  }
  if (!records.length && !issues.length) throw new CsvValidationError("CSV has no data rows");
  // Статистическая эвристика, не нормативный предел.
  const groups = new Map<string, { row: number; value: number }[]>();
  for (const rec of records) {
    if (rec.quality !== "error" && rec.status !== "rejected" && rec.value_kg !== null) {
      if (!groups.has(rec.indicator)) groups.set(rec.indicator, []);
      groups.get(rec.indicator)!.push({ row: rec.row, value: rec.value_kg });
    }
  }
  for (const group of groups.values()) {
    if (group.length < 5) continue;
    const baseline = median(group.map(g => g.value));
    if (baseline <= 0) continue;
    for (const { row, value } of group) {
      if (value > baseline * 4) {
        issues.push(issue(row, "value", "relative_outlier", "warning", "Value exceeds 4× the indicator median (heuristic, not an emission limit)"));
        const rec = records.find(r => r.row === row);
        if (rec) rec.quality = "warning";
      }
    }
  }
  const accepted = records.filter(r => r.quality !== "error" && r.status !== "rejected");
  const totals = new Map<string, { indicator: string; total_kg: number; count: number }>();
  const chart = new Map<string, number>();
  for (const rec of accepted) {
    const t = totals.get(rec.indicator) || { indicator: rec.indicator, total_kg: 0, count: 0 };
    t.total_kg += rec.value_kg || 0; t.count += 1; totals.set(rec.indicator, t);
    const key = rec.observed_at_utc.slice(0, 10) + "|" + rec.indicator;
    chart.set(key, (chart.get(key) || 0) + (rec.value_kg || 0));
  }
  const round3 = (n: number) => Math.round(n * 1000) / 1000;
  return {
    dataset: { filename, sha256: await sha256Hex(data), schema: "demo-observations-v0.1", mode: "ephemeral" },
    summary: {
      rows: records.length, accepted_rows: accepted.length,
      invalid_rows: records.filter(r => r.quality === "error").length,
      errors: issues.filter(i => i.severity === "error").length,
      warnings: issues.filter(i => i.severity === "warning").length,
      facilities: new Set(records.map(r => r.facility_id)).size
    },
    totals: [...totals.values()].map(t => ({ ...t, total_kg: round3(t.total_kg) })).sort((a, b) => a.indicator.localeCompare(b.indicator)),
    timeline: [...chart.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => { const [date, indicator] = key.split("|"); return { date, indicator, total_kg: round3(value) }; }),
    issues, records,
    disclaimer: "Demo data quality checks only. No certified measurement, emission-factor or regulatory calculation is performed."
  };
}
