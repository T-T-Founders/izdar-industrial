"use strict";
const ZERO = "0".repeat(64);
const OBJECTS = {
  readiness_events: `CREATE TABLE readiness_events (id TEXT PRIMARY KEY, facility_id TEXT NOT NULL REFERENCES facilities(id), sequence INTEGER NOT NULL CHECK(sequence>0), kind TEXT NOT NULL CHECK(kind IN ('assessment','binding','acceptance','draft')), assessment_id TEXT REFERENCES readiness_events(id), payload_json TEXT NOT NULL CHECK(json_valid(payload_json)), reason TEXT NOT NULL, actor TEXT NOT NULL, created_at TEXT NOT NULL, previous_hash TEXT NOT NULL, hash TEXT NOT NULL, UNIQUE(facility_id,sequence))`,
  readiness_heads: `CREATE TABLE readiness_heads (facility_id TEXT PRIMARY KEY REFERENCES facilities(id), sequence INTEGER NOT NULL, hash TEXT NOT NULL)`,
  ix_readiness_assessment: `CREATE INDEX ix_readiness_assessment ON readiness_events(facility_id,assessment_id,sequence)`,
  readiness_no_update: `CREATE TRIGGER readiness_no_update BEFORE UPDATE ON readiness_events BEGIN SELECT RAISE(ABORT,'readiness evidence is append-only'); END`,
  readiness_no_delete: `CREATE TRIGGER readiness_no_delete BEFORE DELETE ON readiness_events BEGIN SELECT RAISE(ABORT,'readiness evidence is append-only'); END`,
  readiness_no_replace: `CREATE TRIGGER readiness_no_replace BEFORE INSERT ON readiness_events WHEN EXISTS(SELECT 1 FROM readiness_events WHERE id=NEW.id OR (facility_id=NEW.facility_id AND sequence=NEW.sequence)) BEGIN SELECT RAISE(ABORT,'readiness evidence cannot be replaced'); END`,
  readiness_scope: `CREATE TRIGGER readiness_scope BEFORE INSERT ON readiness_events WHEN (NEW.kind='assessment' AND NEW.assessment_id IS NOT NULL) OR (NEW.kind<>'assessment' AND NOT EXISTS(SELECT 1 FROM readiness_events WHERE id=NEW.assessment_id AND kind='assessment' AND facility_id=NEW.facility_id)) BEGIN SELECT RAISE(ABORT,'readiness scope mismatch'); END`,
  readiness_chain: `CREATE TRIGGER readiness_chain BEFORE INSERT ON readiness_events WHEN NEW.sequence IS NOT COALESCE((SELECT max(sequence) FROM readiness_events WHERE facility_id=NEW.facility_id),0)+1 OR NEW.previous_hash IS NOT COALESCE((SELECT hash FROM readiness_events WHERE facility_id=NEW.facility_id ORDER BY sequence DESC LIMIT 1),'${ZERO}') BEGIN SELECT RAISE(ABORT,'readiness chain mismatch'); END`,
  readiness_head_no_delete: `CREATE TRIGGER readiness_head_no_delete BEFORE DELETE ON readiness_heads BEGIN SELECT RAISE(ABORT,'readiness head cannot be deleted'); END`,
  readiness_head_insert: `CREATE TRIGGER readiness_head_insert BEFORE INSERT ON readiness_heads WHEN EXISTS(SELECT 1 FROM readiness_heads WHERE facility_id=NEW.facility_id) OR NEW.sequence<>1 OR NOT EXISTS(SELECT 1 FROM readiness_events WHERE facility_id=NEW.facility_id AND sequence=1 AND hash=NEW.hash) BEGIN SELECT RAISE(ABORT,'readiness head cannot be replaced'); END`,
  readiness_head_forward: `CREATE TRIGGER readiness_head_forward BEFORE UPDATE ON readiness_heads WHEN NEW.facility_id IS NOT OLD.facility_id OR NEW.sequence<>OLD.sequence+1 OR NOT EXISTS(SELECT 1 FROM readiness_events WHERE facility_id=NEW.facility_id AND sequence=NEW.sequence AND hash=NEW.hash AND previous_hash=OLD.hash) BEGIN SELECT RAISE(ABORT,'readiness head must move forward'); END`,
  readiness_head_advance: `CREATE TRIGGER readiness_head_advance AFTER INSERT ON readiness_events BEGIN UPDATE readiness_heads SET sequence=NEW.sequence,hash=NEW.hash WHERE facility_id=NEW.facility_id; INSERT INTO readiness_heads(facility_id,sequence,hash) SELECT NEW.facility_id,NEW.sequence,NEW.hash WHERE NOT EXISTS(SELECT 1 FROM readiness_heads WHERE facility_id=NEW.facility_id); END`,
};
function migrateReadiness(db) {
  db.run("BEGIN");
  try {
    for (const sql of Object.values(OBJECTS)) db.run(sql);
    db.run("PRAGMA user_version=23");
    db.run("COMMIT");
  } catch (error) {
    db.run("ROLLBACK");
    throw error;
  }
}
function verifyReadiness(db) {
  const actual = new Map(
    db
      .all(
        "SELECT name,sql FROM sqlite_master WHERE type IN ('table','index','trigger')",
      )
      .map((r) => [r.name, r.sql]),
  );
  const normalized = (s) => String(s).replace(/\s+/g, " ").trim();
  for (const [name, sql] of Object.entries(OBJECTS))
    if (normalized(actual.get(name)) !== normalized(sql))
      throw Error("readiness.integrity");
}
module.exports = { OBJECTS, migrateReadiness, verifyReadiness };
