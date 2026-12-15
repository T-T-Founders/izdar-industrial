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

// Filenames, facility codes, row numbers and even a single literal (1e-5000)
// can contain "5000". Only actual limit refusals should suggest splitting.
export function uploadLimit(error: unknown): "rows" | "size" | null {
  if (!(error instanceof ApiError) || error.kind !== "validation") return null;
  if (error.status === 413) return "size";
  switch (error.message) {
    case "Максимум 5000 строк на один импорт": return "rows";
    case "Размер файла превышает 2 МиБ":
    case "Не удалось прочитать XLSX: Canonical XLSX table exceeds 2 MiB": return "size";
    default: return null;
  }
}

export const SECURE_UPLOAD_REQUIRED = "File verification requires HTTPS or localhost";
export const FILE_HASH_UNAVAILABLE = "Could not fingerprint the selected file";
export const STALE_OUTPUT = "The reviewed snapshot changed; reload the import before verification or export";
export const isStaleOutput = (e: unknown) =>
  e instanceof ApiError && e.status === 409 && e.message === STALE_OUTPUT;

export const STALE_CORRECTION = "Correction history changed; reload the import before saving";
export const isStaleCorrection = (e: unknown) =>
  e instanceof ApiError && e.status === 409 && e.message === STALE_CORRECTION;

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

// The API uses the same English refusal for uploads and remediations.
// Keep its source row labels, literal text and omitted count in all locales.
const API_LITERAL_ERRORS = [
  [/^A value cannot be represented as a number \(it would become 0 or infinity\): (row \d+: .+?)(?: \(\+(\d+) more\))?\. Correct the value or send it as text for review\.$/,
    "err.valueLossy", "err.correctionLossy"],
  [/^A value is too close to a range bound: its exact decimal and its rounded number are checked differently: (row \d+: .+?)(?: \(\+(\d+) more\))?\. Correct the value and upload the file again\.$/,
    "err.valueRange", "err.correctionRange"],
] as const;

function valueLiteralError(message: string, t: Translate, upload: boolean): string | null {
  for (const [pattern, fileKey, correctionKey] of API_LITERAL_ERRORS) {
    const match = pattern.exec(message);
    if (!match) continue;
    const rows = match[1].replace(/row (\d+):/g, (_, n) => t("err.valueRow", { n }) + ":") +
      (match[2] ? " (" + t("err.valueMore", { n: match[2] }) + ")" : "");
    return upload ? t(fileKey, { rows }) : t(correctionKey, { value: rows });
  }
  // The local validator uses Russian refusals and distinct correction messages.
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
    if (context === "import" && (e.kind === "network" || e.kind === "timeout" || e.status === 502)) {
      return t("upload.unconfirmed");
    }
    switch (e.kind) {
      case "network": return t("err.network");
      case "unauthorized": return t(context === "login" ? "err.loginFailed" : context === "mfa" ? "err.mfaFailed" : "err.sessionExpired");
      case "forbidden": return t("err.forbidden");
      case "not_found": return t("err.notFound");
      // 409 is also the answer of every action blocked by a failed integrity check.
      case "conflict": {
        if (isStaleCorrection(e)) return t("err.staleCorrection");
        if (isStaleOutput(e)) return t("err.staleOutput");
        if (e.message.startsWith("Import history does not match the new snapshot.")) return t("err.integrity");
        // Import refused because the facility history it is screened against is damaged: keep the ids and files.
        const history = /fail their integrity check - ([\s\S]+?)\. Resolve them/.exec(e.message);
        if (history) return t("err.historyDamaged", { detail: history[1] });
        return /integrity/i.test(e.message) ? t("err.integrity") : t("err.conflict");
      }
      // Login/MFA 422 is a malformed field (e.g. control characters in the email), not a wrong password.
      case "validation": {
        if (context === "login" || context === "mfa") return t("err.inputInvalid");
        if (context === "import" && e.message === SECURE_UPLOAD_REQUIRED) return t("upload.secureContext");
        if (context === "import" && e.message === FILE_HASH_UNAVAILABLE) return t("upload.fingerprint");
        const literal = valueLiteralError(e.message, t, context === "import");
        if (literal) return literal;
        const profiled = profileError(e.message, t);
        if (profiled) return profiled;
        const still = /would still have errors: (.+)$/.exec(e.message);
        return still ? t("err.replacementStillInvalid", { codes: still[1] }) : e.message || t("err.validation");
      }
      case "timeout": return t("err.timeout");
      case "throttled": return e.retryAfterSeconds ? t("err.throttledIn", { s: e.retryAfterSeconds }) : t("err.throttled");
      case "unavailable": return e.retryAfterSeconds ? t("err.unavailableIn", { s: e.retryAfterSeconds }) : t("err.unavailable");
      default: return e.message || t("err.generic");
    }
  }
  if (e instanceof Error && e.message) return e.message;
  return t("err.generic");
}
