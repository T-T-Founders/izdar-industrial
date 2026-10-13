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

/** Короткое русское сообщение для пользователя по типу ошибки. */
export function describeError(e: unknown, context: "login" | "import" | "load" = "load"): string {
  if (e instanceof ApiError) {
    switch (e.kind) {
      case "network": return "API недоступен";
      case "unauthorized": return context === "login" ? "Неверный email или пароль" : "Сессия истекла";
      case "forbidden": return "Нет доступа";
      case "not_found": return "Не найдено";
      case "conflict": return "Такой файл уже загружен для этой площадки";
      case "validation": return e.message || "Файл не прошёл проверку формата";
      case "throttled": return e.retryAfterSeconds ? `Слишком много попыток. Повторите через ${e.retryAfterSeconds} с` : "Слишком много попыток";
      case "unavailable": return "Сервис не настроен";
      default: return e.message || "Ошибка запроса";
    }
  }
  if (e instanceof Error && e.message) return e.message;
  return "Ошибка";
}
