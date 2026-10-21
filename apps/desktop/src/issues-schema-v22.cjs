"use strict";
const ZERO = "0".repeat(64);
const STATUSES =
  "'new','under_review','awaiting_confirmation','resolved','dismissed'";
const TABLES = {
  issue_scans: `CREATE TABLE issue_scans (id TEXT PRIMARY KEY, facility_id TEXT NOT NULL REFERENCES facilities(id), sequence INTEGER NOT NULL CHECK(sequence>0), snapshot_json TEXT NOT NULL, fingerprint TEXT NOT NULL, actor TEXT NOT NULL, created_at TEXT NOT NULL, previous_hash TEXT NOT NULL, hash TEXT NOT NULL, UNIQUE(facility_id,sequence))`,
  operational_issues: `CREATE TABLE operational_issues (id TEXT PRIMARY KEY, facility_id TEXT NOT NULL REFERENCES facilities(id), identity_json TEXT NOT NULL, created_at TEXT NOT NULL, hash TEXT NOT NULL)`,
  issue_events: `CREATE TABLE issue_events (id TEXT PRIMARY KEY, issue_id TEXT NOT NULL REFERENCES operational_issues(id), sequence INTEGER NOT NULL CHECK(sequence>0), kind TEXT NOT NULL CHECK(kind IN ('detection','review','note')), status TEXT NOT NULL CHECK(status IN (${STATUSES})), presence TEXT NOT NULL CHECK(presence IN ('present','absent','unknown','outside_scope')), scan_id TEXT NOT NULL REFERENCES issue_scans(id), evidence_json TEXT NOT NULL, reason TEXT NOT NULL, actor TEXT NOT NULL, created_at TEXT NOT NULL, previous_hash TEXT NOT NULL, hash TEXT NOT NULL, UNIQUE(issue_id,sequence))`,
};
const HEAD_TABLES = {
  issue_heads:
    "CREATE TABLE issue_heads (issue_id TEXT PRIMARY KEY REFERENCES operational_issues(id), sequence INTEGER NOT NULL, hash TEXT NOT NULL)",
  issue_scan_heads:
    "CREATE TABLE issue_scan_heads (facility_id TEXT PRIMARY KEY REFERENCES facilities(id), sequence INTEGER NOT NULL, hash TEXT NOT NULL)",
};
const INDEXES = {
  ix_operational_issues_facility:
    "CREATE INDEX ix_operational_issues_facility ON operational_issues(facility_id,id)",
};
const TRIGGERS = {};
for (const table of Object.keys(TABLES)) {
  for (const action of ["UPDATE", "DELETE"])
    TRIGGERS[table + "_no_" + action.toLowerCase()] =
      `CREATE TRIGGER ${table}_no_${action.toLowerCase()} BEFORE ${action} ON ${table} BEGIN SELECT RAISE(ABORT,'issue evidence is append-only'); END`;
  const match =
    table === "issue_scans"
      ? "id=NEW.id OR (facility_id=NEW.facility_id AND sequence=NEW.sequence)"
      : table === "issue_events"
        ? "id=NEW.id OR (issue_id=NEW.issue_id AND sequence=NEW.sequence)"
        : "id=NEW.id";
  TRIGGERS[table + "_no_replace"] =
    `CREATE TRIGGER ${table}_no_replace BEFORE INSERT ON ${table} WHEN EXISTS(SELECT 1 FROM ${table} WHERE ${match}) BEGIN SELECT RAISE(ABORT,'issue evidence cannot be replaced'); END`;
}
TRIGGERS.issue_scan_chain = `CREATE TRIGGER issue_scan_chain BEFORE INSERT ON issue_scans WHEN NEW.sequence IS NOT COALESCE((SELECT max(sequence) FROM issue_scans WHERE facility_id=NEW.facility_id),0)+1 OR NEW.previous_hash IS NOT COALESCE((SELECT hash FROM issue_scans WHERE facility_id=NEW.facility_id ORDER BY sequence DESC LIMIT 1),'${ZERO}') BEGIN SELECT RAISE(ABORT,'issue scan chain mismatch'); END`;
TRIGGERS.issue_event_chain = `CREATE TRIGGER issue_event_chain BEFORE INSERT ON issue_events WHEN NEW.sequence IS NOT COALESCE((SELECT max(sequence) FROM issue_events WHERE issue_id=NEW.issue_id),0)+1 OR NEW.previous_hash IS NOT COALESCE((SELECT hash FROM issue_events WHERE issue_id=NEW.issue_id ORDER BY sequence DESC LIMIT 1),'${ZERO}') BEGIN SELECT RAISE(ABORT,'issue event chain mismatch'); END`;
TRIGGERS.issue_event_scope = `CREATE TRIGGER issue_event_scope BEFORE INSERT ON issue_events WHEN NOT EXISTS(SELECT 1 FROM operational_issues i JOIN issue_scans s ON s.facility_id=i.facility_id WHERE i.id=NEW.issue_id AND s.id=NEW.scan_id) BEGIN SELECT RAISE(ABORT,'issue event scope mismatch'); END`;
TRIGGERS.issue_event_state = `CREATE TRIGGER issue_event_state BEFORE INSERT ON issue_events WHEN (NEW.kind='review' AND NEW.status='resolved' AND NEW.presence<>'absent') OR (NEW.sequence=1 AND (NEW.kind<>'detection' OR NEW.status<>'new' OR NEW.presence<>'present')) OR (NEW.sequence>1 AND ((NEW.kind='detection' AND NEW.status IS NOT (SELECT status FROM issue_events WHERE issue_id=NEW.issue_id ORDER BY sequence DESC LIMIT 1)) OR (NEW.kind<>'detection' AND (NEW.presence IS NOT (SELECT presence FROM issue_events WHERE issue_id=NEW.issue_id ORDER BY sequence DESC LIMIT 1) OR NEW.scan_id IS NOT (SELECT scan_id FROM issue_events WHERE issue_id=NEW.issue_id ORDER BY sequence DESC LIMIT 1) OR NEW.evidence_json IS NOT (SELECT evidence_json FROM issue_events WHERE issue_id=NEW.issue_id ORDER BY sequence DESC LIMIT 1))) OR (NEW.kind='note' AND NEW.status IS NOT (SELECT status FROM issue_events WHERE issue_id=NEW.issue_id ORDER BY sequence DESC LIMIT 1)))) BEGIN SELECT RAISE(ABORT,'issue event state mismatch'); END`;
// Forward-only head projections bind each ledger tail without rewriting any event.
for (const [head, ledger, key] of [
  ["issue_heads", "issue_events", "issue_id"],
  ["issue_scan_heads", "issue_scans", "facility_id"],
]) {
  TRIGGERS[head + "_no_delete"] =
    `CREATE TRIGGER ${head}_no_delete BEFORE DELETE ON ${head} BEGIN SELECT RAISE(ABORT,'issue head cannot be deleted'); END`;
  TRIGGERS[head + "_insert"] =
    `CREATE TRIGGER ${head}_insert BEFORE INSERT ON ${head} WHEN EXISTS(SELECT 1 FROM ${head} WHERE ${key}=NEW.${key}) OR NEW.sequence<>1 OR NOT EXISTS(SELECT 1 FROM ${ledger} WHERE ${key}=NEW.${key} AND sequence=1 AND hash=NEW.hash) BEGIN SELECT RAISE(ABORT,'issue head cannot be replaced'); END`;
  TRIGGERS[head + "_forward"] =
    `CREATE TRIGGER ${head}_forward BEFORE UPDATE ON ${head} WHEN NEW.${key} IS NOT OLD.${key} OR NEW.sequence<>OLD.sequence+1 OR NOT EXISTS(SELECT 1 FROM ${ledger} WHERE ${key}=NEW.${key} AND sequence=NEW.sequence AND hash=NEW.hash AND previous_hash=OLD.hash) BEGIN SELECT RAISE(ABORT,'issue head must move forward'); END`;
  TRIGGERS[head + "_advance"] =
    `CREATE TRIGGER ${head}_advance AFTER INSERT ON ${ledger} BEGIN UPDATE ${head} SET sequence=NEW.sequence,hash=NEW.hash WHERE ${key}=NEW.${key}; INSERT INTO ${head}(${key},sequence,hash) SELECT NEW.${key},NEW.sequence,NEW.hash WHERE NOT EXISTS(SELECT 1 FROM ${head} WHERE ${key}=NEW.${key}); END`;
}
function migrateIssues(db) {
  db.run("BEGIN TRANSACTION");
  try {
    for (const sql of [
      ...Object.values(TABLES),
      ...Object.values(HEAD_TABLES),
      ...Object.values(INDEXES),
      ...Object.values(TRIGGERS),
    ])
      db.run(sql);
    db.run("PRAGMA user_version=22");
    db.run("COMMIT");
  } catch (e) {
    db.run("ROLLBACK");
    throw e;
  }
}
function verifyIssues(db) {
  const objects = new Map(
    db
      .all(
        "SELECT name,sql FROM sqlite_master WHERE type IN ('table','index','trigger')",
      )
      .map((r) => [r.name, r.sql]),
  );
  const norm = (v) => String(v).replace(/\s+/g, " ").trim();
  for (const [name, sql] of Object.entries({
    ...TABLES,
    ...HEAD_TABLES,
    ...INDEXES,
    ...TRIGGERS,
  }))
    if (norm(objects.get(name)) !== norm(sql)) throw Error("issues.integrity");
}
module.exports = {
  TABLES,
  HEAD_TABLES,
  INDEXES,
  TRIGGERS,
  migrateIssues,
  verifyIssues,
};
