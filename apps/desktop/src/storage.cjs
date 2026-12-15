"use strict";
/**
 * LOCAL FIRST: all enterprise information is persisted under Electron's OS
 * userData directory, never inside the installer, source repo or GitHub.
 * Built-in SQLite persists transactions on disk; input bytes never fill a WASM heap.
 */
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
const { DiskDatabase } = require("./sqlite.cjs");
const { validateCsv, validateLimitProfile, CONTRACT } = require("./validation.cjs");
const { validateCsv: validateLegacyCsv } = require("./validation-legacy.cjs");
const { RULESET, baseline, GENESIS, newEvent, replay, verifyChain } = require("./remediation.cjs");
const { contractHash, importContract, importScreening, confirmableCodes } = require("./contracts.cjs");
const { CONTRACT: archivedContract } = require("./validation-v1.cjs");
const os = require("node:os");

// openxml-v1/v2 imports replay through the frozen lenient reader, openxml-v3 through its frozen
// namespace-strict reader; new imports use openxml-v4 (typed boolean/error cells, lossless values).
const { xlsxCsv } = require("./xlsx-v1.cjs");
const { xlsxCsv: xlsxCsvV3 } = require("./xlsx-v2.cjs");
const xlsxV4 = require("./openxml-v4.cjs");
const XLSX_CONVERSION = xlsxV4.VERSION;
const XLSX_READERS = new Map([["openxml-v1", xlsxCsv], ["openxml-v2", xlsxCsv], ["openxml-v3", xlsxCsvV3], [XLSX_CONVERSION, xlsxV4.xlsxCsv]]);
const { lossyValue, lossyValueRows, lossyMessage, rangeMismatch, rangeValueRows, rangeMessage, rangeCorrectionMessage, sourceIds } = require("./value-literals.cjs");
const { userFacing } = require("./security.cjs");
const { assertSupportedCells } = require("./xlsx-cell-types.cjs");
const inputProfile = require("./input-profile.cjs");
const { ACCOUNTING_SCHEMA_VERSION, migrateAccounting, verifyAccountingSchema } = require("./accounting-schema.cjs");
const { AccountingStore } = require("./accounting-store.cjs");
const { MAX_FACTS, MAX_IMPORTS } = require("./accounting.cjs");
// Scheduling hint only. Cold full checks of this much history can dominate
// a bounded calculation. Do not turn it into an acceptance or export limit.
const PRECHECK_HISTORY_ROWS = 250_000;
const { CoreStore } = require("./core-store.cjs");
const { migrateCore, verifyCore } = require("./core-schema.cjs");
const { ReportStore } = require("./report-store.cjs");
const { migrateReports, verifyReports } = require("./report-schema.cjs");
const { FinanceStore } = require("./finance-store.cjs");
const { migrateFinance, verifyFinance } = require("./finance-schema.cjs");
const { ApprovalStore } = require("./approval-store.cjs");
const { migrateApprovals, verifyApprovals } = require("./approval-schema-v12.cjs");
const { ForecastStore } = require("./forecast-store.cjs");
const { HomeSummary } = require("./home-summary.cjs");
const { migrateForecasts, verifyForecasts } = require("./forecast-schema-v13.cjs");
const SCHEMA_VERSION = 18;
const { SEALED, inputSeal, migrateImportIntegrity, verifyImportIntegritySchema } = require("./import-integrity-schema-v16.cjs");
const importIndex = require("./import-index-schema-v17.cjs");
const { migrateRules, verifyRulesSchema } = require("./rules-schema-v18.cjs");
const { RulesStore } = require("./rules-store.cjs");
const { compactRows, rowsDigest, historyAccumulator } = require("./import-history.cjs");
const { BoundedCache } = require("./bounded-cache.cjs");
const { ReplayCache } = require("./replay-cache.cjs");
const intake = require("./intake-v4.cjs");
const gateway = require("./gateway-evidence-v1.cjs");
const gatewayChain = require("./gateway-chain.cjs");
// Summaries are small (three fields per record); the bound keeps memory flat on long runs.
const GATEWAY_CACHE_LIMIT = 2000;
// Stored imports replay the converter version that produced them.
const CONVERTERS = new Map([require("./intake-v1.cjs"), require("./intake-v2.cjs"), require("./intake-v3.cjs"), intake, gateway].map(c => [c.VERSION, c]));
// Converters whose imports always carry an input seal (an unsealed one is damaged, not old).
const SEALED_CONVERTERS = ["intake-v3", intake.VERSION, gateway.VERSION];
const NAME_LIMIT = 160;
// A code may not start with "-": spreadsheets would read "-2-3" as a formula.
const SITE_CODE = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/;
// Source codes of a file that can match an earlier import's rows (invalid ones never reach a baseline).
const SOURCE_ID = new RegExp(CONTRACT.identifier_pattern);
const validCode = code => typeof code === "string" && SOURCE_ID.test(code);
const uniqueCodes = codes => [...new Set(codes.filter(validCode))].sort();
const historyCodes = records => Array.isArray(records) ? uniqueCodes(records.map(r => r?.source_id)) : [];
// Like row digests, the replay's source names belong to one immutable array.
// A changed input or ledger produces a new array, never a reused code list.
const replayCodes = new WeakMap();
// Above this many codes the source pre-filter is skipped (every earlier import is a candidate).
const HISTORY_FILTER_CODES = 200;
// Replays and per-import digests kept in memory. A replay keeps about 270 bytes per replayed record (compact rows
// and their history summary), so replays are bounded by records as well as by count: 1024 5000-row imports would
// need about 1.3 GB, beyond the import worker's 1 GB heap. Beyond it, a byte-bounded compressed tier can
// serve recent evictions. Anything that does not fit is replayed from the database.
const LOCAL_CACHE_LIMIT = 1024, LOCAL_CACHE_RECORDS = 1000000, FINGERPRINT_CACHE_LIMIT = 8192;
// Compact rows of earlier ledger states (corrections) and source names re-read from intake-v3 files, bounded the same way.
const ROWS_CACHE_LIMIT = 64, ROWS_CACHE_RECORDS = 200000;
const localRecords = entry => (entry.value.shape ?? entry.value.rows)?.length ?? 0;
const remember = (cache, key, value, limit) => {
  cache.delete(key); cache.set(key, value);
  while (cache.size > limit) cache.delete(cache.keys().next().value);
};
const now = () => new Date().toISOString();
// rowsDigest of the compact rows an import replays to: those arrays are cached and never changed, so the digest of
// one array under one file name is computed once.
const rowsDigests = new WeakMap();
function rowsSha(filename, rows) {
  let known = rowsDigests.get(rows);
  if (!known) rowsDigests.set(rows, known = new Map());
  const name = String(filename);
  if (!known.has(name)) known.set(name, rowsDigest(name, rows));
  return known.get(name);
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b), m = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2;
}
// A facility's reporting day offset; null means the contract default (UTC+5, Kazakhstan).
function reportingOffset(facility) {
  return Number.isInteger(facility.reporting_utc_offset_minutes) ? facility.reporting_utc_offset_minutes : CONTRACT.screening.default_reporting_utc_offset_minutes;
}

// A facility remembers its last 10 confirmed file layouts, newest first.
function rememberedLayouts(facility) {
  try { const value = JSON.parse(facility.intake_mapping_json || "[]"); return Array.isArray(value) ? value : []; }
  catch { console.warn("IZDAR: remembered layouts unreadable (layouts_unreadable)"); return []; }
}

// Every stored input a replay depends on, sealed at import time: an edit that leaves
// today's result unchanged (history snapshot, contract, offset, mapping) is still caught.
// (seal definition and the schema-16 guards: import-integrity-schema-v16.cjs)
const parsed = text => { try { return JSON.parse(text); } catch { return undefined; } };

function storedJson(text) {
  const value = parsed(text);
  if (value === undefined) throw new Error("Данные импорта повреждены: восстановите базу из резервной копии");
  return value;
}

// Compare against the exact row read for the fingerprint. Imports normally store
// the engine's JSON verbatim. Older profiles may use different whitespace or
// number formatting; normalise those columns as the detail reader did.
function replayChecks(row, replayed) {
  const checks = { summary: false, records: false, issues: false, totals: false, timeline: false };
  try {
    storedJson(row.source_rows_json);
    storedJson(row.limit_profile_json);
    for (const key of Object.keys(checks)) {
      const expected = JSON.stringify(replayed[key]), saved = row[key + "_json"];
      // Missing results are not evidence, even if both read and replay failed.
      checks[key] = expected !== undefined && (saved === expected || JSON.stringify(storedJson(saved)) === expected);
    }
  } catch {
    console.warn("IZDAR: stored import unreadable (import_unreadable)");
    for (const key of Object.keys(checks)) checks[key] = false;
  }
  return checks;
}

// A file name is sealed with the import: it must be text a replay can store and compare.
function checkedFilename(filename) {
  if (typeof filename !== "string" || !filename.isWellFormed() || /[\u0000-\u001f\u007f]/.test(filename)) throw new Error("Неверное имя файла");
  return filename;
}
// An empty site cell is a row error found by validation, not a different site.
function foreignFacilities(ids, code) {
  const foreign = [...new Set(ids.filter(id => id && id !== code))];
  return foreign.length ? "В файле площадка " + foreign.slice(0, 3).join(", ") + (foreign.length > 3 ? " и другие" : "") +
    ", а выбрана " + code + ". Выберите нужную площадку или укажите при загрузке, что файл относится к " + code : null;
}
/**
 * Quick (no replay) consistency of the stored derived numbers with the stored rows: the summary counts
 * against records_json/issues_json and the per-substance totals against the accepted rows. Every validator
 * version (legacy..v5) and remediation derive them this way, so a legitimate import always passes; a summary
 * or totals edited on its own (the list shows them before any replay) fails here. Altered rows are the replay's job.
 */
function derivedConsistency(row, records, issues) {
  const summary = parsed(row.summary_json), totals = parsed(row.totals_json);
  const result = { summary: false, totals: false };
  if (!Array.isArray(records) || records.some(r => !r || typeof r !== "object")) return result;
  const accepted = records.filter(r => r.quality !== "error" && r.status !== "rejected");
  const count = (list, test) => list.reduce((n, item) => n + (test(item) ? 1 : 0), 0);
  result.summary = Boolean(summary) && typeof summary === "object" && Array.isArray(issues) && issues.every(i => i && typeof i === "object") &&
    summary.rows === records.length && summary.accepted_rows === accepted.length &&
    summary.invalid_rows === count(records, r => r.quality === "error") &&
    summary.errors === count(issues, i => i.severity === "error") && summary.warnings === count(issues, i => i.severity === "warning");
  if (Array.isArray(totals)) {
    const expected = new Map();
    for (const r of accepted) {
      const t = expected.get(r.indicator) || { total_kg: 0, count: 0 };
      // The engines add value_kg with +=: a null (a row accepted without a number) adds 0.
      t.total_kg += r.value_kg === null ? 0 : typeof r.value_kg === "number" ? r.value_kg : NaN;
      t.count++;
      expected.set(r.indicator, t);
    }
    // Totals are rounded to 0.001 kg by the engine.
    const close = (a, b) => typeof a === "number" && Math.abs(a - b) <= 0.0005 + 1e-9 * Math.abs(b);
    if (totals.length !== expected.size) return result;
    for (const t of totals) {
      const group = t && expected.get(t.indicator);
      if (!group || t.count !== group.count || !close(t.total_kg, group.total_kg)) return result;
      expected.delete(t.indicator); // one and only one total per substance
    }
    result.totals = expected.size === 0;
  }
  return result;
}
// New intake reads only: the frozen intake-v4 reader would pass an unknown XLSX cell type on as text (see
// xlsx-cell-types.cjs); replays of stored imports call intake-v4 directly and are unaffected.
function readIntakeSource(bytes, filename) {
  assertSupportedCells(bytes, filename);
  return intake.readSource(bytes, filename);
}
// Mapped rows ({source_row, values}) whose value would be range-checked differently after rounding
// (value-literals.cjs rangeMismatch), named by their plant-file row; undefined when there are none.
// The frozen intake-v4 marks only some unrepresentable literals (see value-literals.cjs lossless); one it
// missed (".000…1" with 324 zeros) would be read as a valid 0 kg, so the file is refused, as the API does.
function rangeError(rows) {
  const lossy = rows.flatMap(r => { const literal = lossyValue(r.values[5]); return literal === null ? [] : [[r.source_row, literal]]; });
  if (lossy.length) return lossyMessage(lossy);
  const found = rows.flatMap(r => { const literal = rangeMismatch(r.values[5]); return literal === null ? [] : [[r.source_row, literal]]; });
  return found.length ? rangeMessage(found) : undefined;
}
function foreignFacilityCheck(report, code) {
  const message = foreignFacilities(report.records.map(row => row.facility_id), code);
  if (message) throw new Error(message);
}
// Accepted input profile (input-profile.cjs) of a converter's canonical CSV, its row numbers mapped to the
// plant-file rows of mapped intake (`rows` from intake.inspect: canonical row n is rows[n - 2]).
function canonicalProfileError(canonical, rows = null) {
  const found = inputProfile.csvProblem(canonical, CONTRACT);
  if (!found) return undefined;
  const sourceRow = rows && found.row >= 2 ? rows[found.row - 2]?.source_row : undefined;
  return sourceRow === undefined ? found.message : inputProfile.refusal(found.code, { ...found, row: sourceRow }).message;
}
// New CSV/XLSX imports only (as the API, which refuses every row whose site code is not the selected one):
// a row without a site code refuses the file, and so does text beyond the API storage bounds.
function emptyFacilityCheck(report, code) {
  const row = report.records.find(r => r.facility_id === "");
  if (row) throw new Error("В файле есть строка без кода площадки (строка " + row.row + "), а выбрана " + code +
    ". Укажите код площадки в каждой строке и загрузите файл снова.");
}
// openxml-v4 imports carry one excel_date_assumed_utc warning per Excel-date row, re-derived from the original
// workbook at import, at every replay and after every correction (as the API's converter_warnings).
function converterWarnings(row, report, contract) {
  if (row.source_format === "xlsx" && row.conversion_version === XLSX_CONVERSION)
    xlsxV4.addExcelDateWarnings(report, xlsxV4.xlsxResult(Buffer.from(row.original_csv), contract).excelDateRows);
  return report;
}

// Windows refuses to replace a file another handle has open (a concurrent read, antivirus); retry briefly.
const RENAME_RETRY_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
async function replaceFile(temp, destination, attempts = 8) {
  for (let attempt = 1; ; attempt++) {
    try { return await fsp.rename(temp, destination); } catch (error) {
      if (process.platform !== "win32" || !RENAME_RETRY_CODES.has(error.code) || attempt >= attempts) throw error;
      await new Promise(resolve => setTimeout(resolve, 15 * attempt));
    }
  }
}

const SQLITE_SIDECARS = ["-wal", "-shm", "-journal"];
const hasSidecars = file => SQLITE_SIDECARS.some(suffix => fs.existsSync(file + suffix));
const updateSnapshot = /^pre-update-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.sqlite$/;

async function atomicWrite(destination, bytes) {
  const temp = destination + "." + randomUUID() + ".tmp";
  let handle;
  try {
    handle = await fsp.open(temp, "wx", 0o600);
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close(); handle = null;
    await replaceFile(temp, destination);
    if (process.platform !== "win32") await fsp.chmod(destination, 0o600);
  } finally {
    if (handle) await handle.close().catch(() => {});
    await fsp.rm(temp, { force: true }).catch(() => {});
  }
}

// Real location of a path (links resolved); missing trailing parts resolve through the nearest existing ancestor.
function canonicalPath(file) {
  let base = path.resolve(file), rest = [], real;
  for (;;) {
    try { real = path.join(fs.realpathSync.native(base), ...rest); break; }
    catch {
      const parent = path.dirname(base);
      if (parent === base) { real = path.resolve(file); break; }
      rest.unshift(path.basename(base)); base = parent;
    }
  }
  return process.platform === "win32" ? real.toLowerCase() : real;
}
function isInsideOrEqual(directory, file) {
  const relative = path.relative(canonicalPath(directory), canonicalPath(file));
  return relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
}

function validateLabel(value, field) {
  // Control characters, U+FFFE/U+FFFF and broken surrogate pairs cannot be stored in spreadsheet exports;
  // a name of invisible format marks only is no name.
  if (typeof value !== "string" || !value.replace(/[\s\p{Cf}]/gu, "") || value.trim().length > NAME_LIMIT ||
    /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ufffe\uffff]/.test(value) || !value.isWellFormed()) {
    throw new Error(field + ": необходимо от 1 до " + NAME_LIMIT + " символов без служебных знаков");
  }
  return value.trim();
}
function selectAll(db, statement, params = []) {
  // DiskDatabase reads through a cached prepared statement; other adapters (none today) iterate.
  if (typeof db.all === "function") return db.all(statement, params);
  const query = db.prepare(statement);
  try {
    if (params.length) query.bind(params);
    const results = [];
    while (query.step()) results.push(query.getAsObject());
    return results;
  } finally { query.free(); }
}
function selectOne(db, statement, params = []) {
  return selectAll(db, statement, params)[0] || null;
}

class LocalStore {
  constructor(db, directory, priorHistoryKeys = null) {
    // Only the bounded read workers receive a handoff from the live store.
    // Never read these hints from the database, a renderer or an import.
    this._priorHistoryKeys = priorHistoryKeys instanceof Map ? priorHistoryKeys : null;
    this.db = db;
    this.directory = directory;
    this.path = path.join(directory, "izdar-data.sqlite");
    this.backups = path.join(directory, "backups");
    this.tail = Promise.resolve();
    this.accounting = new AccountingStore(this);
    this.core = new CoreStore(this);
    this.reports = new ReportStore(this);
    this.finance = new FinanceStore(this);
    this.approvals = new ApprovalStore(this);
    this.forecasts = new ForecastStore(this);
    this.home = new HomeSummary(this);
    this.rules = new RulesStore(this);
    // The import worker takes the write lock at BEGIN (its connection is not the one the main process writes on).
    this.beginSql = "BEGIN TRANSACTION";
  }
  static async open(directory) {
    const folder = path.resolve(directory);
    await fsp.mkdir(folder, { recursive: true, mode: 0o700 });
    const filename = path.join(folder, "izdar-data.sqlite");
    await LocalStore._removeStaleCreations(folder);
    const existed = fs.existsSync(filename);
    // SQLite opens a file shorter than its 100-byte header as a new, empty database (and then writes over
    // it). An existing file without a complete header is not a new installation: it is a backup copy cut
    // short or a failed restore, and opening it would silently show an empty workspace. This application
    // never leaves one behind (a new database is moved into place complete, see _create).
    if (existed && !(await LocalStore._hasHeader(filename)))
      throw new Error("Локальная база повреждена. Не удаляйте файл; восстановите из резервной копии.");
    // Never pair a new database with recovery files belonging to another one.
    if (!existed && hasSidecars(filename))
      throw new Error("Основной файл базы отсутствует. Сохраните оставшиеся файлы вместе и восстановите резервную копию.");
    if (!existed) await LocalStore._create(folder, filename);
    let db;
    try { db = new DiskDatabase(filename); }
    catch { throw new Error("Локальная база повреждена. Не удаляйте файл; восстановите из резервной копии."); }
    // Whatever stops the open (a failed check, migration or file step) releases the file: a handle left
    // open would lock it on Windows until the application exits.
    try { return await LocalStore._prepare(db, folder, filename, existed); }
    catch (error) { db.close(); throw error; }
  }
  /**
   * A new database is built in a temporary file and renamed into place once its schema is complete and on
   * disk, so an interrupted first start leaves a temporary file (removed at the next open), never an empty
   * or half-made izdar-data.sqlite. The application holds a single-instance lock, so nothing races the rename.
   */
  static async _create(folder, filename) {
    const temp = filename + "." + randomUUID() + ".tmp";
    let db;
    try {
      db = new DiskDatabase(temp);
      await LocalStore._prepare(db, folder, temp, false);
      db.close(); // the last connection: SQLite checkpoints and removes the WAL
      const handle = await fsp.open(temp, "r+");
      try { await handle.sync(); } finally { await handle.close(); }
      await replaceFile(temp, filename);
    } finally {
      db?.close();
      for (const suffix of ["", "-wal", "-shm", "-journal"]) await fsp.rm(temp + suffix, { force: true }).catch(() => {});
    }
  }
  static async _hasHeader(filename, snapshotBytes = null) {
    const handle = await fsp.open(filename, "r"), header = Buffer.alloc(100);
    try {
      const { bytesRead } = await handle.read(header, 0, 100, 0);
      if (bytesRead !== 100 || !header.subarray(0, 16).equals(Buffer.from("SQLite format 3\0", "latin1"))) return false;
      // Live files may still have pages in a WAL. A standalone VACUUM INTO
      // copy must have complete pages and match its valid page count.
      // https://www.sqlite.org/fileformat.html#in_header_database_size
      if (snapshotBytes === null) return true;
      const encoded = header.readUInt16BE(16), pageSize = encoded === 1 ? 65536 : encoded;
      if (pageSize < 512 || (pageSize & (pageSize - 1)) !== 0 || snapshotBytes % pageSize !== 0) return false;
      const pages = header.readUInt32BE(28);
      const known = pages !== 0 && header.readUInt32BE(24) === header.readUInt32BE(92);
      return !known || pages === snapshotBytes / pageSize;
    } finally { await handle.close(); }
  }
  static async _removeStaleCreations(folder) {
    const stale = /^izdar-data\.sqlite\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp(?:-wal|-shm|-journal)?$/;
    for (const name of (await fsp.readdir(folder)).filter(n => stale.test(n)))
      await fsp.rm(path.join(folder, name), { force: true }).catch(() => console.warn("IZDAR: stale temporary file not removed (temp_cleanup_failed)"));
  }
  static async _prepare(db, folder, filename, existed) {
    const integrity = db.exec("PRAGMA integrity_check;");
    if (integrity[0]?.values?.[0]?.[0] !== "ok") {
      db.close();
      throw new Error("Ошибка целостности локальной базы. Используйте резервную копию.");
    }
    const version = Number(db.exec("PRAGMA user_version")[0]?.values?.[0]?.[0] || 0);
    if (version > SCHEMA_VERSION) {
      db.close();
      throw new Error("Данные созданы более новой версией IZDAR. Установите актуальное обновление.");
    }
    // Every shipped schema, including the sql.js v1 database, has these
    // three tables. A different valid SQLite file is not a new workspace.
    if (existed && (version < 1 || db.all("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('organizations','facilities','imports')").length !== 3))
      throw new Error("Файл не распознан как база IZDAR. Сохраните его отдельно и восстановите резервную копию.");
    if (process.platform !== "win32") await fsp.chmod(filename, 0o600);
    const store = new LocalStore(db, folder);
    await store._removeStaleTemporaries();
    if (existed && version < SCHEMA_VERSION) {
      try {
        await fsp.mkdir(store.backups, { recursive: true, mode: 0o700 });
        await store._snapshot(path.join(store.backups, "before-upgrade-v" + version + "-" + randomUUID() + ".sqlite"));
      } catch (error) { db.close(); throw error; }
    }
    if (version < 1) {
      db.run("BEGIN TRANSACTION;");
      try {
        db.run("PRAGMA foreign_keys = ON;");
        db.run("CREATE TABLE IF NOT EXISTS organizations (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL)");
        db.run("CREATE TABLE IF NOT EXISTS facilities (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL REFERENCES organizations(id), code TEXT NOT NULL, name TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(organization_id, code))");
        db.run("CREATE TABLE IF NOT EXISTS imports (id TEXT PRIMARY KEY, facility_id TEXT NOT NULL REFERENCES facilities(id), filename TEXT NOT NULL, sha256 TEXT NOT NULL, original_csv BLOB NOT NULL, summary_json TEXT NOT NULL, records_json TEXT NOT NULL, issues_json TEXT NOT NULL, totals_json TEXT NOT NULL, timeline_json TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(facility_id, sha256))");
        db.run("CREATE INDEX IF NOT EXISTS ix_imports_facility_created ON imports(facility_id, created_at DESC)");
        db.run("PRAGMA user_version = 1");
        db.run("COMMIT");
      } catch (error) { db.run("ROLLBACK"); db.close(); throw error; }
      await store._persist();
    }
    if (version < 2) {
      db.run("BEGIN TRANSACTION;");
      try {
        db.run("ALTER TABLE facilities ADD COLUMN limit_profile_json TEXT;");
        db.run("ALTER TABLE imports ADD COLUMN limit_profile_json TEXT;");
        db.run("ALTER TABLE imports ADD COLUMN validation_ruleset TEXT;");
        db.run("PRAGMA user_version = 2;");
        db.run("COMMIT");
      } catch (error) { db.run("ROLLBACK"); db.close(); throw error; }
      await store._persist();
    }
    if (version < 3) {
      db.run("BEGIN TRANSACTION");
      try {
        db.run("ALTER TABLE imports ADD COLUMN remediation_head TEXT");
        db.run("CREATE TABLE row_remediations (id TEXT PRIMARY KEY, import_id TEXT NOT NULL REFERENCES imports(id), sequence INTEGER NOT NULL, payload_json TEXT NOT NULL, UNIQUE(import_id,sequence))");
        db.run("CREATE INDEX ix_row_remediations_import_sequence ON row_remediations(import_id, sequence)");
        db.run("CREATE TRIGGER row_remediations_no_update BEFORE UPDATE ON row_remediations BEGIN SELECT RAISE(ABORT,'remediation ledger is append-only'); END;");
        db.run("CREATE TRIGGER row_remediations_no_delete BEFORE DELETE ON row_remediations BEGIN SELECT RAISE(ABORT,'remediation ledger is append-only'); END;");
        db.run("PRAGMA user_version = 3");
        db.run("COMMIT");
      } catch (error) { db.run("ROLLBACK"); db.close(); throw error; }
      await store._persist();
    }
    if (version < 4) {
      db.run("BEGIN TRANSACTION");
      try {
        db.run("ALTER TABLE imports ADD COLUMN canonical_csv BLOB");
        db.run("ALTER TABLE imports ADD COLUMN canonical_sha256 TEXT");
        db.run("ALTER TABLE imports ADD COLUMN source_format TEXT");
        db.run("ALTER TABLE imports ADD COLUMN conversion_version TEXT");
        db.run("PRAGMA user_version = 4");
        db.run("COMMIT");
      } catch (error) { db.run("ROLLBACK"); db.close(); throw error; }
      await store._persist();
    }
    if (version < 5) {
      db.run("BEGIN TRANSACTION");
      try {
        db.run("ALTER TABLE imports ADD COLUMN contract_snapshot_json TEXT");
        db.run("ALTER TABLE imports ADD COLUMN contract_sha256 TEXT");
        db.run("PRAGMA user_version=5");
        db.run("COMMIT");
      } catch (error) { db.run("ROLLBACK"); db.close(); throw error; }
    }
    if (version < 6) {
      db.run("BEGIN TRANSACTION");
      try {
        for (const table of ["imports", "facilities"]) {
          const columns = db.exec("PRAGMA table_info(" + table + ")")[0]?.values.map(v => v[1]) || [];
          if (!columns.includes("intake_mapping_json")) db.run("ALTER TABLE " + table + " ADD COLUMN intake_mapping_json TEXT");
        }
        db.run("PRAGMA user_version=6");
        db.run("COMMIT");
      } catch (error) { db.run("ROLLBACK"); db.close(); throw error; }
    }
    if (version < 7) {
      try { migrateAccounting(db); }
      catch (error) { db.close(); throw error; }
    }
    try { verifyAccountingSchema(db); }
    catch (error) { db.close(); throw error; }
    if (version < 8) {
      db.run("BEGIN TRANSACTION");
      try {
        for (const table of ["imports", "facilities"]) {
          const columns = db.exec("PRAGMA table_info(" + table + ")")[0].values.map(v => v[1]);
          if (!columns.includes("intake_mapping_json")) db.run("ALTER TABLE " + table + " ADD COLUMN intake_mapping_json TEXT");
        }
        db.run("PRAGMA user_version=8"); db.run("COMMIT");
      } catch(error) { db.run("ROLLBACK"); db.close(); throw error; }
    }
    if (version < 9) {
      try { migrateCore(db); } catch (error) { db.close(); throw error; }
    }
    try { verifyCore(db); } catch (error) { db.close(); throw error; }
    if (version < 10) {
      try { migrateReports(db); } catch (error) { db.close(); throw error; }
    }
    try { verifyReports(db); } catch (error) { db.close(); throw error; }
    if (version < 11) {
      try { migrateFinance(db); } catch (error) { db.close(); throw error; }
    }
    try { verifyFinance(db); } catch (error) { db.close(); throw error; }
    if (version < 12) {
      try { migrateApprovals(db); } catch (error) { db.close(); throw error; }
    }
    try { verifyApprovals(db); } catch (error) { db.close(); throw error; }
    if (version < 13) {
      try { migrateForecasts(db); } catch (error) { db.close(); throw error; }
    }
    try { verifyForecasts(db); } catch (error) { db.close(); throw error; }
    if (version < 14) {
      db.run("BEGIN TRANSACTION");
      try {
        const has = (table, column) => db.exec("PRAGMA table_info(" + table + ")")[0].values.some(v => v[1] === column);
        if (!has("imports", "screening_options_json")) db.run("ALTER TABLE imports ADD COLUMN screening_options_json TEXT");
        if (!has("facilities", "reporting_utc_offset_minutes")) db.run("ALTER TABLE facilities ADD COLUMN reporting_utc_offset_minutes INTEGER");
        db.run("PRAGMA user_version=14"); db.run("COMMIT");
      } catch (error) { db.run("ROLLBACK"); db.close(); throw error; }
    }
    if (version < 15) {
      db.run("BEGIN TRANSACTION");
      try {
        // intake-v3 imports keep the plant-file row number of every canonical row.
        const columns = db.exec("PRAGMA table_info(imports)")[0].values.map(v => v[1]);
        if (!columns.includes("source_rows_json")) db.run("ALTER TABLE imports ADD COLUMN source_rows_json TEXT");
        if (!columns.includes("input_seal")) db.run("ALTER TABLE imports ADD COLUMN input_seal TEXT");
        db.run("PRAGMA user_version=15"); db.run("COMMIT");
      } catch (error) { db.run("ROLLBACK"); db.close(); throw error; }
    }
    if (version < 16) {
      // Imports made by intake-v3 or the gateway always carried a seal: an unsealed one is damaged, not old.
      try { migrateImportIntegrity(db, { unsealable: SEALED_CONVERTERS }); } catch (error) { db.close(); throw error; }
    }
    try { verifyImportIntegritySchema(db); } catch (error) { db.close(); throw error; }
    if (version < 17) {
      try { importIndex.migrateImportIndex(db, { valid: validCode, inputCodes: sourceIds }); } catch (error) { db.close(); throw error; }
    }
    if (version < 18) {
      try { importIndex.createReplaceGuards(db); } catch (error) { db.close(); throw error; }
    }
    if (!importIndex.importIndexIntact(db)) {
      db.close();
      throw new Error("Структура указателя импортов нарушена. Не удаляйте файл; восстановите базу из резервной копии.");
    }
    if (version < 18) {
      try { migrateRules(db); } catch (error) { db.close(); throw error; }
    }
    try { verifyRulesSchema(db); } catch (error) { db.close(); throw error; }
    db.run("PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;");
    return store;
  }
  /**
   * Temporary files of snapshots and atomic writes are renamed into place or removed; one left behind
   * means the process was killed in between (power loss, task manager). Only names this application
   * creates (<target>.<uuid>.tmp) in its own folders are removed.
   */
  async _removeStaleTemporaries() {
    const stale = /^(?:backup-|pre-update-|before-upgrade-).*\.sqlite\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/;
    const own = /^preferences\.json\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/;
    for (const [folder, pattern] of [[this.backups, stale], [this.directory, own]]) {
      let names = [];
      try { names = await fsp.readdir(folder); } catch { continue; }
      for (const name of names.filter(n => pattern.test(n)))
        await fsp.rm(path.join(folder, name), { force: true }).catch(() => console.warn("IZDAR: stale temporary file not removed (temp_cleanup_failed)"));
    }
  }
  async _persist() {
    // COMMIT is durable with SQLite synchronous=FULL; never serialize the DB.
  }
  async _snapshot(destination) {
    const ensureStandalone = () => {
      if (hasSidecars(destination)) throw Error("У копии есть служебные файлы SQLite. Выберите другое имя для резервной копии.");
    };
    ensureStandalone();
    const temp = destination + "." + randomUUID() + ".tmp";
    try {
      this.db.snapshot(temp);
      if (process.platform !== "win32") await fsp.chmod(temp, 0o600);
      const handle = await fsp.open(temp, "r+");
      try { await handle.sync(); } finally { await handle.close(); }
      ensureStandalone();
      await replaceFile(temp, destination);
    } finally { await fsp.rm(temp, { force: true }).catch(() => console.warn("IZDAR: temporary snapshot not removed (temp_cleanup_failed)")); }
  }
  async _dailyBackup(force = false) {
    if (!fs.existsSync(this.path)) return;
    await fsp.mkdir(this.backups, { recursive: true, mode: 0o700 });
    const today = new Date().toISOString().slice(0, 10);
    const active = "backup-" + today + ".sqlite", target = path.join(this.backups, active);
    if (force || !fs.existsSync(target)) {
      await this._snapshot(target);
    } else {
      const info = await fsp.lstat(target);
      if (!info.isFile() || !(await LocalStore._hasHeader(target, info.size)))
        throw Error("Сегодняшняя резервная копия повреждена. Переместите её в отдельную папку и повторите запись.");
    }
    // Reserve a slot for this copy even after a system-clock rollback.
    const names = (await fsp.readdir(this.backups)).filter(name => name !== active && /^backup-\d{4}-\d{2}-\d{2}\.sqlite$/.test(name)).sort();
    for (const name of names.slice(0, -6)) {
      const file = path.join(this.backups, name);
      if (!hasSidecars(file)) await fsp.rm(file).catch(() => console.warn("IZDAR: old backup not removed (backup_rotation_failed)"));
    }
  }
  async _backupBeforeWrite() {
    try { await this._dailyBackup(); }
    catch {
      // An unavailable backup must not make the live database read-only.
      // Explicit backup operations still report their own failures.
      console.warn("IZDAR: daily backup unavailable; write is continuing (daily_backup_failed)");
    }
  }
  _importMoment(facilityId) {
    const wallTime = now();
    const latest = selectOne(this.db, "SELECT MAX(created_at) AS latest FROM imports WHERE facility_id=?", [facilityId])?.latest;
    if (!latest || latest <= wallTime) return { createdAt: wallTime, clockAdjusted: false };
    // Replay uses created_at both for ordering and as its validation reference.
    // Never backdate a new write or modify a historical record.
    return { createdAt: latest, clockAdjusted: true };
  }
  _savedImport(id, clockAdjusted) {
    const report = this.getImport(id);
    if (!clockAdjusted) return report;
    console.warn("IZDAR: workstation clock behind import history; chronological reference kept (clock_adjusted)");
    return { ...report, clock_adjusted: true };
  }
  // A worker and the main store can commit between any two SELECTs on
  // separate WAL connections. Read one report, its ledger and its verdict
  // from the same snapshot. Synchronous reads only; reuse a caller's write
  // transaction, and never hold this transaction over an IPC/dialog wait.
  _readSnapshot(read) {
    if (this.db.native.isTransaction) return read();
    this.db.run("BEGIN");
    let changes = null;
    try {
      changes = this._changes();
      const result = read();
      this.db.run("COMMIT");
      return result;
    } catch (error) {
      this._rollback(changes);
      throw error;
    }
  }
  async _mutate(fn) {
    const run = async () => {
      await this._backupBeforeWrite();
      let result, changes = null;
      try { this.db.run(this.beginSql); changes = this._changes(); result = fn(); this.db.run("COMMIT"); }
      catch (error) { this._rollback(changes); throw error; }
      return result;
    };
    const pending = this.tail.then(run);
    this.tail = pending.catch(() => {});
    return pending;
  }
  // A failed COMMIT may have ended the transaction already (SQLite rolls back on some errors): only an open
  // one is rolled back, and a failing ROLLBACK never replaces the error that caused it.
  _rollback(changes = null) {
    // A rollback leaves total_changes() where it was: answers kept for the current epoch may describe rows that
    // no longer exist, so they are dropped (digest-keyed caches stay valid). Nothing was written: nothing to drop.
    try { if (changes === null || this._changes() !== changes) this._forgetEpoch(); } catch { this._forgetEpoch(); }
    if (this.db.native?.isTransaction === false) return;
    try { this.db.run("ROLLBACK"); } catch { console.warn("IZDAR: rollback failed (rollback_failed)"); }
  }
  _changes() { return selectOne(this.db, "SELECT total_changes() AS c").c; }
  _forgetEpoch() {
    this._candidateMemo = null;
    this._syncedEpoch = null;
    this._fingerprintCache?.clear();
    this._integrityCache?.clear();
    this.home?.answers?.clear();
  }
  /** Runs `fn` (async) in the write queue: nothing else written through this store meanwhile (the import worker). */
  _exclusive(fn) {
    const pending = this.tail.then(fn);
    this.tail = pending.catch(() => {});
    return pending;
  }
  /** Import progress for the import worker; a cancel asked for stops the import before anything is written. */
  _stage(stage, rows = null) {
    this.onStage?.(stage, rows);
    if (stage !== "verifying" && this.cancelRequested?.()) throw new Error("intake.cancelled");
  }
  // A full check can exclude or restore an import without writing a byte.
  // In that case the SQLite epoch alone cannot expire an overview.
  _rememberVerdict(id, epoch, key, value) {
    this._integrityCache ??= new Map();
    const wasBlocked = this._integrityCache.get(id)?.value.status === "mismatch";
    if (wasBlocked !== (value.status === "mismatch")) this.home?.answers.clear();
    remember(this._integrityCache, id, { epoch, key, value, inputVersion: this._inputVersion }, FINGERPRINT_CACHE_LIMIT);
  }
  // The reverse of adoptVerdicts, for short-lived calculation workers.
  // The cache is bounded. Transfer only successful full keys, not results,
  // rows, files or a connection-local SQLite epoch. A key is merely a
  // hint until the worker independently recomputes it in its WAL snapshot.
  _workerHistoryKeys() {
    const keys = new Map();
    for (const [id, { key, value }] of this._integrityCache ?? []) {
      if (key && value?.level === "full" && value.status === "verified" && Array.isArray(value.failed) && !value.failed.length &&
          this._fingerprintCache?.get(id)?.named?.length) keys.set(id, key);
    }
    return keys;
  }
  // Plan from metadata already read for the file list. No database scans,
  // replays or renderer-supplied digests. Only the current scope's bindings
  // may request a full check; missing/stale estimates cannot grant trust.
  _coldCalculationInputs(listFacts) {
    const cache = this._fingerprintCache;
    if (!cache) return [];
    let rows = 0;
    for (const file of cache.values()) {
      rows += file.rowCount ?? 0;
      if (rows >= PRECHECK_HISTORY_ROWS) break;
    }
    if (rows < PRECHECK_HISTORY_ROWS) return [];
    const facts = listFacts();
    if (facts.length > MAX_FACTS) return [];
    const ids = [...new Set(facts.map(f => f.import_id))];
    if (ids.length > MAX_IMPORTS) return [];
    const keys = this._workerHistoryKeys();
    return ids.filter(id => {
      // A previous full check is still useful to the calculation worker,
      // but correcting even an earlier file can invalidate its key. In that
      // case schedule a fresh check. Saving a run alone is not an input edit.
      if (keys.has(id) && this._integrityCache.get(id).inputVersion === this._inputVersion) return false;
      let predecessors = 0;
      for (const previous of cache.get(id)?.named ?? []) {
        predecessors += cache.get(previous)?.rowCount ?? 0;
        if (predecessors >= PRECHECK_HISTORY_ROWS) return true;
      }
      return false;
    });
  }
  _withCoreHistory(scope, execute) {
    if (!scope || !this.historyWorker) return execute();
    const files = () => require("./period-history.cjs").activeFiles(this.db, scope);
    return this.historyWorker.calculate("core", files, execute);
  }
  _queueCoreWrite(scope, commit) {
    // Preserve submission order and shutdown draining. Precheck before
    // BEGIN IMMEDIATE, never while holding a database write lock.
    return this._exclusive(() => this._withCoreHistory(scope, commit));
  }
  _runCore(input, operation, scope = null) {
    return this._withCoreHistory(scope, () =>
      require("./core-worker.cjs").runCore(this.path, input, operation, this._workerHistoryKeys()));
  }
  /** Full verdicts reached during one worker request, for the main store ({id, key, value}). */
  exportVerdicts() {
    const out = [];
    for (const id of this.verdictLog ?? []) {
      const hit = this._integrityCache?.get(id);
      if (hit?.key) out.push({ id, key: hit.key, value: hit.value });
    }
    this.verdictLog = null;
    return out;
  }
  /**
   * Verdicts reached by the import worker on the committed database. Each holds while the digest of what it
   * read (its key) does: the key is recomputed here, on what is stored now (one synchronous read on this
   * connection), and a verdict whose inputs changed after the worker read them is discarded, never stamped
   * with the current epoch. The main store checks the key again after its next write, as for its own verdicts.
   */
  adoptVerdicts(list) {
    return this._readSnapshot(() => this._adoptVerdicts(list));
  }
  _adoptVerdicts(list) {
    const epoch = this._epoch();
    this._integrityCache ??= new Map();
    for (const { id, key, value } of list) {
      let current = null;
      try { current = this._verdictKey(id, epoch); } catch { current = null; }
      if (!key || current !== key) {
        // A verdict of the main store's own about an earlier state is no better: the next read replays.
        if (this._integrityCache.get(id)?.epoch === epoch) {
          this._integrityCache.delete(id);
          this.home?.answers.clear();
        }
        continue;
      }
      this._rememberVerdict(id, epoch, key, value);
    }
  }
  async flush() { await this.tail; }
  async close() { await this.flush(); this.db.close(); }
  getLocation() { return { dataFile: this.path, backupFolder: this.backups, mode: "local-only" }; }
  organizations() {
    return selectAll(this.db, "SELECT id, name, created_at FROM organizations ORDER BY created_at, id");
  }
  facilities(organizationId) {
    return organizationId
      ? selectAll(this.db, "SELECT id, organization_id, code, name, created_at, reporting_utc_offset_minutes FROM facilities WHERE organization_id = ? ORDER BY code", [organizationId])
      : selectAll(this.db, "SELECT id, organization_id, code, name, created_at, reporting_utc_offset_minutes FROM facilities ORDER BY created_at, id");
  }
  async addOrganization(name) {
    name = validateLabel(name, "Предприятие");
    return this._mutate(() => {
      // A double click or a repeated Enter must not create a second identical company.
      if (this.organizations().some(o => o.name.trim().toLocaleLowerCase() === name.toLocaleLowerCase()))
        throw new Error("Предприятие с таким названием уже есть");
      const entry = { id: randomUUID(), name, created_at: now() };
      this.db.run("INSERT INTO organizations(id,name,created_at) VALUES(?,?,?)", [entry.id, entry.name, entry.created_at]);
      return entry;
    });
  }
  async addFacility(organizationId, code, name) {
    name = validateLabel(name, "Название площадки");
    if (typeof code !== "string" || !SITE_CODE.test(code.trim())) throw new Error("Код площадки: 1–64 символа A–Z, 0–9, _, -");
    if (!selectOne(this.db, "SELECT id FROM organizations WHERE id=?", [organizationId])) throw new Error("Предприятие не найдено");
    return this._mutate(() => {
      if (selectOne(this.db, "SELECT id FROM facilities WHERE organization_id=? AND code=?", [organizationId, code.trim()])) {
        throw new Error("Площадка с этим кодом уже существует");
      }
      const site = { id: randomUUID(), organization_id: organizationId, code: code.trim(), name, created_at: now() };
      this.db.run("INSERT INTO facilities(id,organization_id,code,name,created_at) VALUES(?,?,?,?,?)",
        [site.id, site.organization_id, site.code, site.name, site.created_at]);
      return site;
    });
  }
  facilityLimits(facilityId) {
    const facility = selectOne(this.db, "SELECT id, code, limit_profile_json, reporting_utc_offset_minutes FROM facilities WHERE id=?", [facilityId]);
    if (!facility) throw new Error("Площадка не найдена");
    const profile = facility.limit_profile_json ? JSON.parse(facility.limit_profile_json) : null;
    return { facility_id: facility.id, facility_code: facility.code, unit: "kg_per_observation", limits: profile?.limits || [],
      reporting_utc_offset_minutes: reportingOffset(facility) };
  }
  async setFacilityLimits(facilityId, limits) {
    const facility = selectOne(this.db, "SELECT id, code FROM facilities WHERE id=?", [facilityId]);
    if (!facility) throw new Error("Площадка не найдена");
    if (!Array.isArray(limits) || limits.length > 100) throw new Error("Неверный список лимитов");
    // Only the known fields are stored, whatever else a caller sends.
    const profile = { facility_id: facility.code, limits: limits.map(l => l && typeof l === "object" ? {
      indicator: l.indicator, ...(l.source_id != null ? { source_id: typeof l.source_id === "string" ? l.source_id : "" } : {}), max_kg_per_observation: l.max_kg_per_observation } : l) };
    try { validateLimitProfile(profile); }
    catch { throw new Error("Неверный порог: нужен известный показатель, код источника из A–Z, 0–9, _ или - и положительное число кг"); }
    return this._mutate(() => {
      this.db.run("UPDATE facilities SET limit_profile_json=? WHERE id=?", [JSON.stringify(profile), facilityId]);
      return this.facilityLimits(facilityId);
    });
  }
  async setReportingOffset(facilityId, minutes) {
    if (!selectOne(this.db, "SELECT id FROM facilities WHERE id=?", [facilityId])) throw new Error("Площадка не найдена");
    if (!Number.isInteger(minutes) || minutes < -720 || minutes > 840 || minutes % 15) throw new Error("Неверный часовой пояс отчётных суток");
    return this._mutate(() => {
      this.db.run("UPDATE facilities SET reporting_utc_offset_minutes=? WHERE id=?", [minutes, facilityId]);
      return this.facilityLimits(facilityId);
    });
  }
  /**
   * v4 screening input frozen with the import: per-source median/MAD of the most
   * recent accepted values from earlier imports of this facility, and the earlier
   * measurements that share a source, indicator and time with this file.
   */
  _screening(facility, report) {
    // The history is what every earlier import of the site sharing a source with this file REPLAYS
    // to from its own stored inputs, never its stored result columns; such an import whose inputs
    // fail verification stops the import instead of silently dropping out of (or poisoning) the
    // baseline. Imports with no source in common cannot reach a baseline and are not read.
    const sources = [], damaged = [];
    const candidates = this._historyCandidates(facility.id, historyCodes(report.records)), usable = new Map();
    // Every prior can name many of the same dependencies. This synchronous
    // scan makes no writes. Share their fingerprints only inside one SQLite
    // transaction; never carry the answer to a later import or connection.
    const dependencies = this.db.native?.isTransaction ? new Map() : null;
    const positions = new Map(candidates.map((prior, index) => [prior.id, index]));
    const history = historyAccumulator(report.records, CONTRACT.screening.history_max_values);
    for (const prior of this._cachedFirst(candidates, c => c.id)) {
      let local = null;
      try { local = this._local(prior.id); } catch { console.warn("IZDAR: import unreadable while building history (import_unreadable)"); }
      // The replay of an earlier import depends on its own screening snapshot (scale_suspect and
      // duplicate_measurement are errors): a snapshot that does not rebuild changes which of its rows count.
      if (local?.inputsOk && !this._historyFailed(prior.id, local, dependencies)) {
        // Accumulate now. Holding the rows until all files had replayed would
        // defeat the cache's row budget on sites with a long history.
        history.add(positions.get(prior.id), prior.filename, local.rows);
        usable.set(prior.id, { id: prior.id, head: local.head, sha256: rowsSha(prior.filename, local.rows) });
      }
    }
    for (const prior of candidates) {
      const local = usable.get(prior.id);
      if (!local) { damaged.push(String(prior.filename).replace(/[^\p{L}\p{N} ._()-]/gu, "?").slice(0, 60)); continue; }
      sources.push(local);
    }
    // An import of this site re-pointed to another one leaves the candidates without a trace here; its seal
    // (which covers facility_id) still names this site.
    for (const moved of this._reboundImports(facility.id)) damaged.push(String(moved.filename).replace(/[^\p{L}\p{N} ._()-]/gu, "?").slice(0, 60));
    if (damaged.length) throw new Error("История площадки не прошла проверку целостности: " + damaged.slice(0, 3).join(", ") +
      (damaged.length > 3 ? " и другие" : "") + ". Импорт остановлен, чтобы не использовать искажённые данные. Восстановите базу из резервной копии.");
    // `sources` pins exactly which stored state fed the baselines, so verifyImport can rebuild them.
    return { reporting_utc_offset_minutes: reportingOffset(facility), history: { ...history.finish(), sources } };
  }
  /**
   * True when the screening snapshot of an earlier import does not rebuild from the stored inputs (its rows
   * as replayed, not its stored records, so a damaged result column alone never stops an import), or
   * cannot be read. Cached on the digest of everything the rebuild reads.
   */
  _historyFailed(id, local, dependencies) {
    try {
      const shape = local.shape ?? local.rows;
      if (!Array.isArray(shape)) return true;
      if (!replayCodes.has(shape)) replayCodes.set(shape, uniqueCodes(shape.map(row => row[0])));
      const key = this._verdictKey(id, this._epoch(), replayCodes.get(shape), dependencies), hit = this._snapshotCache?.get(id);
      if (hit?.key === key) return hit.failed;
      const records = shape.map(([source_id, indicator, observed_at_utc]) => ({ source_id, indicator, observed_at_utc }));
      const failed = !this._historyReproducible(id, records);
      this._snapshotCache ??= new Map();
      remember(this._snapshotCache, id, { key, failed }, FINGERPRINT_CACHE_LIMIT);
      return failed;
    } catch { return true; }
  }
  /** Imports stored under another site whose seal matches only with `facilityId`: moved away from it. */
  _reboundImports(facilityId) {
    return selectAll(this.db, "SELECT " + SEALED.join(",") + ", input_seal FROM imports WHERE facility_id<>?", [facilityId])
      .filter(row => row.input_seal && inputSeal(row) !== row.input_seal && inputSeal({ ...row, facility_id: facilityId }) === row.input_seal);
  }
  /**
   * Imports of a site that may hold a row of one of `codes`, oldest first, found without a replay.
   * Membership is decided by the import's replay input (canonical table, else the stored file) read as
   * the validator reads it: the source_id column, each cell trimmed like the validator (Unicode spaces
   * too), compared exactly; "S1" in another column or inside "S10" is not a match. An import whose
   * stored records name a code is a candidate as well, so a single changed column (input or records)
   * cannot hide it. An input that cannot be read that way is a candidate when its bytes contain a code
   * at all, so damage to the input never hides history. The SQL substring search only
   * narrows the set; the same exact decision applies however many codes there are.
   */
  _historyCandidates(facilityId, codes) {
    if (!codes.length) return [];
    // One answer per question until the database changes (every earlier import of a site asks the same one).
    const epoch = this._epoch(), memo = this._candidateMemo?.epoch === epoch ? this._candidateMemo : (this._candidateMemo = { epoch, answers: new Map() });
    const question = facilityId + "\0" + codes.join("\0");
    if (memo.answers.has(question)) return memo.answers.get(question);
    const found = this._historyCandidatesNow(facilityId, codes);
    memo.answers.set(question, found);
    return found;
  }
  _historyCandidatesNow(facilityId, codes) {
    // Codes outside the identifier pattern never come from a file (historyCodes); they are searched the original way.
    if (!codes.every(validCode)) return this._historyCandidatesScan(facilityId, codes);
    // The source index (schema 17) decides for an import whose stored input, seal and records are those it was
    // indexed from; any other import is read and decided as below (_scanCandidate).
    const found = [];
    for (const item of selectAll(this.db, "SELECT id, filename, created_at FROM imports WHERE facility_id=? ORDER BY created_at, id", [facilityId])) {
      const indexed = this._indexedSources(item.id);
      if (indexed ? codes.some(code => indexed.has(code)) : this._scanCandidate(item.id, codes)) found.push(item);
    }
    return found;
  }
  /** The exact decision for one import, read from its stored input and records. */
  _scanCandidate(id, codes) {
    const row = selectOne(this.db, "SELECT coalesce(canonical_csv, original_csv) AS input, records_json FROM imports WHERE id=?", [id]);
    if (!row) return false;
    const records = String(row.records_json ?? "");
    if (codes.some(code => records.includes('"source_id":' + JSON.stringify(code)))) return true;
    const input = Buffer.from(row.input ?? []), present = sourceIds(input);
    return present ? codes.some(code => present.has(code)) : codes.some(code => input.includes(code));
  }
  /** The pre-filter without the index: an SQL substring search narrows, the exact decision above applies. */
  _historyCandidatesScan(facilityId, codes) {
    const recordKeys = codes.map(code => '"source_id":' + JSON.stringify(code));
    const narrowed = codes.length <= HISTORY_FILTER_CODES;
    const ids = narrowed
      ? selectAll(this.db, "SELECT id, filename, created_at FROM imports WHERE facility_id=? AND (" +
        codes.map(() => "instr(coalesce(canonical_csv, original_csv), ?) > 0 OR instr(records_json, ?) > 0").join(" OR ") +
        ") ORDER BY created_at, id", [facilityId, ...codes.flatMap((code, i) => [Buffer.from(code, "utf8"), recordKeys[i]])])
      : selectAll(this.db, "SELECT id, filename, created_at FROM imports WHERE facility_id=? ORDER BY created_at, id", [facilityId]);
    // One import at a time: inputs are up to 2 MiB each.
    return ids.filter(item => this._scanCandidate(item.id, codes));
  }
  /** Source codes the index holds for an import it may answer for (see _indexedFrom); null otherwise. */
  _indexedSources(id) {
    return this._fingerprintKey(id).sources ?? null;
  }
  /** True while the schema-17 tables and triggers are as created (re-read after any schema change). */
  _indexReady() {
    const version = selectOne(this.db, "PRAGMA schema_version").schema_version;
    if (this._indexSchema !== version) { this._indexSchema = version; this._indexOk = importIndex.importIndexIntact(this.db); }
    return this._indexOk;
  }
  /**
   * The codes of an import's index rows, when the index may answer for it: its scan exists and covers exactly
   * these rows, the seal, file and canonical hashes hold, its input is the one scanned, and its stored records
   * name the same codes as when it was indexed. Then the index gives the decision _scanCandidate would.
   */
  _indexedFrom(row, quick) {
    if (!this._indexReady() || !quick.inputs || !quick.file_sha256 || !quick.canonical_source) return null;
    const scan = selectOne(this.db, "SELECT input_sha256, input_readable, rows_sha256 FROM import_source_scans WHERE import_id=?", [row.id]);
    if (!scan || scan.input_readable !== 1 || scan.input_sha256 !== (row.canonical_csv !== null ? row.canonical_sha256 : row.sha256)) return null;
    const rows = selectAll(this.db, "SELECT origin, source_id, indicator FROM import_sources WHERE import_id=?", [row.id]).map(r => [r.origin, r.source_id, r.indicator]);
    if (importIndex.rowsDigest(rows) !== scan.rows_sha256) return null;
    const indexed = new Set(rows.filter(r => r[0] === "records").map(r => r[1])), current = importIndex.recordCodes(row.records_json, validCode);
    if (indexed.size !== current.size || [...current].some(code => !indexed.has(code))) return null;
    return new Set(rows.map(r => r[1]));
  }
  /**
   * Everything verifying an import reads, as one digest: its row, its ledger, the site code and the
   * upgrade record. An unchanged digest means the cached verification still holds.
   */
  _fingerprint(id) {
    const original = selectOne(this.db, "SELECT * FROM imports WHERE id=?", [id]);
    if (!original) throw new Error("Импорт не найден");
    const facility = selectOne(this.db, "SELECT code FROM facilities WHERE id=?", [original.facility_id]);
    const events = this.remediationHistory(id);
    // The ledger is read in its sequence column order; the column must agree with each entry's own number.
    const ledger = selectAll(this.db, "SELECT sequence FROM row_remediations WHERE import_id=? ORDER BY sequence", [id]).map(r => r.sequence);
    const ledgerOk = ledger.length === events.length && ledger.every((sequence, i) => sequence === events[i]?.sequence);
    const legacy = selectOne(this.db, "SELECT seal FROM import_legacy_seals WHERE import_id=?", [id]);
    const digest = createHash("sha256");
    for (const [name, value] of Object.entries(original))
      digest.update(name + "\0").update(value instanceof Uint8Array ? Buffer.from(value) : JSON.stringify(value ?? null)).update("\0");
    const key = digest.update(JSON.stringify([events, ledger, facility?.code ?? null, legacy?.seal ?? null])).digest("hex");
    return { original, facility, events, legacy, ledgerOk, key };
  }
  /** A fresh fingerprint, remembered with the checks that need no replay until the database changes. */
  /**
   * Brings the per-import digests up to date the first time an epoch is seen. The schema-17 revision counters
   * (raised by triggers for every connection) say which imports changed, so only those are hashed again. After
   * a schema change (a trigger dropped or edited, by anyone) or without the counters every digest is dropped,
   * as before them.
   */
  _sync(epoch = this._epoch()) {
    if (this._syncedEpoch === epoch) return;
    const cache = this._fingerprintCache ??= new Map();
    const schema = selectOne(this.db, "PRAGMA schema_version").schema_version;
    let inputsChanged = schema !== this._syncedSchema;
    if (inputsChanged) { cache.clear(); this._syncedSchema = schema; }
    if (this._indexReady()) {
      const revisions = new Map(selectAll(this.db, "SELECT import_id, revision FROM import_revisions").map(r => [r.import_id, r.revision]));
      if (revisions.size !== this._revisions?.size) inputsChanged = true;
      for (const [id, hit] of cache) {
        if (hit.revision !== null && revisions.get(id) === hit.revision) continue;
        cache.delete(id);
        inputsChanged = true;
      }
      this._revisions = revisions;
    } else { cache.clear(); this._revisions = null; inputsChanged = true; }
    // Scheduling only. Do not retain old revision maps in the verdict cache.
    if (inputsChanged) this._inputVersion = (this._inputVersion ?? 0) + 1;
    this._syncedEpoch = epoch;
  }
  // Let Home reuse the rows the cold quick check has to parse. Only the
  // digest and Home's bounded compact representation survive the call.
  _warmWorkspaceImport(id, collect) {
    this._sync();
    if (this._fingerprintCache.has(id)) return false;
    this._fingerprintFresh(id, collect);
    return true;
  }
  _fingerprintFresh(id, collect = null) {
    this._sync();
    // Read before the row: a commit in between can only make the entry look older than it is.
    const revision = this._revisions?.get(id) ?? null;
    const fp = this._fingerprint(id), { original: row, events, legacy, ledgerOk } = fp;
    // A replay still needs the source bytes. Reuse only the quick checks
    // if this revision survived _sync() and the fresh digest agrees.
    const known = this._fingerprintCache.get(id);
    if (known?.key === fp.key && known.revision === revision) return fp;
    const quick = { inputs: false, file_sha256: false, canonical_source: false, remediation_chain: false, summary: false, totals: false };
    const records = parsed(row.records_json), issues = parsed(row.issues_json);
    try {
      Object.assign(quick, derivedConsistency(row, records, issues));
      quick.inputs = Boolean(row.input_seal) && inputSeal(row) === row.input_seal && (!legacy || legacy.seal === row.input_seal);
      quick.file_sha256 = createHash("sha256").update(Buffer.from(row.original_csv)).digest("hex") === row.sha256;
      quick.canonical_source = row.canonical_csv ? createHash("sha256").update(Buffer.from(row.canonical_csv)).digest("hex") === row.canonical_sha256 :
        row.canonical_sha256 === null && row.source_format === null && row.conversion_version === null;
      quick.remediation_chain = ledgerOk && verifyChain(events, row.remediation_head, row.sha256, id);
    } catch { /* unreadable stays a failed check */ }
    const sources = this._indexedFrom(row, quick), named = parsed(row.screening_options_json)?.history?.sources;
    this._fingerprintCache ??= new Map();
    // The earlier imports its screening snapshot names (verdicts depend on them), read with the row.
    remember(this._fingerprintCache, id, { revision, key: fp.key, quick, sources, facility_id: row.facility_id, created_at: row.created_at,
      rowCount: Array.isArray(records) ? records.length : 0,
      named: Array.isArray(named) ? named.map(s => typeof s?.id === "string" ? s.id : null) : null }, FINGERPRINT_CACHE_LIMIT);
    collect?.(fp.key, records, issues, parsed(row.source_rows_json));
    return fp;
  }
  /** {key, quick, ...} of an import; hashed again only after the import (or the schema) changed. */
  _fingerprintKey(id) {
    this._sync();
    const hit = this._fingerprintCache.get(id);
    if (hit) return hit;
    this._fingerprintFresh(id);
    return this._fingerprintCache.get(id);
  }
  _local(id) {
    this._sync();
    // Keep the first read until we know whether a replay is needed. Never
    // retain whole files in the small fingerprint cache.
    const first = this._fingerprintCache.has(id) ? null : this._fingerprintFresh(id);
    const { key } = this._fingerprintCache.get(id);
    this._localCache ??= new ReplayCache(LOCAL_CACHE_LIMIT, LOCAL_CACHE_RECORDS, localRecords);
    const hit = this._localCache.get(id);
    if (hit?.key === key) { remember(this._localCache, id, hit, LOCAL_CACHE_LIMIT); return hit.value; }
    const cold = this._localCache.readCold(id, key);
    if (cold) return cold;
    const fp = first ?? this._fingerprintFresh(id);
    const value = this._verifyLocal(fp.original, fp.facility, fp.events, fp.legacy, fp.ledgerOk);
    value.key = fp.key;
    remember(this._localCache, id, { key: fp.key, value }, LOCAL_CACHE_LIMIT);
    return value;
  }
  _replayRow(original, facilityCode, events) {
    const bytes = Buffer.from(original.original_csv), contract = importContract(original);
    return converterWarnings(original, replay(original.canonical_csv ? Buffer.from(original.canonical_csv) : bytes, original.canonical_csv ? "canonical.csv" : original.filename, facilityCode,
      original.limit_profile_json ? JSON.parse(original.limit_profile_json) : null,
      original.validation_ruleset, events, contract, original.created_at, importScreening(original)), contract);
  }
  /** The checks that read only this import's own row and ledger. */
  _verifyLocal(original, facility, events, legacy, ledgerOk = true) {
    const bytes = Buffer.from(original.original_csv);
    const hash = createHash("sha256").update(bytes).digest("hex");
    const id = original.id;
    const checksChain = ledgerOk && verifyChain(events, original.remediation_head, original.sha256, id);
    let canonicalValid = original.source_format === null && original.canonical_csv === null && original.canonical_sha256 === null && original.conversion_version === null;
    if (original.source_format === "xlsx" && XLSX_READERS.has(original.conversion_version) && original.canonical_csv) {
      try {
        const contract = importContract(original);
        const reader = XLSX_READERS.get(original.conversion_version);
        const converted = reader(bytes, original.conversion_version === "openxml-v1" ? archivedContract : contract);
        canonicalValid = converted.equals(Buffer.from(original.canonical_csv)) &&
          createHash("sha256").update(converted).digest("hex") === original.canonical_sha256;
      } catch { console.warn("IZDAR: canonical source re-derivation failed (canonical_mismatch)"); canonicalValid = false; }
    }
    if (CONVERTERS.has(original.conversion_version) && original.canonical_csv && original.intake_mapping_json) {
      try {
        const converter = CONVERTERS.get(original.conversion_version);
        const source = converter.readSource(bytes, original.filename), mapping = JSON.parse(original.intake_mapping_json);
        const converted = converter.convert(source, mapping, facility.code);
        canonicalValid = converted.equals(Buffer.from(original.canonical_csv)) &&
          createHash("sha256").update(converted).digest("hex") === original.canonical_sha256 &&
          (original.source_rows_json === null ? !converter.sourceRows :
            Boolean(converter.sourceRows) && JSON.stringify(converter.sourceRows(source, mapping, facility.code)) === original.source_rows_json);
      } catch { console.warn("IZDAR: canonical source re-derivation failed (canonical_mismatch)"); canonicalValid = false; }
    }
    let recalculated;
    try { recalculated = this._replayRow(original, facility.code, events); }
    catch { console.warn("IZDAR: import replay failed (replay_failed)"); recalculated = {}; }
    // The site code is not sealed. Every import made since schema 16 passed the foreign-site check
    // (_screenedReport), so a replay finding rows of another site means the site's code changed under it.
    const bound = Boolean(legacy) || !Array.isArray(recalculated.records) || !foreignFacilities(recalculated.records.map(r => r.facility_id), facility.code);
    const checks = {
      // Every import carries a seal over all of its stored inputs. One without a seal is never "old":
      // imports that predate the seal were sealed by the schema-16 migration and are recorded in
      // import_legacy_seals; a missing or different seal after that is a modified row.
      inputs: Boolean(original.input_seal) && inputSeal(original) === original.input_seal && (!legacy || legacy.seal === original.input_seal) && bound,
      file_sha256: hash === original.sha256,
      canonical_source: canonicalValid,
      remediation_chain: checksChain,
      ...replayChecks(original, recalculated),
    };
    const inputsOk = checks.inputs && checks.file_sha256 && checks.canonical_source && checks.remediation_chain && Array.isArray(recalculated.records);
    const rows = Array.isArray(recalculated.records) ? compactRows(recalculated.records) : null;
    return { checks, inputsOk, head: original.remediation_head || GENESIS, legacy: Boolean(legacy), rows,
      // What a screening history is keyed on (source, indicator, time), as the inputs give it: never from stored results.
      // When every record became a compact row (in order), those are its first three columns and are not kept twice.
      shape: rows && rows.length !== recalculated.records.length ? recalculated.records.map(r => [r.source_id, r.indicator, r.observed_at_utc]) : null };
  }
  // An earlier import as it stood when `head` was its ledger tail: the ledger is replayed up to there.
  _rowsAt(id, head) {
    const local = this._local(id);
    if (!local.inputsOk) return null;
    if (head === local.head) return local.rows;
    const events = this.remediationHistory(id), end = events.findIndex(e => e.hash === head);
    if (end < 0 && head !== GENESIS) return null;
    this._rowsCache ??= new BoundedCache(ROWS_CACHE_LIMIT, ROWS_CACHE_RECORDS, rows => rows.length);
    const key = local.key + "|" + head, hit = this._rowsCache.get(key);
    if (hit) return hit;
    const original = selectOne(this.db, "SELECT * FROM imports WHERE id=?", [id]);
    const facility = selectOne(this.db, "SELECT code FROM facilities WHERE id=?", [original.facility_id]);
    let rows = null;
    try { rows = compactRows(this._replayRow(original, facility.code, events.slice(0, end + 1)).records); } catch { rows = null; }
    if (rows) this._rowsCache.set(key, rows);
    return rows;
  }
  /**
   * `items` with the imports whose replay is still cached first (otherwise in the same order). Reading a site
   * history in one fixed order when it is larger than the replay cache would drop each replay just before it is
   * needed again (every one replayed on every import); this way only those that do not fit are. Callers put
   * what they read back in their own order, so no result depends on this one.
   */
  _cachedFirst(items, idOf) {
    const cache = this._localCache;
    if (!cache?.size) return items;
    return [...items].sort((a, b) => Number(cache.has(idOf(b))) - Number(cache.has(idOf(a))));
  }
  /** Rebuilds the stored screening history from the exact earlier states it names. */
  _historyReproducible(id, replayed = null) {
    const original = selectOne(this.db, "SELECT id,facility_id,created_at,validation_ruleset,contract_snapshot_json,contract_sha256,screening_options_json,records_json FROM imports WHERE id=?", [id]);
    let screening, contract;
    try { screening = importScreening(original); contract = screening ? importContract(original) : null; } catch { return false; }
    if (!screening) return true;
    const sources = screening.history?.sources;
    // Imports made before schema 16 recorded the baselines only; the upgrade record is what makes them legacy.
    if (!Array.isArray(sources)) return Boolean(selectOne(this.db, "SELECT 1 AS x FROM import_legacy_seals WHERE import_id=?", [id]));
    // verifyImport checks the snapshot against the stored records; history building against the replay.
    const records = replayed ?? parsed(original.records_json);
    if (!Array.isArray(records)) return false;
    // Only imports sharing a source with this one can reach its baselines (see _historyCandidates):
    // a damaged import of other sources neither stops this check nor cascades to later imports.
    const candidates = this._historyCandidates(original.facility_id, historyCodes(records));
    const relevant = new Set(candidates.map(c => c.id));
    const seen = new Set(), named = [];
    for (const s of sources) {
      if (!s || typeof s.id !== "string" || typeof s.head !== "string" || typeof s.sha256 !== "string" || seen.has(s.id) || s.id === id) return false;
      seen.add(s.id);
      const prior = selectOne(this.db, "SELECT filename, facility_id FROM imports WHERE id=?", [s.id]);
      if (!prior || prior.facility_id !== original.facility_id) return false;
      // Recorded before the source filter existed (every earlier import): no row of it can matter.
      if (!relevant.has(s.id)) continue;
      named.push({ ...s, filename: prior.filename, position: named.length });
    }
    const history = historyAccumulator(records, contract.screening.history_max_values);
    for (const s of this._cachedFirst(named, s => s.id)) {
      let rows = null;
      try { rows = this._rowsAt(s.id, s.head); } catch { rows = null; }
      if (!rows || rowsSha(s.filename, rows) !== s.sha256) return false;
      history.add(s.position, s.filename, rows);
    }
    // Nothing earlier that shares a source may be missing from the history the import was screened with.
    for (const earlier of candidates)
      if (earlier.created_at < original.created_at && earlier.id !== id && !seen.has(earlier.id)) return false;
    const expected = history.finish();
    return JSON.stringify(expected) === JSON.stringify({ baselines: screening.history.baselines ?? {}, measurements: screening.history.measurements ?? {} });
  }
  // Two passes: the first normalizes rows, the second screens them against the stored history.
  _screenedReport(bytes, filename, facility, profile, createdAt) {
    this._stage("checking");
    const first = validateCsv(bytes, filename, facility.code, profile, createdAt, { reporting_utc_offset_minutes: reportingOffset(facility) });
    foreignFacilityCheck(first, facility.code);
    this._stage("history", first.records.length);
    const screening = this._screening(facility, first);
    this._stage("screening", first.records.length);
    // The engine reads only the offset, confirmed rows, baselines and measurements of the options: with no
    // baseline and no earlier measurement the second pass is the first one, so it is not run again.
    const empty = !Object.keys(screening.history.baselines).length && !Object.keys(screening.history.measurements).length;
    return { report: empty ? first : validateCsv(bytes, filename, facility.code, profile, createdAt, screening), screening };
  }
  _insertImport(row) {
    const sealed = { ...row, input_seal: inputSeal(row) }, keys = Object.keys(sealed);
    this.db.run("INSERT INTO imports(" + keys.join(",") + ") VALUES(" + keys.map(() => "?").join(",") + ")", keys.map(k => sealed[k]));
    // The source index (schema 17) is written in the same transaction as the import.
    importIndex.insertScan(this.db, row.id, importIndex.scanImport(sealed, validCode, sourceIds), row.created_at);
  }
  async importCsv(facilityId, filename, originalBytes) {
    checkedFilename(filename);
    if (!selectOne(this.db, "SELECT id FROM facilities WHERE id=?", [facilityId])) throw new Error("Площадка не найдена");
    const isXlsx = typeof filename === "string" && filename.toLowerCase().endsWith(".xlsx");
    let canonical = null, excelDateRows = [];
    if (isXlsx) {
      if (!Buffer.isBuffer(originalBytes) || !originalBytes.length || originalBytes.length > CONTRACT.max_bytes) throw new Error("Требуется XLSX размером до 2 МиБ без пути в имени");
      // openxml-v4 refuses an unknown cell type too; checked first so the refusal reads as in mapped intake.
      assertSupportedCells(originalBytes, filename);
      try { ({ csv: canonical, excelDateRows } = xlsxV4.xlsxResult(originalBytes, CONTRACT)); } catch (error) { throw new Error("Не удалось прочитать XLSX: " + error.message); }
      // Accepted input profile (input-profile.cjs), as the API checks the same canonical CSV before its engine.
      const refused = inputProfile.canonicalRefusal(canonical, CONTRACT);
      if (refused) throw new Error(refused);
      // A value whose exact decimal is outside the range while its double is inside (or the reverse) would be
      // judged differently than by the API; the frozen engine cannot be changed, so the file is refused.
      // openxml-v4 (frozen) marks exponent-form literals; any other unrepresentable one refuses the workbook.
      const lossy = lossyValueRows(canonical);
      if (lossy.length) throw new Error(lossyMessage(lossy));
      const ranged = rangeValueRows(canonical);
      if (ranged.length) throw new Error(rangeMessage(ranged));
    } else if (Buffer.isBuffer(originalBytes)) {
      // Accepted input profile (input-profile.cjs): a file the engines would read differently is refused.
      const refused = inputProfile.uploadRefusal(originalBytes, filename, CONTRACT);
      if (refused) throw new Error(refused);
      // The stored bytes are what every replay reads: a value the engine would read as 0 or infinity
      // cannot be marked in them, so the file is refused (as the API refuses it with 422).
      const lossy = lossyValueRows(originalBytes);
      if (lossy.length) throw new Error(lossyMessage(lossy));
      const ranged = rangeValueRows(originalBytes);
      if (ranged.length) throw new Error(rangeMessage(ranged));
    }
    const canonicalHash = canonical ? createHash("sha256").update(canonical).digest("hex") : null;
    // Site settings and the history snapshot are read inside the serialized write, so two
    // imports in flight see each other and a settings change made just before applies.
    return this._mutate(() => {
      const facility = selectOne(this.db, "SELECT id, code, limit_profile_json, reporting_utc_offset_minutes FROM facilities WHERE id=?", [facilityId]);
      const profile = facility.limit_profile_json ? JSON.parse(facility.limit_profile_json) : null;
      // The same instant is the stored created_at and the future-timestamp reference.
      const { createdAt, clockAdjusted } = this._importMoment(facilityId);
      // XLSX: the validator sees the canonical CSV produced above (same bytes that are stored and replayed).
      const { report, screening } = this._screenedReport(canonical || originalBytes, canonical ? "canonical.csv" : filename, facility, profile, createdAt);
      if (canonical) {
        report.dataset.filename = filename; report.dataset.sha256 = createHash("sha256").update(originalBytes).digest("hex");
        xlsxV4.addExcelDateWarnings(report, excelDateRows);
      }
      emptyFacilityCheck(report, facility.code);
      if (selectOne(this.db, "SELECT id FROM imports WHERE facility_id=? AND sha256=?", [facilityId, report.dataset.sha256])) {
        throw new Error("Этот файл уже сохранён для выбранной площадки");
      }
      const stored = inputProfile.storageProblem(report.records, filename);
      if (stored) throw new Error(stored.message);
      const id = randomUUID();
      this._stage("saving", report.records.length);
      this._insertImport({ id, facility_id: facilityId, filename, sha256: report.dataset.sha256, original_csv: originalBytes,
        summary_json: JSON.stringify(report.summary), records_json: JSON.stringify(report.records), issues_json: JSON.stringify(report.issues),
        totals_json: JSON.stringify(report.totals), timeline_json: JSON.stringify(report.timeline), created_at: createdAt,
        limit_profile_json: profile ? JSON.stringify(profile) : null, validation_ruleset: RULESET, canonical_csv: canonical, canonical_sha256: canonicalHash,
        source_format: canonical ? "xlsx" : null, conversion_version: canonical ? XLSX_CONVERSION : null,
        contract_snapshot_json: JSON.stringify(CONTRACT), contract_sha256: contractHash(CONTRACT), screening_options_json: JSON.stringify(screening) });
      this._stage("verifying");
      return this._savedImport(id, clockAdjusted);
    });
  }
  _facilityForIntake(facilityId) {
    const facility = selectOne(this.db, "SELECT id, code, limit_profile_json, intake_mapping_json, reporting_utc_offset_minutes FROM facilities WHERE id=?", [facilityId]);
    if (!facility) throw new Error("Площадка не найдена");
    return facility;
  }
  /**
   * Gateway packages stored for the organization that owns the site. Originals passed
   * the frozen reader on import and are immutable (verifyImport checks their SHA-256),
   * so each is reduced once to a compact summary (position, sequence, digest per
   * record); the cache is bounded and keyed by id and original hash.
   */
  _gatewayStored(facilityId, excludeId = null) {
    this._gatewayCache ??= new Map();
    const rows = selectAll(this.db, "SELECT i.id, i.facility_id, i.sha256 FROM imports i JOIN facilities f ON f.id=i.facility_id " +
      "WHERE i.source_format='gateway-json' AND f.organization_id=(SELECT organization_id FROM facilities WHERE id=?)", [facilityId]);
    return rows.filter(row => row.id !== excludeId).map(row => {
      const key = row.id + ":" + row.sha256;
      let summary = this._gatewayCache.get(key);
      if (summary) this._gatewayCache.delete(key); // re-inserted below: least recently used goes first
      else {
        const bytes = selectOne(this.db, "SELECT original_csv FROM imports WHERE id=?", [row.id]).original_csv;
        const p = parsed(Buffer.from(bytes).toString("utf8"));
        if (!p || typeof p.run_id !== "string" || !Array.isArray(p.entries) || !p.chain_snapshot) throw Error("gateway.damagedHistory");
        summary = { facility_id: row.facility_id, ...gatewayChain.summarize(p) };
      }
      this._gatewayCache.set(key, summary);
      while (this._gatewayCache.size > GATEWAY_CACHE_LIMIT) this._gatewayCache.delete(this._gatewayCache.keys().next().value);
      return summary;
    });
  }
  _gatewayAssess(facilityId, source, excludeId = null) {
    const stored = this._gatewayStored(facilityId, excludeId);
    return gatewayChain.assess(source, stored.filter(s => s.facility_id === facilityId), gatewayChain.recordIndex(stored));
  }
  _gatewayReview(facilityId, bytes, excludeId = null) {
    const source = gateway.readSource(bytes), preview = gateway.inspect(source, this._facilityForIntake(facilityId).code);
    const chain = this._gatewayAssess(facilityId, source, excludeId);
    return { ...preview, chain, blockers: [...preview.blockers, ...chain.blockers] };
  }
  previewGateway(facilityId, bytes) {
    return this._gatewayReview(facilityId, bytes);
  }
  async importGateway(facilityId, filename, originalBytes, allowSynthetic, acceptUnverifiedLinks = false) {
    checkedFilename(filename);
    // Detach caller-owned bytes before waiting for the serialized write.
    const bytes = Buffer.from(originalBytes), source = gateway.readSource(bytes);
    const mapping = { allow_synthetic: allowSynthetic };
    return this._mutate(() => {
      const facility = this._facilityForIntake(facilityId);
      const canonical = gateway.convert(source, mapping, facility.code);
      const refused = canonicalProfileError(canonical);
      if (refused) throw new Error(refused);
      const profile = facility.limit_profile_json ? JSON.parse(facility.limit_profile_json) : null;
      const { createdAt, clockAdjusted } = this._importMoment(facilityId), sha256 = createHash("sha256").update(bytes).digest("hex");
      if (selectOne(this.db, "SELECT id FROM imports WHERE facility_id=? AND sha256=?", [facilityId, sha256])) throw Error("gateway.duplicate");
      // Read history inside the serialized write: a racing page cannot slip past.
      const chain = this._gatewayAssess(facilityId, source);
      if (chain.blockers.length) throw Error(chain.blockers[0]);
      if (gatewayChain.needsAcknowledgement(chain) && acceptUnverifiedLinks !== true) throw Error("gateway.unverifiedLinksAcknowledgement");
      const { report, screening } = this._screenedReport(canonical, "canonical.csv", facility, profile, createdAt);
      // Overlapping pages (even rewrapped under a later chain anchor) must never
      // enter accounting twice. Include rejected/remediated historical records.
      const ids = new Set(report.records.map(r => r.observation_id));
      for (const prior of selectAll(this.db, "SELECT records_json FROM imports WHERE facility_id=?", [facilityId])) {
        const rows = parsed(prior.records_json);
        if (!Array.isArray(rows)) throw Error("gateway.damagedHistory");
        if (rows.some(r => ids.has(r.observation_id))) throw Error("gateway.duplicate");
      }
      const id = randomUUID();
      this._stage("saving", report.records.length);
      this._insertImport({ id, facility_id: facilityId, filename, sha256, original_csv: bytes,
        summary_json: JSON.stringify(report.summary), records_json: JSON.stringify(report.records), issues_json: JSON.stringify(report.issues),
        totals_json: JSON.stringify(report.totals), timeline_json: JSON.stringify(report.timeline), created_at: createdAt,
        limit_profile_json: profile ? JSON.stringify(profile) : null, validation_ruleset: RULESET,
        canonical_csv: canonical, canonical_sha256: createHash("sha256").update(canonical).digest("hex"),
        source_format: "gateway-json", conversion_version: gateway.VERSION, contract_snapshot_json: JSON.stringify(CONTRACT),
        contract_sha256: contractHash(CONTRACT), intake_mapping_json: JSON.stringify(mapping), screening_options_json: JSON.stringify(screening) });
      this._stage("verifying");
      return this._savedImport(id, clockAdjusted);
    });
  }
  /**
   * Source identity of a site: per code, the spelling-independent names its earlier imports gave
   * that code (key -> name). intake-v4 imports store them (source_names); intake-v3 names are
   * re-read from the stored file once per import; older converters and canonical files kept the
   * name as the code.
   */
  _sourceRegistry(facility, codes) {
    this._sourceNameCache ??= new BoundedCache(LOCAL_CACHE_LIMIT, ROWS_CACHE_RECORDS, names => names?.length ?? 0);
    const registry = new Map();
    // Only the codes of the file being checked matter; other imports are skipped without parsing.
    const relevant = text => codes.some(code => String(text).includes('"source_id":' + JSON.stringify(code)));
    const add = (code, name) => {
      const key = typeof code === "string" && typeof name === "string" ? intake.sourceKey(name) : "";
      if (!key) return;
      if (!registry.has(code)) registry.set(code, new Map());
      if (!registry.get(code).has(key)) registry.get(code).set(key, name);
    };
    for (const row of selectAll(this.db, "SELECT id, sha256, filename, conversion_version, intake_mapping_json, records_json FROM imports WHERE facility_id=? ORDER BY created_at, id", [facility.id])) {
      const mapping = parsed(row.intake_mapping_json);
      if (row.conversion_version === intake.VERSION && Array.isArray(mapping?.source_names)) { for (const [code, name] of mapping.source_names) add(code, name); continue; }
      if (!relevant(row.records_json)) continue;
      const cacheKey = row.id + ":" + row.sha256;
      if (row.conversion_version === "intake-v3" && !this._sourceNameCache.has(cacheKey)) {
        try {
          const v3 = CONVERTERS.get("intake-v3"), bytes = selectOne(this.db, "SELECT original_csv FROM imports WHERE id=?", [row.id]).original_csv;
          const source = v3.readSource(Buffer.from(bytes), row.filename), sheet = source.sheets[mapping.sheet], col = mapping.columns.source_id;
          this._sourceNameCache.set(cacheKey, v3.inspect(source, mapping, facility.code).rows.map(r =>
            [r.values[2], String(sheet.shown?.get((r.source_row - 1) + ":" + col) ?? sheet.rows[r.source_row - 1][col] ?? "").trim()]));
        } catch { console.warn("IZDAR: source names of an import unreadable (source_names_unavailable)"); this._sourceNameCache.set(cacheKey, null); }
      }
      const names = this._sourceNameCache.get(cacheKey);
      if (names) { for (const [code, name] of names) add(code, name); continue; }
      const records = parsed(row.records_json);
      if (Array.isArray(records)) for (const r of records) add(r?.source_id, r?.source_id);
    }
    return registry;
  }
  /** Names of this file that would join a code earlier imports gave to a different source name. */
  _sourceConflicts(facility, source, mapping, registry = null) {
    const identities = intake.sourceIdentities(source, mapping);
    registry ??= this._sourceRegistry(facility, identities.map(s => s.code));
    return identities.filter(s => !s.explicit && registry.has(s.code) && !registry.get(s.code).has(s.key))
      .map(({ key, name, code }) => ({ key, name, code, known: [...registry.get(code).values()].slice(0, 10) }));
  }
  /** Reads any reasonable CSV/XLSX and proposes a column mapping; nothing is stored. */
  previewIntake(facilityId, filename, bytes, sheet = null) {
    checkedFilename(filename);
    const facility = this._facilityForIntake(facilityId);
    const source = readIntakeSource(bytes, filename);
    const proposal = intake.suggest(source, facility.code, rememberedLayouts(facility), sheet);
    // A name this site's operator already gave a code keeps it; a name that would join another
    // source's code is never merged silently: the operator decides (source_map).
    const identities = intake.sourceIdentities(source, proposal.mapping), registry = this._sourceRegistry(facility, identities.map(s => s.code));
    for (const s of identities) {
      const codes = [...registry].filter(([, keys]) => keys.has(s.key)).map(([code]) => code);
      if (codes.length === 1 && codes[0] !== s.code && SITE_CODE.test(codes[0])) proposal.mapping.source_map[s.key] = codes[0];
    }
    const conflicts = this._sourceConflicts(facility, source, proposal.mapping, registry);
    if (conflicts.length) {
      proposal.notes = [...proposal.notes, { code: "source_identity", sources: conflicts.slice(0, 20) }];
      proposal.reasons = [...new Set([...proposal.reasons, "source_identity"])];
      proposal.needsReview = true;
    }
    return { ...proposal, sourceConflicts: conflicts, filename, facility_code: facility.code, preview: this.previewMapping(facilityId, filename, bytes, proposal.mapping) };
  }
  previewMapping(facilityId, filename, bytes, mapping) {
    const facility = this._facilityForIntake(facilityId);
    try {
      const source = readIntakeSource(bytes, filename);
      const { rows, skipped } = intake.inspect(source, mapping, facility.code);
      // The preview must fail exactly where the import would.
      const error = foreignFacilities(rows.map(r => r.values[1]), facility.code) || (this._sourceConflicts(facility, source, mapping).length ? "intake.sourceConflict" : undefined) ||
        canonicalProfileError(intake.convert(source, mapping, facility.code), rows) || rangeError(rows);
      return { rows: rows.slice(0, 5), skipped, error };
    } catch (error) { return { rows: [], skipped: [], error: userFacing(String(error?.message || error)) ? error.message : "Неверный запрос" }; }
  }
  async importMapped(facilityId, filename, originalBytes, mapping) {
    checkedFilename(filename);
    const code = this._facilityForIntake(facilityId).code;
    const source = readIntakeSource(originalBytes, filename);
    const canonical = intake.convert(source, mapping, code), inspected = intake.inspect(source, mapping, code).rows;
    const ranged = canonicalProfileError(canonical, inspected) || rangeError(inspected);
    if (ranged) throw new Error(ranged);
    const sha256 = createHash("sha256").update(originalBytes).digest("hex");
    // The source names checked against the site's earlier imports are stored (and sealed) with the import.
    const stored = JSON.stringify({ ...mapping, headers: source.sheets[mapping.sheet].rows[mapping.header_row].map(h => String(h).trim()),
      source_names: intake.sourceNames(source, mapping, code), skipped_rows: intake.skippedRows(source, mapping, code) });
    const sourceRows = JSON.stringify(intake.sourceRows(source, mapping, code));
    // The site codes confirmed with this layout: the same codes next time need no question.
    const facilityValues = intake.facilityValues(source, mapping);
    return this._mutate(() => {
      // Settings and history are read inside the serialized write (see importCsv).
      const facility = this._facilityForIntake(facilityId);
      // Checked inside the serialized write: two files racing cannot both claim a code.
      if (this._sourceConflicts(facility, source, mapping).length) throw new Error("intake.sourceConflict");
      const profile = facility.limit_profile_json ? JSON.parse(facility.limit_profile_json) : null;
      const { createdAt, clockAdjusted } = this._importMoment(facilityId);
      const { report, screening } = this._screenedReport(canonical, "canonical.csv", facility, profile, createdAt);
      const prior = selectOne(this.db, "SELECT intake_mapping_json FROM imports WHERE facility_id=? AND sha256=?", [facilityId, sha256]);
      // One stored copy per file: another sheet of the same workbook is saved as its own file.
      if (prior) throw new Error(parsed(prior.intake_mapping_json)?.sheet !== undefined && parsed(prior.intake_mapping_json).sheet !== mapping.sheet
        ? "intake.otherSheet" : "Этот файл уже сохранён для выбранной площадки");
      const id = randomUUID();
      this._stage("saving", report.records.length);
      this._insertImport({ id, facility_id: facilityId, filename, sha256, original_csv: originalBytes, summary_json: JSON.stringify(report.summary),
        records_json: JSON.stringify(report.records), issues_json: JSON.stringify(report.issues), totals_json: JSON.stringify(report.totals),
        timeline_json: JSON.stringify(report.timeline), created_at: createdAt, limit_profile_json: profile ? JSON.stringify(profile) : null,
        validation_ruleset: RULESET, canonical_csv: canonical, canonical_sha256: createHash("sha256").update(canonical).digest("hex"),
        source_format: source.kind, conversion_version: intake.VERSION, contract_snapshot_json: JSON.stringify(CONTRACT), contract_sha256: contractHash(CONTRACT),
        intake_mapping_json: stored, screening_options_json: JSON.stringify(screening), source_rows_json: sourceRows });
      // Source decisions belong to the site (see _sourceRegistry), not to a remembered layout.
      const { source_names: _names, source_map: _map, skipped_rows: _skipped, ...remembered } = JSON.parse(stored);
      const layout = { ...remembered, facility_values: facilityValues, sheet_name: source.sheets[mapping.sheet].name, source_kind: source.kind };
      const same = m => JSON.stringify(m.headers) === JSON.stringify(layout.headers) && m.sheet === layout.sheet;
      const layouts = [layout, ...rememberedLayouts(facility).filter(m => !same(m))].slice(0, 10);
      this.db.run("UPDATE facilities SET intake_mapping_json=? WHERE id=?", [JSON.stringify(layouts), facilityId]);
      this._stage("verifying");
      return this._savedImport(id, clockAdjusted);
    });
  }
  imports(facilityId = null) {
    return this._readSnapshot(() => this._imports(facilityId));
  }
  _imports(facilityId) {
    const clause = facilityId ? "WHERE i.facility_id = ?" : "", epoch = this._epoch();
    return selectAll(this.db,
      "SELECT i.id, i.facility_id, f.code AS facility_code, f.organization_id, i.filename, i.sha256, i.created_at, i.summary_json FROM imports i JOIN facilities f ON f.id = i.facility_id " + clause + " ORDER BY i.created_at DESC, i.id DESC",
      facilityId ? [facilityId] : []).map(item => ({
        id: item.id, facility_id: item.facility_id, facility_code: item.facility_code,
        organization_id: item.organization_id,
        dataset: { filename: item.filename, sha256: item.sha256, schema: "demo-observations-v0.1", mode: "local" },
        summary: parsed(item.summary_json) ?? { rows: 0, accepted_rows: 0, invalid_rows: 0, errors: 0, warnings: 0, facilities: 0, damaged: true },
        created_at: item.created_at,
        integrity: this._quickIntegrity(item.id, epoch),
      }));
  }
  remediationHistory(id) {
    if (!selectOne(this.db,"SELECT id FROM imports WHERE id=?",[id])) throw Error("Импорт не найден");
    return selectAll(this.db,"SELECT payload_json FROM row_remediations WHERE import_id=? ORDER BY sequence",[id]).map(e=>JSON.parse(e.payload_json));
  }
  // The plant-file row of every canonical row (row n is index n-2); null when an import
  // numbers its rows as the file does (imports made before intake-v3).
  _sourceRows(importId) {
    const row = selectOne(this.db, "SELECT source_rows_json FROM imports WHERE id=?", [importId]);
    const rows = row?.source_rows_json ? parsed(row.source_rows_json) : null;
    return Array.isArray(rows) ? rows : null;
  }
  /** Read-only: per import of a site, the file row numbers and substances shown on other screens. */
  importIndex(facilityId) {
    if (!selectOne(this.db, "SELECT id FROM facilities WHERE id=?", [facilityId])) throw new Error("Площадка не найдена");
    return selectAll(this.db, "SELECT id, totals_json, source_rows_json FROM imports WHERE facility_id=? ORDER BY created_at DESC, id DESC", [facilityId]).map(row => {
      const totals = parsed(row.totals_json), sourceRows = parsed(row.source_rows_json);
      return { id: row.id, source_rows: Array.isArray(sourceRows) ? sourceRows : null, indicators: Array.isArray(totals) ? totals.map(t => t.indicator) : [] };
    });
  }
  /** Read-only: what the Главная shows for a site (days, equipment, rows to fix, stored limit results); see home-summary.cjs. */
  homeSummary(facilityId, periodId) { return this._readSnapshot(() => this.home.homeSummary(facilityId, periodId)); }
  async workspaceSummary(facilityId, periodId) {
    if (!this.historyWorker) return this.homeSummary(facilityId, periodId);
    const ids = this._coldCalculationInputs(() =>
      this._readSnapshot(() => this.home.limitInputs(facilityId, periodId)));
    if (ids.length) await this.historyWorker.prepareFiles(ids);
    // The interactive read runs synchronously in its own fresh snapshot.
    // Reuse only matching full history keys, not any rows from the plan.
    // Restore the previous context even on failure; an explicit Check file
    // request must still do a full verification.
    const previous = this._priorHistoryKeys;
    try {
      this._priorHistoryKeys = this._workerHistoryKeys();
      return this.homeSummary(facilityId, periodId);
    } finally { this._priorHistoryKeys = previous; }
  }
  /** Read-only: earlier readings of the same equipment and substance for rows of an import (mini chart of «Исправить»). */
  readingHistory(importId, rows) { return this._readSnapshot(() => this.home.readingHistory(importId, rows)); }
  // Corrections carry the file name and the row number as the plant file shows it.
  auditTrail(facilityId=null) {
    return this._readSnapshot(() => this._imports(facilityId).flatMap(r => {
      const history = this.remediationHistory(r.id);
      if (!history.length) return [];
      const rows = this._sourceRows(r.id);
      return history.map(e => ({ ...e, filename: r.dataset.filename, file_row: rows?.[e.row_number - 2] ?? e.row_number }));
    }).sort((a, b) => b.timestamp.localeCompare(a.timestamp) || b.sequence - a.sequence));
  }
  // Chain status of a stored page as of now: a later page may have confirmed its head.
  _storedGatewayReview(facilityId, id) {
    const bytes = Buffer.from(selectOne(this.db, "SELECT original_csv FROM imports WHERE id=?", [id]).original_csv);
    try { return this._gatewayReview(facilityId, bytes, id); }
    catch { console.warn("IZDAR: gateway chain history unreadable (chain_unavailable)"); }
    // The package itself may be what is damaged (file_sha256 reports it): no evidence is shown then.
    try { return { ...gateway.inspect(gateway.readSource(bytes), this._facilityForIntake(facilityId).code), chain: null }; }
    catch { console.warn("IZDAR: stored gateway package unreadable (gateway_unreadable)"); return null; }
  }
  // The stored result plus its integrity state: a screen is never shown tampered numbers without the verdict.
  getImport(id) {
    return this._readSnapshot(() => ({ ...this._importDetail(id), integrity: this._integrity(id) }));
  }
  _skippedRows(id) {
    // A database below schema 6 has no mapping column; nothing was recorded then.
    try { return parsed(selectOne(this.db, "SELECT intake_mapping_json FROM imports WHERE id=?", [id])?.intake_mapping_json)?.skipped_rows ?? null; }
    catch { return null; }
  }
  _importDetail(id, { evidence = true } = {}) {
    const row = selectOne(this.db, "SELECT id,facility_id,created_at,filename,sha256,canonical_sha256,source_format,summary_json,records_json,issues_json,totals_json,timeline_json,validation_ruleset,contract_sha256,contract_snapshot_json,screening_options_json,source_rows_json,limit_profile_json,remediation_head FROM imports WHERE id=?", [id]);
    if (!row) throw new Error("Импорт не найден");
    let confirmable = [], reportingDay = null;
    try { confirmable = confirmableCodes(row); reportingDay = importScreening(row)?.reporting_utc_offset_minutes ?? null; } catch { console.warn("IZDAR: import contract unreadable (contract_unreadable)"); confirmable = []; }
    return {
      id: row.id, facility_id: row.facility_id, created_at: row.created_at,
      dataset: { filename: row.filename, sha256: row.sha256, schema: "demo-observations-v0.1", mode: "local", canonical_sha256: row.canonical_sha256, source_format: row.source_format || "csv" },
      validation_ruleset: row.validation_ruleset, contract_sha256: row.contract_sha256, limit_profile_snapshot: storedJson(row.limit_profile_json),
      confirmable_codes: confirmable, reporting_utc_offset_minutes: reportingDay,
      source_rows: storedJson(row.source_rows_json),
      // Rows the converter left out (totals, repeated headers, text lines): sealed with the import, null for older converters.
      skipped_rows: this._skippedRows(id),
      ...(evidence && row.source_format === "gateway-json" ? { gateway_evidence: this._storedGatewayReview(row.facility_id, id) } : {}),
      summary: storedJson(row.summary_json), records: storedJson(row.records_json),
      issues: storedJson(row.issues_json), totals: storedJson(row.totals_json),
      timeline: storedJson(row.timeline_json),
      remediations: this.remediationHistory(id), remediation_head: row.remediation_head || GENESIS,
      disclaimer: "Локальная проверка таблиц; не является сертифицированным экологическим отчётом.",
    };
  }
  verifyImport(id) {
    return this._readSnapshot(() => this._verifyImport(id));
  }
  _verifyImport(id) {
    this.verdictLog?.add(id);
    // Always replay the referenced file itself. A previous full check may
    // spare only the reconstruction of its screening history, and only if
    // every dependency and the set of relevant predecessors still match.
    const local = this._local(id);
    const prior = this._priorHistoryKeys?.get(id), epoch = this._epoch();
    let key = null, history = false;
    if (prior && local.inputsOk) {
      try { key = this._verdictKey(id, epoch); } catch { /* no shortcut */ }
      history = key === prior;
    }
    if (!history) {
      try { history = this._historyReproducible(id); } catch { console.warn("IZDAR: screening history could not be rebuilt (history_failed)"); }
    }
    const checks = { ...local.checks, history };
    const result = { id, checks, status: Object.values(checks).every(Boolean) ? "verified" : "mismatch",
      disclaimer: "Самопроверка локальных данных, не независимая цифровая подпись." };
    if (!key) {
      try { key = this._verdictKey(id, epoch); } catch { key = null; }
    }
    this._rememberVerdict(id, epoch, key, this._integritySummary(result, "full"));
    return result;
  }
  // Changes made through this connection (total_changes) or any other (data_version): cached digests are
  // recomputed after any write. Verdicts and replays are keyed on those digests, so a write that leaves an
  // import's inputs alone (settings, another site's import) costs a re-hash, never a replay.
  _epoch() {
    return selectOne(this.db, "SELECT total_changes() AS c").c + ":" + selectOne(this.db, "PRAGMA data_version").data_version;
  }
  /**
   * Digest of everything a full verdict read: the import's own fingerprint, the fingerprints of the
   * earlier imports its history names, and which imports share a source with it.
   */
  _verdictKey(id, epoch, replayedCodes = null, dependencies = null) {
    const own = this._fingerprintKey(id, epoch);
    const named = own.named ? own.named.map(source => {
      if (source === null) return null;
      if (dependencies?.has(source)) return dependencies.get(source);
      if (!selectOne(this.db, "SELECT 1 AS x FROM imports WHERE id=?", [source])) return null;
      const key = this._fingerprintKey(source, epoch).key;
      if (dependencies) remember(dependencies, source, key, FINGERPRINT_CACHE_LIMIT);
      return key;
    }) : null;
    if (replayedCodes === null) {
      own.storedCodes ??= historyCodes(parsed(selectOne(this.db, "SELECT records_json FROM imports WHERE id=?", [id]).records_json));
    }
    // What the history check reads of the site's other imports: which earlier ones share a source with this
    // one, and whether each import it names does. Imports added later change neither.
    const listed = new Set(own.named ?? []);
    const candidates = this._historyCandidates(own.facility_id, replayedCodes ?? own.storedCodes)
      .filter(c => c.created_at < own.created_at || listed.has(c.id)).map(c => [c.id, c.created_at]);
    return createHash("sha256").update(JSON.stringify([own.key, named, candidates])).digest("hex");
  }
  _integritySummary(result, level) {
    return { status: result.status, level, failed: Object.keys(result.checks).filter(name => !result.checks[name]) };
  }
  /**
   * The integrity state every screen shows. `full` is a complete replay (cached until anything in the
   * database changes). The list uses `quick`: seal, file hash, canonical hash and ledger chain, which
   * need no replay; "unchecked" means those passed but the replay has not run yet in this session.
   */
  _integrity(id) {
    const hit = this._integrityCache?.get(id), epoch = this._epoch();
    if (hit && hit.epoch === epoch) return hit.value;
    // The database changed: the verdict stands while nothing it read did (no replay needed).
    if (hit?.key) {
      let key = null;
      try { key = this._verdictKey(id, epoch); } catch { key = null; }
      if (key === hit.key) { hit.epoch = epoch; return hit.value; }
    }
    try { this.verifyImport(id); return this._integrityCache.get(id).value; }
    catch { return { status: "mismatch", level: "full", failed: ["unreadable"] }; }
  }
  // `epoch` is read once per list; the per-import digest is recomputed only after a write.
  _quickIntegrity(id, epoch = this._epoch()) {
    const hit = this._integrityCache?.get(id);
    if (hit && hit.epoch === epoch) return hit.value;
    // Don't downgrade a failed replay to "unchecked" after an unrelated
    // change. Reuse the full verdict while its inputs match, otherwise recheck.
    if (hit?.value.status === "mismatch") return this._integrity(id);
    let checks = { inputs: false, file_sha256: false, canonical_source: false, remediation_chain: false, summary: false, totals: false };
    try {
      const { key, quick } = this._fingerprintKey(id, epoch);
      checks = { ...quick };
      // A replay verdict already reached for exactly this row, ledger and site code still stands.
      const known = this._localCache?.get(id);
      if (known?.key === key) for (const [name, ok] of Object.entries(known.value.checks)) if (!ok) checks[name] = false;
    } catch { /* unreadable stays a failed check */ }
    const failed = Object.keys(checks).filter(name => !checks[name]);
    return { status: failed.length ? "mismatch" : "unchecked", level: "quick", failed };
  }
  async remediateRow(importId,rowNumber,action,newValue,reason,expectedHead) {
    if (!Number.isInteger(rowNumber) || rowNumber<2) throw Error("Строка не найдена");
    if (!["replace","confirm"].includes(action)) throw Error("Неизвестное действие исправления");
    // Invisible characters alone (spaces, zero-width and format marks such as a soft hyphen) are not
    // a reason; control characters, text-direction overrides, non-characters and broken surrogate
    // pairs are never stored.
    if (typeof reason!=="string" || !reason.replace(/[\s\p{Cf}]/gu,"") || reason.trim().length>1000 ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(reason))
      throw Error("Требуется непустая причина исправления (до 1000 символов)");
    return this._mutate(() => {
      const row=selectOne(this.db,"SELECT * FROM imports WHERE id=?",[importId]);
      if (!row) throw Error("Импорт не найден");
      // Compare inside the same transaction as replay and append. This also
      // covers the first edit (NULL in old rows, GENESIS in the read model).
      // Legacy five-argument callers retain their existing behavior.
      if (expectedHead !== undefined && expectedHead !== (row.remediation_head || GENESIS))
        throw Error("intake.reviewChanged");
      // The value as typed, before trimming, under the file-cell rules of the accepted input profile (the storage
      // bound for any action; for a replacement a character only one runtime trims and a non-ASCII digit), before any
      // other rule and in the API's order (the API request model bounds the length first): the same message as the API.
      const typed=newValue===null||newValue===undefined?null:inputProfile.correctionValueProblem(String(newValue),this._sourceRows(importId)?.[rowNumber-2]??rowNumber,action);
      if (typed) throw Error(typed.message);
      if (this.verifyImport(importId).status!=="verified") throw Error("Целостность импорта нарушена, правки заблокированы");
      const current=this.getImport(importId);
      const record=current.records.find(r=>r.row===rowNumber);
      if (!record) throw Error("Строка не найдена");
      const confirmable=confirmableCodes(row);
      if (action==="confirm" && !current.issues.some(x=>x.row===rowNumber&&confirmable.includes(x.code)))
        throw Error("Подтвердить можно только статистическую аномалию");
      const proposed=action==="confirm"?record.value:String(newValue??"").trim();
      if (action==="replace" && !proposed) throw Error("Укажите новое значение");
      if (action==="replace" && proposed===record.value) throw Error("Значение не изменилось: чтобы оставить его, используйте подтверждение");
      // A literal the engine would read as 0 or infinity (1e-400 -> a valid 0 kg row) is refused, never revalidated.
      const lossy=action==="replace"?lossyValue(proposed):null;
      if (lossy!==null) throw Error("Исправление нельзя представить числом (оно стало бы 0 или бесконечностью): "+[...lossy].slice(0,40).join(""));
      // A literal whose exact decimal and double fall on different sides of the range is refused (see value-literals.cjs).
      const ranged=action==="replace"?rangeMismatch(proposed):null;
      if (ranged!==null) throw Error(rangeCorrectionMessage(ranged));
      const event=newEvent(importId,rowNumber,record.value,proposed,reason,
        os.userInfo().username,now(),action,current.remediations,row.sha256);
      const facility=selectOne(this.db,"SELECT code FROM facilities WHERE id=?",[row.facility_id]);
      const contract=importContract(row);
      const report=converterWarnings(row,replay(Buffer.from(row.canonical_csv || row.original_csv),row.source_format ? "canonical.csv" : row.filename,facility.code,
        row.limit_profile_json?JSON.parse(row.limit_profile_json):null,
        row.validation_ruleset,[...current.remediations,event],contract,row.created_at,importScreening(row)),contract);
      // As the API: whatever is still an error on the row after a replacement (scale_suspect, a duplicate,
      // a stale timestamp ...) refuses it, not just the value codes; a row the replay drops is refused too.
      const remaining=[...new Set(report.issues.filter(x=>x.row===rowNumber&&x.severity==="error").map(x=>x.code))].sort();
      if(!report.records.some(x=>x.row===rowNumber)) throw Error("Исправление должно быть допустимым числом");
      if(action==="replace" && remaining.length)
        throw Error("Исправление должно быть допустимым числом; в строке остаются ошибки: "+remaining.join(", "));
      this.db.run("INSERT INTO row_remediations(id,import_id,sequence,payload_json) VALUES(?,?,?,?)",
        [randomUUID(),importId,event.sequence,JSON.stringify(event)]);
      this.db.run("UPDATE imports SET remediation_head=?, summary_json=?, records_json=?, issues_json=?, totals_json=?, timeline_json=? WHERE id=?",
        [event.hash,JSON.stringify(report.summary),JSON.stringify(report.records),
         JSON.stringify(report.issues),JSON.stringify(report.totals),JSON.stringify(report.timeline),importId]);
      return this.getImport(importId);
    });
  }
  exportPek(id, format) {
    return this.preparePek(id, format).bytes;
  }
  preparePek(id, format, review = null) {
    // The worker reads WAL concurrently with the main process. Keep the
    // precondition, replay, attachment and its suggested name in one snapshot.
    // No transaction is held while the operator chooses a destination.
    return this._readSnapshot(() => {
      const row = selectOne(this.db, `SELECT i.sha256, i.remediation_head, i.filename, f.code,
        i.validation_ruleset, i.contract_snapshot_json, i.contract_sha256 FROM imports i
        LEFT JOIN facilities f ON f.id = i.facility_id WHERE i.id = ?`, [id]);
      if (!row) throw new Error("Импорт не найден");
      if (review && (review.expectedHead !== (row.remediation_head || GENESIS) || review.sourceSha256 !== row.sha256)) {
        throw Error("intake.reviewChanged");
      }
      if (this.verifyImport(id).status !== "verified") throw Error("Целостность нарушена: экспорт ПЭК заблокирован");
      const contract = importContract(row) || archivedContract;
      const bytes = Buffer.from(require("./pek-export.cjs").exportPek(this._importDetail(id, { evidence: false }), contract, format));
      return { bytes, filename: row.filename, siteCode: row.code };
    });
  }
  async prepareUpdateBackup(version) {
    // Mandatory durable snapshot BEFORE applying a downloaded app update.
    await this.flush();
    if (typeof version !== "string" || !/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(version)) {
      throw new Error("Неверная версия обновления");
    }
    await fsp.mkdir(this.backups, { recursive: true, mode: 0o700 });
    const filename = "pre-update-" + new Date().toISOString().replace(/[:.]/g, "-") +
      "-" + version + "-" + randomUUID() + ".sqlite";
    const dest = path.join(this.backups, filename);
    await this._snapshot(dest);
    // Never rotate away the copy the updater is about to rely on.
    const old = (await fsp.readdir(this.backups)).filter(n => n !== filename && updateSnapshot.test(n)).sort();
    for (const name of old.slice(0, -4)) {
      const file = path.join(this.backups, name);
      if (!hasSidecars(file)) await fsp.rm(file);
    }
    return { destination: dest, persisted: true };
  }
  /** True for the database file and its WAL/shared-memory companions; symlinks, junctions and 8.3 names are resolved first. */
  isDatabasePath(destination) {
    const target = canonicalPath(destination);
    return ["", ...SQLITE_SIDECARS].some(suffix => canonicalPath(this.path + suffix) === target);
  }
  /** True when the destination lies inside the application data folder (database, backups, preferences). */
  isInsideDataFolder(destination) { return isInsideOrEqual(path.dirname(this.path), destination); }
  async backupTo(destination) {
    await this.flush();
    const resolved = path.resolve(destination);
    if (this.isDatabasePath(resolved)) throw new Error("Нельзя перезаписать рабочую базу");
    // A manual copy named like a daily backup would be rotated away with the automatic ones.
    if (isInsideOrEqual(this.backups, resolved)) throw new Error("Нельзя сохранять копию в папку автоматических резервных копий");
    await this._snapshot(resolved);
    return { success: true, destination };
  }
}
module.exports = { LocalStore, SCHEMA_VERSION, atomicWrite };
