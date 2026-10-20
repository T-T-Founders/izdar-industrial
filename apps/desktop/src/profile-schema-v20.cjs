"use strict";
// Named mappings are immutable revisions; imports keep their original replay snapshots.
const TABLES = {
  import_profiles: `CREATE TABLE import_profiles (id TEXT PRIMARY KEY, facility_id TEXT NOT NULL REFERENCES facilities(id), created_at TEXT NOT NULL, actor TEXT NOT NULL, hash TEXT NOT NULL)`,
  import_profile_revisions: `CREATE TABLE import_profile_revisions (id TEXT PRIMARY KEY, profile_id TEXT NOT NULL REFERENCES import_profiles(id), sequence INTEGER NOT NULL CHECK(sequence>0), basis_job_id TEXT NOT NULL REFERENCES hub_jobs(id), name TEXT NOT NULL, name_key TEXT NOT NULL, filename_prefix TEXT NOT NULL, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), mapping_json TEXT NOT NULL, signature_json TEXT NOT NULL, validation_json TEXT NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL, actor TEXT NOT NULL, previous_hash TEXT NOT NULL, hash TEXT NOT NULL, UNIQUE(profile_id,sequence))`,
  import_profile_uses: `CREATE TABLE import_profile_uses (import_id TEXT PRIMARY KEY REFERENCES imports(id), revision_id TEXT NOT NULL REFERENCES import_profile_revisions(id), facility_id TEXT NOT NULL REFERENCES facilities(id), source_sha256 TEXT NOT NULL, mapping_sha256 TEXT NOT NULL, recognition_version TEXT NOT NULL CHECK(recognition_version='format-v1'), mode TEXT NOT NULL CHECK(mode IN ('automatic','confirmed')), created_at TEXT NOT NULL, actor TEXT NOT NULL, hash TEXT NOT NULL)`,
};
const INDEXES = { ix_import_profiles_facility: 'CREATE INDEX ix_import_profiles_facility ON import_profiles(facility_id,id)' };
const TRIGGERS = {};
for (const table of Object.keys(TABLES)) {
  for (const action of ['UPDATE', 'DELETE']) TRIGGERS[table + '_no_' + action.toLowerCase()] = `CREATE TRIGGER ${table}_no_${action.toLowerCase()} BEFORE ${action} ON ${table} BEGIN SELECT RAISE(ABORT,'profile evidence is append-only'); END`;
  const duplicate = table === 'import_profile_uses' ? 'import_id=NEW.import_id' : table === 'import_profile_revisions' ? 'id=NEW.id OR (profile_id=NEW.profile_id AND sequence=NEW.sequence)' : 'id=NEW.id';
  TRIGGERS[table + '_no_replace'] = `CREATE TRIGGER ${table}_no_replace BEFORE INSERT ON ${table} WHEN EXISTS(SELECT 1 FROM ${table} WHERE ${duplicate}) BEGIN SELECT RAISE(ABORT,'profile evidence cannot be replaced'); END`;
}
TRIGGERS.profile_revision_chain = `CREATE TRIGGER profile_revision_chain BEFORE INSERT ON import_profile_revisions WHEN NEW.sequence IS NOT COALESCE((SELECT max(sequence) FROM import_profile_revisions WHERE profile_id=NEW.profile_id),0)+1 OR NEW.previous_hash IS NOT COALESCE((SELECT hash FROM import_profile_revisions WHERE profile_id=NEW.profile_id ORDER BY sequence DESC LIMIT 1),'${'0'.repeat(64)}') BEGIN SELECT RAISE(ABORT,'profile chain mismatch'); END`;
TRIGGERS.profile_revision_scope = `CREATE TRIGGER profile_revision_scope BEFORE INSERT ON import_profile_revisions WHEN NOT EXISTS(SELECT 1 FROM import_profiles p JOIN hub_jobs j ON j.id=NEW.basis_job_id WHERE p.id=NEW.profile_id AND p.facility_id=j.facility_id) BEGIN SELECT RAISE(ABORT,'profile basis scope mismatch'); END`;
TRIGGERS.profile_revision_name = `CREATE TRIGGER profile_revision_name BEFORE INSERT ON import_profile_revisions WHEN EXISTS(SELECT 1 FROM import_profile_revisions r JOIN import_profiles p ON p.id=r.profile_id JOIN import_profiles own ON own.id=NEW.profile_id WHERE p.facility_id=own.facility_id AND p.id<>own.id AND r.sequence=(SELECT max(sequence) FROM import_profile_revisions WHERE profile_id=p.id) AND r.name_key=NEW.name_key) BEGIN SELECT RAISE(ABORT,'profile name exists'); END`;
TRIGGERS.profile_use_scope = `CREATE TRIGGER profile_use_scope BEFORE INSERT ON import_profile_uses WHEN NOT EXISTS(SELECT 1 FROM imports i JOIN import_profile_revisions r ON r.id=NEW.revision_id JOIN import_profiles p ON p.id=r.profile_id WHERE i.id=NEW.import_id AND i.facility_id=NEW.facility_id AND p.facility_id=NEW.facility_id AND i.sha256=NEW.source_sha256) BEGIN SELECT RAISE(ABORT,'profile use scope mismatch'); END`;
function migrateProfiles(db) {
  db.run('BEGIN TRANSACTION');
  try { for (const sql of [...Object.values(TABLES), ...Object.values(INDEXES), ...Object.values(TRIGGERS)]) db.run(sql); db.run('PRAGMA user_version=20'); db.run('COMMIT'); }
  catch (error) { db.run('ROLLBACK'); throw error; }
}
function verifyProfiles(db) {
  const objects = new Map(db.all("SELECT name,sql FROM sqlite_master WHERE type IN ('table','index','trigger')").map(r => [r.name, r.sql]));
  const norm = value => String(value).replace(/\s+/g, ' ').trim();
  for (const [name, sql] of Object.entries({ ...TABLES, ...INDEXES, ...TRIGGERS })) if (norm(objects.get(name)) !== norm(sql)) throw Error('profile.integrity');
}
module.exports = { TABLES, INDEXES, TRIGGERS, migrateProfiles, verifyProfiles };
