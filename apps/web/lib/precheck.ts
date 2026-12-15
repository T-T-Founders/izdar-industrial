import type { Lang } from "./i18n";
import { ru, type Key } from "./locales/ru";
import { MAX_BYTES, MAX_ROWS } from "./validate-csv";

export type PrecheckProblem = { key: Key; vars?: { size: string } };

/** Never round a refused file back down to the displayed limit. The
 * canonical workbook can also exceed it without a known converted size. */
export function oversizedFileSize(size?: number, lang: Lang = "ru"): string {
  const mib = 1024 * 1024;
  const shown = ((size ?? MAX_BYTES) / mib).toFixed(1);
  const limit = MAX_BYTES / mib;
  const value = Number(shown) > limit ? shown.replace(".", lang === "en" ? "." : ",") : "> " + limit;
  return value + (lang === "en" ? " MiB" : " МиБ");
}

/** Structural checks happen in the validators; do not reject locale-specific CSV. */
export function precheckProblem(file: { name: string; size: number }): PrecheckProblem | null {
  if (!/\.(csv|xlsx)$/i.test(file.name) || file.name.includes("/") || file.name.includes("\\")) return { key: "precheck.type" };
  if (file.size === 0) return { key: "precheck.empty" };
  if (file.size > MAX_BYTES) return { key: "precheck.size", vars: { size: oversizedFileSize(file.size) } };
  return null;
}

/** Russian message for callers without a translator. */
export function precheckFile(file: { name: string; size: number }): string | null {
  const problem = precheckProblem(file);
  return problem ? ru[problem.key].replace("{size}", problem.vars?.size ?? "") : null;
}

export type TooBig = { kind: "rows" | "size"; name: string; rows?: number; bytes?: number };
export type UploadChoice = { file: File | null; problem?: PrecheckProblem; tooBig?: TooBig };

// Header/title rows that may precede the data. This is just an early
// warning: only the actual parser can count a CSV with quoted newlines.
const HEADER_ROOM = 16;
async function inspect(file: File): Promise<UploadChoice> {
  const problem = precheckProblem(file);
  if (problem?.key === "precheck.size") return { file: null, tooBig: { kind: "size", name: file.name, bytes: file.size } };
  if (problem) return { file: null, problem };
  if (/\.csv$/i.test(file.name)) {
    let text: string;
    try { text = await file.text(); }
    catch { return { file: null, problem: { key: "precheck.read" } }; }
    if (!text.includes('"')) {
      const lines = text.split(/\r\n|\n|\r/).filter(line => line.trim()).length;
      if (lines > MAX_ROWS + HEADER_ROOM) return { file: null, tooBig: { kind: "rows", name: file.name, rows: lines - 1 } };
    }
  }
  return { file };
}

/** A drop and a native picker can race. Never expose the previous file
 * while reading, or let a late result replace a newer selection. */
export function createFilePicker() {
  let sequence = 0;
  return {
    cancel() { sequence++; },
    async pick(file: File, update: (choice: UploadChoice) => void) {
      const current = ++sequence;
      update({ file: null });
      const choice = await inspect(file);
      if (current === sequence) update(choice);
    },
  };
}
