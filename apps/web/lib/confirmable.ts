import type { ImportReport } from "./types";

// Servers that predate confirmable_codes (API v3 imports only) allowed confirming relative_outlier.
// Newer servers send the list per import: v3 imports keep it, v5 imports take it from their contract.
export const LEGACY_CONFIRMABLE: readonly string[] = ["relative_outlier"];

/** Коды находок, которые оператор может подтвердить без изменения значения. */
export function confirmableCodes(report: Pick<ImportReport, "confirmable_codes">): readonly string[] {
  return Array.isArray(report.confirmable_codes) ? report.confirmable_codes : LEGACY_CONFIRMABLE;
}
