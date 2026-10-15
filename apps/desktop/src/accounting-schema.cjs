"use strict";

// Version 6 is reserved by intake PR #27. Do not confuse its schema with ours.
const ACCOUNTING_SCHEMA_VERSION = 7;
function migrateAccounting(db) {
  db.run("BEGIN TRANSACTION");
  try {
    db.run(`CREATE TABLE emission_sources (
      id TEXT PRIMARY KEY, facility_id TEXT NOT NULL REFERENCES facilities(id),
      code TEXT NOT NULL, name TEXT NOT NULL, actor TEXT NOT NULL, created_at TEXT NOT NULL,
      UNIQUE(facility_id,code), UNIQUE(id,facility_id))`);
    db.run(`CREATE TABLE reporting_periods (
      id TEXT PRIMARY KEY, facility_id TEXT NOT NULL REFERENCES facilities(id),
      name TEXT NOT NULL, start_utc TEXT NOT NULL, end_utc TEXT NOT NULL,
      start_original TEXT NOT NULL, end_original TEXT NOT NULL, time_zone TEXT NOT NULL,
      policy_version TEXT NOT NULL, actor TEXT NOT NULL, created_at TEXT NOT NULL,
      CHECK(start_utc < end_utc), UNIQUE(facility_id,name), UNIQUE(id,facility_id))`);
    db.run("CREATE UNIQUE INDEX ix_imports_id_facility ON imports(id,facility_id)");
    db.run(`CREATE TABLE period_measurements (
      id TEXT PRIMARY KEY, facility_id TEXT NOT NULL REFERENCES facilities(id),
      source_id TEXT NOT NULL, period_id TEXT NOT NULL, import_id TEXT NOT NULL,
      row_number INTEGER NOT NULL CHECK(row_number BETWEEN 2 AND 5001),
      fact_type TEXT NOT NULL CHECK(fact_type IN ('instantaneous','interval_mass','cumulative_meter','estimated')),
      indicator TEXT NOT NULL, observed_at_utc TEXT NOT NULL, observation_id TEXT NOT NULL,
      value_text TEXT NOT NULL, unit TEXT NOT NULL CHECK(unit IN ('kg','g','t')),
      start_utc TEXT, end_utc TEXT, start_original TEXT, end_original TEXT,
      source_sha256 TEXT NOT NULL CHECK(length(source_sha256)=64),
      remediation_head TEXT NOT NULL CHECK(length(remediation_head)=64),
      record_sha256 TEXT NOT NULL CHECK(length(record_sha256)=64),
      reason TEXT NOT NULL CHECK(length(reason) BETWEEN 1 AND 1000),
      actor TEXT NOT NULL, created_at TEXT NOT NULL, supersedes_id TEXT UNIQUE REFERENCES period_measurements(id),
      FOREIGN KEY(source_id,facility_id) REFERENCES emission_sources(id,facility_id),
      FOREIGN KEY(period_id,facility_id) REFERENCES reporting_periods(id,facility_id),
      FOREIGN KEY(import_id,facility_id) REFERENCES imports(id,facility_id),
      CHECK((fact_type='interval_mass' AND start_utc IS NOT NULL AND end_utc IS NOT NULL
        AND start_original IS NOT NULL AND end_original IS NOT NULL AND start_utc < end_utc)
        OR (fact_type<>'interval_mass' AND start_utc IS NULL AND end_utc IS NULL
          AND start_original IS NULL AND end_original IS NULL)))`);
    db.run("CREATE UNIQUE INDEX ix_measurement_root ON period_measurements(import_id,row_number) WHERE supersedes_id IS NULL");
    db.run("CREATE INDEX ix_measurement_stream ON period_measurements(period_id,source_id,indicator)");
    db.run(`CREATE TABLE coverage_runs (
      id TEXT PRIMARY KEY, facility_id TEXT NOT NULL, source_id TEXT NOT NULL, period_id TEXT NOT NULL,
      indicator TEXT NOT NULL, policy_version TEXT NOT NULL, result_json TEXT NOT NULL,
      output_sha256 TEXT NOT NULL CHECK(length(output_sha256)=64), actor TEXT NOT NULL, created_at TEXT NOT NULL,
      FOREIGN KEY(source_id,facility_id) REFERENCES emission_sources(id,facility_id),
      FOREIGN KEY(period_id,facility_id) REFERENCES reporting_periods(id,facility_id))`);
    db.run("CREATE INDEX ix_coverage_period ON coverage_runs(period_id,created_at,id)");
    for (const table of ["emission_sources", "reporting_periods", "period_measurements", "coverage_runs"]) {
      for (const operation of ["UPDATE", "DELETE"]) {
        db.run(`CREATE TRIGGER ${table}_no_${operation.toLowerCase()} BEFORE ${operation} ON ${table}
          BEGIN SELECT RAISE(ABORT,'accounting evidence is append-only'); END`);
      }
    }
    db.run("PRAGMA user_version=7");
    db.run("COMMIT");
  } catch (error) {
    db.run("ROLLBACK");
    throw error;
  }
}
function verifyAccountingSchema(db) {
  try {
    for (const [table, columns] of [
      ["emission_sources", "id,facility_id,code,name,actor,created_at"],
      ["reporting_periods", "id,facility_id,start_utc,end_utc,start_original,end_original,time_zone,policy_version"],
      ["period_measurements", "id,source_id,period_id,import_id,row_number,fact_type,record_sha256,source_sha256,remediation_head,supersedes_id"],
      ["coverage_runs", "id,facility_id,source_id,period_id,policy_version,result_json,output_sha256"],
    ]) {
      db.exec(`SELECT ${columns} FROM ${table} LIMIT 0`);
      const result = db.exec(`SELECT count(*) FROM sqlite_master WHERE type='trigger' AND tbl_name='${table}'
        AND name IN ('${table}_no_update','${table}_no_delete')`);
      if (result[0].values[0][0] !== 2) throw new Error("Missing accounting evidence guards");
    }
  } catch { throw new Error("accounting.schemaMismatch"); }
}
module.exports = { ACCOUNTING_SCHEMA_VERSION, migrateAccounting, verifyAccountingSchema };
