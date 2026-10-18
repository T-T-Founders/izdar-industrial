import { ru, type Key } from "./locales/ru";
import { LOSSY_CORRECTION, LOSSY_FILE, RANGE_CORRECTION, RANGE_FILE } from "./value-literals";
import { MESSAGES as PROFILE_MESSAGES } from "./input-profile";

type Translate = (key: Key, vars?: Record<string, string | number>) => string;
const ruTranslate: Translate = (key, vars) => vars ? ru[key].replace(/\{(\w+)\}/g, (m, name) => (name in vars ? String(vars[name]) : m)) : ru[key];

export type ApiErrorKind =
  | "network"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "validation"
  | "timeout"
  | "throttled"
  | "unavailable"
  | "unknown";

export class ApiError extends Error {
  readonly status: number;
  readonly kind: ApiErrorKind;
  readonly retryAfterSeconds?: number;
  constructor(status: number, message: string, retryAfterSeconds?: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.kind = kindOf(status);
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function kindOf(status: number): ApiErrorKind {
  if (status === 0) return "network";
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 409) return "conflict";
  if (status === 422 || status === 400 || status === 413) return "validation";
  if (status === 408) return "timeout";
  if (status === 429) return "throttled";
  if (status === 503) return "unavailable";
  return "unknown";
}

/** The Russian value-literal refusals of value-literals.ts (whole file or correction) in the UI language, else null. */
function valueLiteralError(message: string, t: Translate): string | null {
  const correction = [[LOSSY_CORRECTION, "err.correctionLossy"], [RANGE_CORRECTION, "err.correctionRange"]] as const;
  for (const [prefix, key] of correction) if (message.startsWith(prefix)) return t(key, { value: message.slice(prefix.length) });
  const file = [[LOSSY_FILE, "err.valueLossy"], [RANGE_FILE, "err.valueRange"]] as const;
  for (const [prefix, key] of file) {
    const m = message.startsWith(prefix) ? /^(.+?)(?: \(и ещё (\d+)\))?\. Исправьте значение в файле и загрузите его снова\.$/.exec(message.slice(prefix.length)) : null;
    if (!m) continue;
    const rows = m[1].replace(/строка (\d+)/g, (_, n) => t("err.valueRow", { n })) + (m[2] ? " (" + t("err.valueMore", { n: m[2] }) + ")" : "");
    return t(key, { rows });
  }
  return null;
}

// The accepted input profile's Russian refusals (input-profile.ts, the same text on API, Desktop and Web):
// each template becomes a pattern whose {placeholders} are passed on to the "err.profile.<code>" text.
const PROFILE_ERRORS = Object.entries(PROFILE_MESSAGES).map(([code, template]) => {
  const names: string[] = [];
  const source = template.split(/(\{\w+\})/).map(part => {
    const name = /^\{(\w+)\}$/.exec(part)?.[1];
    if (name) { names.push(name); return "(.+?)"; }
    return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }).join("");
  return { key: ("err.profile." + code) as Key, pattern: new RegExp("^" + source + "$"), names };
});
/** A refusal of the accepted input profile in the UI language, else null. */
export function profileError(message: string, t: Translate = ruTranslate): string | null {
  for (const { key, pattern, names } of PROFILE_ERRORS) {
    const m = pattern.exec(message);
    if (m) return t(key, Object.fromEntries(names.map((name, i) => [name, m[i + 1]])));
  }
  return null;
}

/** Short user-facing message by error kind; Russian unless a translator is passed. */
export function describeError(e: unknown, context: "login" | "mfa" | "import" | "load" = "load", t: Translate = ruTranslate): string {
  if (e instanceof ApiError) {
    switch (e.kind) {
      case "network": return t("err.network");
      case "unauthorized": return t(context === "login" ? "err.loginFailed" : context === "mfa" ? "err.mfaFailed" : "err.sessionExpired");
      case "forbidden": return t("err.forbidden");
      case "not_found": return t("err.notFound");
      // 409 is also the answer of every action blocked by a failed integrity check.
      case "conflict": {
        // Import refused because the facility history it is screened against is damaged: keep the ids and files.
        const history = /fail their integrity check - ([\s\S]+?)\. Resolve them/.exec(e.message);
        if (history) return t("err.historyDamaged", { detail: history[1] });
        return /integrity/i.test(e.message) ? t("err.integrity") : t("err.conflict");
      }
      // Login/MFA 422 is a malformed field (e.g. control characters in the email), not a wrong password.
      case "validation": {
        if (context === "login" || context === "mfa") return t("err.inputInvalid");
        const literal = valueLiteralError(e.message, t);
        if (literal) return literal;
        const profiled = profileError(e.message, t);
        if (profiled) return profiled;
        const still = /would still have errors: (.+)$/.exec(e.message);
        return still ? t("err.replacementStillInvalid", { codes: still[1] }) : e.message || t("err.validation");
      }
      case "timeout": return t("err.timeout");
      case "throttled": return e.retryAfterSeconds ? t("err.throttledIn", { s: e.retryAfterSeconds }) : t("err.throttled");
      case "unavailable": return t("err.unavailable");
      default: return e.message || t("err.generic");
    }
  }
  if (e instanceof Error && e.message) return e.message;
  return t("err.generic");
}
