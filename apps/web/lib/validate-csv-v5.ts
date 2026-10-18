// Web port of ruleset v5 (reference: services/api/app/validation_v5.py, Desktop: validation-v5.cjs).
// Used by the mock data source and tests; the live server stays authoritative for every stored result.
//
// v5 = v3 syntax checks + screening that does not trust a single file (history baselines, scale, drop,
// flatline, prior measurements, operator confirmations as input, reporting-day timeline) + ambiguous
// thousands separators. Everything that changes the result is an explicit argument.
//
// Locale independence: no toLocale*/localeCompare anywhere. Case folding is NFC + toLowerCase()/
// toUpperCase() (the rule Python's str.lower() applies), ordering is by Unicode code point.
//
// Numbers follow the Python reference, which parses with Decimal, not with IEEE doubles:
// - digits are any Unicode decimal digit (\p{Nd});
// - min/max are compared exactly, so 1e1000000 and 1000000000000.0000000000000000001 are "too large"
//   and -1e-400 is negative although Number() would underflow to -0;
// - a literal whose exponent Decimal cannot represent (|exponent| beyond ~1e18) is invalid_number,
//   not demo_range (Desktop's Number() turns it into Infinity and reports demo_range; that
//   Desktop/Python difference is frozen there and only noted in the hand-over).
// This mock-mode parser is deliberately not a regulatory emissions engine.
import defaultContract from "../../../data/data-contract.json";
import type { ImportReport, Issue, MeasurementRecord, Severity } from "./types";

export interface LimitProfile {
  facility_id: string;
  limits: { indicator: string; source_id?: string | null; max_kg_per_observation: number }[];
}

/** Everything besides the file that changes the outcome; stored with an import and replayed. */
export interface ScreeningOptions {
  reporting_utc_offset_minutes?: number | null;
  confirmed?: number[] | null;
  history?: {
    baselines?: Record<string, { n: number; median: number; mad: number }> | null;
    measurements?: Record<string, { value_kg: number; filename: string }> | null;
  } | null;
}

export type ValidationReport = Omit<ImportReport, "id" | "tenant_id" | "facility_id" | "created_at">;

export class CsvValidationError extends Error {
  constructor(message: string) { super(message); this.name = "CsvValidationError"; }
}

// Python's decimal module limits (decimal.MAX_EMAX / decimal.MIN_ETINY on 64-bit builds).
// BigInt() calls, not literals: the project compiles for ES2017.
const ONE = BigInt(1), MAX_EMAX = BigInt("999999999999999999"), MIN_ETINY = BigInt("-1999999999999999997");

interface Dec { negative: boolean; coefficient: string; exponent: bigint }

const UNICODE_DIGIT = /^\p{Nd}$/u;
function digitValue(codePoint: number): number {
  // Unicode decimal digits come in contiguous runs of ten starting at zero.
  let start = codePoint;
  while (start > 0 && UNICODE_DIGIT.test(String.fromCodePoint(start - 1))) start--;
  return (codePoint - start) % 10;
}
const asciiDigits = (text: string) => text.replace(/\p{Nd}/gu, ch => String(digitValue(ch.codePointAt(0)!)));

/** Decimal(text) for an already validated numeric literal; null when Decimal itself would raise. */
function parseDecimal(literal: string): Dec | null {
  const text = asciiDigits(literal).replace(",", ".");
  const m = /^([+-]?)([0-9]*)(?:\.([0-9]*))?(?:[eE]([+-]?)([0-9]+))?$/.exec(text);
  if (!m) return null;
  const [, sign, whole, fraction = "", expSign, expDigits = "0"] = m;
  const trimmedExp = expDigits.replace(/^0+/, "");
  if (trimmedExp.length > 19) return null; // beyond any representable exponent; avoids huge BigInt parses
  const coefficient = (whole + fraction).replace(/^0+/, "");
  const exponent = BigInt(trimmedExp || "0") * (expSign === "-" ? -ONE : ONE) - BigInt(fraction.length);
  if (exponent < MIN_ETINY || exponent > MAX_EMAX) return null;
  if (coefficient && exponent + BigInt(coefficient.length) - ONE > MAX_EMAX) return null;
  return { negative: sign === "-" && coefficient !== "", coefficient, exponent };
}

function compareMagnitude(a: Dec, b: Dec): number {
  if (!a.coefficient || !b.coefficient) return (a.coefficient ? 1 : 0) - (b.coefficient ? 1 : 0);
  const adjustedA = a.exponent + BigInt(a.coefficient.length), adjustedB = b.exponent + BigInt(b.coefficient.length);
  if (adjustedA !== adjustedB) return adjustedA > adjustedB ? 1 : -1;
  const width = Math.max(a.coefficient.length, b.coefficient.length);
  const x = a.coefficient.padEnd(width, "0"), y = b.coefficient.padEnd(width, "0");
  return x === y ? 0 : x > y ? 1 : -1;
}
function compareDecimal(a: Dec, b: Dec): number {
  if (a.negative !== b.negative) return a.negative ? -1 : 1;
  const magnitude = compareMagnitude(a, b);
  return a.negative ? -magnitude : magnitude;
}

/** Binary order by Unicode code point (Python's sorted() on str); never locale collation. */
export function compareCodePoints(a: string, b: string): number {
  const x = Array.from(a, c => c.codePointAt(0)!), y = Array.from(b, c => c.codePointAt(0)!);
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return x.length === y.length ? 0 : x.length < y.length ? -1 : 1;
}

export function createValidator(snapshot: typeof defaultContract) {
  const contract = JSON.parse(JSON.stringify(snapshot)) as typeof defaultContract;
  const MESSAGES: Record<string, string> = contract.messages || {};
  if (Object.keys(contract.issues).some(code => typeof MESSAGES[code] !== "string")) throw new Error("Contract lacks issue messages");
  const FUTURE_MS = contract.timestamps?.max_future_seconds * 1000;
  if (!Number.isFinite(FUTURE_MS) || FUTURE_MS < 0) throw new Error("Contract lacks a future timestamp buffer");
  const MIN_MS = Date.parse(contract.timestamps?.min_utc);
  if (!Number.isFinite(MIN_MS)) throw new Error("Contract lacks a minimum observation time");
  const SCREEN = contract.screening;
  if (typeof contract.issues.ambiguous_thousands_separator !== "string") throw new Error("Contract lacks the ambiguous thousands separator finding");
  if (!SCREEN || (["min_samples", "spike_ratio", "drop_ratio", "robust_z", "scale_ratio", "scale_min_samples", "flatline_min_run", "history_max_values"] as const)
    .some(key => !Number.isFinite(SCREEN[key]) || SCREEN[key] <= 0) || !Number.isInteger(SCREEN.default_reporting_utc_offset_minutes) ||
    !Array.isArray(SCREEN.confirmable)) throw new Error("Contract lacks screening settings");
  const MAX_BYTES = contract.max_bytes;
  const MAX_ROWS = contract.max_rows;
  const REQUIRED_COLUMNS = Object.keys(contract.columns);
  const UNIT_TO_KG: Record<string, number> = contract.units_kg;
  const INDICATORS = new Set<string>(contract.indicators);
  const STATUSES = new Set<string>(contract.statuses);
  const IDENTIFIER = new RegExp(contract.identifier_pattern);
  const NUMBER = /^[+-]?(?:\p{Nd}+(?:[.,]\p{Nd}*)?|[.,]\p{Nd}+)(?:[eE][+-]?\p{Nd}+)?$/u;
  const AMBIGUOUS = /^[0-9]{1,3}(?:,[0-9]{3})+$/;
  const DETECTION = new RegExp(contract.value.below_detection_pattern);
  const VALUE_MIN = parseDecimal(String(contract.value.min)), VALUE_MAX = parseDecimal(String(contract.value.max));
  if (!VALUE_MIN || !VALUE_MAX) throw new Error("Contract lacks value bounds");
  const foldAlias = (text: string) => text.trim().normalize("NFC").toLowerCase();
  const ALIAS = new Map<string, string>(Object.entries(contract.columns).flatMap(([name, labels]) =>
    labels.map(label => [foldAlias(label), name] as [string, string])));
  const round3 = (n: number) => Math.round((n + Number.EPSILON) * 1000) / 1000;
  const sameKg = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b));

  function issue(row: number, field: string, code: keyof typeof contract.issues, extra?: Partial<Issue>): Issue {
    return { row, field, code, severity: contract.issues[code] as Severity, message: MESSAGES[code], ...extra };
  }

  /** RFC4180-compatible quoted cells, including multiline and escaped quotes. */
  function parseCsv(text: string, delimiter = ","): string[][] {
    const rows: string[][] = [];
    let row: string[] = [], cell = "", quoted = false, closed = false;
    const broken = () => new CsvValidationError("Нарушена структура CSV: проверьте кавычки и разделители");
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (quoted) {
        if (ch === '"') {
          if (text[i + 1] === '"') { cell += '"'; i++; } else { quoted = false; closed = true; }
        } else cell += ch;
      } else if (ch === '"') {
        if (cell || closed) throw broken();
        quoted = true;
      } else if (ch === delimiter) { row.push(cell); cell = ""; closed = false; }
      else if (ch === "\n" || ch === "\r") {
        if (ch === "\r" && text[i + 1] === "\n") i++;
        row.push(cell); rows.push(row); row = []; cell = ""; closed = false;
      } else {
        if (closed) throw broken();
        cell += ch;
      }
    }
    if (quoted) throw broken();
    if (cell.length || row.length || closed) { row.push(cell); rows.push(row); }
    return rows.filter(r => r.some(c => c.trim() !== ""));
  }

  function normalizeTimestamp(value: string): string | null {
    const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?)(Z|\+00:00)$/.exec(value);
    if (!m) return null;
    const date = new Date(m[1] + "T" + m[2] + "Z");
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 19) !== (m[1] + "T" + m[2]).slice(0, 19)) return null;
    return date.toISOString().replace(".000Z", "Z");
  }
  function median(values: number[]): number {
    const a = [...values].sort((x, y) => x - y), m = Math.floor(a.length / 2);
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  }
  async function sha256Hex(data: Uint8Array): Promise<string> {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", data as BufferSource);
    return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, "0")).join("");
  }

  function interpretValue(raw: string, row: number): { n: number | null; findings: Issue[] } {
    const token = raw.trim().toLowerCase();
    if (DETECTION.test(token)) return { n: null, findings: [issue(row, "value", "below_detection_limit")] };
    if (contract.value.missing_tokens.includes(token)) return { n: null, findings: [issue(row, "value", "not_detected")] };
    if (contract.value.offline_tokens.includes(token)) return { n: null, findings: [issue(row, "value", "facility_offline")] };
    if (!NUMBER.test(token)) return { n: null, findings: [issue(row, "value", "invalid_number")] };
    const exact = parseDecimal(token);
    if (!exact) return { n: null, findings: [issue(row, "value", "invalid_number")] };
    // v5: "1,000" is read as 1.000 as before, but the reader is told it may mean one thousand.
    const note = AMBIGUOUS.test(token) ? [issue(row, "value", "ambiguous_thousands_separator")] : [];
    if (compareDecimal(exact, VALUE_MIN!) < 0) return { n: null, findings: [issue(row, "value", "negative_value"), ...note] };
    if (compareDecimal(exact, VALUE_MAX!) > 0) return { n: null, findings: [issue(row, "value", "demo_range"), ...note] };
    return { n: Number(asciiDigits(token).replace(",", ".")), findings: note };
  }

  function profiles(profile?: LimitProfile | null): Map<string, number> {
    const limits = new Map<string, number>();
    if (!profile) return limits;
    if (!IDENTIFIER.test(profile.facility_id || "") || !Array.isArray(profile.limits)) throw new Error("Invalid limit profile");
    for (const item of profile.limits) {
      if (!INDICATORS.has(item.indicator) || (item.source_id != null && !IDENTIFIER.test(item.source_id)) ||
          typeof item.max_kg_per_observation !== "number" || !Number.isFinite(item.max_kg_per_observation) || item.max_kg_per_observation <= 0) throw new Error("Invalid limit profile entry");
      const key = [item.indicator, item.source_id || ""].join("\u0000");
      if (limits.has(key)) throw new Error("Duplicate limit profile key");
      limits.set(key, item.max_kg_per_observation);
    }
    return limits;
  }

  // Untrusted input boundary: options are stored with the import and replayed.
  function screeningOptions(options: unknown) {
    if (options === null || typeof options !== "object" || Array.isArray(options)) throw new Error("Invalid screening options");
    const input = options as ScreeningOptions;
    const offset = input.reporting_utc_offset_minutes ?? SCREEN.default_reporting_utc_offset_minutes;
    if (!Number.isInteger(offset) || offset < -720 || offset > 840) throw new Error("Invalid reporting UTC offset");
    const confirmed = input.confirmed ?? [];
    if (!Array.isArray(confirmed) || confirmed.some(row => !Number.isInteger(row) || row < 2)) throw new Error("Invalid confirmed rows");
    const history = input.history ?? {};
    if (history === null || typeof history !== "object" || Array.isArray(history)) throw new Error("Invalid screening history");
    const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
    const amount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
    const baselines = new Map<string, { n: number; median: number; mad: number }>();
    const measurements = new Map<string, { value_kg: number; filename: string }>();
    for (const [key, item] of Object.entries(history.baselines ?? {})) {
      if (!object(item) || !Number.isInteger(item.n) || (item.n as number) < 1 || !amount(item.median) || !amount(item.mad)) throw new Error("Invalid history baseline");
      baselines.set(key, item as { n: number; median: number; mad: number });
    }
    for (const [key, item] of Object.entries(history.measurements ?? {})) {
      if (!object(item) || !amount(item.value_kg) || typeof item.filename !== "string" || !item.filename || item.filename.length > 255) throw new Error("Invalid history measurement");
      measurements.set(key, item as { value_kg: number; filename: string });
    }
    return { offset, confirmed: new Set<number>(confirmed), baselines, measurements };
  }

  async function validateCsvBytes(
    data: Uint8Array, filename: string, limitProfile?: LimitProfile | null, referenceUtc: string = new Date().toISOString(), options: ScreeningOptions | null = {}
  ): Promise<ValidationReport> {
    const reference = typeof referenceUtc === "string" ? normalizeTimestamp(referenceUtc) : null;
    if (!reference) throw new Error("Import reference time must be an ISO-8601 UTC timestamp");
    const latest = Date.parse(reference) + FUTURE_MS;
    const screen = screeningOptions(options ?? {});
    if (!filename.toLowerCase().endsWith(".csv") || filename.includes("/") || filename.includes("\\")) throw new CsvValidationError("Требуется файл .csv без пути в имени");
    if (!data.length) throw new CsvValidationError("Пустой CSV-файл");
    if (data.length > MAX_BYTES) throw new CsvValidationError("Размер файла превышает 2 МиБ");
    if (data.includes(0)) throw new CsvValidationError("Бинарные данные или NUL не поддерживаются");
    let text: string, fallback = false;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(data); }
    catch { fallback = true; text = new TextDecoder("windows-1251", { fatal: true }).decode(data); }
    text = text.replace(/^﻿/, "");
    if (!text.trim()) throw new CsvValidationError("В файле нет измерений");
    const headerLine = text.split(/\r?\n/, 1)[0];
    const delimiter = (headerLine.match(/;/g) || []).length > (headerLine.match(/,/g) || []).length ? ";" : ",";
    const table = parseCsv(text, delimiter);
    const headers = (table[0] || []).map(h => ALIAS.get(foldAlias(h)) || "");
    if (headers.length !== REQUIRED_COLUMNS.length || new Set(headers).size !== REQUIRED_COLUMNS.length ||
        REQUIRED_COLUMNS.some(x => !headers.includes(x))) {
      if (fallback) throw new CsvValidationError("Файл должен быть в кодировке UTF-8 или Windows-1251");
      const missing = REQUIRED_COLUMNS.filter(x => !headers.includes(x));
      throw new CsvValidationError("Столбцы не совпадают со схемой v0.1" + (missing.length ? ". Не хватает: " + missing.join(", ") : ": есть лишние или повторяющиеся столбцы"));
    }
    if (table.length <= 1) throw new CsvValidationError("В файле нет измерений");
    if (table.length - 1 > MAX_ROWS) throw new CsvValidationError("Максимум 5000 строк на один импорт");
    const limits = profiles(limitProfile);
    const records: MeasurementRecord[] = [], issues: Issue[] = [];
    const seenIds = new Set<string>(), seenMeasurements = new Set<string>();
    for (let idx = 1; idx < table.length; idx++) {
      const line = idx + 1, cells = table[idx];
      if (cells.length !== headers.length) { issues.push(issue(line, "row", "column_count")); continue; }
      const clean: Record<string, string> = {};
      headers.forEach((h, i) => { clean[h] = (cells[i] || "").trim(); });
      const rowIssues: Issue[] = [];
      for (const field of ["observation_id", "facility_id", "source_id"]) {
        if (!IDENTIFIER.test(clean[field])) rowIssues.push(issue(line, field, "invalid_identifier"));
      }
      const pair = [clean.source_id, clean.observation_id].join("\u0000");
      if (seenIds.has(pair)) rowIssues.push(issue(line, "observation_id", "duplicate_observation"));
      seenIds.add(pair);
      const time = normalizeTimestamp(clean.observed_at_utc);
      if (!time) rowIssues.push(issue(line, "observed_at_utc", "invalid_timestamp"));
      else if (Date.parse(time) > latest) rowIssues.push(issue(line, "observed_at_utc", "future_timestamp"));
      else if (Date.parse(time) < MIN_MS) rowIssues.push(issue(line, "observed_at_utc", "stale_timestamp"));
      const indicator = clean.indicator.toUpperCase();
      if (!INDICATORS.has(indicator)) rowIssues.push(issue(line, "indicator", "unknown_indicator"));
      if (time && INDICATORS.has(indicator)) {
        const key = [clean.facility_id, clean.source_id, indicator, time].join("\u0000");
        if (seenMeasurements.has(key)) rowIssues.push(issue(line, "observed_at_utc", "duplicate_measurement"));
        seenMeasurements.add(key);
      }
      const unit = clean.unit.toLowerCase();
      if (!Object.hasOwn(UNIT_TO_KG, unit)) rowIssues.push(issue(line, "unit", "unsupported_unit"));
      const status = clean.status.toLowerCase();
      if (!STATUSES.has(status)) rowIssues.push(issue(line, "status", "unsupported_status"));
      const value = interpretValue(clean.value, line);
      rowIssues.push(...value.findings);
      // A measurement already stored by an earlier import of this facility is flagged with that file.
      if (status !== "rejected" && time && INDICATORS.has(indicator) && Object.hasOwn(UNIT_TO_KG, unit) && value.n !== null &&
          !rowIssues.some(i => i.severity === "error")) {
        const prior = screen.measurements.get(clean.source_id + "|" + indicator + "|" + time);
        if (prior) rowIssues.push(issue(line, "observed_at_utc", sameKg(value.n * UNIT_TO_KG[unit], prior.value_kg) ? "duplicate_import" : "conflicting_import", { related_file: prior.filename }));
      }
      if (status === "rejected") rowIssues.push(issue(line, "status", "source_rejected"));
      const valid = !rowIssues.some(i => i.severity === "error");
      const valueKg = valid && value.n !== null && Object.hasOwn(UNIT_TO_KG, unit) ? value.n * UNIT_TO_KG[unit] : null;
      const rec: MeasurementRecord = {
        row: line, observation_id: clean.observation_id, facility_id: clean.facility_id, source_id: clean.source_id,
        observed_at_utc: time || clean.observed_at_utc, indicator, value: clean.value, unit, status, value_kg: valueKg,
        quality: valid ? (rowIssues.length ? "warning" : "valid") : "error",
      };
      if (valid && status !== "rejected" && limitProfile?.facility_id === rec.facility_id && valueKg !== null) {
        const threshold = limits.get([indicator, rec.source_id].join("\u0000")) ?? limits.get([indicator, ""].join("\u0000"));
        if (threshold !== undefined) {
          const code = valueKg > threshold ? "limit_exceeded" : valueKg >= threshold * contract.limits.approaching_fraction ? "approaching_limit" : null;
          if (code) { rowIssues.push(issue(line, "value", code)); rec.quality = "warning"; }
        }
      }
      records.push(rec); issues.push(...rowIssues);
    }
    const groups = new Map<string, MeasurementRecord[]>();
    for (const rec of records) {
      if (rec.quality === "error" || rec.status === "rejected" || rec.value_kg === null) continue;
      const key = [rec.facility_id, rec.source_id, rec.indicator].join("\u0000");
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(rec);
    }
    const flag = (rec: MeasurementRecord, code: keyof typeof contract.issues, extra: Partial<Issue>) => {
      issues.push(issue(rec.row, "value", code, extra));
      rec.quality = contract.issues[code] === "error" ? "error" : rec.quality === "error" ? "error" : "warning";
    };
    for (const group of groups.values()) {
      const history = screen.baselines.get(group[0].source_id + "|" + group[0].indicator);
      const values = group.map(x => x.value_kg as number);
      const fileMedian = group.length >= Math.min(SCREEN.min_samples, SCREEN.scale_min_samples) ? median(values) : null;
      const fileMad = group.length >= SCREEN.min_samples ? median(values.map(v => Math.abs(v - (fileMedian as number)))) : null;
      // History frozen at import time wins over the file: a whole file in the wrong unit is still caught.
      const useHistory = Boolean(history) && history!.n >= SCREEN.min_samples;
      const center = useHistory ? history!.median : fileMad !== null ? fileMedian : null;
      const spread = useHistory ? history!.mad : fileMad;
      const scale = history && history.n >= SCREEN.scale_min_samples ? history.median : group.length >= SCREEN.scale_min_samples ? fileMedian : null;
      const flagged = new Set<number>();
      for (const rec of group) {
        if (screen.confirmed.has(rec.row)) continue;
        const v = rec.value_kg as number;
        if (scale !== null && scale > 0 && (v >= scale * SCREEN.scale_ratio || (v > 0 && v * SCREEN.scale_ratio <= scale))) {
          flag(rec, "scale_suspect", { expected_kg: scale }); flagged.add(rec.row);
        } else if (center !== null && center > 0) {
          const z = spread === 0 ? null : Math.abs(v - center) / (1.4826 * (spread as number));
          if (v > center * SCREEN.spike_ratio && (z === null || z > SCREEN.robust_z)) { flag(rec, "relative_outlier", { expected_kg: center }); flagged.add(rec.row); }
          else if (v * SCREEN.drop_ratio < center && (z === null || z > SCREEN.robust_z)) { flag(rec, "relative_drop", { expected_kg: center }); flagged.add(rec.row); }
        }
      }
      // A stuck sensor: the source normally varies, yet one value repeats many times in a row.
      if (center === null || !(center > 0) || !((spread as number) > 0)) continue;
      const ordered = [...group].sort((a, b) => Date.parse(a.observed_at_utc) - Date.parse(b.observed_at_utc) || a.row - b.row);
      for (let start = 0; start < ordered.length;) {
        let end = start + 1;
        while (end < ordered.length && ordered[end].value_kg === ordered[start].value_kg) end++;
        if (end - start >= SCREEN.flatline_min_run) {
          for (const rec of ordered.slice(start, end)) {
            if (!screen.confirmed.has(rec.row) && !flagged.has(rec.row)) flag(rec, "flatline", { run_length: end - start });
          }
        }
        start = end;
      }
    }
    const accepted = records.filter(r => r.quality !== "error" && r.status !== "rejected");
    const totals = new Map<string, { indicator: string; total_kg: number; count: number }>(), timeline = new Map<string, number>();
    for (const rec of accepted) {
      const t = totals.get(rec.indicator) || { indicator: rec.indicator, total_kg: 0, count: 0 };
      t.total_kg += rec.value_kg as number; t.count++; totals.set(rec.indicator, t);
      // Reporting day of the facility (default UTC+5, Kazakhstan), not the UTC day.
      const day = new Date(Date.parse(rec.observed_at_utc) + screen.offset * 60000).toISOString().slice(0, 10);
      const key = day + "\u0000" + rec.indicator;
      timeline.set(key, (timeline.get(key) || 0) + (rec.value_kg as number));
    }
    return {
      dataset: { filename, sha256: await sha256Hex(data), schema: contract.schema, mode: "ephemeral" },
      summary: {
        rows: records.length, accepted_rows: accepted.length, invalid_rows: records.filter(r => r.quality === "error").length,
        errors: issues.filter(i => i.severity === "error").length, warnings: issues.filter(i => i.severity === "warning").length,
        facilities: new Set(records.map(r => r.facility_id)).size,
      },
      totals: [...totals.values()].map(t => ({ ...t, total_kg: round3(t.total_kg) })).sort((a, b) => compareCodePoints(a.indicator, b.indicator)),
      timeline: [...timeline.entries()].map(([key, value]) => {
        const [date, indicator] = key.split("\u0000");
        return { date, indicator, total_kg: round3(value) };
      }).sort((a, b) => compareCodePoints(a.date, b.date) || compareCodePoints(a.indicator, b.indicator)),
      issues, records,
      disclaimer: "Demo data quality checks only. No certified measurement, emission-factor or regulatory calculation is performed.",
    };
  }

  return { MAX_BYTES, MAX_ROWS, REQUIRED_COLUMNS, parseCsv, validateCsvBytes, validateScreeningOptions: screeningOptions };
}

export const { MAX_BYTES, MAX_ROWS, REQUIRED_COLUMNS, parseCsv, validateCsvBytes } = createValidator(defaultContract);
