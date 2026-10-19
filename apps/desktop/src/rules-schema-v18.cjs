"use strict";
/**
 * Schema 18: storage of the rule-pack engine (src/rules/, platform phase 2). Independent of the ecology tables;
 * only facilities(id) is referenced.
 *
 * - rule_packs: a pack as installed, in canonical JSON, under its SHA-256 (insert-only). One (pack id, version)
 *   names one hash: a changed pack is a new version.
 * - rule_datasets: an uploaded table exactly as received (raw bytes, SHA-256, column mapping, parse options). Immutable.
 *   A correction never touches it.
 * - rule_corrections: append-only ledger of cell corrections per dataset (old raw, new raw, reason, author, time), hash-chained
 *   per dataset (sequence 1..n, previous_hash). The corrected data of a dataset is "original bytes + the first n corrections",
 *   which is how a run records and replays its inputs.
 * - rule_runs: one evaluation, immutable: pack hash, engine version, run date, parameters, input datasets (ids, digests,
 *   number of corrections applied and their chain head), findings, summary and the result digest of the engine.
 *
 * Nothing here is ever updated, deleted or replaced (INSERT OR REPLACE); triggers refuse it for every connection. The tables are WITHOUT ROWID:
 * a rowid is an implicit unique key, and INSERT OR REPLACE with the rowid of a stored row and a fresh key would delete that row without
 * any DELETE trigger, after which its key could be inserted again with forged columns. A missing, edited or additional object (trigger,
 * index) on a rules table refuses the open (verifyRulesSchema), like the schema-16 and schema-17 guards.
 */
const GENESIS = "0".repeat(64);
const HASH = column => `${column} TEXT NOT NULL CHECK(length(${column})=64)`;

const TABLES = {
  rule_packs: `CREATE TABLE rule_packs (hash TEXT PRIMARY KEY CHECK(length(hash)=64), pack_id TEXT NOT NULL, version TEXT NOT NULL, pack_json TEXT NOT NULL CHECK(json_valid(pack_json)), installed_at TEXT NOT NULL, UNIQUE(pack_id, version)) WITHOUT ROWID`,
  rule_datasets: `CREATE TABLE rule_datasets (id TEXT PRIMARY KEY, facility_id TEXT NOT NULL REFERENCES facilities(id), pack_hash TEXT NOT NULL REFERENCES rule_packs(hash), dataset_id TEXT NOT NULL, filename TEXT NOT NULL, source_format TEXT NOT NULL CHECK(source_format IN ('csv','xlsx')), source_bytes BLOB NOT NULL, ${HASH("sha256")}, mapping_json TEXT NOT NULL CHECK(json_valid(mapping_json)), parse_options_json TEXT NOT NULL CHECK(json_valid(parse_options_json)), author TEXT NOT NULL, created_at TEXT NOT NULL) WITHOUT ROWID`,
  rule_runs: `CREATE TABLE rule_runs (id TEXT PRIMARY KEY, facility_id TEXT NOT NULL REFERENCES facilities(id), pack_hash TEXT NOT NULL REFERENCES rule_packs(hash), engine_version TEXT NOT NULL, run_date TEXT NOT NULL CHECK(length(run_date)=10), parameters_json TEXT NOT NULL CHECK(json_valid(parameters_json)), inputs_json TEXT NOT NULL CHECK(json_valid(inputs_json)), findings_json TEXT NOT NULL CHECK(json_valid(findings_json)), summary_json TEXT NOT NULL CHECK(json_valid(summary_json)), ${HASH("result_digest")}, author TEXT NOT NULL, created_at TEXT NOT NULL, ${HASH("record_hash")}) WITHOUT ROWID`,
  rule_corrections: `CREATE TABLE rule_corrections (id TEXT PRIMARY KEY, dataset_id TEXT NOT NULL REFERENCES rule_datasets(id), sequence INTEGER NOT NULL CHECK(sequence>=1), run_id TEXT REFERENCES rule_runs(id), row_number INTEGER NOT NULL CHECK(row_number>=1), column_id TEXT NOT NULL, old_raw TEXT, new_raw TEXT, reason TEXT NOT NULL CHECK(length(trim(reason))>0), author TEXT NOT NULL, created_at TEXT NOT NULL, ${HASH("previous_hash")}, ${HASH("hash")}, UNIQUE(dataset_id, sequence)) WITHOUT ROWID`,
};
const INDEXES = {
  ix_rule_datasets_facility: "CREATE INDEX ix_rule_datasets_facility ON rule_datasets(facility_id, created_at)",
  ix_rule_runs_facility: "CREATE INDEX ix_rule_runs_facility ON rule_runs(facility_id, created_at)",
};
const frozen = (table, what) => ({
  [table + "_no_update"]: `CREATE TRIGGER ${table}_no_update BEFORE UPDATE ON ${table} BEGIN SELECT RAISE(ABORT,'${what} is immutable'); END`,
  [table + "_no_delete"]: `CREATE TRIGGER ${table}_no_delete BEFORE DELETE ON ${table} BEGIN SELECT RAISE(ABORT,'${what} is immutable'); END`,
});
// INSERT OR REPLACE resolves a key conflict by deleting the stored row, which fires no DELETE trigger (recursive_triggers is off):
// an insert that names an existing key is refused before conflict resolution, so a stored record can never be swapped.
const noReplace = (table, what, keys) => ({
  [table + "_no_replace"]: `CREATE TRIGGER ${table}_no_replace BEFORE INSERT ON ${table} WHEN EXISTS(SELECT 1 FROM ${table} WHERE ${keys}) BEGIN SELECT RAISE(ABORT,'${what}'); END`,
});
const TRIGGERS = {
  ...frozen("rule_packs", "rule pack"),
  ...noReplace("rule_packs", "rule pack is immutable", "hash=NEW.hash OR (pack_id=NEW.pack_id AND version=NEW.version)"),
  ...noReplace("rule_datasets", "rule dataset is immutable", "id=NEW.id"),
  ...noReplace("rule_runs", "rule run is immutable", "id=NEW.id"),
  ...noReplace("rule_corrections", "rule corrections are append-only", "id=NEW.id OR (dataset_id=NEW.dataset_id AND sequence=NEW.sequence)"),
  ...frozen("rule_datasets", "rule dataset"),
  ...frozen("rule_runs", "rule run"),
  rule_corrections_no_update: "CREATE TRIGGER rule_corrections_no_update BEFORE UPDATE ON rule_corrections BEGIN SELECT RAISE(ABORT,'rule corrections are append-only'); END",
  rule_corrections_no_delete: "CREATE TRIGGER rule_corrections_no_delete BEFORE DELETE ON rule_corrections BEGIN SELECT RAISE(ABORT,'rule corrections are append-only'); END",
  // The ledger of one dataset is a chain: the next sequence number, linked to the hash of the previous entry.
  rule_corrections_chain: `CREATE TRIGGER rule_corrections_chain BEFORE INSERT ON rule_corrections WHEN NEW.sequence IS NOT COALESCE((SELECT max(sequence) FROM rule_corrections WHERE dataset_id=NEW.dataset_id),0)+1 OR NEW.previous_hash IS NOT COALESCE((SELECT hash FROM rule_corrections WHERE dataset_id=NEW.dataset_id AND sequence=NEW.sequence-1),'${GENESIS}') BEGIN SELECT RAISE(ABORT,'rule corrections form a chain per dataset'); END`,
  // The run a correction answers must belong to the same site as the dataset.
  rule_corrections_scope: "CREATE TRIGGER rule_corrections_scope BEFORE INSERT ON rule_corrections WHEN NEW.run_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM rule_runs r JOIN rule_datasets d ON d.id=NEW.dataset_id WHERE r.id=NEW.run_id AND r.facility_id=d.facility_id) BEGIN SELECT RAISE(ABORT,'a correction answers a run of the same site'); END",
  // A dataset belongs to the site that uploads it for a pack that exists (the foreign keys), and a run only to datasets of its own site.
  rule_runs_facility_datasets: "CREATE TRIGGER rule_runs_facility_datasets BEFORE INSERT ON rule_runs WHEN EXISTS(SELECT 1 FROM json_each(NEW.inputs_json) j WHERE NOT EXISTS(SELECT 1 FROM rule_datasets d WHERE d.id=json_extract(j.value,'$.dataset_record_id') AND d.facility_id=NEW.facility_id AND d.pack_hash=NEW.pack_hash AND d.dataset_id=j.key AND d.sha256=json_extract(j.value,'$.sha256'))) BEGIN SELECT RAISE(ABORT,'a run uses datasets of its own site and pack'); END",
};
const squash = sql => String(sql).replace(/\s+/g, " ").trim();

function dropRules(db) {
  for (const name of Object.keys(TRIGGERS)) db.run("DROP TRIGGER IF EXISTS " + name);
  for (const name of ["rule_corrections", "rule_runs", "rule_datasets", "rule_packs"]) db.run("DROP TABLE IF EXISTS " + name);
}

function migrateRules(db) {
  db.run("BEGIN TRANSACTION");
  try {
    // Below schema 18 these objects cannot legitimately exist; stale ones would describe another state.
    dropRules(db);
    for (const sql of [...Object.values(TABLES), ...Object.values(INDEXES), ...Object.values(TRIGGERS)]) db.run(sql);
    db.run("PRAGMA user_version=18");
    db.run("COMMIT");
  } catch (error) { db.run("ROLLBACK"); throw error; }
}

/** Fails closed when a table, index or trigger of schema 18 is missing or was edited outside the application. */
function verifyRulesSchema(db) {
  try {
    const present = new Map(db.exec("SELECT name, sql FROM sqlite_master WHERE type IN ('table','index','trigger')")[0]?.values || []);
    const expected = { ...TABLES, ...INDEXES, ...TRIGGERS };
    for (const [name, sql] of Object.entries(expected)) if (squash(present.get(name)) !== squash(sql)) throw Error();
    // Nothing else may hang on a rules table: an extra trigger would run inside every application write.
    const attached = db.exec("SELECT name FROM sqlite_master WHERE type IN ('trigger','index') AND tbl_name IN ('rule_packs','rule_datasets','rule_runs','rule_corrections')")[0]?.values || [];
    for (const [name] of attached) if (!Object.hasOwn(expected, name) && !String(name).startsWith("sqlite_autoindex_")) throw Error();
  } catch { throw Error("Структура хранилища правил нарушена. Не удаляйте файл; восстановите базу из резервной копии."); }
}

module.exports = { GENESIS, TABLES, INDEXES, TRIGGERS, migrateRules, verifyRulesSchema, dropRules };
