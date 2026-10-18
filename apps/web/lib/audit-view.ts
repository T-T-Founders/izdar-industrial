import type { Key } from "./locales/ru";
import { ru } from "./locales/ru";
import type { AuditEvent } from "./types";

/** Ключ подписи действия; подтверждение аномалии (confirm) — не исправление. null — действие неизвестно. */
export function auditActionKey(event: Pick<AuditEvent, "action" | "metadata">): Key | null {
  if (event.action === "import.row_remediated" && event.metadata.kind === "confirm") return "audit.a.import.row_confirmed";
  const key = ("audit.a." + event.action) as Key;
  return key in ru ? key : null;
}

const MAX_PAIRS = 6, MAX_VALUE = 80;

/** Ключевые скалярные поля metadata для таблицы аудита; объекты и массивы не выводятся. */
export function metadataPairs(metadata: Record<string, unknown>): [string, string][] {
  const pairs: [string, string][] = [];
  for (const [key, value] of Object.entries(metadata ?? {})) {
    if (pairs.length >= MAX_PAIRS) break;
    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") continue;
    const text = String(value);
    pairs.push([key, text.length > MAX_VALUE ? text.slice(0, MAX_VALUE) + "…" : text]);
  }
  return pairs;
}
