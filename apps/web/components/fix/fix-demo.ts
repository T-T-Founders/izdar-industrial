// Демо для разработчика: the invented file «котельная_октябрь.csv» of SCREENS.md 18.7 (00-RULES.md 23).
// Loaded only when NODE_ENV !== "production" and the address has ?demo=1 (window.IZDAR_DEMO also works); the production
// build drops the import. Parameters: ?issues=0|2|10&tz=none. Corrections stay in the page; nothing is real plant data.
import type { Issue, MeasurementRecord } from "@/lib/types";
import type { EarlierReading, FixReport } from "./fix-model";
import type { FixItem } from "./FixScreen";

export { demoEnabled } from "@/components/charts/home-demo";
const YEAR = 2026, MONTH = 9;
const ERROR_ROWS = [14, 52, 63, 88, 97, 119, 133, 150, 171, 198];
const BAD: Record<number, [string | null, string]> = { 14: ["12.5 мг", "invalid_number"], 52: ["-0,0150", "negative_value"], 63: ["<0,01", "below_detection_limit"], 88: [null, "unsupported_unit"],
  97: ["", "invalid_number"], 119: ["15 мг/с", "invalid_number"], 133: ["н/д", "not_detected"], 150: ["-0,02", "negative_value"], 171: ["", "invalid_number"], 198: [null, "unsupported_unit"] };

export function demoReport(): FixReport {
  const params = new URLSearchParams(window.location.search);
  const issues = ["0", "10"].includes(params.get("issues") || "") ? Number(params.get("issues")) : 2;
  const bad = new Set(ERROR_ROWS.slice(0, issues)), noZone = params.get("tz") === "none" ? new Set([30, 31, 32]) : new Set<number>();
  const records: MeasurementRecord[] = [], found: Issue[] = [];
  for (let n = 2; n <= 213; n++) {
    const k = n - 2, indicator = ["NO2", "CO", "SO2"][k % 3], base = [0.015, 0.06, 0.025][k % 3], wobble = ((k * 7919) % 41) / 100 - 0.2;
    let value = (base * (1 + wobble)).toFixed(4), unit = "g/s", quality: MeasurementRecord["quality"] = "valid";
    if (bad.has(n)) {
      const [text, code] = BAD[n];
      if (text === null) unit = ""; else value = text;
      found.push({ row: n, field: code === "unsupported_unit" ? "unit" : "value", code, severity: "error", message: code });
      quality = "error";
    }
    if (noZone.has(n)) found.push({ row: n, field: "observed_at_utc", code: "excel_date_assumed_utc", severity: "warning", message: "excel_date_assumed_utc" });
    records.push({ row: n, observation_id: "K-" + n, facility_id: "PLANT_1", source_id: Math.floor(k / 3) % 2 ? "Котёл №2" : "Котёл №1",
      observed_at_utc: new Date(Date.UTC(YEAR, MONTH, 1 + Math.floor(k / 12), (k % 12) * 2) - 5 * 3600000).toISOString(), indicator, value, unit, status: "raw", value_kg: null, quality });
  }
  const history: EarlierReading[] = [];
  for (let k = 0; k < 180; k++) {
    const base = [0.015, 0.06, 0.025][k % 3], wobble = ((k * 6007) % 37) / 100 - 0.18;
    history.push({ file: "замеры_сентябрь.xlsx", source_id: Math.floor(k / 3) % 2 ? "Котёл №2" : "Котёл №1", indicator: ["NO2", "CO", "SO2"][k % 3], unit: "g/s",
      value: (base * (1 + wobble)).toFixed(4), observed_at_utc: new Date(Date.UTC(YEAR, MONTH - 1, 16 + Math.floor(k / 12), (k % 12) * 2) - 5 * 3600000).toISOString() });
  }
  const errors = found.filter(i => i.severity === "error").length;
  return { id: "demo", demo: true, facility_id: "demo-site", created_at: "2026-10-10T06:00:00Z", dataset: { filename: "котельная_октябрь.csv", sha256: "0".repeat(64) },
    summary: { rows: 212, accepted_rows: 212 - errors, errors, warnings: found.length - errors }, records, history, issues: found, remediations: [], confirmable_codes: [],
    totals: [], timeline: [], disclaimer: "" } as unknown as FixReport;
}
export function demoRemediate(current: FixReport, item: FixItem): FixReport {
  const records = current.records.map(r => r.row !== item.row ? r : { ...r, value: item.action === "replace" ? item.value : r.value, quality: "valid" as const, remediated: true });
  const issues = current.issues.filter(i => !(i.row === item.row && i.severity === "error"));
  return { ...current, records, issues, remediations: [...(current.remediations ?? []), { row_number: item.row, kind: item.action } as never] };
}
