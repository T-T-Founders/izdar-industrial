import type { RemediationResult } from "./types";

/** Коды ошибок, которые остаются в строке после записанного решения (пусто — строка пригодна). */
export function remainingErrorCodes(result: RemediationResult | undefined): string[] {
  if (!result || result.row_quality !== "error") return [];
  return [...new Set(result.remaining_errors.map(e => e.code))];
}
