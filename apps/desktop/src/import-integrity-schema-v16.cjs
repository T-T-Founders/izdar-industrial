"use strict";
/**
 * Schema 16: the stored inputs of an import cannot be edited or deleted in place.
 *
 * - imports.input_seal is the digest of every stored input a replay depends on. Every new
 *   import carries one (BEFORE INSERT trigger); a missing seal is never accepted afterwards.
 * - Every import that exists when the database is upgraded is listed in the append-only
 *   import_legacy_seals table. Those created before the seal existed are sealed once, by the
 *   migration. "Made before schema 16" is therefore a recorded fact, not a guess made later from
 *   a column (an empty seal, a missing history reference) that an editor can clear.
 * - Only the derived result columns and remediation_head may change, and only together with a
 *   new tail entry of the remediation ledger (the way remediateRow writes them).
 */
const { createHash } = require("node:crypto");

// Every stored input a replay depends on, sealed at import time: an edit that leaves
// today's result unchanged (history snapshot, contract, offset, mapping) is still caught.
const SEALED = ["id", "facility_id", "filename", "sha256", "created_at", "limit_profile_json", "validation_ruleset", "canonical_sha256",
  "source_format", "conversion_version", "contract_sha256", "intake_mapping_json", "screening_options_json", "source_rows_json"];
const inputSeal = row => createHash("sha256").update(JSON.stringify(SEALED.map(key => row[key] ?? null))).digest("hex");

const MUTABLE = ["summary_json", "records_json", "issues_json", "totals_json", "timeline_json", "remediation_head"];
const IMMUTABLE = ["id", "facility_id", "filename", "sha256", "original_csv", "created_at", "limit_profile_json", "validation_ruleset",
  "canonical_csv", "canonical_sha256", "source_format", "conversion_version", "contract_snapshot_json", "contract_sha256",
  "intake_mapping_json", "screening_options_json", "source_rows_json", "input_seal"];
const GENESIS = "0".repeat(64);

const changed = list => list.map(column => "OLD." + column + " IS NOT NEW." + column).join(" OR ");
const TRIGGERS = {
  imports_input_seal_required: `CREATE TRIGGER imports_input_seal_required BEFORE INSERT ON imports WHEN NEW.input_seal IS NULL OR length(NEW.input_seal)<>64 BEGIN SELECT RAISE(ABORT,'import input seal is required'); END`,
  imports_inputs_immutable: `CREATE TRIGGER imports_inputs_immutable BEFORE UPDATE ON imports WHEN ${changed(IMMUTABLE)} BEGIN SELECT RAISE(ABORT,'import inputs are immutable'); END`,
  imports_results_follow_ledger: `CREATE TRIGGER imports_results_follow_ledger BEFORE UPDATE ON imports WHEN (${changed(MUTABLE)}) AND NOT (NEW.remediation_head IS NOT OLD.remediation_head AND EXISTS(SELECT 1 FROM row_remediations r WHERE r.import_id=OLD.id AND json_extract(r.payload_json,'$.hash') IS NEW.remediation_head AND json_extract(r.payload_json,'$.previous_hash') IS COALESCE(OLD.remediation_head,'${GENESIS}') AND r.sequence=(SELECT max(sequence) FROM row_remediations WHERE import_id=OLD.id))) BEGIN SELECT RAISE(ABORT,'import results change only with a remediation ledger entry'); END`,
  imports_no_delete: `CREATE TRIGGER imports_no_delete BEFORE DELETE ON imports BEGIN SELECT RAISE(ABORT,'imports cannot be deleted'); END`,
  import_legacy_seals_no_update: `CREATE TRIGGER import_legacy_seals_no_update BEFORE UPDATE ON import_legacy_seals BEGIN SELECT RAISE(ABORT,'legacy seal record is append-only'); END`,
  import_legacy_seals_no_delete: `CREATE TRIGGER import_legacy_seals_no_delete BEFORE DELETE ON import_legacy_seals BEGIN SELECT RAISE(ABORT,'legacy seal record is append-only'); END`,
};
const squash = sql => String(sql).replace(/\s+/g, " ").trim();

function createGuards(db) {
  for (const sql of Object.values(TRIGGERS)) db.run(sql);
}
function dropGuards(db) {
  for (const name of Object.keys(TRIGGERS)) db.run("DROP TRIGGER IF EXISTS " + name);
}

/**
 * @param unsealable conversion versions whose imports always carried a seal; an unsealed one is
 * not "old", it is damaged, and stays unsealed (the check on it keeps failing).
 */
function migrateImportIntegrity(db, { unsealable = [] } = {}) {
  db.run("BEGIN TRANSACTION");
  try {
    dropGuards(db);
    // Below schema 16 the record cannot legitimately exist; a stale one would only describe an older state.
    db.run("DROP TABLE IF EXISTS import_legacy_seals");
    db.run("CREATE TABLE import_legacy_seals (import_id TEXT PRIMARY KEY REFERENCES imports(id), seal TEXT NOT NULL CHECK(length(seal)=64), sealed_at TEXT NOT NULL, origin TEXT NOT NULL CHECK(origin IN ('existing','migration')))");
    const select = db.prepare("SELECT id FROM imports ORDER BY created_at, id");
    const ids = [];
    try { while (select.step()) ids.push(select.getAsObject().id); } finally { select.free(); }
    const at = new Date().toISOString();
    for (const id of ids) {
      const row = db.prepare("SELECT * FROM imports WHERE id=?");
      let current;
      try { row.bind([id]); row.step(); current = row.getAsObject(); } finally { row.free(); }
      if (current.input_seal) {
        db.run("INSERT INTO import_legacy_seals(import_id,seal,sealed_at,origin) VALUES(?,?,?,'existing')", [id, current.input_seal, at]);
        continue;
      }
      if (unsealable.includes(current.conversion_version)) continue;
      const seal = inputSeal(current);
      db.run("UPDATE imports SET input_seal=? WHERE id=?", [seal, id]);
      db.run("INSERT INTO import_legacy_seals(import_id,seal,sealed_at,origin) VALUES(?,?,?,'migration')", [id, seal, at]);
    }
    createGuards(db);
    db.run("PRAGMA user_version=16");
    db.run("COMMIT");
  } catch (error) { db.run("ROLLBACK"); throw error; }
}

/** Fails closed when a guard is missing or edited, or the imports table grew a column the guards do not cover. */
function verifyImportIntegritySchema(db) {
  try {
    const present = new Map(db.exec("SELECT name, sql FROM sqlite_master WHERE type='trigger'")[0]?.values || []);
    for (const [name, sql] of Object.entries(TRIGGERS)) if (squash(present.get(name)) !== squash(sql)) throw Error();
    const columns = db.exec("PRAGMA table_info(imports)")[0].values.map(v => v[1]);
    if (columns.some(c => !IMMUTABLE.includes(c) && !MUTABLE.includes(c))) throw Error();
    db.exec("SELECT import_id, seal, sealed_at, origin FROM import_legacy_seals LIMIT 0");
  } catch { throw Error("Структура защиты импортов нарушена. Не удаляйте файл; восстановите базу из резервной копии."); }
}

module.exports = { SEALED, inputSeal, MUTABLE, IMMUTABLE, TRIGGERS, createGuards, dropGuards, migrateImportIntegrity, verifyImportIntegritySchema };
