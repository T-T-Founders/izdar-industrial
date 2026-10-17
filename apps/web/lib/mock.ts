// Mock-источник данных для разработки и скриншотов (NEXT_PUBLIC_API_MODE=mock).
// Все данные синтетические. Вход: любой корректный email и пароль ≥ 8 символов;
// роль выбирается по префиксу email: admin@… → admin, audit@… → auditor, иначе engineer.
// Состояние живёт в памяти вкладки и сбрасывается при перезагрузке.

import contract from "../../../data/data-contract.json";
import { telemetryInput } from "./telemetry";
import { ApiError } from "./errors";
import type { AuditEvent, AuditPage, DataSource, Facility, ImportListItem, ImportReport, ImportSnapshot, LoginResponse, Page, Role, User } from "./types";
import { validateCsvBytes as validateV1 } from "./validate-csv-v1";
import { addExcelDateWarnings, createValidator, CsvValidationError, EXCEL_DATE_CODE, validateCsvBytes } from "./validate-csv";

const RULESET = "unified-2026-10-14-v3";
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

let reports: ImportReport[] | null = null;
const auditLog: AuditEvent[] = [];
const sessions = new Map<string, User>();
let counter = 0x100;

function recordAudit(actor: string | null, action: string, subjectType: string | null, subjectId: string | null, metadata: Record<string, unknown> = {}) {
  auditLog.unshift({ id: uuid(++counter), actor_user_id: actor, action, subject_type: subjectType, subject_id: subjectId, metadata, happened_at: new Date().toISOString() });
}

async function ensureReports(): Promise<ImportReport[]> {
  if (reports) return reports;
  const built: ImportReport[] = [];
  for (const [i, seed] of seeds.entries()) {
    const body = await validateCsvBytes(new TextEncoder().encode(seed.csv), seed.filename, undefined, seed.createdAt);
    built.push({ id: uuid(0x10 + i), tenant_id: TENANT_ID, facility_id: seed.facility.id, created_at: seed.createdAt, ...body, validation_ruleset: RULESET, contract_snapshot: structuredClone(contract), dataset: { ...body.dataset, mode: "stored" } });
  }
  reports = built;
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
    indicators: report.totals.map(t => ({ indicator: t.indicator, total_kg: t.total_kg })).sort((a,b) => a.indicator.localeCompare(b.indicator))
  };
}


export const mockApi: DataSource = {
  mode: "mock",
  async login(email, password): Promise<LoginResponse> {
    await sleep(LATENCY_MS);
    const normalized = email.trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(normalized) || password.length < 8) throw new ApiError(401, "Invalid credentials");
    const user: User = { id: uuid(0x900 + roleFor(normalized).length), tenant_id: TENANT_ID, email: normalized, role: roleFor(normalized) };
    const token = "mock-" + Math.random().toString(36).slice(2) + Date.now().toString(36);
    sessions.set(token, user);
    recordAudit(user.id, "auth.login", "user", user.id);
    return { access_token: token, token_type: "bearer", expires_at: new Date(Date.now() + 2 * 3600 * 1000).toISOString(), user };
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
    const createdAt = new Date().toISOString();
    try { body = await validateCsvBytes(bytes, file.name, undefined, createdAt); }
    catch (e) { throw new ApiError(422, e instanceof CsvValidationError ? e.message : "Invalid CSV"); }
    const foreign = body.records.find(r => r.facility_id !== facility.code);
    if (foreign) throw new ApiError(422, `CSV facility_id "${foreign.facility_id}" (row ${foreign.row}) does not match facility ${facility.code}`);
    const all = await ensureReports();
    if (all.some(r => r.facility_id === facilityId && r.dataset.sha256 === body.dataset.sha256)) throw new ApiError(409, "Duplicate import for this facility");
    await sleep(LATENCY_MS);
    const report: ImportReport = { id: uuid(++counter), tenant_id: TENANT_ID, facility_id: facilityId, created_at: createdAt, ...body, validation_ruleset: RULESET, contract_snapshot: structuredClone(contract), dataset: { ...body.dataset, mode: "stored" } };
    all.push(report);
    recordAudit(user.id, "import.created", "import", report.id, { filename: file.name, rows: report.summary.rows });
    return report;
  },
  async createTelemetry(token, input) {
    const user = userFor(token);
    if (user.role === "auditor") throw new ApiError(403, "Auditor role cannot import");
    const facility = mockFacilities.find(f => f.id === input.facility_id);
    if (!facility) throw new ApiError(404, "Facility not found");
    let prepared;
    try { prepared = telemetryInput(input, facility.code); }
    catch (error) { throw new ApiError(422, error instanceof Error ? error.message : "Invalid telemetry"); }
    const digest = await globalThis.crypto.subtle.digest("SHA-256", prepared.source as BufferSource);
    const sha = Array.from(new Uint8Array(digest)).map(n => n.toString(16).padStart(2,"0")).join("");
    const all = await ensureReports();
    const existing = input.external_batch_id ? all.find(r => r.facility_id === facility.id && r.dataset.source_system === input.source_system && r.dataset.external_batch_id === input.external_batch_id) : undefined;
    if (existing) {
      if (existing.dataset.sha256 !== sha) throw new ApiError(409, "external_batch_id was already used for a different package");
      return existing;
    }
    if (all.some(r => r.facility_id === facility.id && r.dataset.sha256 === sha)) throw new ApiError(409, "Duplicate telemetry package");
    let body;
    const createdAt = new Date().toISOString();
    try { body = await validateCsvBytes(prepared.canonical, "canonical.csv", undefined, createdAt); }
    catch (error) { throw new ApiError(422, error instanceof Error ? error.message : "Invalid telemetry"); }
    const report: ImportReport = { id: uuid(++counter), tenant_id: TENANT_ID, facility_id: facility.id, created_at: createdAt, ...body,
      validation_ruleset: RULESET, contract_snapshot: structuredClone(contract), dataset: { ...body.dataset, filename: "telemetry.json", sha256: sha, canonical_sha256: body.dataset.sha256, mode: "stored", source_format: "telemetry", conversion_version: "telemetry-v1", source_system: input.source_system, external_batch_id: input.external_batch_id } };
    all.push(report);
    recordAudit(user.id, "import.created", "import_batch", report.id, { source_format: "telemetry", source_system: input.source_system, external_batch_id: input.external_batch_id, sha256: sha });
    return report;
  },
  async exportPek(token, id) {
    userFor(token);
    if (!(await ensureReports()).some(r => r.id === id)) throw new ApiError(404, "Import not found");
    throw new ApiError(503, "Проверенный экспорт ПЭК доступен только с настоящим FastAPI");
  },
  async listImports(token, limit, offset, facilityId): Promise<Page<ImportListItem>> {
    await sleep(LATENCY_MS);
    userFor(token);
    if (facilityId && !mockFacilities.some(f => f.id === facilityId)) throw new ApiError(404, "Facility not found");
    const all = (await ensureReports()).filter(r => !facilityId || r.facility_id === facilityId).sort((a, b) => b.created_at.localeCompare(a.created_at));
    return { items: all.slice(offset, offset + limit).map(toListItem), total: all.length, limit, offset };
  },
  async getImport(token, id) {
    await sleep(LATENCY_MS);
    userFor(token);
    const report = (await ensureReports()).find(r => r.id === id);
    if (!report) throw new ApiError(404, "Import not found");
    return report;
  },
  async remediateImport(token, id, request) {
    const user = userFor(token);
    if (user.role === "auditor") throw new ApiError(403, "Auditors cannot modify observations");
    if (!request.reason?.trim() || request.reason.length > 1000) throw new ApiError(422, "A nonempty reason is mandatory");
    const report = (await ensureReports()).find(r => r.id === id);
    if (!report) throw new ApiError(404, "Import not found");
    if (report.issues.some(i => i.code === "column_count")) throw new ApiError(422, "Cannot remediate malformed CSV rows");
    const row = report.records.find(r => r.row === request.row_number);
    if (!row) throw new ApiError(404, "Observation row not found");
    const old = row.value;
    const next = request.action === "confirm" ? old : (request.new_value || "").trim();
    if (request.action === "confirm" && !report.issues.some(i => i.row === row.row && i.code === "relative_outlier")) {
      throw new ApiError(422, "Only statistical anomalies can be confirmed");
    }
    if (request.action === "replace") {
      const numeric = Number(next.replace(",", "."));
      if (next === old || !next || !Number.isFinite(numeric) || numeric < 0 || numeric > 1e12) {
        throw new ApiError(422, "A changed finite numeric value is required");
      }
    }
    if (request.action !== "replace" && request.action !== "confirm") throw new ApiError(422, "Invalid action");
    const remediations = report.remediations || [];
    const evt = {
      sequence: remediations.length + 1, import_id: id, row_number: row.row, field: "value" as const,
      old_value: old, new_value: next, reason: request.reason.trim(), actor: user.id,
      timestamp: new Date().toISOString(), kind: request.action,
      previous_hash: report.remediation_head || "0".repeat(64),
      source_sha256: report.dataset.sha256, hash_version: "sorted-json-v1" as const, hash: ""
    };
    const hex = async (value: string) => {
      const bytes = new TextEncoder().encode(value);
      const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
      return Array.from(new Uint8Array(digest)).map(x=>x.toString(16).padStart(2,"0")).join("");
    };
    const { hash: _hash, ...payload } = evt;
    evt.hash = await hex(JSON.stringify(Object.fromEntries(Object.keys(payload).sort().map(k => [k, payload[k as keyof typeof payload]]))));
    if (request.action === "replace") {
      const modified = report.records.map(r => ({...r, value: r.row === row.row ? next : r.value}));
      const esc = (v: string) => /[,\n"\r]/.test(v) ? '"' + v.replace(/"/g,'""') + '"' : v;
      const lines = ["observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status",
        ...modified.map(r => [r.observation_id,r.facility_id,r.source_id,r.observed_at_utc,r.indicator,r.value,r.unit,r.status].map(esc).join(","))];
      const canonical = new TextEncoder().encode(lines.join("\n")+"\n");
      const effective = report.validation_ruleset === "unified-2026-10-14" ? await validateV1(canonical,"canonical.csv")
        : await createValidator(report.contract_snapshot || contract).validateCsvBytes(canonical,"canonical.csv",undefined,report.created_at);
      const mapping = new Map(effective.records.map((r, i) => [r.row, modified[i].row]));
      for (const r of effective.records) r.row = mapping.get(r.row)!;
      for (const i of effective.issues) i.row = mapping.get(i.row) ?? i.row;
      // The canonical CSV rebuilt above no longer knows which timestamps were Excel serial dates.
      addExcelDateWarnings(effective, report.issues.filter(i => i.code === EXCEL_DATE_CODE).map(i => i.row));
      const invalid = effective.issues.some(i => i.row === row.row && ["invalid_number","negative_value","demo_range","below_detection_limit","not_detected"].includes(i.code));
      if (invalid) throw new ApiError(422, "Replacement must contain a quantified number");
      report.records = effective.records; report.issues = effective.issues;
      report.summary = effective.summary; report.totals = effective.totals; report.timeline = effective.timeline;
      const confirmations = new Set<number>();
      for (const decision of [...remediations, evt]) {
        if (decision.kind === "confirm") confirmations.add(decision.row_number);
        else confirmations.delete(decision.row_number);
      }
      report.issues = report.issues.filter(i => !(i.code === "relative_outlier" && confirmations.has(i.row)));
      report.summary.warnings = report.issues.filter(i => i.severity === "warning").length;
      for (const item of report.records) if (confirmations.has(item.row)) {
        item.quality = report.issues.some(i => i.row === item.row && i.severity === "error") ? "error" : report.issues.some(i => i.row === item.row) ? "warning" : "valid";
      }
    } else {
      report.issues = report.issues.filter(i => !(i.row === row.row && i.code === "relative_outlier"));
      report.summary.warnings = report.issues.filter(i => i.severity === "warning").length;
      row.quality = report.issues.some(i => i.row === row.row && i.severity === "error") ? "error" :
        report.issues.some(i => i.row === row.row && i.severity === "warning") ? "warning" : "valid";
    }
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
    return report;
  },
  async getIntegrity(token, id) {
    userFor(token);
    if (!(await ensureReports()).some(r => r.id === id)) throw new ApiError(404, "Import not found");
    throw new ApiError(503, "Проверка целостности доступна только с настоящим FastAPI");
  },
  async getEvidence(token, id) {
    userFor(token);
    if (!(await ensureReports()).some(r => r.id === id)) throw new ApiError(404, "Import not found");
    throw new ApiError(503, "Evidence Pack доступен только с настоящим FastAPI");
  },
  async facilityAnalytics(token, facilityId, limit) {
    await sleep(LATENCY_MS);
    userFor(token);
    if (!mockFacilities.some(f => f.id === facilityId)) throw new ApiError(404, "Facility not found");
    const all = (await ensureReports()).filter(r => r.facility_id === facilityId).sort((a,b) => b.created_at.localeCompare(a.created_at));
    const snapshots = all.slice(0, limit).reverse().map(toSnapshot);
    return { facility_id: facilityId, total_imports: all.length, returned_imports: snapshots.length, limit, order: "created_at_ascending" as const, snapshots, indicator_codes: Array.from(new Set(snapshots.flatMap(s => s.indicators.map(t => t.indicator)))).sort(), disclaimer: ANALYTICS_WARNING };
  },
  async compareImports(token, baseId, againstId) {
    await sleep(LATENCY_MS);
    userFor(token);
    const all = await ensureReports();
    const base = all.find(r => r.id === baseId);
    const against = all.find(r => r.id === againstId);
    if (!base || !against) throw new ApiError(404, "Import not found");
    if (base.id === against.id || base.facility_id !== against.facility_id) throw new ApiError(422, "Imports must be distinct and from one facility");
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
    return { items: auditLog.slice(offset, offset + limit), limit, offset };
  }
};
