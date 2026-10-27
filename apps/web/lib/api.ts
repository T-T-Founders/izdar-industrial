import { ApiError } from "./errors";
import type { AuditIntegrity, AuditPage, DataSource, EvidenceManifest, Facility, FacilityHistory, ImportComparison, ImportListItem, ImportReport, IntegrityReport, LoginResponse, LoginResult, Page, RemediationRequest, User } from "./types";

export const API_BASE = (process.env.NEXT_PUBLIC_API_BASE_URL || "http://localhost:8000").replace(/\/$/, "");

function authHeaders(token: string): HeadersInit {
  return { Authorization: `Bearer ${token}` };
}

async function parseError(response: Response): Promise<ApiError> {
  let message = "";
  try {
    const body = await response.json();
    message = typeof body?.detail === "string" ? body.detail : Array.isArray(body?.detail) ? body.detail.map((d: { msg?: string }) => d.msg).filter(Boolean).join("; ") : "";
  } catch { /* тело не JSON */ }
  const retry = response.headers.get("Retry-After");
  return new ApiError(response.status, message, retry ? Number(retry) : undefined);
}

/** Ожидание ответа сервера; изменяемый объект, чтобы тест мог укоротить срок. */
export const requestTimeout = { ms: 30_000, uploadMs: 120_000 };

/** Весь обмен (заголовки и тело) укладывается в срок; исходный signal вызывающего тоже отменяет запрос. */
async function withTimeout<T>(outer: AbortSignal | null | undefined, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, requestTimeout.ms);
  const forward = () => controller.abort();
  if (outer?.aborted) controller.abort(); else outer?.addEventListener("abort", forward, { once: true });
  try { return await run(controller.signal); }
  catch (error) {
    if (timedOut) throw new ApiError(408, "timeout");
    throw error;
  } finally { clearTimeout(timer); outer?.removeEventListener("abort", forward); }
}

async function request<T>(path: string, init: RequestInit): Promise<T> {
  return withTimeout(init.signal, async signal => {
    let response: Response;
    try {
      response = await fetch(API_BASE + path, { ...init, signal });
    } catch {
      throw new ApiError(0, "network");
    }
    if (!response.ok) throw await parseError(response);
    if (response.status === 204) return undefined as T;
    try { return (await response.json()) as T; }
    catch { throw new ApiError(signal.aborted ? 0 : 502, "invalid response"); }
  });
}

/** Загрузка через XHR ради прогресса отправки; fetch не отдаёт upload progress. */
function uploadWithProgress(path: string, token: string, form: FormData, onProgress?: (fraction: number) => void): Promise<ImportReport> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", API_BASE + path);
    xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.upload.onprogress = e => { if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total); };
    xhr.timeout = requestTimeout.uploadMs;
    xhr.ontimeout = () => reject(new ApiError(408, "timeout"));
    xhr.onerror = () => reject(new ApiError(0, "network"));
    xhr.onload = () => {
      let body: unknown = null;
      try { body = JSON.parse(xhr.responseText); } catch { /* пусто */ }
      if (xhr.status >= 200 && xhr.status < 300) { resolve(body as ImportReport); return; }
      const detail = (body as { detail?: unknown })?.detail;
      const message = typeof detail === "string" ? detail : "";
      const retry = xhr.getResponseHeader("Retry-After");
      reject(new ApiError(xhr.status, message, retry ? Number(retry) : undefined));
    };
    xhr.send(form);
  });
}

export const liveApi: DataSource = {
  mode: "live",
  login: (email, password, tenant) =>
    request<LoginResult>("/api/v1/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(tenant ? { email, password, tenant } : { email, password }) }),
  verifyMfa: (mfaToken, code) =>
    request<LoginResponse>("/api/v1/auth/mfa/verify", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mfa_token: mfaToken, code }) }),
  me: token => request<User>("/api/v1/auth/me", { headers: authHeaders(token) }),
  logout: token => request<void>("/api/v1/auth/logout", { method: "POST", headers: authHeaders(token) }),
  facilities: (token, signal) => request<Facility[]>("/api/v1/facilities", { headers: authHeaders(token), signal }),
  createImport: (token, facilityId, file, onProgress) => {
    const form = new FormData();
    form.append("facility_id", facilityId);
    form.append("file", file);
    return uploadWithProgress("/api/v1/imports", token, form, onProgress);
  },
  createTelemetry: (token, input) => request<ImportReport>("/api/v1/imports/telemetry", {
    method: "POST", headers: { ...authHeaders(token), "Content-Type": "application/json" }, body: JSON.stringify(input),
  }),
  async exportPek(token, id, format) {
    return withTimeout(null, async signal => {
      let response: Response;
      try { response = await fetch(API_BASE + `/api/v1/imports/${encodeURIComponent(id)}/export?format=${format}`, { headers: authHeaders(token), signal }); }
      catch { throw new ApiError(0, "network"); }
      if (!response.ok) throw await parseError(response);
      return response.blob();
    });
  },
  listImports: (token, limit, offset, facilityId) =>
    request<Page<ImportListItem>>(
      `/api/v1/imports?limit=${limit}&offset=${offset}${facilityId ? `&facility_id=${encodeURIComponent(facilityId)}` : ""}`,
      { headers: authHeaders(token) },
    ),
  getImport: (token, id) => request<ImportReport>(`/api/v1/imports/${encodeURIComponent(id)}`, { headers: authHeaders(token) }),
  remediateImport: (token, id, input) => request<ImportReport>(
    `/api/v1/imports/${encodeURIComponent(id)}/remediations`,
    { method: "POST", headers: { ...authHeaders(token), "Content-Type": "application/json" }, body: JSON.stringify(input) },
  ),
  getIntegrity: (token, id) => request<IntegrityReport>(`/api/v1/imports/${encodeURIComponent(id)}/integrity`, { headers: authHeaders(token) }),
  async getEvidence(token, id) {
    // The manifest digest is over the server's canonical JSON (integral floats stay "4.0").
    // Parsing and stringifying again writes 4, so the saved file must be these exact bytes.
    return withTimeout(null, async signal => {
      let response: Response;
      try {
        response = await fetch(API_BASE + `/api/v1/imports/${encodeURIComponent(id)}/evidence`, { headers: authHeaders(token), signal });
      } catch {
        throw new ApiError(0, "network");
      }
      if (!response.ok) throw await parseError(response);
      const raw = await response.text();
      try {
        const parsed = JSON.parse(raw) as EvidenceManifest;
        return { ...parsed, raw };
      } catch {
        throw new ApiError(signal.aborted ? 0 : 502, "invalid response");
      }
    });
  },
  facilityAnalytics: (token, id, limit) => request<FacilityHistory>(`/api/v1/facilities/${encodeURIComponent(id)}/analytics?limit=${limit}`, { headers: authHeaders(token) }),
  compareImports: (token, baseId, againstId) => request<ImportComparison>(
    `/api/v1/imports/${encodeURIComponent(baseId)}/compare?against=${encodeURIComponent(againstId)}`,
    { headers: authHeaders(token) },
  ),
  audit: (token, limit, offset) => request<AuditPage>(`/api/v1/audit?limit=${limit}&offset=${offset}`, { headers: authHeaders(token) }),
  auditIntegrity: token => request<AuditIntegrity>("/api/v1/audit/integrity", { headers: authHeaders(token) })
};
