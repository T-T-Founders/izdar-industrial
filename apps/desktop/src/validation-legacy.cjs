"use strict";
// Frozen v0.1 validator: historical local import integrity only. New imports use validation.cjs.
"use strict";
const { parse } = require("csv-parse/sync");
const { createHash } = require("node:crypto");

const LIMIT_BYTES = 2 * 1024 * 1024;
const LIMIT_ROWS = 5000;
const FIELDS = ["observation_id", "facility_id", "source_id", "observed_at_utc", "indicator", "value", "unit", "status"];
const FACTOR = { kg: 1, g: 0.001, t: 1000 };
const INDICATORS = new Set(["CO2", "SO2", "NOX"]);
const STATUSES = new Set(["raw", "reviewed", "rejected"]);
const ID = /^[A-Za-z0-9_-]{1,64}$/;

class CSVInputError extends Error {
  constructor(message) { super(message); this.name = "CSVInputError"; }
}
const round = (n) => Math.round((n + Number.EPSILON) * 1000) / 1000;
const issue = (row, field, code, severity, message) => ({ row, field, code, severity, message });

function isUtcTimestamp(input) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|\+00:00)$/.test(input)) return false;
  const date = new Date(input);
  if (!Number.isFinite(date.getTime())) return false;
  // Date normalizes invalid calendar dates; reject these rather than silently correcting data.
  return date.toISOString().slice(0, 19) === input.slice(0, 19);
}
function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const m = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2;
}

function validateCsv(bytes, filename, facilityCode) {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) throw new CSVInputError("Пустой CSV-файл");
  if (bytes.length > LIMIT_BYTES) throw new CSVInputError("Размер файла превышает 2 МиБ");
  if (bytes.includes(0)) throw new CSVInputError("Бинарные данные или NUL не поддерживаются");
  if (typeof filename !== "string" || !/^[^/\\]+\.csv$/i.test(filename) || filename.length > 255) throw new CSVInputError("Требуется файл .csv");
  if (!ID.test(facilityCode || "")) throw new CSVInputError("Неверный код площадки");
  let text;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw new CSVInputError("Файл должен быть в кодировке UTF-8"); }
  let parsed;
  try {
    parsed = parse(text, {
      bom: true,
      columns(header) {
        if (header.length !== FIELDS.length || new Set(header).size !== FIELDS.length ||
            FIELDS.some(key => !header.includes(key))) throw new CSVInputError("Неверные столбцы CSV. Используйте утверждённую схему из образца.");
        return header;
      },
      skip_empty_lines: true,
      relax_quotes: false,
      relax_column_count: false,
      max_record_size: 262144,
    });
  } catch (error) {
    if (error instanceof CSVInputError) throw error;
    throw new CSVInputError("Не удалось прочитать CSV: проверьте разделители, кавычки и число столбцов");
  }
  if (!Array.isArray(parsed) || parsed.length === 0) throw new CSVInputError("В файле нет измерений");
  if (parsed.length > LIMIT_ROWS) throw new CSVInputError("Максимум 5000 строк на один импорт");

  const records = [], issues = [], seen = new Set();
  for (let i = 0; i < parsed.length; i++) {
    const row = i + 2, item = parsed[i];
    const r = Object.fromEntries(FIELDS.map(key => [key, String(item[key] ?? "").trim()]));
    const rowIssues = [];
    for (const field of ["observation_id", "facility_id", "source_id"]) {
      if (!ID.test(r[field])) rowIssues.push(issue(row, field, "invalid_identifier", "error", "Неверный идентификатор (1–64 символа A–Z, 0–9, _, -)"));
    }
    if (r.facility_id !== facilityCode) rowIssues.push(issue(row, "facility_id", "wrong_facility", "error", "Строка принадлежит другой площадке"));
    const unique = r.source_id + "\x00" + r.observation_id;
    if (seen.has(unique)) rowIssues.push(issue(row, "observation_id", "duplicate_observation", "error", "Повторный ID измерения этого источника"));
    seen.add(unique);
    if (!isUtcTimestamp(r.observed_at_utc)) rowIssues.push(issue(row, "observed_at_utc", "invalid_timestamp", "error", "Ожидается дата ISO-8601 в UTC"));
    const indicator = r.indicator.toUpperCase();
    if (!INDICATORS.has(indicator)) rowIssues.push(issue(row, "indicator", "unknown_indicator", "error", "Допустимы CO2, SO2, NOX"));
    const unit = r.unit.toLowerCase();
    if (!Object.hasOwn(FACTOR, unit)) rowIssues.push(issue(row, "unit", "unsupported_unit", "error", "Допустимы kg, g, t"));
    const status = r.status.toLowerCase();
    if (!STATUSES.has(status)) rowIssues.push(issue(row, "status", "unsupported_status", "error", "Допустимы raw, reviewed, rejected"));
    const value = r.value === "" ? NaN : Number(r.value);
    if (!Number.isFinite(value)) rowIssues.push(issue(row, "value", "invalid_number", "error", "Необходимо конечное десятичное число"));
    else if (value < 0) rowIssues.push(issue(row, "value", "negative_value", "error", "Отрицательная масса не допускается"));
    else if (value > 1e12) rowIssues.push(issue(row, "value", "demo_range", "error", "Значение превышает демонстрационный диапазон"));
    if (status === "rejected") rowIssues.push(issue(row, "status", "source_rejected", "warning", "Исходная запись отклонена"));
    const valid = !rowIssues.some(it => it.severity === "error");
    const rec = {
      row, observation_id: r.observation_id, facility_id: r.facility_id,
      source_id: r.source_id, observed_at_utc: r.observed_at_utc, indicator,
      value: r.value, unit, status,
      value_kg: valid ? round(value * FACTOR[unit]) : null,
      quality: valid ? (rowIssues.length ? "warning" : "valid") : "error",
    };
    records.push(rec); issues.push(...rowIssues);
  }

  // Exploratory data-quality heuristic; never present as an emissions permit or safety limit.
  for (const indicator of INDICATORS) {
    const group = records.filter(r => r.indicator === indicator && r.quality !== "error" && r.status !== "rejected");
    if (group.length < 5) continue;
    const baseline = median(group.map(r => r.value_kg));
    if (!(baseline > 0)) continue;
    for (const r of group) {
      if (r.value_kg > baseline * 4) {
        issues.push(issue(r.row, "value", "relative_outlier", "warning", "Значение выше 4× медианы показателя; не нормативное превышение"));
        r.quality = "warning";
      }
    }
  }

  const accepted = records.filter(r => r.quality !== "error" && r.status !== "rejected");
  const totalsMap = new Map(), timelineMap = new Map();
  for (const r of accepted) {
    const total = totalsMap.get(r.indicator) || { indicator: r.indicator, total_kg: 0, count: 0 };
    total.total_kg += r.value_kg;
    total.count++;
    totalsMap.set(r.indicator, total);
    const key = r.observed_at_utc.slice(0, 10) + "\x00" + r.indicator;
    timelineMap.set(key, (timelineMap.get(key) || 0) + r.value_kg);
  }
  return {
    dataset: { filename, sha256: createHash("sha256").update(bytes).digest("hex"), schema: "demo-observations-v0.1", mode: "local" },
    summary: {
      rows: records.length, accepted_rows: accepted.length,
      invalid_rows: records.filter(r => r.quality === "error").length,
      errors: issues.filter(x => x.severity === "error").length,
      warnings: issues.filter(x => x.severity === "warning").length,
      facilities: new Set(records.map(r => r.facility_id)).size,
    },
    totals: [...totalsMap.values()].map(t => ({ ...t, total_kg: round(t.total_kg) })).sort((a, b) => a.indicator.localeCompare(b.indicator)),
    timeline: [...timelineMap.entries()].map(([key, value]) => ({
      date: key.split("\x00")[0], indicator: key.split("\x00")[1], total_kg: round(value),
    })).sort((a,b) => a.date.localeCompare(b.date) || a.indicator.localeCompare(b.indicator)),
    records, issues,
    disclaimer: "Локальная проверка качества CSV. Не является сертифицированным расчётом выбросов или экологической отчётностью.",
  };
}
module.exports = { validateCsv, CSVInputError, LIMIT_BYTES, LIMIT_ROWS, FIELDS };
