-- Exact historical table/trigger shapes before canonical intake and snapshots.
CREATE TABLE organizations (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE facilities (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL REFERENCES organizations(id), code TEXT NOT NULL, name TEXT NOT NULL, created_at TEXT NOT NULL, limit_profile_json TEXT, UNIQUE(organization_id,code));
CREATE TABLE imports (id TEXT PRIMARY KEY, facility_id TEXT NOT NULL REFERENCES facilities(id), filename TEXT NOT NULL, sha256 TEXT NOT NULL, original_csv BLOB NOT NULL, summary_json TEXT NOT NULL, records_json TEXT NOT NULL, issues_json TEXT NOT NULL, totals_json TEXT NOT NULL, timeline_json TEXT NOT NULL, created_at TEXT NOT NULL, limit_profile_json TEXT, validation_ruleset TEXT, remediation_head TEXT, UNIQUE(facility_id,sha256));
CREATE INDEX ix_imports_facility_created ON imports(facility_id,created_at DESC);
CREATE TABLE row_remediations (id TEXT PRIMARY KEY, import_id TEXT NOT NULL REFERENCES imports(id), sequence INTEGER NOT NULL, payload_json TEXT NOT NULL, UNIQUE(import_id,sequence));
CREATE INDEX ix_row_remediations_import_sequence ON row_remediations(import_id,sequence);
CREATE TRIGGER row_remediations_no_update BEFORE UPDATE ON row_remediations BEGIN SELECT RAISE(ABORT,'remediation ledger is append-only'); END;
CREATE TRIGGER row_remediations_no_delete BEFORE DELETE ON row_remediations BEGIN SELECT RAISE(ABORT,'remediation ledger is append-only'); END;
PRAGMA user_version=3;
