import contract from "../../../data/data-contract.json";
import { tableCsv } from "../../desktop/src/openxml.cjs";
import type { TelemetryRequest } from "./types";

function sortedJson(value: unknown): unknown {
  if (typeof value === "number" && !Number.isFinite(value)) throw new Error("Nonfinite JSON numbers are forbidden");
  if (Array.isArray(value)) return value.map(sortedJson);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([,v]) => v !== undefined).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0).map(([k,v]) => [k, sortedJson(v)]));
  return value;
}
export function telemetryInput(input: TelemetryRequest, facilityCode: string) {
  if (Object.keys(input).some(k => !["facility_id","source_system","external_batch_id","observations"].includes(k)) ||
      !/^[A-Za-z0-9_-]{1,64}$/.test(input.source_system) || /[\x00-\x1f\x7f]/.test(input.facility_id) ||
      (input.external_batch_id !== undefined && (!input.external_batch_id.trim() || input.external_batch_id.trim() !== input.external_batch_id || input.external_batch_id.length > 128 || /[\x00-\x1f\x7f]/.test(input.external_batch_id))) ||
      !Array.isArray(input.observations) || !input.observations.length || input.observations.length > contract.max_rows) throw new Error("Invalid telemetry package");
  const fields = Object.keys(contract.columns);
  const rows = input.observations.map(record => {
    if (!record || Object.keys(record).some(k => !fields.includes(k))) throw new Error("Unknown telemetry observation fields");
    const row: Record<string, unknown> = { facility_id: facilityCode, status: "raw", ...record };
    if (row.facility_id !== facilityCode) throw new Error("Observation belongs to another facility");
    return fields.map(key => {
      const value = row[key];
      if (typeof value !== "string" && !(key === "value" && typeof value === "number" && Number.isFinite(value))) throw new Error("Telemetry fields must be strings; value may be a number");
      return String(value);
    });
  });
  const canonical = tableCsv(fields, rows);
  const source = new TextEncoder().encode(JSON.stringify(sortedJson(input)));
  if (source.length > contract.max_bytes || canonical.length > contract.max_bytes || canonical.includes(0)) throw new Error("Telemetry exceeds size limits or contains NUL");
  return { source, canonical };
}
