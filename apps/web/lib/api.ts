import { ApiError } from "./errors";
import type { AuditPage, DataSource, EvidenceManifest, Facility, FacilityHistory, ImportComparison, ImportListItem, ImportReport, IntegrityReport, LoginResponse, Page, RemediationRequest, User } from "./types";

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

async function request<T>(path: string, init: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(API_BASE + path, init);
  } catch {
    throw new ApiError(0, "network");
  }
  if (!response.ok) throw await parseError(response);
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

/** Загрузка через XHR ради прогресса отправки; fetch не отдаёт upload progress. */
function uploadWithProgress(path: string, token: string, form: FormData, onProgress?: (fraction: number) => void): Promise<ImportReport> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", API_BASE + path);
    xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.upload.onprogress = e => { if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total); };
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
  login: (email, password) =>
    request<LoginResponse>("/api/v1/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password }) }),
  me: token => request<User>("/api/v1/auth/me", { headers: authHeaders(token) }),
  logout: token => request<void>("/api/v1/auth/logout", { method: "POST", headers: authHeaders(token) }),
  facilities: token => request<Facility[]>("/api/v1/facilities", { headers: authHeaders(token) }),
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
    let response: Response;
    try { response = await fetch(API_BASE + `/api/v1/imports/${encodeURIComponent(id)}/export?format=${format}`, { headers: authHeaders(token) }); }
    catch { throw new ApiError(0, "network"); }
    if (!response.ok) throw await parseError(response);
    return response.blob();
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
  getEvidence: (token, id) => request<EvidenceManifest>(`/api/v1/imports/${encodeURIComponent(id)}/evidence`, { headers: authHeaders(token) }),
  facilityAnalytics: (token, id, limit) => request<FacilityHistory>(`/api/v1/facilities/${encodeURIComponent(id)}/analytics?limit=${limit}`, { headers: authHeaders(token) }),
  compareImports: (token, baseId, againstId) => request<ImportComparison>(
    `/api/v1/imports/${encodeURIComponent(baseId)}/compare?against=${encodeURIComponent(againstId)}`,
    { headers: authHeaders(token) },
  ),
  audit: (token, limit, offset) => request<AuditPage>(`/api/v1/audit?limit=${limit}&offset=${offset}`, { headers: authHeaders(token) })
};
