"use client";

// Сессия хранится только в памяти React (bearer-токен не попадает в localStorage).
// Выбранная площадка — в sessionStorage: это не секрет и переживает переход между страницами.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { dataSource } from "./data-source";
import { ApiError } from "./errors";
import type { Facility, User } from "./types";

const FACILITY_KEY = "izdar.facility";

interface SessionState {
  user: User | null;
  token: string | null;
  expiresAt: string | null;
  facilities: Facility[];
  facilitiesState: "idle" | "loading" | "ready" | "error";
  facility: Facility | null;
}

interface SessionApi extends SessionState {
  login(email: string, password: string): Promise<void>;
  logout(): Promise<void>;
  selectFacility(id: string): void;
  loadFacilities(): Promise<void>;
  /** Выполняет запрос с токеном; 401 завершает сессию. */
  withToken<T>(fn: (token: string) => Promise<T>): Promise<T>;
}

const SessionContext = createContext<SessionApi | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SessionState>({ user: null, token: null, expiresAt: null, facilities: [], facilitiesState: "idle", facility: null });
  const tokenRef = useRef<string | null>(null);

  const clear = useCallback(() => {
    tokenRef.current = null;
    setState({ user: null, token: null, expiresAt: null, facilities: [], facilitiesState: "idle", facility: null });
  }, []);

  const loadFacilities = useCallback(async () => {
    const token = tokenRef.current;
    if (!token) return;
    setState(s => ({ ...s, facilitiesState: "loading" }));
    try {
      const facilities = await dataSource.facilities(token);
      let saved: string | null = null;
      try { saved = sessionStorage.getItem(FACILITY_KEY); } catch { /* недоступно */ }
      const facility = facilities.find(f => f.id === saved) || facilities[0] || null;
      setState(s => ({ ...s, facilities, facilitiesState: "ready", facility }));
    } catch (e) {
      if (e instanceof ApiError && e.kind === "unauthorized") { clear(); return; }
      setState(s => ({ ...s, facilitiesState: "error" }));
    }
  }, [clear]);

  const login = useCallback(async (email: string, password: string) => {
    const response = await dataSource.login(email, password);
    tokenRef.current = response.access_token;
    setState({ user: response.user, token: response.access_token, expiresAt: response.expires_at, facilities: [], facilitiesState: "idle", facility: null });
  }, []);

  const logout = useCallback(async () => {
    const token = tokenRef.current;
    clear();
    if (token) { try { await dataSource.logout(token); } catch { /* сессия уже закрыта */ } }
  }, [clear]);

  const selectFacility = useCallback((id: string) => {
    setState(s => {
      const facility = s.facilities.find(f => f.id === id) || null;
      try { if (facility) sessionStorage.setItem(FACILITY_KEY, facility.id); } catch { /* недоступно */ }
      return { ...s, facility };
    });
  }, []);

  const withToken = useCallback(async <T,>(fn: (token: string) => Promise<T>): Promise<T> => {
    const token = tokenRef.current;
    if (!token) throw new ApiError(401, "Not authenticated");
    try { return await fn(token); }
    catch (e) { if (e instanceof ApiError && e.kind === "unauthorized") clear(); throw e; }
  }, [clear]);

  useEffect(() => { if (state.token && state.facilitiesState === "idle") void loadFacilities(); }, [state.token, state.facilitiesState, loadFacilities]);

  // Автозавершение по expires_at.
  useEffect(() => {
    if (!state.expiresAt) return;
    const ms = new Date(state.expiresAt).getTime() - Date.now();
    if (!Number.isFinite(ms)) return;
    const timer = setTimeout(clear, Math.max(0, ms));
    return () => clearTimeout(timer);
  }, [state.expiresAt, clear]);

  const value = useMemo<SessionApi>(() => ({ ...state, login, logout, selectFacility, loadFacilities, withToken }), [state, login, logout, selectFacility, loadFacilities, withToken]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionApi {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("useSession outside SessionProvider");
  return ctx;
}
