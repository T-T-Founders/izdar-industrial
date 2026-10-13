import type { Issue, Quality, Severity } from "./types";

export const number = (n: number, decimals = 0) => new Intl.NumberFormat("ru-RU", { maximumFractionDigits: decimals }).format(n);

export function dateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }).format(d) + " UTC";
}

export function dateOnly(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" }).format(d);
}

export const shortHash = (sha: string, length = 12) => sha.slice(0, length);

export function bytes(n: number): string {
  if (n < 1024) return `${n} Б`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} КиБ`;
  return `${(n / 1024 / 1024).toFixed(2)} МиБ`;
}

export const issueNames: Record<string, string> = {
  negative_value: "Отрицательное значение",
  source_rejected: "Отклонено источником",
  duplicate_observation: "Дубликат измерения",
  invalid_timestamp: "Некорректное время UTC",
  relative_outlier: "Статистический выброс",
  invalid_number: "Некорректное число",
  unsupported_unit: "Неизвестная единица",
  unknown_indicator: "Неизвестный показатель",
  invalid_identifier: "Неверный идентификатор",
  column_count: "Неверное число столбцов",
  unsupported_status: "Неизвестный статус",
  demo_range: "Значение вне диапазона"
};

export const fieldNames: Record<string, string> = {
  observation_id: "observation_id",
  facility_id: "facility_id",
  source_id: "source_id",
  observed_at_utc: "observed_at_utc",
  indicator: "indicator",
  value: "value",
  unit: "unit",
  status: "status",
  row: "строка"
};

export const issueTitle = (issue: Issue) => issueNames[issue.code] || issue.code;
export const severityLabel = (s: Severity) => (s === "error" ? "Ошибка" : "Предупреждение");
export const qualityLabel = (q: Quality) => (q === "valid" ? "OK" : q === "warning" ? "Внимание" : "Ошибка");

export const roleLabel: Record<string, string> = { admin: "Администратор", engineer: "Инженер", auditor: "Аудитор" };

/** Статус файла в истории: по сводке. */
export function importStatus(summary: { errors: number; warnings: number }): Quality {
  if (summary.errors > 0) return "error";
  if (summary.warnings > 0) return "warning";
  return "valid";
}
