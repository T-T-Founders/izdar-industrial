// Ручная проверка целостности (кнопка «Проверить файл») авторитетнее вердикта, пришедшего с отчётом:
// красный результат блокирует правку и экспорт, а ошибка повторной проверки не оставляет прежний «зелёный».
import type { ImportIntegrity, IntegrityReport } from "./types";

export type Verdict =
  | { state: "idle" }
  | { state: "checking" }
  | { state: "done"; report: IntegrityReport }
  | { state: "failed" };

export interface Gate {
  blocked: boolean;
  /** mismatch — проверка не пройдена; unknown — проверка идёт или не удалась, статус неизвестен. */
  reason: null | "mismatch" | "unknown";
  /** Проверки, по которым строится список непройденных (последний известный вердикт). */
  checks: Record<string, boolean>;
}

/** Legacy responses may omit the verdict. An explicit failed check is never green. */
export function integrityFailed(stored: ImportIntegrity | undefined): boolean {
  return stored !== undefined && (stored?.status !== "verified" ||
    Object.values(stored.checks ?? {}).some(ok => ok !== true));
}

export function integrityGate(stored: ImportIntegrity | undefined, verdict: Verdict, stale = false): Gate {
  const storedChecks = stored?.checks ?? {};
  if (stale || verdict.state === "checking" || verdict.state === "failed") return { blocked: true, reason: "unknown", checks: storedChecks };
  const storedBad = integrityFailed(stored);
  const manualBad = verdict.state === "done" && integrityFailed(verdict.report);
  if (storedBad || manualBad) return { blocked: true, reason: "mismatch", checks: manualBad && verdict.state === "done" ? verdict.report.checks : storedChecks };
  return { blocked: false, reason: null, checks: verdict.state === "done" ? verdict.report.checks : storedChecks };
}

/** Выполняет проверку; любая ошибка (500, 503, сеть, 404) — это «не проверено», а не прежний результат. */
export async function runVerification(fetchVerdict: () => Promise<IntegrityReport>): Promise<Verdict> {
  try { return { state: "done", report: await fetchVerdict() }; }
  catch { return { state: "failed" }; }
}

/**
 * Request generation for manual verification. Every started check takes a ticket; `invalidate()` (navigation to
 * another import, a reloaded report, a newer check) makes all earlier tickets stale, so a late response is discarded
 * instead of being shown as the verdict of a different file.
 */
export function createVerificationGuard() {
  let generation = 0;
  return {
    invalidate(): void { generation += 1; },
    begin(): () => boolean { const ticket = ++generation; return () => ticket === generation; },
  };
}

/** Runs a check and publishes the result only if it is still the current one. Returns whether it was applied. */
export async function verifyGuarded(
  guard: ReturnType<typeof createVerificationGuard>,
  fetchVerdict: () => Promise<IntegrityReport>,
  setVerdict: (v: Verdict) => void,
): Promise<boolean> {
  const isCurrent = guard.begin();
  setVerdict({ state: "checking" });
  const result = await runVerification(fetchVerdict);
  if (!isCurrent()) return false;
  setVerdict(result);
  return true;
}
