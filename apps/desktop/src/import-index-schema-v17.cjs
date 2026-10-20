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
 * - import_revisions: a counter per import, raised by triggers whenever anything a verification of that
 *   import reads changes (its row, its ledger, its upgrade record, its site, its index rows), by any
 *   connection. In-memory digests of an import are reused while its counter stands still.
 */
const { createHash } = require("node:crypto");

const BUMP = id => `INSERT INTO import_revisions(import_id,revision) VALUES(${id},1) ON CONFLICT(import_id) DO UPDATE SET revision=revision+1;`;
const TABLES = {
  import_sources: "CREATE TABLE import_sources (import_id TEXT NOT NULL, origin TEXT NOT NULL CHECK(origin IN ('records','input')), source_id TEXT NOT NULL, indicator TEXT NOT NULL DEFAULT '', UNIQUE(import_id,origin,source_id,indicator))",
  import_source_scans: "CREATE TABLE import_source_scans (import_id TEXT PRIMARY KEY, input_sha256 TEXT NOT NULL CHECK(length(input_sha256)=64), input_readable INTEGER NOT NULL CHECK(input_readable IN (0,1)), rows_sha256 TEXT NOT NULL CHECK(length(rows_sha256)=64), scanned_at TEXT NOT NULL)",
  import_revisions: "CREATE TABLE import_revisions (import_id TEXT PRIMARY KEY, revision INTEGER NOT NULL CHECK(revision>=1))",
};
const INDEXES = {
  ix_import_sources_source: "CREATE INDEX ix_import_sources_source ON import_sources(source_id, import_id)",
};
const TRIGGERS = {
  import_sources_no_update: "CREATE TRIGGER import_sources_no_update BEFORE UPDATE ON import_sources BEGIN SELECT RAISE(ABORT,'import source index is append-only'); END",
  import_sources_no_delete: "CREATE TRIGGER import_sources_no_delete BEFORE DELETE ON import_sources BEGIN SELECT RAISE(ABORT,'import source index is append-only'); END",
  import_source_scans_no_update: "CREATE TRIGGER import_source_scans_no_update BEFORE UPDATE ON import_source_scans BEGIN SELECT RAISE(ABORT,'import source index is append-only'); END",
  import_source_scans_no_delete: "CREATE TRIGGER import_source_scans_no_delete BEFORE DELETE ON import_source_scans BEGIN SELECT RAISE(ABORT,'import source index is append-only'); END",
  import_revisions_forward: "CREATE TRIGGER import_revisions_forward BEFORE UPDATE ON import_revisions WHEN NEW.import_id IS NOT OLD.import_id OR NEW.revision<=OLD.revision BEGIN SELECT RAISE(ABORT,'import revisions only move forward'); END",
  import_revisions_no_delete: "CREATE TRIGGER import_revisions_no_delete BEFORE DELETE ON import_revisions BEGIN SELECT RAISE(ABORT,'import revisions only move forward'); END",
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
  revision_on_facility_update: "CREATE TRIGGER revision_on_facility_update AFTER UPDATE OF id, code ON facilities BEGIN INSERT INTO import_revisions(import_id,revision) SELECT id,1 FROM imports WHERE facility_id IN (OLD.id,NEW.id) ON CONFLICT(import_id) DO UPDATE SET revision=revision+1; END",
  revision_on_facility_delete: "CREATE TRIGGER revision_on_facility_delete AFTER DELETE ON facilities BEGIN INSERT INTO import_revisions(import_id,revision) SELECT id,1 FROM imports WHERE facility_id=OLD.id ON CONFLICT(import_id) DO UPDATE SET revision=revision+1; END",
};
/**
 * Added on the upgrade to schema 18 (statements of schema 17 above stay as they were created). An INSERT OR REPLACE
 * deletes the row it collides with without firing a delete trigger, so the append-only and forward-only rules above
 * did not hold against it: a replaced scan let the index answer for rows it was not built from, a replaced counter
 * could be put back to a value a cached digest still holds. Every replacement is refused; a replaced site row (no
 * update trigger fires for it) raises the counters of its imports.
 * - import_revision_inserts: import ids whose counter row an INSERT met (written by the BEFORE INSERT trigger, cleared
 *   when that INSERT turns into the ON CONFLICT update of a raise); an actual insert of such an id is a replacement.
 */
const GUARD_TABLES = {
  import_revision_inserts: "CREATE TABLE import_revision_inserts (import_id TEXT PRIMARY KEY)",
};
const GUARD_TRIGGERS = {
  import_sources_no_replace: "CREATE TRIGGER import_sources_no_replace BEFORE INSERT ON import_sources WHEN EXISTS(SELECT 1 FROM import_sources WHERE import_id=NEW.import_id AND origin=NEW.origin AND source_id=NEW.source_id AND indicator=NEW.indicator) BEGIN SELECT RAISE(ABORT,'import source index is append-only'); END",
  import_source_scans_no_replace: "CREATE TRIGGER import_source_scans_no_replace BEFORE INSERT ON import_source_scans WHEN EXISTS(SELECT 1 FROM import_source_scans WHERE import_id=NEW.import_id) BEGIN SELECT RAISE(ABORT,'import source index is append-only'); END",
  import_revisions_insert_seen: "CREATE TRIGGER import_revisions_insert_seen BEFORE INSERT ON import_revisions WHEN EXISTS(SELECT 1 FROM import_revisions WHERE import_id=NEW.import_id) BEGIN INSERT OR IGNORE INTO import_revision_inserts(import_id) VALUES(NEW.import_id); END",
  import_revisions_insert_raised: "CREATE TRIGGER import_revisions_insert_raised AFTER UPDATE ON import_revisions BEGIN DELETE FROM import_revision_inserts WHERE import_id=NEW.import_id; END",
  import_revisions_no_replace: "CREATE TRIGGER import_revisions_no_replace AFTER INSERT ON import_revisions WHEN EXISTS(SELECT 1 FROM import_revision_inserts WHERE import_id=NEW.import_id) BEGIN SELECT RAISE(ABORT,'import revisions only move forward'); END",
  revision_on_facility_insert: "CREATE TRIGGER revision_on_facility_insert AFTER INSERT ON facilities BEGIN INSERT INTO import_revisions(import_id,revision) SELECT id,1 FROM imports WHERE facility_id=NEW.id ON CONFLICT(import_id) DO UPDATE SET revision=revision+1; END",
};
/** Creates the replacement guards (idempotent: an upgrade interrupted before PRAGMA user_version=18 runs it again). */
function createReplaceGuards(db) {
  db.run("BEGIN TRANSACTION");
  try {
    for (const name of Object.keys(GUARD_TRIGGERS)) db.run("DROP TRIGGER IF EXISTS " + name);
    for (const name of Object.keys(GUARD_TABLES)) db.run("DROP TABLE IF EXISTS " + name);
    for (const sql of [...Object.values(GUARD_TABLES), ...Object.values(GUARD_TRIGGERS)]) db.run(sql);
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
  for (const name of [...Object.keys(TRIGGERS), ...Object.keys(GUARD_TRIGGERS)]) db.run("DROP TRIGGER IF EXISTS " + name);
  for (const name of [...Object.keys(TABLES), ...Object.keys(GUARD_TABLES)]) db.run("DROP TABLE IF EXISTS " + name);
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
    db.run("INSERT INTO import_revisions(import_id,revision) SELECT id,1 FROM imports WHERE true ON CONFLICT(import_id) DO NOTHING");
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
    for (const [name, sql] of Object.entries({ ...TABLES, ...INDEXES, ...TRIGGERS, ...GUARD_TABLES, ...GUARD_TRIGGERS })) if (squash(present.get(name)) !== squash(sql)) return false;
    return true;
  } catch { return false; }
}

module.exports = { TABLES, INDEXES, TRIGGERS, GUARD_TABLES, GUARD_TRIGGERS, createReplaceGuards, recordCodes, scanImport, insertScan, rowsDigest, migrateImportIndex, importIndexIntact, dropIndex };
