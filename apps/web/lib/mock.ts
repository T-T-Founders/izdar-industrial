// Mock-источник данных для разработки и скриншотов (NEXT_PUBLIC_API_MODE=mock).
// Все данные синтетические. Вход: любой корректный email и пароль ≥ 8 символов;
// роль выбирается по префиксу email: admin@… → admin, audit@… → auditor, иначе engineer.
// Состояние живёт в памяти вкладки и сбрасывается при перезагрузке.

import contract from "../../../data/data-contract.json";
import { INTEGRITY_CHECKS } from "./integrity-checks";
import { sha256Hex } from "./sha256";
import { telemetryInput } from "./telemetry";
import { confirmableCodes } from "./confirmable";
import { ApiError, STALE_CORRECTION } from "./errors";
import type { AuditChainFailureReason, AuditEvent, AuditIntegrity, AuditPage, DataSource, ExcludedImport, ImportIntegrity, Facility, ImportListItem, ImportReport, ImportSnapshot, LoginResponse, Page, Role, User } from "./types";
import { validateCsvBytes as validateV1 } from "./validate-csv-v1";
import { CONVERSION_XLSX } from "./xlsx";
import { valueCorrectionRefusal } from "./value-literals";
import { correctionValueProblem, storageProblem } from "./input-profile";
import { addExcelDateWarnings, compareCodePoints, createValidator, CsvValidationError, EXCEL_DATE_CODE, validateCsvBytes } from "./validate-csv";

const RULESET = "unified-2026-10-14-v5";
const TENANT_ID = "00000000-0000-4000-8000-00000000a001";
const LATENCY_MS = 450;

export const mockFacilities: Facility[] = [
  { id: "00000000-0000-4000-8000-0000000000f1", tenant_id: TENANT_ID, code: "KZ-DEMO-A", name: "Площадка A (синтетическая)" },
  { id: "00000000-0000-4000-8000-0000000000f2", tenant_id: TENANT_ID, code: "KZ-DEMO-B", name: "Площадка B (синтетическая)" }
];

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

/** Детерминированный генератор CSV: без случайности, чтобы скриншоты были воспроизводимы. */
function buildCsv(facilityCode: string, days: number, startDay: number, seed: number, defects: ("negative" | "rejected" | "duplicate" | "timestamp" | "outlier" | "unit" | "columns")[]): string {
  const lines = ["observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status"];
  const base: Record<string, [number, string]> = { CO2: [120 + seed, "CEMS-01"], SO2: [12 + seed / 10, "CEMS-02"], NOX: [38 + seed / 5, "LAB-04"] };
  let n = 0;
  for (let d = 0; d < days; d++) {
    const day = String(startDay + d).padStart(2, "0");
    for (const ind of ["CO2", "SO2", "NOX"]) {
      n++;
      const [start, source] = base[ind];
      const value = Math.round((start + d * (ind === "CO2" ? 1.7 : 0.4) + ((seed * 7 + d * 3) % 5) * 0.3) * 10) / 10;
      const status = ind === "SO2" && d < 2 ? "reviewed" : "raw";
      lines.push(`${ind}-${String(d + 1).padStart(2, "0")},${facilityCode},${source},2026-09-${day}T08:00:00Z,${ind},${value},kg,${status}`);
    }
  }
  const tail = String(startDay + days).padStart(2, "0");
  for (const defect of defects) {
    if (defect === "negative") lines.push(`SO2-NEG,${facilityCode},CEMS-02,2026-09-${tail}T08:00:00Z,SO2,-5,kg,raw`);
    if (defect === "rejected") lines.push(`CO2-REJ,${facilityCode},CEMS-01,2026-09-${tail}T09:00:00Z,CO2,128.4,kg,rejected`);
    if (defect === "duplicate") lines.push(`CO2-01,${facilityCode},CEMS-01,2026-09-${tail}T10:00:00Z,CO2,129.1,kg,raw`);
    if (defect === "timestamp") lines.push(`SO2-TZ,${facilityCode},CEMS-02,2026-09-${tail}T10:00:00+03:00,SO2,15.8,kg,raw`);
    if (defect === "outlier") lines.push(`CO2-OUT,${facilityCode},CEMS-01,2026-09-${tail}T11:00:00Z,CO2,790,kg,raw`);
    if (defect === "unit") lines.push(`NOX-UNIT,${facilityCode},LAB-04,2026-09-${tail}T11:00:00Z,NOX,41.2,lb,raw`);
    if (defect === "columns") lines.push(`NOX-COL,${facilityCode},LAB-04,2026-09-${tail}T12:00:00Z,NOX,41.2,kg`);
  }
  return lines.join("\n") + "\n";
}

interface Seed { facility: Facility; filename: string; createdAt: string; csv: string }

const seeds: Seed[] = [
  { facility: mockFacilities[0], filename: "site-a_2026-09_w1.csv", createdAt: "2026-09-08T06:12:00Z", csv: buildCsv("KZ-DEMO-A", 7, 1, 0, []) },
  { facility: mockFacilities[0], filename: "site-a_2026-09_w2.csv", createdAt: "2026-09-15T06:40:00Z", csv: buildCsv("KZ-DEMO-A", 7, 8, 1, ["rejected"]) },
  { facility: mockFacilities[1], filename: "site-b_2026-09_w2.csv", createdAt: "2026-09-15T07:05:00Z", csv: buildCsv("KZ-DEMO-B", 7, 8, 3, ["unit", "columns"]) },
  { facility: mockFacilities[0], filename: "site-a_2026-09_w3.csv", createdAt: "2026-09-22T05:58:00Z", csv: buildCsv("KZ-DEMO-A", 7, 15, 2, ["negative", "duplicate", "timestamp", "outlier", "rejected"]) },
  { facility: mockFacilities[1], filename: "site-b_2026-09_w3.csv", createdAt: "2026-09-22T06:20:00Z", csv: buildCsv("KZ-DEMO-B", 7, 15, 4, []) },
  { facility: mockFacilities[0], filename: "site-a_2026-09_w4.csv", createdAt: "2026-09-29T06:03:00Z", csv: buildCsv("KZ-DEMO-A", 7, 22, 1, ["rejected", "outlier"]) }
];

let reports: Promise<ImportReport[]> | undefined;
const auditLog: AuditEvent[] = [];
// An assigned sequence stays anchored even if a test removes the newest event.
let auditSequence = 0;
const AUDIT_GENESIS = "0".repeat(64);
const sessions = new Map<string, User>();
let counter = 0x100;

function recordAudit(actor: string | null, action: string, subjectType: string | null, subjectId: string | null, metadata: Record<string, unknown> = {}) {
  // Hashes are sealed lazily (crypto.subtle is async); sequence is assigned here, in append order.
  auditLog.unshift({ id: uuid(++counter), actor_user_id: actor, action, subject_type: subjectType, subject_id: subjectId, metadata, happened_at: new Date().toISOString(),
    sequence: ++auditSequence, previous_hash: "", event_hash: "" });
}

function sortedJson(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(sortedJson).join(",") + "]";
  if (value && typeof value === "object") return "{" + Object.keys(value).sort().map(k => JSON.stringify(k) + ":" + sortedJson((value as Record<string, unknown>)[k])).join(",") + "}";
  return JSON.stringify(value);
}
/** Same content as services/api/app/audit_chain.py: version, tenant, sequence, previous hash and the event's own fields. */
const auditEventHash = (e: AuditEvent) => sha256Hex(sortedJson({
  v: "audit-chain-v1", tenant_id: TENANT_ID, sequence: e.sequence, previous_hash: e.previous_hash, id: e.id, actor_user_id: e.actor_user_id,
  action: e.action, subject_type: e.subject_type, subject_id: e.subject_id, metadata: e.metadata, happened_at: e.happened_at.replace("Z", "000Z"),
}));
let sealing: Promise<void> = Promise.resolve();
function sealAudit() {
  const snapshot = sealing.then(async () => {
    // New events may arrive while Web Crypto is hashing. They belong to the
    // next read, not to the page or sequence being checked here.
    const sequence = auditSequence;
    const items = auditLog.slice();
    let previous = AUDIT_GENESIS;
    for (let i = items.length - 1; i >= 0; i--) {
      const e = items[i];
      if (e.event_hash) { previous = e.event_hash; continue; }
      e.previous_hash = previous;
      e.event_hash = await auditEventHash(e);
      previous = e.event_hash;
    }
    return { items, sequence, hash: previous };
  });
  // Propagate a failure to this caller, but let the next read retry sealing.
  sealing = snapshot.then(() => undefined, () => undefined);
  return snapshot;
}

function ensureReports(): Promise<ImportReport[]> {
  // Seed once per tab. Concurrent callers must commit to the same array.
  return reports ??= seedReports().catch(error => {
    reports = undefined;
    throw error;
  });
}

async function seedReports(): Promise<ImportReport[]> {
  const built: ImportReport[] = [];
  for (const [i, seed] of seeds.entries()) {
    const body = await validateCsvBytes(new TextEncoder().encode(seed.csv), seed.filename, undefined, seed.createdAt);
    built.push({ id: uuid(0x10 + i), tenant_id: TENANT_ID, facility_id: seed.facility.id, created_at: seed.createdAt, ...body, validation_ruleset: RULESET, ...storedState(), contract_snapshot: structuredClone(contract), dataset: { ...body.dataset, mode: "stored" } });
  }
  return built;
}

function roleFor(email: string): Role {
  const local = email.toLowerCase().split("@")[0];
  if (local.startsWith("admin")) return "admin";
  if (local.startsWith("audit")) return "auditor";
  return "engineer";
}

function userFor(token: string): User {
  const user = sessions.get(token);
  if (!user) throw new ApiError(401, "Not authenticated");
  return user;
}

// Same eleven checks as GET /imports/{id}/integrity. The sandbox keeps no source bytes to re-hash, so a
// pristine import carries a synthetic "verified" verdict (method says so) and only a tampered one is a real mismatch.
const integrityState = (failed: readonly string[] = []): ImportIntegrity => ({
  status: failed.length ? "mismatch" : "verified",
  checks: Object.fromEntries(INTEGRITY_CHECKS.map(key => [key, !failed.includes(key)])),
  method: failed.length ? "sha256-and-revalidation-v1" : "mock-synthetic-v1",
});
/** Response-only fields of a new report; an unverified import allows no confirmation. */
const storedState = () => ({
  confirmable_codes: [...contract.screening.confirmable], integrity: integrityState(),
  remediation_head: "0".repeat(64), supports_remediation_precondition: true,
});
const isMismatch = (report: ImportReport) => report.integrity?.status === "mismatch";
const failedChecks = (report: ImportReport) => Object.entries(report.integrity?.checks ?? {}).filter(([, ok]) => !ok).map(([key]) => key).sort();

/** Like the API: files whose integrity check fails block new imports for the sources they would feed into screening. */
function historyBlock(all: ImportReport[], facilityId: string, records: { source_id: string; indicator: string }[]): string | null {
  const keys = new Set(records.map(r => r.source_id + "|" + r.indicator));
  const damaged = all.filter(r => r.facility_id === facilityId && isMismatch(r) && r.records.some(x => keys.has(x.source_id + "|" + x.indicator)));
  if (!damaged.length) return null;
  const shown = damaged.slice(0, 5).map(r => `${r.id} (${r.dataset.filename}): ${failedChecks(r).join(", ") || "unverifiable"}`).join("; ");
  const more = damaged.length > 5 ? ` (+${damaged.length - 5} more)` : "";
  return `Import blocked: the facility history used for screening contains imports that fail their integrity check - ${shown}${more}. Resolve them (see /imports/{id}/integrity) before importing more data for these sources.`;
}

const toListItem = (r: ImportReport): ImportListItem => ({ id: r.id, tenant_id: r.tenant_id, facility_id: r.facility_id, created_at: r.created_at, dataset: r.dataset, summary: r.summary });

const ANALYTICS_WARNING = "Сравниваются только загруженные CSV-файлы, а не сертифицированные периоды выбросов. Демо-данные синтетические.";
function toSnapshot(report: ImportReport): ImportSnapshot {
  const s = report.summary;
  return {
    import_id: report.id,
    created_at: report.created_at,
    source: { filename: report.dataset.filename, sha256: report.dataset.sha256 },
    quality: {
      rows: s.rows, accepted_rows: s.accepted_rows, invalid_rows: s.invalid_rows,
      errors: s.errors, warnings: s.warnings,
      accepted_percent: s.rows ? Math.round(s.accepted_rows / s.rows * 10000) / 100 : null
    },
    indicators: report.totals.map(t => ({ indicator: t.indicator, total_kg: t.total_kg })).sort((a,b) => compareCodePoints(a.indicator, b.indicator))
  };
}


async function unavailableEvidence(token: string, id: string): Promise<never> {
  userFor(token);
  const report = (await ensureReports()).find(r => r.id === id);
  if (!report) throw new ApiError(404, "Import not found");
  if (isMismatch(report)) throw new ApiError(409, "Import integrity check failed; evidence export blocked");
  throw new ApiError(503, "Evidence Pack доступен только с настоящим FastAPI");
}

// Синтетические пользователи без TOTP: login всегда отдаёт сессию, не MFA-challenge.
type MockDataSource = Omit<DataSource, "login"> & { login(email: string, password: string): Promise<LoginResponse> };

export const mockApi: MockDataSource = {
  mode: "mock",
  async login(email, password): Promise<LoginResponse> {
    // Defence in depth next to api-mode.ts: the sandbox accepts any credentials and must not run in production.
    if (process.env.NODE_ENV === "production") throw new ApiError(503, "Mock API is disabled in production");
    await sleep(LATENCY_MS);
    const normalized = email.trim().toLowerCase();
    // Same refusal as LoginInput in the API: control characters are a malformed field, not a wrong password.
    if (/[\u0000-\u001f\u007f]/.test(email)) throw new ApiError(422, "Value error, Email must not contain control characters");
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(normalized) || password.length < 8) throw new ApiError(401, "Invalid credentials");
    const user: User = { id: uuid(0x900 + roleFor(normalized).length), tenant_id: TENANT_ID, email: normalized, role: roleFor(normalized) };
    const token = "mock-" + Math.random().toString(36).slice(2) + Date.now().toString(36);
    sessions.set(token, user);
    recordAudit(user.id, "auth.login", "user", user.id);
    return { access_token: token, token_type: "bearer", expires_at: new Date(Date.now() + 2 * 3600 * 1000).toISOString(), user };
  },
  async verifyMfa(): Promise<LoginResponse> {
    await sleep(LATENCY_MS);
    throw new ApiError(401, "Invalid or expired MFA challenge");
  },
  async me(token) { await sleep(120); return userFor(token); },
  async logout(token) {
    await sleep(120);
    const user = sessions.get(token);
    if (user) { recordAudit(user.id, "auth.logout", "user", user.id); sessions.delete(token); }
  },
  async facilities(token) { await sleep(LATENCY_MS); userFor(token); return mockFacilities; },
  async createImport(token, facilityId, file, onProgress) {
    const user = userFor(token);
    if (user.role === "auditor") throw new ApiError(403, "Auditor role cannot import");
    const facility = mockFacilities.find(f => f.id === facilityId);
    if (!facility) throw new ApiError(404, "Facility not found");
    const bytes = new Uint8Array(await file.arrayBuffer());
    for (let step = 1; step <= 4; step++) { await sleep(180); onProgress?.(step / 4); }
    let body;
    const isXlsx = file.name.toLowerCase().endsWith(".xlsx");
    const createdAt = new Date().toISOString();
    try { body = await validateCsvBytes(bytes, file.name, undefined, createdAt); }
    catch (e) { throw new ApiError(422, e instanceof CsvValidationError ? e.message : "Invalid CSV"); }
    const foreign = body.records.find(r => r.facility_id !== facility.code);
    if (foreign) throw new ApiError(422, `CSV facility_id "${foreign.facility_id}" (row ${foreign.row}) does not match facility ${facility.code}`);
    const all = await ensureReports();
    await sleep(LATENCY_MS);
    // No await between the final authorization / duplicate checks and the append.
    userFor(token);
    const blocked = historyBlock(all, facilityId, body.records);
    if (blocked) throw new ApiError(409, blocked);
    if (all.some(r => r.facility_id === facilityId && r.dataset.sha256 === body.dataset.sha256)) throw new ApiError(409, "Duplicate import for this facility");
    // The API's storage bounds (persist_import), as the accepted input profile states them.
    const stored = storageProblem(body.records, file.name);
    if (stored) throw new ApiError(422, stored.message);
    const report: ImportReport = { id: uuid(++counter), tenant_id: TENANT_ID, facility_id: facilityId, created_at: createdAt, ...body, validation_ruleset: RULESET, ...storedState(), contract_snapshot: structuredClone(contract), dataset: { ...body.dataset, mode: "stored", source_format: isXlsx ? "xlsx" : "csv", conversion_version: isXlsx ? CONVERSION_XLSX : null } };
    all.push(report);
    recordAudit(user.id, "import.created", "import_batch", report.id, {
      filename: file.name, rows: report.summary.rows, sha256: report.dataset.sha256, facility_id: facility.id,
    });
    return structuredClone(report);
  },
  async createTelemetry(token, input) {
    const user = userFor(token);
    if (user.role === "auditor") throw new ApiError(403, "Auditor role cannot import");
    const facility = mockFacilities.find(f => f.id === input.facility_id);
    if (!facility) throw new ApiError(404, "Facility not found");
    const { source_system, external_batch_id } = input;
    let prepared;
    try { prepared = telemetryInput(input, facility.code); }
    catch (error) { throw new ApiError(422, error instanceof Error ? error.message : "Invalid telemetry"); }
    const sha = await sha256Hex(prepared.source);
    let body;
    const createdAt = new Date().toISOString();
    try { body = await validateCsvBytes(prepared.canonical, "canonical.csv", undefined, createdAt); }
    catch (error) { throw new ApiError(422, error instanceof Error ? error.message : "Invalid telemetry"); }
    const all = await ensureReports();
    userFor(token);
    const existing = external_batch_id && all.find(r => r.facility_id === facility.id
      && r.dataset.source_system === source_system && r.dataset.external_batch_id === external_batch_id);
    if (existing) {
      if (existing.dataset.sha256 !== sha) throw new ApiError(409, "external_batch_id was already used for a different package");
      if (isMismatch(existing)) throw new ApiError(409, "Stored telemetry integrity mismatch");
      return structuredClone(existing);
    }
    if (all.some(r => r.facility_id === facility.id && r.dataset.sha256 === sha)) throw new ApiError(409, "Duplicate telemetry package");
    const telemetryBlock = historyBlock(all, facility.id, body.records);
    if (telemetryBlock) throw new ApiError(409, telemetryBlock);
    const report: ImportReport = { id: uuid(++counter), tenant_id: TENANT_ID, facility_id: facility.id, created_at: createdAt, ...body,
      validation_ruleset: RULESET, ...storedState(), contract_snapshot: structuredClone(contract), dataset: { ...body.dataset, filename: "telemetry.json", sha256: sha, canonical_sha256: body.dataset.sha256, mode: "stored", source_format: "telemetry", conversion_version: "telemetry-v2", source_system, external_batch_id } };
    all.push(report);
    recordAudit(user.id, "import.created", "import_batch", report.id, { source_format: "telemetry", source_system, external_batch_id, facility_id: facility.id, sha256: sha });
    return structuredClone(report);
  },
  async exportPek(token, id) {
    userFor(token);
    const report = (await ensureReports()).find(r => r.id === id);
    if (!report) throw new ApiError(404, "Import not found");
    if (isMismatch(report)) throw new ApiError(409, "Import integrity mismatch; PEK export blocked");
    throw new ApiError(503, "Проверенный экспорт ПЭК доступен только с настоящим FastAPI");
  },
  async listImports(token, limit, offset, facilityId): Promise<Page<ImportListItem>> {
    await sleep(LATENCY_MS);
    userFor(token);
    if (facilityId && !mockFacilities.some(f => f.id === facilityId)) throw new ApiError(404, "Facility not found");
    const all = (await ensureReports()).filter(r => !facilityId || r.facility_id === facilityId).sort((a, b) => compareCodePoints(b.created_at, a.created_at));
    return { items: all.slice(offset, offset + limit).map(toListItem), total: all.length, limit, offset };
  },
  async getImport(token, id) {
    await sleep(LATENCY_MS);
    userFor(token);
    const report = (await ensureReports()).find(r => r.id === id);
    if (!report) throw new ApiError(404, "Import not found");
    return structuredClone(report);
  },
  async remediateImport(token, id, request) {
    const user = userFor(token);
    if (user.role === "auditor") throw new ApiError(403, "Auditors cannot modify observations");
    if (!request.reason?.trim() || request.reason.length > 1000) throw new ApiError(422, "A nonempty reason is mandatory");
    const report = (await ensureReports()).find(r => r.id === id);
    if (!report) throw new ApiError(404, "Import not found");
    // The value as typed, before trimming, under the file-cell rules of the accepted input profile, before any other
    // rule and in the API's order (as the API and Desktop).
    const typed = typeof request.new_value === "string" ? correctionValueProblem(request.new_value, request.row_number, request.action) : null;
    if (typed) throw new ApiError(422, typed.message);
    // Then the API's order: empty value, integrity, row, confirmable / unchanged, lossy / range literal, malformed rows.
    if (request.action === "replace" && !(request.new_value || "").trim()) throw new ApiError(422, "A reason and new numeric value are required");
    // Even a legacy caller without an explicit precondition must not overwrite
    // a correction committed while this decision was being hashed and replayed.
    const expected = request.expected_remediation_head ?? report.remediation_head;
    const checkHead = () => {
      userFor(token);
      if (isMismatch(report)) throw new ApiError(409, "Import integrity mismatch; remediation blocked");
      if (expected !== undefined && !/^[a-f0-9]{64}$/.test(expected)) throw new ApiError(422, "Invalid remediation head");
      if (expected !== report.remediation_head) throw new ApiError(409, STALE_CORRECTION);
    };
    checkHead();
    const row = report.records.find(r => r.row === request.row_number);
    if (!row) throw new ApiError(404, "Observation row not found");
    const old = row.value;
    const next = request.action === "confirm" ? old : (request.new_value || "").trim();
    if (request.action === "confirm" && !report.issues.some(i => i.row === row.row && confirmableCodes(report).includes(i.code))) {
      throw new ApiError(422, "Only statistical anomalies can be confirmed");
    }
    if (request.action === "replace") {
      if (next === old) throw new ApiError(422, "Use confirm to acknowledge an unchanged value");
      const refusal = valueCorrectionRefusal(next, report.contract_snapshot || contract);
      if (refusal) throw new ApiError(422, refusal);
      // Whether the text is a usable number is the engine's verdict after the replay below (remaining errors),
      // as on the API: a pre-check of its own would refuse in a different order (malformed rows first).
    }
    if (request.action !== "replace" && request.action !== "confirm") throw new ApiError(422, "Invalid action");
    // Like the API replay (remediation.revalidate): a file with malformed rows is refused once the decision is checked.
    if (report.issues.some(i => i.code === "column_count")) throw new ApiError(422, "Cannot remediate malformed CSV rows");
    const remediations = report.remediations || [];
    const evt = {
      sequence: remediations.length + 1, import_id: id, row_number: row.row, field: "value" as const,
      old_value: old, new_value: next, reason: request.reason.trim(), actor: user.id,
      timestamp: new Date().toISOString(), kind: request.action,
      previous_hash: report.remediation_head || "0".repeat(64),
      source_sha256: report.dataset.sha256, hash_version: "sorted-json-v1" as const, hash: ""
    };
    const { hash: _hash, ...payload } = evt;
    evt.hash = await sha256Hex(JSON.stringify(Object.fromEntries(Object.keys(payload).sort().map(k => [k, payload[k as keyof typeof payload]]))));
    // Both actions re-run the v5 engine over the report's canonical rows; operator confirmations are
    // an engine input (like Desktop/API replay), so a confirmed finding is never emitted again.
    const confirmations = new Set<number>();
    for (const decision of [...remediations, evt]) {
      if (decision.kind === "confirm") confirmations.add(decision.row_number);
      else confirmations.delete(decision.row_number);
    }
    const modified = report.records.map(r => ({...r, value: request.action === "replace" && r.row === row.row ? next : r.value}));
    const esc = (v: string) => /[,\n"\r]/.test(v) ? '"' + v.replace(/"/g,'""') + '"' : v;
    const lines = ["observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status",
      ...modified.map(r => [r.observation_id,r.facility_id,r.source_id,r.observed_at_utc,r.indicator,r.value,r.unit,r.status].map(esc).join(","))];
    const canonical = new TextEncoder().encode(lines.join("\n")+"\n");
    const confirmed = modified.flatMap((r, i) => confirmations.has(r.row) ? [i + 2] : []);
    const effective = report.validation_ruleset === "unified-2026-10-14" ? await validateV1(canonical,"canonical.csv")
      : await createValidator(report.contract_snapshot || contract).validateCsvBytes(canonical,"canonical.csv",undefined,report.created_at,{ confirmed });
    const mapping = new Map(effective.records.map((r, i) => [r.row, modified[i].row]));
    for (const r of effective.records) r.row = mapping.get(r.row)!;
    for (const i of effective.issues) i.row = mapping.get(i.row) ?? i.row;
    // The canonical CSV rebuilt above no longer knows which timestamps were Excel serial dates.
    addExcelDateWarnings(effective, report.issues.filter(i => i.code === EXCEL_DATE_CODE).map(i => i.row));
    // Whatever is still an error on the row after this decision, not just the value codes a replacement can fix.
    const remaining = effective.issues.filter(i => i.row === row.row && i.severity === "error").map(i => ({ field: i.field, code: i.code, message: i.message }));
    const updated = effective.records.find(r => r.row === row.row);
    if (!updated) throw new ApiError(422, "Replacement must be a valid quantified number");
    if (request.action === "replace" && remaining.length) {
      throw new ApiError(422, "Replacement must be a valid quantified number; the row would still have errors: " + [...new Set(remaining.map(e => e.code))].sort().join(", "));
    }
    checkHead(); // Other calls can finish while validation and hashing await.
    report.records = effective.records; report.issues = effective.issues;
    report.summary = effective.summary; report.totals = effective.totals; report.timeline = effective.timeline;
    report.remediations = [...remediations, evt];
    report.remediation_head = evt.hash;
    for (const measurement of report.records) {
      if (report.remediations.some(e => e.row_number === measurement.row)) measurement.remediated = true;
    }
    recordAudit(user.id, "import.row_remediated", "import_batch", id, {
      import_id: id, row_number: evt.row_number, field: "value", old_value: old,
      new_value: next, reason: evt.reason, kind: evt.kind, timestamp: evt.timestamp,
      remediation_hash: evt.hash
    });
    return { ...structuredClone(report), remediation_result: { row_number: row.row, row_quality: updated.quality, remaining_errors: remaining } };
  },
  async getIntegrity(token, id) {
    userFor(token);
    const report = (await ensureReports()).find(r => r.id === id);
    if (!report) throw new ApiError(404, "Import not found");
    if (isMismatch(report)) return { import_id: id, ...report.integrity!, disclaimer: "Synthetic sandbox state; not a real consistency check." };
    throw new ApiError(503, "Проверка целостности доступна только с настоящим FastAPI");
  },
  getEvidence: unavailableEvidence,
  exportEvidence: unavailableEvidence,
  async facilityAnalytics(token, facilityId, limit) {
    await sleep(LATENCY_MS);
    userFor(token);
    if (!mockFacilities.some(f => f.id === facilityId)) throw new ApiError(404, "Facility not found");
    const all = (await ensureReports()).filter(r => r.facility_id === facilityId).sort((a,b) => compareCodePoints(b.created_at, a.created_at));
    const window = all.slice(0, limit).reverse();
    // Like the API: only verified imports become snapshots; the rest are listed, never summed.
    const snapshots = window.filter(r => !isMismatch(r)).map(toSnapshot);
    const excluded_imports: ExcludedImport[] = window.filter(isMismatch).map(r => ({
      import_id: r.id, created_at: r.created_at, filename: r.dataset.filename, integrity_status: r.integrity!.status, failed_checks: failedChecks(r) }));
    return { facility_id: facilityId, total_imports: all.length, returned_imports: window.length, limit,
      integrity: { verified: snapshots.length, excluded: excluded_imports.length }, excluded_imports, order: "created_at_ascending" as const, snapshots, indicator_codes: Array.from(new Set(snapshots.flatMap(s => s.indicators.map(t => t.indicator)))).sort(), disclaimer: ANALYTICS_WARNING };
  },
  async compareImports(token, baseId, againstId) {
    await sleep(LATENCY_MS);
    userFor(token);
    const all = await ensureReports();
    const base = all.find(r => r.id === baseId);
    const against = all.find(r => r.id === againstId);
    if (!base || !against) throw new ApiError(404, "Import not found");
    if (base.id === against.id || base.facility_id !== against.facility_id) throw new ApiError(422, "Imports must be distinct and from one facility");
    if (isMismatch(base) || isMismatch(against)) throw new ApiError(409, "Import integrity mismatch; comparison blocked");
    const first = new Map(base.totals.map(t => [t.indicator, t.total_kg]));
    const second = new Map(against.totals.map(t => [t.indicator, t.total_kg]));
    const indicator_deltas = Array.from(new Set([...first.keys(), ...second.keys()])).sort().map(indicator => {
      const a = first.get(indicator) ?? null;
      const b = second.get(indicator) ?? null;
      return { indicator, base_total_kg: a, against_total_kg: b, delta_kg: a !== null && b !== null ? Math.round((b-a)*1000)/1000 : null, delta_percent: a !== null && a !== 0 && b !== null ? Math.round((b-a)/a*10000)/100 : null };
    });
    return { facility_id: base.facility_id, base: toSnapshot(base), against: toSnapshot(against), quality_delta: {
      rows: against.summary.rows - base.summary.rows,
      accepted_rows: against.summary.accepted_rows - base.summary.accepted_rows,
      invalid_rows: against.summary.invalid_rows - base.summary.invalid_rows,
      errors: against.summary.errors - base.summary.errors,
      warnings: against.summary.warnings - base.summary.warnings,
    }, indicator_deltas, comparison_basis: "imported_file_snapshot" as const, disclaimer: ANALYTICS_WARNING };
  },
  async audit(token, limit, offset): Promise<AuditPage> {
    await sleep(LATENCY_MS);
    const user = userFor(token);
    if (user.role === "engineer") throw new ApiError(403, "Audit log requires admin or auditor role");
    const { items } = await sealAudit();
    userFor(token);
    return { items: structuredClone(items.slice(offset, offset + limit)), limit, offset };
  },
  async auditIntegrity(token): Promise<AuditIntegrity> {
    await sleep(120);
    const user = userFor(token);
    if (user.role === "engineer") throw new ApiError(403, "Audit log requires admin or auditor role");
    const snapshot = await sealAudit();
    let expected = 1, previous = AUDIT_GENESIS, checked = 0;
    let failure: AuditIntegrity["failure"] = null;
    const fail = (reason: AuditChainFailureReason, e?: AuditEvent, sequence: number | null = e?.sequence ?? null) => { failure ??= { reason, sequence, event_id: e?.id ?? null }; };
    for (const e of snapshot.items.reverse()) {
      checked++;
      if (e.sequence !== expected) fail("sequence_gap", e);
      else if (e.previous_hash !== previous) fail("previous_hash_mismatch", e);
      else if (e.event_hash !== await auditEventHash(e)) fail("event_hash_mismatch", e);
      if (failure) break;
      previous = e.event_hash; expected++;
    }
    userFor(token);
    const last = expected - 1;
    if (!failure && (snapshot.sequence !== last || snapshot.hash !== previous)) fail("head_mismatch", undefined, last);
    return { tenant_id: TENANT_ID, status: failure ? "mismatch" : "verified", events: checked, head_sequence: last, head_hash: previous, failure,
      method: "audit-chain-v1", disclaimer: "Synthetic sandbox chain; a consistency check of the in-memory log only, not a signature or attestation." };
  }
};

/** Test-only switches that simulate stored-state tampering, which the sandbox cannot otherwise produce. */
export const mockTesting = {
  /** The import now fails the given integrity checks (default: totals), exactly as the API reports a mismatch. */
  async tamperImport(importId: string, failed: readonly string[] = ["totals"]) {
    const report = (await ensureReports()).find(r => r.id === importId);
    if (!report) throw new Error("Unknown import");
    report.integrity = integrityState(failed);
    report.confirmable_codes = [];
  },
  /** Change an audit event without re-hashing it ("edit"), or remove it ("delete"). */
  async tamperAudit(sequence: number, mode: "edit" | "delete" = "edit") {
    await sealAudit();
    const index = auditLog.findIndex(e => e.sequence === sequence);
    if (index < 0) throw new Error("Unknown audit event");
    if (mode === "delete") auditLog.splice(index, 1);
    else auditLog[index] = { ...auditLog[index], action: auditLog[index].action + ".tampered" };
  },
};
