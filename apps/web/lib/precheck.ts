import { bytes } from "./format";
import { MAX_BYTES } from "./validate-csv";

/** Structural checks happen in the validators; do not reject locale-specific CSV. */
export function precheckFile(file: { name: string; size: number }): string | null {
  if (!/\.(csv|xlsx)$/i.test(file.name) || file.name.includes("/") || file.name.includes("\\")) return "Нужен файл .csv или .xlsx";
  if (file.size === 0) return "Файл пустой";
  if (file.size > MAX_BYTES) return `Файл ${bytes(file.size)} превышает 2 МиБ`;
  return null;
}
