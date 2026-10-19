"use strict";
/**
 * Schema 17: lookup data derived from imports. Nothing here is an input of a replay, a result or a hash
 * of the ledger; every decision made from it is the decision the stored imports themselves give.
 *
 * - import_sources: the source codes each import can contribute to a screening history, as the history
 *   pre-filter reads them (storage.cjs _historyCandidates): codes named by its stored records ("records",
 *   one row per indicator they carry) and codes of the source column of its replay input ("input").
 *   Written with the import (and by the upgrade for older ones); append-only.
 * - import_source_scans: one row per indexed import: the SHA-256 of the input the codes were read from,
 *   whether that input could be read as a table, and the SHA-256 of the import's rows above. An import
 *   whose stored input, seal, records or index rows no longer agree with its scan is not looked up here:
 *   the pre-filter reads it the original way (a damaged import never drops out of a history).
 * - import_revisions: an append-only log of counter values per import (its counter is the largest one), raised by
 *   triggers whenever anything a verification of that import reads changes (its row, its ledger, its upgrade
 *   record, its site, its index rows), by any connection. Rows are only inserted: a REPLACE colliding on (import_id,
 *   revision) only puts back the identical row, one colliding on the rowid is refused, so no write path lowers a counter or the count or sum of
 *   the log. A raise that does not happen (a TEMP trigger of another connection ignoring it) aborts the write.
 *   A site row or ledger entry deleted by a REPLACE conflict fires no trigger: storage.cjs _sync reads the site
 *   code and the ledger size with the counter. In-memory digests of an import are reused while all stand still.
 */
const { createHash } = require("node:crypto");

const BUMP = id => `INSERT INTO import_revisions(import_id,revision) SELECT ${id},coalesce(max(revision),0)+1 FROM import_revisions WHERE import_id=${id}; SELECT RAISE(ABORT,'import revision not raised') WHERE changes()<>1;`;
// Every import of the sites `where` selects (a site's code is read by each verification of its imports).
const BUMP_SITE = where => `INSERT INTO import_revisions(import_id,revision) SELECT i.id,(SELECT coalesce(max(r.revision),0)+1 FROM import_revisions r WHERE r.import_id=i.id) FROM imports i WHERE i.facility_id ${where}; SELECT RAISE(ABORT,'import revision not raised') WHERE changes()<>(SELECT count(*) FROM imports WHERE facility_id ${where});`;
const TABLES = {
  import_sources: "CREATE TABLE import_sources (import_id TEXT NOT NULL, origin TEXT NOT NULL CHECK(origin IN ('records','input')), source_id TEXT NOT NULL, indicator TEXT NOT NULL DEFAULT '', UNIQUE(import_id,origin,source_id,indicator))",
  import_source_scans: "CREATE TABLE import_source_scans (import_id TEXT PRIMARY KEY, input_sha256 TEXT NOT NULL CHECK(length(input_sha256)=64), input_readable INTEGER NOT NULL CHECK(input_readable IN (0,1)), rows_sha256 TEXT NOT NULL CHECK(length(rows_sha256)=64), scanned_at TEXT NOT NULL)",
  import_revisions: "CREATE TABLE import_revisions (import_id TEXT NOT NULL, revision INTEGER NOT NULL CHECK(typeof(revision)='integer' AND revision>=1), UNIQUE(import_id, revision))",
};
const INDEXES = {
  ix_import_sources_source: "CREATE INDEX ix_import_sources_source ON import_sources(source_id, import_id)",
};
const TRIGGERS = {
  import_sources_no_update: "CREATE TRIGGER import_sources_no_update BEFORE UPDATE ON import_sources BEGIN SELECT RAISE(ABORT,'import source index is append-only'); END",
  import_sources_no_delete: "CREATE TRIGGER import_sources_no_delete BEFORE DELETE ON import_sources BEGIN SELECT RAISE(ABORT,'import source index is append-only'); END",
  import_source_scans_no_update: "CREATE TRIGGER import_source_scans_no_update BEFORE UPDATE ON import_source_scans BEGIN SELECT RAISE(ABORT,'import source index is append-only'); END",
  import_source_scans_no_delete: "CREATE TRIGGER import_source_scans_no_delete BEFORE DELETE ON import_source_scans BEGIN SELECT RAISE(ABORT,'import source index is append-only'); END",
  import_revisions_no_update: "CREATE TRIGGER import_revisions_no_update BEFORE UPDATE ON import_revisions BEGIN SELECT RAISE(ABORT,'import revisions only move forward'); END",
  import_revisions_no_delete: "CREATE TRIGGER import_revisions_no_delete BEFORE DELETE ON import_revisions BEGIN SELECT RAISE(ABORT,'import revisions only move forward'); END",
  // A REPLACE colliding on (import_id, revision) only puts back the identical row; one colliding on the rowid is refused.
  import_revisions_no_replace: "CREATE TRIGGER import_revisions_no_replace BEFORE INSERT ON import_revisions WHEN EXISTS(SELECT 1 FROM import_revisions WHERE rowid=NEW.rowid) BEGIN SELECT RAISE(ABORT,'import revisions only move forward'); END",
  revision_on_import_insert: `CREATE TRIGGER revision_on_import_insert AFTER INSERT ON imports BEGIN ${BUMP("NEW.id")} END`,
  revision_on_import_update: `CREATE TRIGGER revision_on_import_update AFTER UPDATE ON imports BEGIN ${BUMP("OLD.id")} ${BUMP("NEW.id")} END`,
  revision_on_import_delete: `CREATE TRIGGER revision_on_import_delete AFTER DELETE ON imports BEGIN ${BUMP("OLD.id")} END`,
  revision_on_ledger_insert: `CREATE TRIGGER revision_on_ledger_insert AFTER INSERT ON row_remediations BEGIN ${BUMP("NEW.import_id")} END`,
  revision_on_ledger_update: `CREATE TRIGGER revision_on_ledger_update AFTER UPDATE ON row_remediations BEGIN ${BUMP("OLD.import_id")} ${BUMP("NEW.import_id")} END`,
  revision_on_ledger_delete: `CREATE TRIGGER revision_on_ledger_delete AFTER DELETE ON row_remediations BEGIN ${BUMP("OLD.import_id")} END`,
  revision_on_legacy_seal_insert: `CREATE TRIGGER revision_on_legacy_seal_insert AFTER INSERT ON import_legacy_seals BEGIN ${BUMP("NEW.import_id")} END`,
  revision_on_legacy_seal_update: `CREATE TRIGGER revision_on_legacy_seal_update AFTER UPDATE ON import_legacy_seals BEGIN ${BUMP("OLD.import_id")} ${BUMP("NEW.import_id")} END`,
  revision_on_legacy_seal_delete: `CREATE TRIGGER revision_on_legacy_seal_delete AFTER DELETE ON import_legacy_seals BEGIN ${BUMP("OLD.import_id")} END`,
  revision_on_import_source: `CREATE TRIGGER revision_on_import_source AFTER INSERT ON import_sources BEGIN ${BUMP("NEW.import_id")} END`,
  revision_on_import_scan: `CREATE TRIGGER revision_on_import_scan AFTER INSERT ON import_source_scans BEGIN ${BUMP("NEW.import_id")} END`,
  // A verification reads the site code of the import's site.
  revision_on_facility_update: `CREATE TRIGGER revision_on_facility_update AFTER UPDATE OF id, code ON facilities BEGIN ${BUMP_SITE("IN (OLD.id,NEW.id)")} END`,
  revision_on_facility_delete: `CREATE TRIGGER revision_on_facility_delete AFTER DELETE ON facilities BEGIN ${BUMP_SITE("=OLD.id")} END`,
};
/**
 * Added on the upgrade to schema 18 (statements of schema 17 above stay as they were created). An INSERT OR REPLACE
 * deletes the row it collides with without firing a delete trigger, so the append-only rules above did not hold
 * against it: a replaced scan let the index answer for rows it was not built from. Every replacement is refused, a
 * collision on the logical key or on SQLite's rowid alike (a rowid collision moves a row away from its key);
 * a replaced site row (no update trigger fires for it) raises the counters of its imports.
 */
const GUARD_TABLES = {};
const GUARD_TRIGGERS = {
  import_sources_no_replace: "CREATE TRIGGER import_sources_no_replace BEFORE INSERT ON import_sources WHEN EXISTS(SELECT 1 FROM import_sources WHERE rowid=NEW.rowid OR (import_id=NEW.import_id AND origin=NEW.origin AND source_id=NEW.source_id AND indicator=NEW.indicator)) BEGIN SELECT RAISE(ABORT,'import source index is append-only'); END",
  import_source_scans_no_replace: "CREATE TRIGGER import_source_scans_no_replace BEFORE INSERT ON import_source_scans WHEN EXISTS(SELECT 1 FROM import_source_scans WHERE rowid=NEW.rowid OR import_id=NEW.import_id) BEGIN SELECT RAISE(ABORT,'import source index is append-only'); END",
  revision_on_facility_insert: `CREATE TRIGGER revision_on_facility_insert AFTER INSERT ON facilities BEGIN ${BUMP_SITE("=NEW.id")} END`,
};
/** Objects of development builds of schemas 17/18 (never released): dropped when the index is rebuilt. */
const RETIRED = { tables: ["import_revision_inserts"], triggers: ["import_revisions_forward", "import_revisions_insert_seen", "import_revisions_insert_raised"] };
/**
 * Tables whose rows a verification, the counters or the index read. A trigger on them the application did not
 * create (one RAISE(IGNORE) is enough to stop a counter) means the file was edited outside it: the file is refused.
 * Besides the triggers of this module, these are the append-only rules of schemas 3 and 16 (checked by their own code).
 */
const WATCHED = ["imports", "facilities", "row_remediations", "import_legacy_seals", "import_sources", "import_source_scans", "import_revisions"];
const OTHER_TRIGGERS = ["row_remediations_no_update", "row_remediations_no_delete", "imports_input_seal_required", "imports_inputs_immutable",
  "imports_results_follow_ledger", "imports_no_delete", "import_legacy_seals_no_update", "import_legacy_seals_no_delete"];
/** Creates the replacement guards (idempotent: an upgrade interrupted before PRAGMA user_version=18 runs it again). */
function createReplaceGuards(db) {
  db.run("BEGIN TRANSACTION");
  try {
    for (const name of Object.keys(GUARD_TRIGGERS)) db.run("DROP TRIGGER IF EXISTS " + name);
    for (const name of [...Object.keys(GUARD_TABLES), ...RETIRED.tables]) db.run("DROP TABLE IF EXISTS " + name);
    for (const name of RETIRED.triggers) db.run("DROP TRIGGER IF EXISTS " + name);
    // A file written at schema 17 by an earlier build keeps every counter row; only the table's constraint (one row
    // per import then, a log now) and the triggers that write it change.
    for (const name of Object.keys(TRIGGERS)) db.run("DROP TRIGGER IF EXISTS " + name);
    const counters = db.exec("SELECT sql FROM sqlite_master WHERE type='table' AND name='import_revisions'")[0]?.values?.[0]?.[0];
    if (counters !== undefined && squash(counters) !== squash(TABLES.import_revisions)) {
      db.run("ALTER TABLE import_revisions RENAME TO import_revisions_v17");
      db.run(TABLES.import_revisions);
      db.run("INSERT INTO import_revisions(import_id,revision) SELECT import_id,revision FROM import_revisions_v17 ORDER BY rowid");
      db.run("DROP TABLE import_revisions_v17");
    }
    for (const sql of [...Object.values(TRIGGERS), ...Object.values(GUARD_TABLES), ...Object.values(GUARD_TRIGGERS)]) db.run(sql);
    db.run("COMMIT");
  } catch (error) { db.run("ROLLBACK"); throw error; }
}
const squash = sql => String(sql).replace(/\s+/g, " ").trim();
const sha = value => createHash("sha256").update(value).digest("hex");
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;

/**
 * Codes `"source_id":"<code>"` names anywhere in the stored records text, for the codes `valid` accepts.
 * The same decision as records_json.includes('"source_id":' + JSON.stringify(code)) for each such code
 * (a valid code holds no quote or backslash, so it ends at the next quote); overlapping places are seen.
 */
function recordCodes(text, valid) {
  const codes = new Set(), marker = '"source_id":"';
  if (typeof text !== "string") return codes;
  for (let at = text.indexOf(marker); at >= 0; at = text.indexOf(marker, at + 1)) {
    const start = at + marker.length, end = text.indexOf('"', start);
    if (end < 0) break;
    const code = text.slice(start, end);
    if (valid(code)) codes.add(code);
  }
  return codes;
}
/** Index rows in their one canonical order (code points, never a collation). */
const sortRows = rows => rows.sort((a, b) => compare(a[0], b[0]) || compare(a[1], b[1]) || compare(a[2], b[2]));
const rowsDigest = rows => sha(JSON.stringify(sortRows(rows.map(r => [r[0], r[1], r[2]]))));

/**
 * Index rows and scan of one stored import row ({records_json, original_csv, canonical_csv}).
 * `inputCodes(bytes)` reads the source column (a Set, or null when the input is not a readable table).
 */
function scanImport(row, valid, inputCodes) {
  const input = Buffer.from(row.canonical_csv ?? row.original_csv ?? []);
  const fromRecords = recordCodes(row.records_json, valid), indicators = new Map();
  let records = null;
  try { records = JSON.parse(row.records_json); } catch { records = null; }
  if (Array.isArray(records)) for (const r of records) {
    if (!r || typeof r !== "object" || !fromRecords.has(r.source_id) || typeof r.indicator !== "string") continue;
    if (!indicators.has(r.source_id)) indicators.set(r.source_id, new Set());
    indicators.get(r.source_id).add(r.indicator);
  }
  const rows = [];
  for (const code of fromRecords) {
    const list = indicators.get(code);
    if (list?.size) for (const indicator of list) rows.push(["records", code, indicator]);
    else rows.push(["records", code, ""]);
  }
  const present = inputCodes(input);
  if (present) for (const code of present) if (valid(code)) rows.push(["input", code, ""]);
  sortRows(rows);
  return { rows, input_sha256: sha(input), input_readable: present ? 1 : 0, rows_sha256: rowsDigest(rows) };
}
function insertScan(db, importId, scan, at) {
  for (const [origin, source, indicator] of scan.rows)
    db.run("INSERT INTO import_sources(import_id,origin,source_id,indicator) VALUES(?,?,?,?)", [importId, origin, source, indicator]);
  db.run("INSERT INTO import_source_scans(import_id,input_sha256,input_readable,rows_sha256,scanned_at) VALUES(?,?,?,?,?)",
    [importId, scan.input_sha256, scan.input_readable, scan.rows_sha256, at]);
}
function dropIndex(db) {
  for (const name of [...Object.keys(TRIGGERS), ...Object.keys(GUARD_TRIGGERS), ...RETIRED.triggers]) db.run("DROP TRIGGER IF EXISTS " + name);
  for (const name of [...Object.keys(TABLES), ...Object.keys(GUARD_TABLES), ...RETIRED.tables]) db.run("DROP TABLE IF EXISTS " + name);
}

/** Builds the index of every stored import (they are read one at a time: an input is up to 2 MiB). */
function migrateImportIndex(db, { valid, inputCodes }) {
  db.run("BEGIN TRANSACTION");
  try {
    // Below schema 17 these tables cannot legitimately exist; stale ones would describe another state.
    dropIndex(db);
    for (const sql of [...Object.values(TABLES), ...Object.values(INDEXES)]) db.run(sql);
    const select = db.prepare("SELECT id FROM imports ORDER BY created_at, id");
    const ids = [];
    try { while (select.step()) ids.push(select.getAsObject().id); } finally { select.free(); }
    const at = new Date().toISOString();
    for (const id of ids) {
      const read = db.prepare("SELECT records_json, original_csv, canonical_csv FROM imports WHERE id=?");
      let row;
      try { read.bind([id]); read.step(); row = read.getAsObject(); } finally { read.free(); }
      insertScan(db, id, scanImport(row, valid, inputCodes), at);
    }
    db.run("INSERT INTO import_revisions(import_id,revision) SELECT DISTINCT id,1 FROM imports WHERE id IS NOT NULL");
    for (const sql of Object.values(TRIGGERS)) db.run(sql);
    db.run("PRAGMA user_version=17");
    db.run("COMMIT");
  } catch (error) { db.run("ROLLBACK"); throw error; }
}

/**
 * True when every table, index and trigger of schema 17 is present as created. When it is not (the file
 * was edited outside the application), nothing is read from the index and no digest is reused.
 */
function importIndexIntact(db) {
  try {
    const present = new Map((db.exec("SELECT name, sql FROM sqlite_master WHERE type IN ('table','index','trigger')")[0]?.values || []));
    const expected = { ...TABLES, ...INDEXES, ...TRIGGERS, ...GUARD_TABLES, ...GUARD_TRIGGERS };
    for (const [name, sql] of Object.entries(expected)) if (squash(present.get(name)) !== squash(sql)) return false;
    const known = new Set([...Object.keys(expected), ...OTHER_TRIGGERS]), watched = new Set(WATCHED);
    for (const [name, table] of db.exec("SELECT name, tbl_name FROM sqlite_master WHERE type='trigger'")[0]?.values || [])
      if (watched.has(String(table).toLowerCase()) && !known.has(name)) return false;
    return RETIRED.tables.every(name => !present.has(name));
  } catch { return false; }
}

module.exports = { TABLES, INDEXES, TRIGGERS, GUARD_TABLES, GUARD_TRIGGERS, WATCHED, createReplaceGuards, recordCodes, scanImport, insertScan, rowsDigest, migrateImportIndex, importIndexIntact, dropIndex };
