"use strict";
// Additive queue metadata and source snapshots. Existing import/evaluator tables and hashes are untouched.
const TABLES = {
  hub_folders: `CREATE TABLE hub_folders (id TEXT PRIMARY KEY, facility_id TEXT NOT NULL REFERENCES facilities(id), path TEXT NOT NULL, device TEXT NOT NULL, inode TEXT NOT NULL, created_at TEXT NOT NULL, actor TEXT NOT NULL, config_hash TEXT NOT NULL CHECK(length(config_hash)=64))`,
  hub_folder_events: `CREATE TABLE hub_folder_events (id TEXT PRIMARY KEY, folder_id TEXT NOT NULL REFERENCES hub_folders(id), sequence INTEGER NOT NULL CHECK(sequence>0), state TEXT NOT NULL CHECK(state IN ('active','paused','removed')), reason TEXT NOT NULL, created_at TEXT NOT NULL, actor TEXT NOT NULL, previous_hash TEXT NOT NULL, hash TEXT NOT NULL CHECK(length(hash)=64), UNIQUE(folder_id,sequence))`,
  hub_jobs: `CREATE TABLE hub_jobs (id TEXT PRIMARY KEY, folder_id TEXT NOT NULL REFERENCES hub_folders(id), facility_id TEXT NOT NULL REFERENCES facilities(id), filename TEXT NOT NULL, fingerprint TEXT NOT NULL, sha256 TEXT NOT NULL CHECK(length(sha256)=64), source_bytes BLOB NOT NULL CHECK(length(source_bytes)>0 AND length(source_bytes)<=2097152), kind TEXT NOT NULL CHECK(kind IN ('new_source','changed_source')), created_at TEXT NOT NULL, actor TEXT NOT NULL, input_hash TEXT NOT NULL CHECK(length(input_hash)=64), UNIQUE(folder_id,filename,sha256))`,
  hub_job_events: `CREATE TABLE hub_job_events (id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES hub_jobs(id), sequence INTEGER NOT NULL CHECK(sequence>0), state TEXT NOT NULL CHECK(state IN ('pending','processing','needs_review','completed','failed','cancelled')), reason TEXT NOT NULL, import_id TEXT REFERENCES imports(id), created_at TEXT NOT NULL, actor TEXT NOT NULL, previous_hash TEXT NOT NULL, hash TEXT NOT NULL CHECK(length(hash)=64), UNIQUE(job_id,sequence), CHECK((state='completed' AND import_id IS NOT NULL) OR (state<>'completed' AND import_id IS NULL)))`,
};
const INDEXES = {
  ix_hub_jobs_scope: 'CREATE INDEX ix_hub_jobs_scope ON hub_jobs(facility_id,created_at,id)',
  ix_hub_jobs_source: 'CREATE INDEX ix_hub_jobs_source ON hub_jobs(folder_id,filename,fingerprint)',
};
const frozen = (table, keys) => ({
  [table + '_no_update']: `CREATE TRIGGER ${table}_no_update BEFORE UPDATE ON ${table} BEGIN SELECT RAISE(ABORT,'hub records are append-only'); END`,
  [table + '_no_delete']: `CREATE TRIGGER ${table}_no_delete BEFORE DELETE ON ${table} BEGIN SELECT RAISE(ABORT,'hub records are append-only'); END`,
  [table + '_no_replace']: `CREATE TRIGGER ${table}_no_replace BEFORE INSERT ON ${table} WHEN EXISTS(SELECT 1 FROM ${table} WHERE ${keys}) BEGIN SELECT RAISE(ABORT,'hub records cannot be replaced'); END`,
});
const chain = (table, key) => `CREATE TRIGGER ${table}_chain BEFORE INSERT ON ${table} WHEN NEW.sequence IS NOT COALESCE((SELECT max(sequence) FROM ${table} WHERE ${key}=NEW.${key}),0)+1 OR NEW.previous_hash IS NOT COALESCE((SELECT hash FROM ${table} WHERE ${key}=NEW.${key} ORDER BY sequence DESC LIMIT 1),'${'0'.repeat(64)}') BEGIN SELECT RAISE(ABORT,'hub event chain mismatch'); END`;
const TRIGGERS = {
  ...frozen('hub_folders', 'id=NEW.id'),
  ...frozen('hub_folder_events', 'id=NEW.id OR (folder_id=NEW.folder_id AND sequence=NEW.sequence)'),
  ...frozen('hub_jobs', 'id=NEW.id OR (folder_id=NEW.folder_id AND filename=NEW.filename AND sha256=NEW.sha256)'),
  ...frozen('hub_job_events', 'id=NEW.id OR (job_id=NEW.job_id AND sequence=NEW.sequence)'),
  hub_folder_events_chain: chain('hub_folder_events', 'folder_id'),
  hub_job_events_chain: chain('hub_job_events', 'job_id'),
  hub_jobs_scope: `CREATE TRIGGER hub_jobs_scope BEFORE INSERT ON hub_jobs WHEN NOT EXISTS(SELECT 1 FROM hub_folders WHERE id=NEW.folder_id AND facility_id=NEW.facility_id) BEGIN SELECT RAISE(ABORT,'hub job folder scope mismatch'); END`,
  hub_job_events_import: `CREATE TRIGGER hub_job_events_import BEFORE INSERT ON hub_job_events WHEN NEW.import_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM hub_jobs j JOIN imports i ON i.id=NEW.import_id WHERE j.id=NEW.job_id AND j.facility_id=i.facility_id AND j.sha256=i.sha256) BEGIN SELECT RAISE(ABORT,'hub import scope mismatch'); END`,
  hub_folder_events_transition: `CREATE TRIGGER hub_folder_events_transition BEFORE INSERT ON hub_folder_events WHEN (NEW.sequence=1 AND NEW.state<>'active') OR EXISTS(SELECT 1 FROM hub_folder_events WHERE folder_id=NEW.folder_id AND sequence=NEW.sequence-1 AND state='removed') BEGIN SELECT RAISE(ABORT,'invalid hub folder transition'); END`,
  hub_job_events_transition: `CREATE TRIGGER hub_job_events_transition BEFORE INSERT ON hub_job_events WHEN (NEW.sequence=1 AND NEW.state NOT IN ('pending','needs_review')) OR (NEW.sequence>1 AND NOT EXISTS(SELECT 1 FROM hub_job_events p WHERE p.job_id=NEW.job_id AND p.sequence=NEW.sequence-1 AND ((p.state='pending' AND NEW.state IN ('processing','cancelled')) OR (p.state='processing' AND NEW.state IN ('pending','needs_review','completed','failed')) OR (p.state='needs_review' AND NEW.state IN ('processing','cancelled')) OR (p.state='failed' AND NEW.state IN ('pending','cancelled'))))) BEGIN SELECT RAISE(ABORT,'invalid hub job transition'); END`,
};
function migrateHub(db) {
  db.run('BEGIN TRANSACTION');
  try {
    for (const sql of [...Object.values(TABLES), ...Object.values(INDEXES), ...Object.values(TRIGGERS)]) db.run(sql);
    db.run('PRAGMA user_version=19'); db.run('COMMIT');
  } catch (error) { db.run('ROLLBACK'); throw error; }
}
function verifyHubSchema(db) {
  const normalize = sql => String(sql).replace(/\s+/g, ' ').trim();
  const objects = new Map(db.exec("SELECT name,sql FROM sqlite_master WHERE type IN ('table','index','trigger')")[0]?.values || []);
  for (const [name, sql] of Object.entries({ ...TABLES, ...INDEXES, ...TRIGGERS }))
    if (normalize(objects.get(name)) !== normalize(sql)) throw Error('hub.schemaMismatch');
}
module.exports = { TABLES, INDEXES, TRIGGERS, migrateHub, verifyHubSchema };
