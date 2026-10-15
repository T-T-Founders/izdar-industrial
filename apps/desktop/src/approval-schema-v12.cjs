"use strict";
const TABLES = ["approval_packets", "approval_decisions"];
function migrateApprovals(db) {
  db.run("BEGIN");
  try {
    db.run(`CREATE TABLE approval_packets (
      id TEXT PRIMARY KEY,facility_id TEXT NOT NULL,period_id TEXT NOT NULL,report_revision_id TEXT NOT NULL UNIQUE,
      report_sha256 TEXT NOT NULL,version TEXT NOT NULL,actor TEXT NOT NULL,created_at TEXT NOT NULL,
      payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),output_sha256 TEXT NOT NULL CHECK(length(output_sha256)=64),
      UNIQUE(id,facility_id),
      CHECK(json_extract(payload_json,'$.id') IS id AND json_extract(payload_json,'$.facility_id') IS facility_id
        AND json_extract(payload_json,'$.period_id') IS period_id AND json_extract(payload_json,'$.report_revision_id') IS report_revision_id
        AND json_extract(payload_json,'$.report_sha256') IS report_sha256 AND json_extract(payload_json,'$.version') IS version
        AND json_extract(payload_json,'$.actor') IS actor AND json_extract(payload_json,'$.created_at') IS created_at),
      FOREIGN KEY(report_revision_id,facility_id,report_sha256) REFERENCES report_revisions(id,facility_id,output_sha256),
      FOREIGN KEY(period_id,facility_id) REFERENCES reporting_periods(id,facility_id))`);
    db.run(`CREATE TABLE approval_decisions (
      id TEXT PRIMARY KEY,packet_id TEXT NOT NULL,facility_id TEXT NOT NULL,sequence INTEGER NOT NULL CHECK(sequence BETWEEN 1 AND 50),
      previous_sha256 TEXT NOT NULL CHECK(length(previous_sha256)=64),decision TEXT NOT NULL CHECK(decision IN ('REQUESTED','RETURNED','REVIEWED_INTERNALLY')),
      version TEXT NOT NULL,actor TEXT NOT NULL,created_at TEXT NOT NULL,payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
      output_sha256 TEXT NOT NULL CHECK(length(output_sha256)=64),UNIQUE(packet_id,sequence),UNIQUE(packet_id,previous_sha256),
      CHECK(json_extract(payload_json,'$.id') IS id AND json_extract(payload_json,'$.packet_id') IS packet_id
        AND json_extract(payload_json,'$.sequence') IS sequence AND json_extract(payload_json,'$.previous_sha256') IS previous_sha256
        AND json_extract(payload_json,'$.decision') IS decision AND json_extract(payload_json,'$.version') IS version
        AND json_extract(payload_json,'$.actor') IS actor AND json_extract(payload_json,'$.created_at') IS created_at),
      FOREIGN KEY(packet_id,facility_id) REFERENCES approval_packets(id,facility_id))`);
    db.run(`CREATE TRIGGER approval_decisions_chain BEFORE INSERT ON approval_decisions WHEN NOT (
      (NEW.sequence=1 AND NEW.decision='REQUESTED' AND EXISTS(SELECT 1 FROM approval_packets p WHERE p.id=NEW.packet_id AND p.output_sha256=NEW.previous_sha256 AND p.version=NEW.version))
      OR (NEW.sequence>1 AND EXISTS(SELECT 1 FROM approval_decisions p WHERE p.packet_id=NEW.packet_id AND p.sequence=NEW.sequence-1 AND p.output_sha256=NEW.previous_sha256 AND p.version=NEW.version
        AND ((p.decision='REQUESTED' AND NEW.decision IN ('RETURNED','REVIEWED_INTERNALLY')) OR (p.decision='RETURNED' AND NEW.decision='REQUESTED')))))
      BEGIN SELECT RAISE(ABORT,'invalid approval decision chain'); END`);
    db.run(
      "CREATE INDEX approval_packets_period ON approval_packets(period_id,created_at)",
    );
    for (const table of TABLES)
      for (const op of ["UPDATE", "DELETE"])
        db.run(
          `CREATE TRIGGER ${table}_no_${op.toLowerCase()} BEFORE ${op} ON ${table} BEGIN SELECT RAISE(ABORT,'approval evidence is append-only'); END`,
        );
    db.run("PRAGMA user_version=12; COMMIT");
  } catch (error) {
    db.run("ROLLBACK");
    throw error;
  }
}
function verifyApprovals(db) {
  try {
    db.exec(
      "SELECT id,facility_id,period_id,report_revision_id,report_sha256,version,actor,created_at,payload_json,output_sha256 FROM approval_packets LIMIT 0",
    );
    db.exec(
      "SELECT id,packet_id,facility_id,sequence,previous_sha256,decision,version,actor,created_at,payload_json,output_sha256 FROM approval_decisions LIMIT 0",
    );
    for (const table of TABLES) {
      const count = db.exec(
        `SELECT count(*) FROM sqlite_master WHERE type='trigger' AND tbl_name='${table}' AND name IN ('${table}_no_update','${table}_no_delete'${table === "approval_decisions" ? ",'approval_decisions_chain'" : ""})`,
      )[0].values[0][0];
      if (count !== (table === "approval_decisions" ? 3 : 2)) throw Error();
    }
    if (
      db.exec(
        "SELECT count(*) FROM sqlite_master WHERE type='index' AND name='approval_packets_period'",
      )[0].values[0][0] !== 1
    )
      throw Error();
  } catch {
    throw Error("approval.schemaMismatch");
  }
}
module.exports = { TABLES, migrateApprovals, verifyApprovals };
