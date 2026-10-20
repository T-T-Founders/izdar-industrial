"use strict";
// Internal monitoring settings only. No changes to historical imports or evaluators.
const TABLES = {
  monitoring_revisions: `CREATE TABLE monitoring_revisions (id TEXT PRIMARY KEY, facility_id TEXT NOT NULL REFERENCES facilities(id), stream TEXT NOT NULL, sequence INTEGER NOT NULL CHECK(sequence>0), payload_json TEXT NOT NULL, reason TEXT NOT NULL, actor TEXT NOT NULL, created_at TEXT NOT NULL, previous_hash TEXT NOT NULL, hash TEXT NOT NULL, UNIQUE(facility_id,stream,sequence))`,
};
const TRIGGERS = {
  monitoring_no_update: "CREATE TRIGGER monitoring_no_update BEFORE UPDATE ON monitoring_revisions BEGIN SELECT RAISE(ABORT,'monitoring settings are append-only'); END",
  monitoring_no_delete: "CREATE TRIGGER monitoring_no_delete BEFORE DELETE ON monitoring_revisions BEGIN SELECT RAISE(ABORT,'monitoring settings are append-only'); END",
  monitoring_no_replace: "CREATE TRIGGER monitoring_no_replace BEFORE INSERT ON monitoring_revisions WHEN EXISTS(SELECT 1 FROM monitoring_revisions WHERE id=NEW.id OR (facility_id=NEW.facility_id AND stream=NEW.stream AND sequence=NEW.sequence)) BEGIN SELECT RAISE(ABORT,'monitoring settings cannot be replaced'); END",
  monitoring_chain: `CREATE TRIGGER monitoring_chain BEFORE INSERT ON monitoring_revisions WHEN NEW.sequence IS NOT COALESCE((SELECT max(sequence) FROM monitoring_revisions WHERE facility_id=NEW.facility_id AND stream=NEW.stream),0)+1 OR NEW.previous_hash IS NOT COALESCE((SELECT hash FROM monitoring_revisions WHERE facility_id=NEW.facility_id AND stream=NEW.stream ORDER BY sequence DESC LIMIT 1),'${'0'.repeat(64)}') BEGIN SELECT RAISE(ABORT,'monitoring chain mismatch'); END`,
};
function migrateMonitoring(db) {
  db.run('BEGIN TRANSACTION');
  try { for (const sql of [...Object.values(TABLES), ...Object.values(TRIGGERS)]) db.run(sql); db.run('PRAGMA user_version=21'); db.run('COMMIT'); }
  catch (error) { db.run('ROLLBACK'); throw error; }
}
function verifyMonitoring(db) {
  const objects = new Map(db.all("SELECT name,sql FROM sqlite_master WHERE type IN ('table','trigger')").map(r => [r.name, r.sql]));
  const norm = value => String(value).replace(/\s+/g, ' ').trim();
  for (const [name, sql] of Object.entries({...TABLES, ...TRIGGERS})) if (norm(objects.get(name)) !== norm(sql)) throw Error('monitor.integrity');
}
module.exports = { TABLES, TRIGGERS, migrateMonitoring, verifyMonitoring };
