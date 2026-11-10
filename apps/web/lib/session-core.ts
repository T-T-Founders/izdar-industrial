// Состояние сессии без React: так гонки входа/выхода проверяются тестами с управляемыми ответами.
// Каждый запрос привязан к «поколению» сессии (generation). Поколение меняется при входе и при
// завершении сессии; ответ или ошибка, пришедшие уже для другого поколения, игнорируются и не
// трогают состояние новой сессии (в том числе поздний 401 старого токена). AbortController
// отменяет сетевой запрос, но защитой служит именно сверка поколения, а не отмена.

import { challengeExpired, classifyLogin } from "./auth";
import { ApiError } from "./errors";
import type { DataSource, Facility, LoginResponse, MfaChallenge, User } from "./types";

export const FACILITY_KEY = "izdar.facility";
const MAX_TIMER_MS = 2 ** 31 - 1;

export interface SessionState {
  user: User | null;
  token: string | null;
  expiresAt: string | null;
  facilities: Facility[];
  facilitiesState: "idle" | "loading" | "ready" | "error";
  facility: Facility | null;
  /** Ожидается ли второй шаг входа (TOTP или recovery-код). */
  mfaPending: boolean;
}

export const EMPTY_SESSION: SessionState = {
  user: null, token: null, expiresAt: null, facilities: [], facilitiesState: "idle", facility: null, mfaPending: false,
};

/** Запрос или шаг входа относился к сессии, которой уже нет: результат отброшен. */
export class SessionChangedError extends Error {
  constructor() { super("Session changed"); this.name = "SessionChangedError"; }
}

export type SessionSource = Pick<DataSource, "login" | "verifyMfa" | "logout"> & {
  facilities(token: string, signal?: AbortSignal): Promise<Facility[]>;
  changePassword?: DataSource["changePassword"];
};

export interface FacilityStorage {
  read(): string | null;
  write(id: string): void;
  remove(): void;
}

export const browserFacilityStorage: FacilityStorage = {
  read() { try { return sessionStorage.getItem(FACILITY_KEY); } catch { return null; } },
  write(id) { try { sessionStorage.setItem(FACILITY_KEY, id); } catch { /* недоступно */ } },
  remove() { try { sessionStorage.removeItem(FACILITY_KEY); } catch { /* недоступно */ } },
};

export class SessionController {
  private state: SessionState = EMPTY_SESSION;
  private readonly listeners = new Set<() => void>();
  private token: string | null = null;
  // MFA-challenge — одноразовый секрет; как и bearer-токен, живёт только в памяти.
  private challenge: MfaChallenge | null = null;
  /** Меняется при каждом входе и при каждом завершении сессии. */
  private generation = 0;
  /** Меняется при новой попытке входа, отмене MFA и выходе: устаревшие шаги входа не создают сессию. */
  private authAttempt = 0;
  private loadSeq = 0;
  private abort: AbortController | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly source: SessionSource, private readonly storage: FacilityStorage = browserFacilityStorage) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  getSnapshot = (): SessionState => this.state;

  private set(next: SessionState) {
    this.state = next;
    for (const listener of [...this.listeners]) listener();
  }
  private update(change: Partial<SessionState>) { this.set({ ...this.state, ...change }); }

  /** Завершает текущую сессию локально: токен, challenge, таймер и сетевые запросы поколения. */
  clear = () => {
    this.reset();
    this.storage.remove();
  };

  private reset() {
    this.generation++;
    this.token = null;
    this.challenge = null;
    this.abort?.abort();
    this.abort = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.set(EMPTY_SESSION);
  }

  cancelMfa = () => {
    this.authAttempt++;
    this.challenge = null;
    this.update({ mfaPending: false });
  };

  private start(session: LoginResponse) {
    this.reset();
    this.token = session.access_token;
    this.abort = new AbortController();
    const ms = new Date(session.expires_at).getTime() - Date.now();
    if (Number.isFinite(ms)) {
      const generation = this.generation;
      const timer = setTimeout(() => { if (generation === this.generation) this.clear(); }, Math.min(Math.max(0, ms), MAX_TIMER_MS));
      (timer as { unref?: () => void }).unref?.(); // Node (тесты): таймер не удерживает процесс
      this.timer = timer;
    }
    this.set({ ...EMPTY_SESSION, user: session.user, token: session.access_token, expiresAt: session.expires_at });
    // An administrator-chosen password: the API refuses everything but the change until then.
    if (!session.user.must_change_password) void this.loadFacilities();
  }

  /** Смена собственного пароля; после неё открывается обычная работа (площадки загружаются). */
  changePassword = async (currentPassword: string, newPassword: string): Promise<void> => {
    const change = this.source.changePassword;
    if (!change) throw new ApiError(503, "Password change is not available");
    const result = await this.withToken(token => change(token, currentPassword, newPassword));
    this.update({ user: result.user });
    void this.loadFacilities();
  };

  login = async (email: string, password: string, tenant?: string): Promise<"signed_in" | "mfa"> => {
    const attempt = ++this.authAttempt;
    const step = classifyLogin(await this.source.login(email, password, tenant));
    if (attempt !== this.authAttempt) throw new SessionChangedError();
    if (step.kind === "mfa") {
      this.challenge = step.challenge;
      this.update({ mfaPending: true });
      return "mfa";
    }
    this.start(step.session);
    return "signed_in";
  };

  verifyMfa = async (code: string): Promise<void> => {
    const challenge = this.challenge;
    if (!challenge || challengeExpired(challenge)) {
      this.cancelMfa();
      throw new ApiError(401, "Invalid or expired MFA challenge");
    }
    const attempt = ++this.authAttempt;
    const step = classifyLogin(await this.source.verifyMfa(challenge.mfa_token, code));
    if (attempt !== this.authAttempt) throw new SessionChangedError();
    if (step.kind !== "session") throw new ApiError(502, "");
    this.start(step.session);
  };

  logout = async (): Promise<void> => {
    const token = this.token;
    this.authAttempt++;
    this.clear();
    if (token) { try { await this.source.logout(token); } catch { /* сессия уже закрыта */ } }
  };

  selectFacility = (id: string) => {
    const facility = this.state.facilities.find(f => f.id === id) || null;
    if (facility) this.storage.write(facility.id);
    this.update({ facility });
  };

  loadFacilities = async (): Promise<void> => {
    const token = this.token, generation = this.generation, signal = this.abort?.signal;
    if (!token) return;
    const seq = ++this.loadSeq;
    this.update({ facilitiesState: "loading" });
    const current = () => generation === this.generation && seq === this.loadSeq;
    try {
      const facilities = await this.source.facilities(token, signal);
      if (!current()) return;
      const saved = this.storage.read();
      const facility = facilities.find(f => f.id === saved) || facilities[0] || null;
      this.update({ facilities, facilitiesState: "ready", facility });
    } catch (e) {
      // Ошибка запроса старой сессии (в том числе 401) не должна завершать новую.
      if (generation !== this.generation) return;
      if (e instanceof ApiError && e.kind === "unauthorized") { this.clear(); return; }
      if (seq === this.loadSeq) this.update({ facilitiesState: "error" });
    }
  };

  /** Выполняет запрос с токеном; 401 завершает сессию. Результат другой сессии не возвращается. */
  withToken = async <T>(fn: (token: string, signal?: AbortSignal) => Promise<T>): Promise<T> => {
    const token = this.token, generation = this.generation, signal = this.abort?.signal;
    if (!token) throw new ApiError(401, "Not authenticated");
    let result: T;
    try { result = await fn(token, signal); }
    catch (e) {
      if (generation !== this.generation) throw new SessionChangedError();
      if (e instanceof ApiError && e.kind === "unauthorized") this.clear();
      throw e;
    }
    if (generation !== this.generation) throw new SessionChangedError();
    return result;
  };
}
