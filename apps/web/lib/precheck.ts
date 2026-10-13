import { bytes } from "./format";
import { MAX_BYTES } from "./validate-csv";

/** Проверка до отправки: имя и размер. Содержимое проверяет сервер. */
export function precheckFile(file: { name: string; size: number }): string | null {
  if (!file.name.toLowerCase().endsWith(".csv")) return "Нужен файл .csv";
  if (file.size === 0) return "Файл пустой";
  if (file.size > MAX_BYTES) return `Файл ${bytes(file.size)} превышает 2 МиБ`;
  return null;
}
