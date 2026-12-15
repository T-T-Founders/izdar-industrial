import { ApiError, FILE_HASH_UNAVAILABLE, SECURE_UPLOAD_REQUIRED, isStaleOutput, STALE_OUTPUT } from "./errors";
import { sha256Hex } from "./sha256";
import contract from "../../../data/data-contract.json";
import { validComparison, validHistory } from "./analytics-checks";
import { validAuditPage, validAuditReceipt } from "./audit-checks";
import { validIntegrity } from "./integrity-checks";
import { completeReport, validImportPage, validOverview } from "./import-checks";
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

async function request<T>(path: string, init: RequestInit, decode?: (response: Response) => Promise<T>): Promise<T> {
  return withTimeout(init.signal, async signal => {
    let response: Response;
    try {
      response = await fetch(API_BASE + path, { ...init, signal });
    } catch {
      throw new ApiError(0, "network");
    }
    if (!response.ok) throw await parseError(response);
    // Only explicitly bodyless calls (logout) can accept a 204. Do not
    // announce a successful correction or a download without its payload.
    try { return decode ? await decode(response) : await response.json() as T; }
    catch (error) {
      if (isStaleOutput(error)) throw error;
      throw new ApiError(signal.aborted ? 0 : 502, "invalid response");
    }
  });
}

const sha256 = (s: unknown): s is string => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);

function checkRevision(expected: string, received: unknown) {
  if (!sha256(received)) throw new Error("missing output revision");
  if (received !== expected) throw new ApiError(409, STALE_OUTPUT);
}

// The API hashes Python's canonical representation of the manifest. JavaScript
// reserialization changes e.g. 4.0 to 4, invalidating a perfectly good digest.
// Inspect the envelope, but download the original response, not a new encoding.
function checkEvidence(artifact: EvidenceManifest, id: string, head?: string) {
  const manifest = artifact?.manifest;
  const verification = manifest?.verification;
  if (artifact?.signed !== false || !sha256(artifact.manifest_sha256)
    || !["izdar-evidence-manifest-v1", "izdar-evidence-manifest-v2"].includes(manifest?.format)
    || manifest.import_id !== id || !sha256(manifest.source?.sha256)
    || !validIntegrity(verification) || verification.status !== "verified") {
    throw new Error("invalid evidence");
  }
  // The import ID and source digest do not change after a correction. A
  // response from a different revision must not pass the review boundary.
  if (head !== undefined) {
    if (manifest.format !== "izdar-evidence-manifest-v2") throw new Error("missing evidence revision");
    checkRevision(head, manifest.remediation?.head);
  }
  return artifact;
}

async function evidenceFile(response: Response, id: string, sourceSha256: string, head?: string): Promise<Blob> {
  const bytes = await response.arrayBuffer();
  const artifact = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as EvidenceManifest;
  checkEvidence(artifact, id, head);
  if (artifact.manifest.source.sha256 !== sourceSha256) throw new Error("wrong evidence source");
  return new Blob([bytes], { type: "application/json" });
}

// A proxy can truncate a successful upload response after the server commits.
// Only a report for this site can advance the wizard. Missing integrity fields
// remain readable for legacy servers; do not invent a verification result.
function isImportReport(value: unknown, facilityId?: string): value is ImportReport {
  const report = value as Partial<ImportReport> | null;
  const objects = <T extends object>(items: T[] | undefined): items is T[] => Array.isArray(items)
    && items.every(item => item !== null && typeof item === "object" && !Array.isArray(item));
  return !!report && validOverview(report, facilityId)
    && objects(report.records) && report.records.every(row => typeof row.observed_at_utc === "string")
    && objects(report.timeline) && report.timeline.every(point => typeof point.date === "string")
    && objects(report.issues) && objects(report.totals)
    && (report.remediations == null || objects(report.remediations))
    && (report.supports_remediation_precondition !== true
      || (typeof report.remediation_head === "string" && /^[a-f0-9]{64}$/.test(report.remediation_head)))
    && (report.integrity === undefined || validIntegrity(report.integrity))
    && completeReport(report as ImportReport);
}

function readReport(expected: { id?: string; facilityId?: string }) {
  return async (response: Response): Promise<ImportReport> => {
    const value: unknown = await response.json();
    if (!isImportReport(value, expected.facilityId) || (expected.id !== undefined && value.id !== expected.id)) {
      throw new Error("invalid report");
    }
    return value;
  };
}

/** Загрузка через XHR ради прогресса отправки; fetch не отдаёт upload progress. */
function uploadWithProgress(path: string, token: string, form: FormData, facilityId: string, onProgress?: (fraction: number) => void): Promise<ImportReport> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", API_BASE + path);
    xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.upload.onprogress = e => { if (e.lengthComputable && e.total > 0 && onProgress) onProgress(e.loaded / e.total); };
    xhr.timeout = requestTimeout.uploadMs;
    xhr.ontimeout = () => reject(new ApiError(408, "timeout"));
    xhr.onerror = xhr.onabort = () => reject(new ApiError(0, "network"));
    xhr.onload = () => {
      let body: unknown = null;
      try { body = JSON.parse(xhr.responseText); } catch { /* пусто */ }
      if (xhr.status >= 200 && xhr.status < 300) {
        if (isImportReport(body, facilityId)) resolve(body);
        else reject(new ApiError(502, "invalid response"));
        return;
      }
      const detail = (body as { detail?: unknown })?.detail;
      const message = typeof detail === "string" ? detail : "";
      const retry = xhr.getResponseHeader("Retry-After");
      reject(new ApiError(xhr.status, message, retry ? Number(retry) : undefined));
    };
    xhr.send(form);
  });
}

function outputPath(id: string, action: string, expectedHead?: string) {
  const path = `/api/v1/imports/${encodeURIComponent(id)}/${action}`;
  if (expectedHead === undefined) return path;
  return path + (path.includes("?") ? "&" : "?") + "expected_remediation_head=" + encodeURIComponent(expectedHead);
}

export const liveApi: DataSource = {
  mode: "live",
  login: (email, password, tenant) =>
    request<LoginResult>("/api/v1/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(tenant ? { email, password, tenant } : { email, password }) }),
  verifyMfa: (mfaToken, code) =>
    request<LoginResponse>("/api/v1/auth/mfa/verify", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mfa_token: mfaToken, code }) }),
  me: token => request<User>("/api/v1/auth/me", { headers: authHeaders(token) }),
  logout: token => request<void>("/api/v1/auth/logout", { method: "POST", headers: authHeaders(token) }, async () => undefined),
  facilities: (token, signal) => request<Facility[]>("/api/v1/facilities", { headers: authHeaders(token), signal }),
  createImport: async (token, facilityId, file, onProgress) => {
    if (file.size > contract.max_bytes) throw new ApiError(413, "File exceeds 2 MiB");
    if (!globalThis.crypto?.subtle?.digest) throw new ApiError(422, SECURE_UPLOAD_REQUIRED);
    let source: string;
    try { source = await sha256Hex(new Uint8Array(await file.arrayBuffer())); }
    catch { throw new ApiError(422, FILE_HASH_UNAVAILABLE); }
    const form = new FormData();
    form.append("facility_id", facilityId);
    form.append("file", file);
    const saved = await uploadWithProgress("/api/v1/imports", token, form, facilityId, onProgress);
    // The wizard may only advance for the selected bytes and a complete report.
    // A bad receipt need not mean the server rolled back: do not retry here.
    if (saved.dataset.sha256.toLowerCase() !== source || saved.summary.rows !== saved.records.length) {
      throw new ApiError(502, "invalid import receipt");
    }
    return saved;
  },
  createTelemetry: (token, input) => request("/api/v1/imports/telemetry", {
    method: "POST", headers: { ...authHeaders(token), "Content-Type": "application/json" }, body: JSON.stringify(input),
  }, readReport({ facilityId: input.facility_id })),
  exportPek: (token, id, format, head) => request(
    outputPath(id, `export?format=${format}`, head), { headers: authHeaders(token) }, async response => {
      const file = await response.blob();
      const type = file.type.split(";")[0];
      const expected = format === "csv" ? "text/csv" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
      if (!file.size || (type && type !== expected && type !== "application/octet-stream")) throw new Error("invalid export");
      if (head !== undefined) {
        if (type !== expected || response.headers.get("X-IZDAR-Import-Id") !== id) throw new Error("wrong export");
        checkRevision(head, response.headers.get("X-IZDAR-Remediation-Head"));
        const digest = response.headers.get("X-IZDAR-Artifact-SHA256");
        if (!sha256(digest) || await sha256Hex(new Uint8Array(await file.arrayBuffer())) !== digest) {
          throw new Error("corrupt export");
        }
      }
      return file;
    },
  ),
  listImports: (token, limit, offset, facilityId) =>
    request<Page<ImportListItem>>(
      `/api/v1/imports?limit=${limit}&offset=${offset}${facilityId ? `&facility_id=${encodeURIComponent(facilityId)}` : ""}`,
      { headers: authHeaders(token) }, async response => {
        const value: unknown = await response.json();
        if (!validImportPage(value, limit, offset, facilityId)) throw new Error("invalid import list");
        return value;
      },
    ),
  getImport: (token, id) => request(
    `/api/v1/imports/${encodeURIComponent(id)}`, { headers: authHeaders(token) }, readReport({ id }),
  ),
  remediateImport: (token, id, input) => request<ImportReport>(
    `/api/v1/imports/${encodeURIComponent(id)}/remediations`,
    { method: "POST", headers: { ...authHeaders(token), "Content-Type": "application/json" }, body: JSON.stringify(input) },
    readReport({ id }),
  ),
  getIntegrity: (token, id, head) => request(
    outputPath(id, "integrity", head), { headers: authHeaders(token) }, async response => {
      const report = await response.json() as IntegrityReport;
      if (report?.import_id !== id || !validIntegrity(report) || typeof report.disclaimer !== "string") {
        throw new Error("invalid verification");
      }
      if (head !== undefined) checkRevision(head, report.remediation_head);
      return report;
    },
  ),
  exportEvidence: (token, id, sourceSha256, head) => request(
    outputPath(id, "evidence", head), { headers: authHeaders(token) },
    response => evidenceFile(response, id, sourceSha256, head),
  ),
  getEvidence: (token, id, head) => request(
    outputPath(id, "evidence", head), { headers: authHeaders(token) },
    async response => checkEvidence(await response.json(), id, head),
  ),
  facilityAnalytics: (token, id, limit) => request<FacilityHistory>(
    `/api/v1/facilities/${encodeURIComponent(id)}/analytics?limit=${limit}`,
    { headers: authHeaders(token) }, async response => {
      const value: unknown = await response.json();
      if (!validHistory(value, id, limit)) throw new Error("invalid history");
      return value;
    },
  ),
  compareImports: (token, baseId, againstId, site) => request<ImportComparison>(
    `/api/v1/imports/${encodeURIComponent(baseId)}/compare?against=${encodeURIComponent(againstId)}`,
    { headers: authHeaders(token) }, async response => {
      const value: unknown = await response.json();
      if (!validComparison(value, baseId, againstId, site)) throw new Error("invalid comparison");
      return value;
    },
  ),
  audit: (token, limit, offset) => request<AuditPage>(
    `/api/v1/audit?limit=${limit}&offset=${offset}`, { headers: authHeaders(token) }, async response => {
      const value: unknown = await response.json();
      if (!validAuditPage(value, limit, offset)) throw new Error("invalid audit page");
      return value;
    },
  ),
  auditIntegrity: (token, tenant) => request<AuditIntegrity>(
    "/api/v1/audit/integrity", { headers: authHeaders(token) }, async response => {
      const value: unknown = await response.json();
      if (!validAuditReceipt(value, tenant)) throw new Error("invalid audit verification");
      return value;
    },
  ),
};
