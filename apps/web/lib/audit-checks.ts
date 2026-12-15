import type { AuditIntegrity, AuditPage } from "./types";

const verdict = (value: unknown) => value === "verified" || value === "mismatch";
const count = (value: number) => Number.isSafeInteger(value) && value >= 0;
const digest = (value: string) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const genesis = "0".repeat(64);
const fields = ["imports_without_event", "events_without_import", "events_not_matching_import", "duplicated_events"] as const;

/** Validate the receipt, not the chain itself: only the server replays the whole tenant log. */
export function validAuditReceipt(value: unknown, tenantId?: string): value is AuditIntegrity {
  const check = value as AuditIntegrity;
  if (!check || typeof check.tenant_id !== "string" || !check.tenant_id ||
      (tenantId !== undefined && tenantId !== check.tenant_id) || !verdict(check.status) ||
      !count(check.events) || !count(check.head_sequence) || typeof check.head_hash !== "string" ||
      check.method !== "audit-chain-v1" || typeof check.disclaimer !== "string") return false;
  const chain = check.chain_status ?? check.status;
  if (chain === "verified") {
    if (check.failure !== null || check.events !== check.head_sequence || !digest(check.head_hash) ||
        (check.events === 0 && check.head_hash !== genesis)) return false;
  } else if (!check.failure || typeof check.failure.reason !== "string" ||
      (check.failure.sequence !== null && !Number.isSafeInteger(check.failure.sequence))) return false;

  // Older servers reported only the hash chain. Never blend half of a new
  // receipt with that older contract, or trust the aggregate flag alone.
  const binding = check.import_binding;
  if (binding === undefined && check.chain_status === undefined) return true;
  if (!binding || !verdict(check.chain_status) || !verdict(binding.status) || !count(binding.imports)) return false;
  let problems = false;
  for (const key of fields) {
    const sample = binding[key];
    if (!sample || !count(sample.count) || !Array.isArray(sample.ids) ||
        sample.ids.length > sample.count || !sample.ids.every(id => typeof id === "string")) return false;
    problems ||= sample.count !== 0;
  }
  if ((binding.status === "mismatch") !== problems) return false;
  const verified = chain === "verified" && !problems;
  return (check.status === "verified") === verified && (!verified || binding.imports <= check.events);
}

export function validAuditPage(value: unknown, limit: number, offset: number): value is AuditPage {
  const page = value as AuditPage;
  return !!page && page.limit === limit && page.offset === offset &&
    Array.isArray(page.items) && page.items.length <= limit && page.items.every(item =>
      item && typeof item.id === "string" && typeof item.action === "string" &&
      (item.actor_user_id === null || typeof item.actor_user_id === "string") &&
      item.metadata !== null && typeof item.metadata === "object" && !Array.isArray(item.metadata) &&
      typeof item.happened_at === "string" && Number.isFinite(Date.parse(item.happened_at)) &&
      Number.isSafeInteger(item.sequence) && typeof item.event_hash === "string" &&
      typeof item.previous_hash === "string" && (item.in_chain === undefined || typeof item.in_chain === "boolean"));
}

/** A separate page request may have seen a later append. Do not show a green
 * receipt beside it. This checks only the visible links, not every event. */
export function matchesAuditPage(page: AuditPage, check: AuditIntegrity) {
  const { items, offset, limit } = page;
  const first = check.head_sequence - offset;
  if (items.length !== Math.max(0, Math.min(first, limit))) return false;
  return items.every((item, i) => item.sequence === first - i && item.in_chain !== false &&
    digest(item.event_hash) && digest(item.previous_hash) &&
    (offset + i !== 0 || item.event_hash === check.head_hash) &&
    (i === 0 || items[i - 1].previous_hash === item.event_hash) &&
    (item.sequence !== 1 || item.previous_hash === genesis));
}
