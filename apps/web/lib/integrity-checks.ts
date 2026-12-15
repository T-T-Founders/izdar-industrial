import type { ImportIntegrity } from "./types";

// Older servers emitted nine checks before adding the two history bindings.
// If either binding is present, the pair is required. Future checks are
// allowed but none may contradict the headline verdict.
const LEGACY = [
  "original_sha256", "facility_binding", "remediation_chain", "canonical_source",
  "summary", "totals", "timeline", "measurements", "findings",
] as const;
const BINDINGS = ["audit_binding", "history_binding"] as const;
export const INTEGRITY_CHECKS = [...LEGACY, ...BINDINGS] as const;

export function validIntegrity(value: unknown): value is ImportIntegrity {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { checks, method, status } = value as Partial<ImportIntegrity>;
  if (!checks || typeof checks !== "object" || Array.isArray(checks)
    || typeof method !== "string" || !method.trim()) return false;
  const required = BINDINGS.some(key => Object.hasOwn(checks, key)) ? INTEGRITY_CHECKS : LEGACY;
  if (!required.every(key => Object.hasOwn(checks, key))) return false;
  const flags = Object.values(checks);
  return flags.every(flag => typeof flag === "boolean")
    && status === (flags.every(Boolean) ? "verified" : "mismatch");
}
