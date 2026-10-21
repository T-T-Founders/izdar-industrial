"use strict";
// Additive opt-in only: old folder approvals never acquire JSON permissions.
const OBJECTS = {
  hub_gateway_folders: `CREATE TABLE hub_gateway_folders (folder_id TEXT PRIMARY KEY REFERENCES hub_folders(id), protocol TEXT NOT NULL CHECK(protocol='gateway-evidence-v1'), approval_hash TEXT NOT NULL CHECK(length(approval_hash)=64))`,
  hub_gateway_no_update: `CREATE TRIGGER hub_gateway_no_update BEFORE UPDATE ON hub_gateway_folders BEGIN SELECT RAISE(ABORT,'gateway approval is immutable'); END`,
  hub_gateway_no_delete: `CREATE TRIGGER hub_gateway_no_delete BEFORE DELETE ON hub_gateway_folders BEGIN SELECT RAISE(ABORT,'gateway approval is immutable'); END`,
  hub_gateway_no_replace: `CREATE TRIGGER hub_gateway_no_replace BEFORE INSERT ON hub_gateway_folders WHEN EXISTS(SELECT 1 FROM hub_gateway_folders WHERE folder_id=NEW.folder_id) BEGIN SELECT RAISE(ABORT,'gateway approval cannot be replaced'); END`,
  hub_gateway_receipts: `CREATE TABLE hub_gateway_receipts (job_id TEXT PRIMARY KEY REFERENCES hub_jobs(id), import_id TEXT NOT NULL REFERENCES imports(id), source_sha256 TEXT NOT NULL, completion_hash TEXT NOT NULL, payload_json TEXT NOT NULL CHECK(json_valid(payload_json)), hash TEXT NOT NULL CHECK(length(hash)=64))`,
  hub_gateway_receipt_no_update: `CREATE TRIGGER hub_gateway_receipt_no_update BEFORE UPDATE ON hub_gateway_receipts BEGIN SELECT RAISE(ABORT,'gateway receipt is immutable'); END`,
  hub_gateway_receipt_no_delete: `CREATE TRIGGER hub_gateway_receipt_no_delete BEFORE DELETE ON hub_gateway_receipts BEGIN SELECT RAISE(ABORT,'gateway receipt is immutable'); END`,
  hub_gateway_receipt_no_replace: `CREATE TRIGGER hub_gateway_receipt_no_replace BEFORE INSERT ON hub_gateway_receipts WHEN EXISTS(SELECT 1 FROM hub_gateway_receipts WHERE job_id=NEW.job_id) BEGIN SELECT RAISE(ABORT,'gateway receipt cannot be replaced'); END`,
  hub_gateway_receipt_scope: `CREATE TRIGGER hub_gateway_receipt_scope BEFORE INSERT ON hub_gateway_receipts WHEN NOT EXISTS(SELECT 1 FROM hub_jobs j JOIN hub_gateway_folders g ON g.folder_id=j.folder_id JOIN imports i ON i.id=NEW.import_id JOIN hub_job_events e ON e.job_id=j.id AND e.state='completed' WHERE j.id=NEW.job_id AND j.facility_id=i.facility_id AND j.sha256=i.sha256 AND j.sha256=NEW.source_sha256 AND i.source_format='gateway-json' AND e.import_id=i.id AND e.hash=NEW.completion_hash) BEGIN SELECT RAISE(ABORT,'gateway receipt scope mismatch'); END`,
  hub_gateway_initial: `CREATE TRIGGER hub_gateway_initial BEFORE INSERT ON hub_gateway_folders WHEN EXISTS(SELECT 1 FROM hub_jobs WHERE folder_id=NEW.folder_id) OR (SELECT count(*) FROM hub_folder_events WHERE folder_id=NEW.folder_id)<>1 BEGIN SELECT RAISE(ABORT,'gateway requires a new folder approval'); END`,
};
function verify(db) {
  const actual = new Map(
    db.all("SELECT name,sql FROM sqlite_master").map((r) => [r.name, r.sql]),
  );
  const norm = (s) => String(s).replace(/\s+/g, " ").trim();
  for (const [name, sql] of Object.entries(OBJECTS))
    if (norm(actual.get(name)) !== norm(sql))
      throw Error("hub.integrityMismatch");
}
function migrate(db) {
  db.run("BEGIN");
  try {
    for (const sql of Object.values(OBJECTS)) db.run(sql);
    db.run("PRAGMA user_version=24");
    db.run("COMMIT");
  } catch (error) {
    db.run("ROLLBACK");
    throw error;
  }
}
module.exports = { OBJECTS, verify, migrate };
