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

export interface RemediationRequest {
  row_number: number;
  action: "replace" | "confirm";
  new_value?: string;
  reason: string;
}

export interface ImportReport extends ImportListItem {
  contract_snapshot?: typeof import("../../../data/data-contract.json");
  validation_ruleset?: string | null;
  limit_profile_snapshot?: { facility_id: string; limits: { indicator: string; source_id?: string | null; max_kg_per_observation: number }[] } | null;
  remediations?: RemediationEvent[];
  remediation_head?: string;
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
  actor_user_id: string | null;
  action: string;
  subject_type: string | null;
  subject_id: string | null;
  metadata: Record<string, unknown>;
  happened_at: string;
}

export interface AuditPage {
  items: AuditEvent[];
  limit: number;
  offset: number;
}

/** Единый интерфейс источника данных: live API или mock. */
export interface DataSource {
  readonly mode: "live" | "mock";
  login(email: string, password: string): Promise<LoginResponse>;
  me(token: string): Promise<User>;
  logout(token: string): Promise<void>;
  facilities(token: string): Promise<Facility[]>;
  createImport(token: string, facilityId: string, file: File, onProgress?: (fraction: number) => void): Promise<ImportReport>;
  createTelemetry(token: string, input: TelemetryRequest): Promise<ImportReport>;
  exportPek(token: string, id: string, format: "xlsx" | "csv"): Promise<Blob>;
  listImports(token: string, limit: number, offset: number, facilityId?: string): Promise<Page<ImportListItem>>;
  getImport(token: string, id: string): Promise<ImportReport>;
  remediateImport(token: string, id: string, input: RemediationRequest): Promise<ImportReport>;
  getIntegrity(token: string, id: string): Promise<IntegrityReport>;
  getEvidence(token: string, id: string): Promise<EvidenceManifest>;
  facilityAnalytics(token: string, facilityId: string, limit: number): Promise<FacilityHistory>;
  compareImports(token: string, baseId: string, againstId: string): Promise<ImportComparison>;
  audit(token: string, limit: number, offset: number): Promise<AuditPage>;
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
export interface IntegrityReport {
  import_id: string;
  status: "verified" | "mismatch";
  checks: Record<string, boolean>;
  method: string;
  disclaimer: string;
}
export interface EvidenceManifest {
  manifest: Record<string, unknown>;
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
export interface FacilityHistory {
  facility_id: string;
  total_imports: number;
  returned_imports: number;
  limit: number;
  order: "created_at_ascending";
  snapshots: ImportSnapshot[];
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
