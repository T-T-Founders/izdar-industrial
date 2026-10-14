import { bytes } from "./format";
import { ru, type Key } from "./locales/ru";
import { MAX_BYTES } from "./validate-csv";

export type PrecheckProblem = { key: Key; vars?: { size: string } };

/** Structural checks happen in the validators; do not reject locale-specific CSV. */
export function precheckProblem(file: { name: string; size: number }): PrecheckProblem | null {
  if (!/\.(csv|xlsx)$/i.test(file.name) || file.name.includes("/") || file.name.includes("\\")) return { key: "precheck.type" };
  if (file.size === 0) return { key: "precheck.empty" };
  if (file.size > MAX_BYTES) return { key: "precheck.size", vars: { size: bytes(file.size) } };
  return null;
}

/** Russian message for callers without a translator. */
export function precheckFile(file: { name: string; size: number }): string | null {
  const problem = precheckProblem(file);
  return problem ? ru[problem.key].replace("{size}", problem.vars?.size ?? "") : null;
}
