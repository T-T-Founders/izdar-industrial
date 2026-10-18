// Current web validator facade: ruleset v5 (validate-csv-v5.ts, the same ruleset the API and Desktop
// store), fed by the current XLSX converter (xlsx.ts -> "openxml-v4"), which is stricter than the
// converter embedded in older rulesets and reports Excel serial dates instead of silently treating
// them as UTC (audit findings B-01/B-02).
// Only this facade may change; validate-csv-v1..v3 and xlsx-v1..v3 are frozen replay modules.
import defaultContract from "../../../data/data-contract.json";
import type { ImportReport } from "./types";
import * as v5 from "./validate-csv-v5";
import { canonicalRefusal, uploadRefusal } from "./input-profile";
import { valueLiteralRefusal } from "./value-literals";
import { xlsxResult } from "./xlsx";

export * from "./validate-csv-v5";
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

/**
 * The upload facade. `guards: false` keeps the XLSX conversion but skips the upload refusals (input profile,
 * value literals): only the engine-parity check uses it, to compare the engines themselves.
 */
export function createValidator(snapshot: typeof defaultContract, { guards = true }: { guards?: boolean } = {}) {
  const base = v5.createValidator(snapshot);
  async function validateCsvBytes(data: Uint8Array, filename: string, limitProfile?: v5.LimitProfile | null, referenceUtc?: string, options?: v5.ScreeningOptions | null): Promise<Report> {
    if (!filename.toLowerCase().endsWith(".xlsx")) {
      // Same policy as the API and Desktop: the accepted input profile (input-profile.ts), then a lossy or
      // range-ambiguous value literal, refuses the whole file.
      const refusal = !guards ? null : uploadRefusal(data, filename, snapshot) ?? (filename.toLowerCase().endsWith(".csv") ? valueLiteralRefusal(data, snapshot) : null);
      if (refusal) throw new v5.CsvValidationError(refusal);
      return base.validateCsvBytes(data, filename, limitProfile, referenceUtc, options);
    }
    if (filename.includes("/") || filename.includes("\\") || !data.length || data.length > base.MAX_BYTES) {
      throw new v5.CsvValidationError("Требуется XLSX размером до 2 МиБ без пути в имени");
    }
    let converted;
    try { converted = await xlsxResult(data, snapshot); }
    catch (error) { throw new v5.CsvValidationError("Не удалось прочитать XLSX: " + (error instanceof Error ? error.message : "неизвестная ошибка")); }
    const refusal = !guards ? null : canonicalRefusal(converted.csv, snapshot) ?? valueLiteralRefusal(converted.csv, snapshot);
    if (refusal) throw new v5.CsvValidationError(refusal);
    const report = await base.validateCsvBytes(converted.csv, "canonical.csv", limitProfile, referenceUtc, options);
    report.dataset.filename = filename;
    report.dataset.sha256 = await sha256Hex(data);
    return addExcelDateWarnings(report, converted.excelDateRows);
  }
  return { ...base, validateCsvBytes };
}

export const { MAX_BYTES, MAX_ROWS, REQUIRED_COLUMNS, parseCsv, validateCsvBytes } = createValidator(defaultContract);
