// Типы API-контракта IZDAR v0.3 (Issue #9, docs/V03_BACKEND.md).
// Поля соответствуют JSON-ответам FastAPI; менять только вместе с backend.

export type Role = "admin" | "engineer" | "auditor";
export type Quality = "valid" | "warning" | "error";
export type Severity = "error" | "warning";

export interface User {
  id: string;
  tenant_id: string;
  email: string;
  role: Role;
}

export interface LoginResponse {
  access_token: string;
  token_type: "bearer";
  expires_at: string;
  user: User;
}

/** Ответ /auth/login для учётной записи с TOTP: сессии ещё нет, нужен второй шаг. */
export interface MfaChallenge {
  mfa_required: true;
  mfa_token: string;
  expires_at: string;
}

export type LoginResult = LoginResponse | MfaChallenge;

export interface Facility {
  id: string;
  tenant_id: string;
  code: string;
  name: string;
}

export interface Dataset {
  filename: string;
  sha256: string;
  schema: string;
  mode: "stored" | "ephemeral" | string;
  source_format?: "csv" | "xlsx" | "telemetry";
  canonical_sha256?: string | null;
  conversion_version?: string | null;
  source_system?: string | null;
  external_batch_id?: string | null;
}

export interface Summary {
  rows: number;
  accepted_rows: number;
  invalid_rows: number;
  errors: number;
  warnings: number;
  facilities: number;
}

export interface IndicatorTotal {
  indicator: string;
  total_kg: number;
  count: number;
}

export interface TimelinePoint {
  date: string;
  indicator: string;
  total_kg: number;
}

export interface Issue {
  row: number;
  field: string;
  code: string;
  severity: Severity;
  message: string;
  /** v5: файл более раннего импорта с тем же измерением (duplicate_import / conflicting_import). */
  related_file?: string;
  /** v5: ожидаемая масса источника, кг (relative_outlier, relative_drop, scale_suspect). */
  expected_kg?: number;
  /** v5: длина серии одинаковых значений (flatline). */
  run_length?: number;
}

export interface MeasurementRecord {
  row: number;
  observation_id: string;
  facility_id: string;
  source_id: string;
  observed_at_utc: string;
  indicator: string;
  value: string;
  unit: string;
  status: string;
  value_kg: number | null;
  quality: Quality;
  remediated?: boolean;
}

/** Элемент списка GET /api/v1/imports */
export interface ImportListItem {
  id: string;
  tenant_id: string;
  facility_id: string;
  created_at: string;
  dataset: Dataset;
  summary: Summary;
}

/** Полный отчёт GET /api/v1/imports/{id} и ответ POST /api/v1/imports */
export interface RemediationEvent {
  sequence: number;
  import_id: string;
  row_number: number;
  field: "value";
  old_value: string;
  new_value: string;
  reason: string;
  actor: string;
  timestamp: string;
  kind: "replace" | "confirm";
  source_sha256: string;
  hash_version?: "sorted-json-v1";
  previous_hash: string;
  hash: string;
}

/** Решение записано всегда; это говорит, пригодна ли строка теперь. Подтверждение может оставить другие ошибки. */
export interface RemediationResult {
  row_number: number;
  row_quality: Quality;
  remaining_errors: { field: string; code: string; message: string }[];
}

/** Действия администратора требуют текущий пароль того, кто их выполняет (экранов администрирования в Web пока нет). */
export interface AdminStepUpRequest { current_password: string }
export interface AdminPasswordResetRequest { password: string; current_password: string }
export interface AdminCreateUserRequest {
  email: string; password: string; role: Role;
  /** Обязателен при создании администратора. */
  current_password?: string;
}

export interface RemediationRequest {
  expected_remediation_head?: string;
  row_number: number;
  action: "replace" | "confirm";
  new_value?: string;
  reason: string;
}

export interface ImportReport extends ImportListItem {
  /** Set on a successful new import using the last safe UTC reference. */
  clock_adjusted?: boolean;
  contract_snapshot?: typeof import("../../../data/data-contract.json");
  validation_ruleset?: string | null;
  limit_profile_snapshot?: { facility_id: string; limits: { indicator: string; source_id?: string | null; max_kg_per_observation: number }[] } | null;
  remediations?: RemediationEvent[];
  remediation_head?: string;
  /** Earlier API builds reject unknown request fields. Opt in only with this signal. */
  supports_remediation_precondition?: boolean;
  /** Коды, допускающие действие confirm; задаёт сервер по ruleset импорта. */
  confirmable_codes?: string[];
  /** Только в ответе remediation: что стало со строкой после записанного решения. */
  remediation_result?: RemediationResult;
  /** Вердикт проверки целостности сохранённого состояния; при mismatch confirmable_codes пуст. */
  integrity?: ImportIntegrity;
  /** Смещение отчётных суток площадки (минуты от UTC), с которым построен timeline; null до v5. */
  reporting_utc_offset_minutes?: number | null;
  totals: IndicatorTotal[];
  timeline: TimelinePoint[];
  issues: Issue[];
  records: MeasurementRecord[];
  disclaimer: string;

}

export interface Page<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}

export interface AuditEvent {
  id: string;
  in_chain?: boolean;
  actor_user_id: string | null;
  action: string;
  subject_type: string | null;
  subject_id: string | null;
  metadata: Record<string, unknown>;
  happened_at: string;
  /** Номер события в цепочке аудита организации; список приходит по убыванию sequence. */
  sequence: number;
  previous_hash: string;
  event_hash: string;
}

export interface AuditPage {
  items: AuditEvent[];
  limit: number;
  offset: number;
}

export type AuditChainFailureReason =
  | "sequence_gap" | "previous_hash_mismatch" | "event_hash_mismatch" | "head_missing" | "head_mismatch" | "event_beyond_head";

interface AuditSample { count: number; ids: string[] }
interface AuditBinding {
  status: "verified" | "mismatch";
  imports: number;
  imports_without_event: AuditSample;
  events_without_import: AuditSample;
  events_not_matching_import: AuditSample;
  duplicated_events: AuditSample;
}

/** GET /audit/integrity: пересчёт хэш-цепочки аудита организации (admin и auditor). */
export interface AuditIntegrity {
  tenant_id: string;
  /** Absent as a pair on the original chain-only API. */
  chain_status?: "verified" | "mismatch";
  import_binding?: AuditBinding;
  status: "verified" | "mismatch";
  events: number;
  head_sequence: number;
  head_hash: string;
  failure: { reason: AuditChainFailureReason | string; sequence: number | null; event_id: string | null } | null;
  method: string;
  disclaimer: string;
}

/** Единый интерфейс источника данных: live API или mock. */
export interface DataSource {
  readonly mode: "live" | "mock";
  /** tenant — slug организации; нужен, только если email есть в нескольких организациях. */
  login(email: string, password: string, tenant?: string): Promise<LoginResult>;
  /** Второй шаг входа: TOTP-код или одноразовый recovery-код. */
  verifyMfa(mfaToken: string, code: string): Promise<LoginResponse>;
  me(token: string): Promise<User>;
  logout(token: string): Promise<void>;
  facilities(token: string, signal?: AbortSignal): Promise<Facility[]>;
  createImport(token: string, facilityId: string, file: File, onProgress?: (fraction: number) => void): Promise<ImportReport>;
  createTelemetry(token: string, input: TelemetryRequest): Promise<ImportReport>;
  exportPek(token: string, id: string, format: "xlsx" | "csv", expectedHead?: string): Promise<Blob>;
  listImports(token: string, limit: number, offset: number, facilityId?: string): Promise<Page<ImportListItem>>;
  getImport(token: string, id: string): Promise<ImportReport>;
  remediateImport(token: string, id: string, input: RemediationRequest): Promise<ImportReport>;
  getIntegrity(token: string, id: string, expectedHead?: string): Promise<IntegrityReport>;
  getEvidence(token: string, id: string, expectedHead?: string): Promise<EvidenceManifest>;
  exportEvidence(token: string, id: string, sourceSha256: string, expectedHead?: string): Promise<Blob>;
  facilityAnalytics(token: string, facilityId: string, limit: number): Promise<FacilityHistory>;
  compareImports(token: string, baseId: string, againstId: string, facilityId?: string): Promise<ImportComparison>;
  audit(token: string, limit: number, offset: number): Promise<AuditPage>;
  auditIntegrity(token: string, tenantId?: string): Promise<AuditIntegrity>;
}

export interface TelemetryRequest {
  facility_id: string;
  source_system: string;
  external_batch_id?: string;
  observations: {
    observation_id: string; source_id: string; observed_at_utc: string;
    indicator: string; value: string | number; unit: string;
    facility_id?: string; status?: string;
  }[];
}

/** Additive API contracts for integrity, evidence and CSV snapshot analytics. */
/** Одиннадцать проверок: original_sha256, facility_binding, audit_binding, history_binding, remediation_chain, canonical_source, summary, totals, timeline, measurements, findings. */
export interface ImportIntegrity {
  status: "verified" | "mismatch";
  checks: Record<string, boolean>;
  method: string;
}
export interface IntegrityReport extends ImportIntegrity {
  import_id: string;
  /** Present only for a conditional check of a reviewed revision. */
  remediation_head?: string;
  disclaimer: string;
}
/** Evidence manifest v2: facility вместо facility_id, плюс contract, remediation, timeline и дайджест записей. */
export interface EvidenceManifestV2 {
  format: "izdar-evidence-manifest-v2";
  import_id: string;
  tenant_id: string;
  facility: { id: string; code: string; tenant_id: string };
  created_at: string;
  source: {
    filename: string; sha256: string; size_bytes: number; schema: string;
    source_format: string; canonical_sha256: string | null; conversion_version: string | null;
  };
  contract: { ruleset: string | null; contract_sha256: string | null; screening_sha256: string | null; limit_profile_sha256: string | null };
  remediation: { head: string | null; events: number };
  validation: {
    summary: Summary; totals: IndicatorTotal[]; timeline: TimelinePoint[]; findings: Issue[];
    records: { count: number; sha256: string };
  };
  verification: ImportIntegrity;
  disclaimer: string;
}
/** Ранее выпущенные манифесты v1 остаются читаемыми: facility_id вместо facility, без contract/remediation/records. */
export interface EvidenceManifestV1 {
  format: "izdar-evidence-manifest-v1";
  import_id: string;
  tenant_id: string;
  facility_id: string;
  created_at: string;
  source: { filename: string; sha256: string; size_bytes: number; schema: string };
  validation: { summary: Summary; totals: IndicatorTotal[]; findings: Issue[] };
  verification: ImportIntegrity;
  disclaimer: string;
}
export interface EvidenceManifest {
  manifest: EvidenceManifestV2 | EvidenceManifestV1;
  manifest_sha256: string;
  signed: boolean;
}
export interface ImportSnapshot {
  import_id: string;
  created_at: string;
  source: { filename: string; sha256: string };
  quality: {
    rows: number; accepted_rows: number; invalid_rows: number;
    errors: number; warnings: number; accepted_percent: number | null;
  };
  indicators: { indicator: string; total_kg: number }[];
}
/** Импорт, не прошедший проверку целостности: в snapshots не входит, суммы не учитываются. */
export interface ExcludedImport {
  import_id: string;
  created_at: string;
  filename: string;
  integrity_status: "mismatch" | string;
  failed_checks: string[];
}
export interface FacilityHistory {
  facility_id: string;
  total_imports: number;
  /** Включает исключённые импорты: snapshots.length может быть меньше. */
  returned_imports: number;
  limit: number;
  order: "created_at_ascending";
  integrity?: { verified: number; excluded: number };
  snapshots: ImportSnapshot[];
  excluded_imports?: ExcludedImport[];
  indicator_codes: string[];
  disclaimer: string;
}
export interface IndicatorDelta {
  indicator: string;
  base_total_kg: number | null;
  against_total_kg: number | null;
  delta_kg: number | null;
  delta_percent: number | null;
}
export interface ImportComparison {
  facility_id: string;
  base: ImportSnapshot;
  against: ImportSnapshot;
  quality_delta: { rows: number; accepted_rows: number; invalid_rows: number; errors: number; warnings: number };
  indicator_deltas: IndicatorDelta[];
  comparison_basis: "imported_file_snapshot";
  disclaimer: string;
}
