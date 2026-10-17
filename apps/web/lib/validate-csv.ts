// Current web validator facade. The frozen validate-csv-v3 algorithm is fed by the current XLSX
// converter (xlsx.ts -> "openxml-v3"), which is stricter than the converter embedded in v3 and
// reports Excel serial dates instead of silently treating them as UTC (audit findings B-01/B-02).
// Only this facade may change; validate-csv-v1..v3 and xlsx-v1..v3 are frozen replay modules.
import defaultContract from "../../../data/data-contract.json";
import type { ImportReport } from "./types";
import * as v3 from "./validate-csv-v3";
import { xlsxResult } from "./xlsx";

export * from "./validate-csv-v3";
export { CONVERSION_XLSX } from "./xlsx";

export const EXCEL_DATE_CODE = "excel_date_assumed_utc";
export const EXCEL_DATE_MESSAGE = "Время взято из Excel-даты без часового пояса и принято как UTC: если журнал велся по местному времени, значения сдвинуты";

type Report = Omit<ImportReport, "id" | "tenant_id" | "facility_id" | "created_at">;

/** Append one warning per canonical row whose timestamp was an Excel serial date. Idempotent. */
export function addExcelDateWarnings<T extends Pick<Report, "issues" | "records" | "summary">>(report: T, rows: number[]): T {
  const present = new Set(report.issues.filter(i => i.code === EXCEL_DATE_CODE).map(i => i.row));
  for (const row of [...new Set(rows)].sort((a, b) => a - b)) {
    const record = report.records.find(r => r.row === row);
    if (present.has(row) || !record) continue;
    report.issues.push({ row, field: "observed_at_utc", code: EXCEL_DATE_CODE, severity: "warning", message: EXCEL_DATE_MESSAGE });
    if (record.quality === "valid") record.quality = "warning";
  }
  report.summary.warnings = report.issues.filter(i => i.severity === "warning").length;
  return report;
}

async function sha256Hex(data: Uint8Array): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", data as BufferSource);
  return Array.from(new Uint8Array(digest)).map(x => x.toString(16).padStart(2, "0")).join("");
}

export function createValidator(snapshot: typeof defaultContract) {
  const base = v3.createValidator(snapshot);
  async function validateCsvBytes(data: Uint8Array, filename: string, limitProfile?: v3.LimitProfile, referenceUtc?: string): Promise<Report> {
    if (!filename.toLowerCase().endsWith(".xlsx")) return base.validateCsvBytes(data, filename, limitProfile, referenceUtc);
    if (filename.includes("/") || filename.includes("\\") || !data.length || data.length > base.MAX_BYTES) {
      throw new v3.CsvValidationError("Требуется XLSX размером до 2 МиБ без пути в имени");
    }
    let converted;
    try { converted = await xlsxResult(data, snapshot); }
    catch (error) { throw new v3.CsvValidationError("Не удалось прочитать XLSX: " + (error instanceof Error ? error.message : "неизвестная ошибка")); }
    const report = await base.validateCsvBytes(converted.csv, "canonical.csv", limitProfile, referenceUtc);
    report.dataset.filename = filename;
    report.dataset.sha256 = await sha256Hex(data);
    return addExcelDateWarnings(report, converted.excelDateRows);
  }
  return { ...base, validateCsvBytes };
}

export const { MAX_BYTES, MAX_ROWS, REQUIRED_COLUMNS, parseCsv, validateCsvBytes } = createValidator(defaultContract);
