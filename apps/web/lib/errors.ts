import { ru, type Key } from "./locales/ru";

type Translate = (key: Key, vars?: Record<string, string | number>) => string;
const ruTranslate: Translate = (key, vars) => vars ? ru[key].replace(/\{(\w+)\}/g, (m, name) => (name in vars ? String(vars[name]) : m)) : ru[key];

export type ApiErrorKind =
  | "network"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "validation"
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
  if (status === 429) return "throttled";
  if (status === 503) return "unavailable";
  return "unknown";
}

/** Short user-facing message by error kind; Russian unless a translator is passed. */
export function describeError(e: unknown, context: "login" | "import" | "load" = "load", t: Translate = ruTranslate): string {
  if (e instanceof ApiError) {
    switch (e.kind) {
      case "network": return t("err.network");
      case "unauthorized": return t(context === "login" ? "err.loginFailed" : "err.sessionExpired");
      case "forbidden": return t("err.forbidden");
      case "not_found": return t("err.notFound");
      case "conflict": return t("err.conflict");
      case "validation": return e.message || t("err.validation");
      case "throttled": return e.retryAfterSeconds ? t("err.throttledIn", { s: e.retryAfterSeconds }) : t("err.throttled");
      case "unavailable": return t("err.unavailable");
      default: return e.message || t("err.generic");
    }
  }
  if (e instanceof Error && e.message) return e.message;
  return t("err.generic");
}
