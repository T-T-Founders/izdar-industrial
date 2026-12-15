// Разбор ответа /auth/login. Любая форма, кроме сессии или MFA-challenge,
// — ошибка: тихо «успешный» вход без токена оставлял пользователя на экране входа.

import { ApiError } from "./errors";
import type { LoginResponse, LoginResult, MfaChallenge } from "./types";

export type LoginStep = { kind: "session"; session: LoginResponse } | { kind: "mfa"; challenge: MfaChallenge };

const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;

export function classifyLogin(response: LoginResult | null | undefined): LoginStep {
  const r = response as Partial<LoginResponse & MfaChallenge> | null | undefined;
  // An invalid expiration would otherwise install a session with no expiry
  // timer. A challenge must never also carry a usable session.
  if (!r || !nonEmpty(r.expires_at) || !Number.isFinite(Date.parse(r.expires_at))) throw new ApiError(502, "");
  if (r.mfa_required === true && nonEmpty(r.mfa_token) && r.access_token === undefined && r.user === undefined) {
    return { kind: "mfa", challenge: r as MfaChallenge };
  }
  if (r.mfa_required === undefined && r.mfa_token === undefined && r.token_type === "bearer" && nonEmpty(r.access_token)
    && r.user && nonEmpty(r.user.id) && nonEmpty(r.user.tenant_id) && nonEmpty(r.user.email)
    && ["admin", "engineer", "auditor"].includes(r.user.role)) {
    return { kind: "session", session: r as LoginResponse };
  }
  throw new ApiError(502, "");
}

const TENANT_SLUG = /^[a-z0-9-]{3,64}$/;

/** Поле «Организация»: undefined — не указана, null — некорректна, иначе slug как его ждёт API. */
export function normalizeTenant(value: string): string | undefined | null {
  const slug = value.trim().toLowerCase();
  if (!slug) return undefined;
  return TENANT_SLUG.test(slug) ? slug : null;
}

export function challengeExpired(challenge: MfaChallenge, now = Date.now()): boolean {
  const at = new Date(challenge.expires_at).getTime();
  return !Number.isFinite(at) || at <= now;
}
