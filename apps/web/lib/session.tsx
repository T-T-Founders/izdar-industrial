"use client";

// Сессия хранится только в памяти (bearer-токен не попадает в localStorage); логика и защита от гонок
// входа/выхода живёт в session-core.ts. Выбранная площадка — в sessionStorage: это не секрет.

import { createContext, useContext, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { dataSource } from "./data-source";
import { EMPTY_SESSION, SessionController, type SessionState } from "./session-core";

interface SessionApi extends SessionState {
  /** "mfa" — пароль принят, нужен второй шаг через verifyMfa. */
  login(email: string, password: string, tenant?: string): Promise<"signed_in" | "mfa">;
  verifyMfa(code: string): Promise<void>;
  /** Смена собственного пароля (обязательна, если user.must_change_password). */
  changePassword(currentPassword: string, newPassword: string): Promise<void>;
  cancelMfa(): void;
  logout(): Promise<void>;
  selectFacility(id: string): void;
  loadFacilities(): Promise<void>;
  /** Выполняет запрос с токеном; 401 завершает сессию, результат другой сессии отбрасывается. */
  withToken<T>(fn: (token: string, signal?: AbortSignal) => Promise<T>): Promise<T>;
}

const SessionContext = createContext<SessionApi | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [controller] = useState(() => new SessionController(dataSource));
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, () => EMPTY_SESSION);
  const value = useMemo<SessionApi>(() => ({
    ...state,
    login: controller.login, verifyMfa: controller.verifyMfa, changePassword: controller.changePassword, cancelMfa: controller.cancelMfa, logout: controller.logout,
    selectFacility: controller.selectFacility, loadFacilities: controller.loadFacilities, withToken: controller.withToken,
  }), [state, controller]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionApi {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("useSession outside SessionProvider");
  return ctx;
}
