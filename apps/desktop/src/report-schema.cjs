"use strict";
const TABLES = Object.freeze(["report_revisions", "report_review_decisions"]);
function migrateReports(db) {
  db.run("BEGIN");
  try {
    db.run(`CREATE TABLE report_revisions (
    id TEXT PRIMARY KEY, facility_id TEXT NOT NULL, period_id TEXT NOT NULL, report_type TEXT NOT NULL CHECK(report_type IN ('pek','fno870','air2tp')),
    definition_version TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>0), supersedes_id TEXT UNIQUE, supersedes_sha256 TEXT,
    approval_state TEXT NOT NULL CHECK(approval_state IN ('DRAFT','READY_FOR_SPECIALIST_REVIEW','REVIEWED_INTERNALLY')),
    manifest_json TEXT NOT NULL CHECK(json_valid(manifest_json)), output_sha256 TEXT NOT NULL CHECK(length(output_sha256)=64),
    actor TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(id,facility_id), UNIQUE(id,facility_id,output_sha256),
    CHECK((supersedes_id IS NULL)=(supersedes_sha256 IS NULL)),
    CHECK(supersedes_sha256 IS NULL OR length(supersedes_sha256)=64),
    UNIQUE(facility_id,period_id,report_type,version),
    FOREIGN KEY(period_id,facility_id) REFERENCES reporting_periods(id,facility_id),
    FOREIGN KEY(supersedes_id,facility_id,supersedes_sha256) REFERENCES report_revisions(id,facility_id,output_sha256))`);
    db.run(
      "CREATE UNIQUE INDEX ix_report_root ON report_revisions(facility_id,period_id,report_type) WHERE supersedes_id IS NULL",
    );
    db.run(
      "CREATE INDEX ix_report_period ON report_revisions(period_id,report_type,version)",
    );
    db.run(`CREATE TRIGGER report_revision_chain BEFORE INSERT ON report_revisions WHEN
    (NEW.supersedes_id IS NULL AND NEW.version<>1) OR (NEW.supersedes_id IS NOT NULL AND NOT EXISTS(
      SELECT 1 FROM report_revisions p WHERE p.id=NEW.supersedes_id AND p.facility_id=NEW.facility_id AND p.period_id=NEW.period_id
      AND p.report_type=NEW.report_type AND p.version+1=NEW.version))
    BEGIN SELECT RAISE(ABORT,'invalid report revision chain'); END`);
    db.run(`CREATE TABLE report_review_decisions (
    id TEXT PRIMARY KEY, facility_id TEXT NOT NULL, report_revision_id TEXT NOT NULL UNIQUE,
    decision TEXT NOT NULL CHECK(decision IN ('READY_FOR_SPECIALIST_REVIEW','REVIEWED_INTERNALLY')),
    payload_json TEXT NOT NULL CHECK(json_valid(payload_json)), payload_sha256 TEXT NOT NULL CHECK(length(payload_sha256)=64),
    actor TEXT NOT NULL, created_at TEXT NOT NULL,
    FOREIGN KEY(report_revision_id,facility_id) REFERENCES report_revisions(id,facility_id))`);
    for (const table of TABLES)
      for (const op of ["UPDATE", "DELETE"])
        db.run(`CREATE TRIGGER ${table}_no_${op.toLowerCase()} BEFORE ${op} ON ${table}
    BEGIN SELECT RAISE(ABORT,'report evidence is append-only'); END`);
    db.run("PRAGMA user_version=10; COMMIT");
  } catch (error) {
    db.run("ROLLBACK");
    throw error;
  }
}
function verifyReports(db) {
  try {
    for (const table of TABLES) {
      db.exec(
        `SELECT ${table === "report_revisions" ? "id,facility_id,period_id,report_type,definition_version,version,supersedes_id,supersedes_sha256,approval_state,manifest_json,output_sha256,actor,created_at" : "id,facility_id,report_revision_id,decision,payload_json,payload_sha256,actor,created_at"} FROM ${table} LIMIT 0`,
      );
      if (
        db.exec(
          `SELECT count(*) FROM sqlite_master WHERE type='trigger' AND tbl_name='${table}' AND name IN ('${table}_no_update','${table}_no_delete')`,
        )[0].values[0][0] !== 2
      )
        throw new Error();
    }
    if (
      db.exec(
        "SELECT count(*) FROM sqlite_master WHERE type='index' AND name IN ('ix_report_root','ix_report_period')",
      )[0].values[0][0] !== 2
    )
      throw new Error();
    if (
      db.exec(
        "SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name='report_revision_chain'",
      )[0].values[0][0] !== 1
    )
      throw new Error();
  } catch {
    throw new Error("report.schemaMismatch");
  }
}
module.exports = { TABLES, migrateReports, verifyReports };
