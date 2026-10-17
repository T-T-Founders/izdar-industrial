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

// openxml-v1/v2 imports replay through the frozen lenient reader; new imports use openxml-v3.
const { xlsxCsv } = require("./xlsx-v1.cjs");
const { xlsxCsv: xlsxCsvV3 } = require("./xlsx-v2.cjs");
const XLSX_CONVERSION = "openxml-v3";
const { userFacing } = require("./security.cjs");
const { ACCOUNTING_SCHEMA_VERSION, migrateAccounting, verifyAccountingSchema } = require("./accounting-schema.cjs");
const { AccountingStore } = require("./accounting-store.cjs");
const { CoreStore } = require("./core-store.cjs");
const { migrateCore, verifyCore } = require("./core-schema.cjs");
const { ReportStore } = require("./report-store.cjs");
const { migrateReports, verifyReports } = require("./report-schema.cjs");
const { FinanceStore } = require("./finance-store.cjs");
const { migrateFinance, verifyFinance } = require("./finance-schema.cjs");
const { ApprovalStore } = require("./approval-store.cjs");
const { migrateApprovals, verifyApprovals } = require("./approval-schema-v12.cjs");
const { ForecastStore } = require("./forecast-store.cjs");
const { migrateForecasts, verifyForecasts } = require("./forecast-schema-v13.cjs");
const SCHEMA_VERSION = 15;
const intake = require("./intake-v3.cjs");
const gateway = require("./gateway-evidence-v1.cjs");
// Stored imports replay the converter version that produced them.
const CONVERTERS = new Map([require("./intake-v1.cjs"), require("./intake-v2.cjs"), intake, gateway].map(c => [c.VERSION, c]));
const NAME_LIMIT = 160;
// A code may not start with "-": spreadsheets would read "-2-3" as a formula.
const SITE_CODE = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/;
const now = () => new Date().toISOString();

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
const SEALED = ["id", "facility_id", "filename", "sha256", "created_at", "limit_profile_json", "validation_ruleset", "canonical_sha256",
  "source_format", "conversion_version", "contract_sha256", "intake_mapping_json", "screening_options_json", "source_rows_json"];
const inputSeal = row => createHash("sha256").update(JSON.stringify(SEALED.map(key => row[key] ?? null))).digest("hex");
const parsed = text => { try { return JSON.parse(text); } catch { return undefined; } };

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
function foreignFacilityCheck(report, code) {
  const message = foreignFacilities(report.records.map(row => row.facility_id), code);
  if (message) throw new Error(message);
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
function isInside(directory, file) {
  const relative = path.relative(canonicalPath(directory), canonicalPath(file));
  return !!relative && !relative.startsWith("..") && !path.isAbsolute(relative);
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
  constructor(db, directory) {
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
  }
  static async open(directory) {
    const folder = path.resolve(directory);
    await fsp.mkdir(folder, { recursive: true, mode: 0o700 });
    const filename = path.join(folder, "izdar-data.sqlite");
    const existed = fs.existsSync(filename);
    let db;
    try { db = new DiskDatabase(filename); }
    catch { throw new Error("Локальная база повреждена. Не удаляйте файл; восстановите из резервной копии."); }
    if (process.platform !== "win32") await fsp.chmod(filename, 0o600);
    const integrity = db.exec("PRAGMA integrity_check;");
    if (integrity[0]?.values?.[0]?.[0] !== "ok") {
      db.close();
      throw new Error("Ошибка целостности локальной базы. Используйте резервную копию.");
    }
    const store = new LocalStore(db, folder);
    const version = Number(db.exec("PRAGMA user_version")[0]?.values?.[0]?.[0] || 0);
    if (version > SCHEMA_VERSION) {
      db.close();
      throw new Error("Данные созданы более новой версией IZDAR. Установите актуальное обновление.");
    }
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
    db.run("PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;");
    return store;
  }
  async _persist() {
    // COMMIT is durable with SQLite synchronous=FULL; never serialize the DB.
  }
  async _snapshot(destination) {
    const temp = destination + "." + randomUUID() + ".tmp";
    try {
      this.db.snapshot(temp);
      if (process.platform !== "win32") await fsp.chmod(temp, 0o600);
      const handle = await fsp.open(temp, "r+");
      try { await handle.sync(); } finally { await handle.close(); }
      await replaceFile(temp, destination);
    } finally { await fsp.rm(temp, { force: true }); }
  }
  async _dailyBackup(force = false) {
    if (!fs.existsSync(this.path)) return;
    await fsp.mkdir(this.backups, { recursive: true, mode: 0o700 });
    const today = new Date().toISOString().slice(0, 10);
    const target = path.join(this.backups, "backup-" + today + ".sqlite");
    if (force || !fs.existsSync(target)) {
      await this._snapshot(target);
    }
    const names = (await fsp.readdir(this.backups)).filter(name => /^backup-\d{4}-\d{2}-\d{2}\.sqlite$/.test(name)).sort();
    for (const name of names.slice(0, -7)) await fsp.rm(path.join(this.backups, name));
  }
  async _mutate(fn) {
    const run = async () => {
      await this._dailyBackup();
      this.db.run("BEGIN TRANSACTION");
      let result;
      try { result = fn(); this.db.run("COMMIT"); }
      catch (error) { this.db.run("ROLLBACK"); throw error; }
      return result;
    };
    const pending = this.tail.then(run);
    this.tail = pending.catch(() => {});
    return pending;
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
    const groups = new Set(report.records.map(r => r.source_id + "|" + r.indicator));
    const wanted = new Set(report.records.map(r => r.source_id + "|" + r.indicator + "|" + r.observed_at_utc));
    const measurements = new Map(), values = new Map();
    const sourceKeys = [...new Set(report.records.map(r => JSON.stringify(r.source_id)))].map(id => '"source_id":' + id);
    for (const prior of selectAll(this.db, "SELECT filename, records_json FROM imports WHERE facility_id=? ORDER BY created_at, id", [facility.id])) {
      // Imports without any of this file's sources are skipped without parsing; a damaged
      // import (reported by its own verification) does not block the facility.
      if (!sourceKeys.some(key => prior.records_json.includes(key))) continue;
      const records = parsed(prior.records_json);
      if (!Array.isArray(records)) continue;
      for (const r of records) {
        if (r.quality === "error" || r.status === "rejected" || typeof r.value_kg !== "number" || !Number.isFinite(r.value_kg) || r.value_kg < 0) continue;
        const group = r.source_id + "|" + r.indicator;
        if (!groups.has(group)) continue;
        const key = group + "|" + r.observed_at_utc;
        if (wanted.has(key) && !measurements.has(key)) measurements.set(key, { value_kg: r.value_kg, filename: String(prior.filename).slice(0, 255) });
        if (!values.has(group)) values.set(group, []);
        values.get(group).push([Date.parse(r.observed_at_utc), r.value_kg]);
      }
    }
    const baselines = new Map();
    for (const [group, list] of values) {
      const recent = list.sort((a, b) => (b[0] || 0) - (a[0] || 0)).slice(0, CONTRACT.screening.history_max_values).map(x => x[1]);
      const center = median(recent);
      // A history of zeros (a stopped source) says nothing about scale: the file screens itself.
      if (center > 0) baselines.set(group, { n: recent.length, median: center, mad: median(recent.map(v => Math.abs(v - center))) });
    }
    return { reporting_utc_offset_minutes: reportingOffset(facility),
      history: { baselines: Object.fromEntries(baselines), measurements: Object.fromEntries(measurements) } };
  }
  // Two passes: the first normalizes rows, the second screens them against the stored history.
  _screenedReport(bytes, filename, facility, profile, createdAt) {
    const first = validateCsv(bytes, filename, facility.code, profile, createdAt, { reporting_utc_offset_minutes: reportingOffset(facility) });
    foreignFacilityCheck(first, facility.code);
    const screening = this._screening(facility, first);
    return { report: validateCsv(bytes, filename, facility.code, profile, createdAt, screening), screening };
  }
  _insertImport(row) {
    const sealed = { ...row, input_seal: inputSeal(row) }, keys = Object.keys(sealed);
    this.db.run("INSERT INTO imports(" + keys.join(",") + ") VALUES(" + keys.map(() => "?").join(",") + ")", keys.map(k => sealed[k]));
  }
  async importCsv(facilityId, filename, originalBytes) {
    checkedFilename(filename);
    if (!selectOne(this.db, "SELECT id FROM facilities WHERE id=?", [facilityId])) throw new Error("Площадка не найдена");
    const isXlsx = typeof filename === "string" && filename.toLowerCase().endsWith(".xlsx");
    let canonical = null;
    if (isXlsx) {
      if (!Buffer.isBuffer(originalBytes) || !originalBytes.length || originalBytes.length > CONTRACT.max_bytes) throw new Error("Требуется XLSX размером до 2 МиБ без пути в имени");
      try { canonical = xlsxCsvV3(originalBytes, CONTRACT); } catch (error) { throw new Error("Не удалось прочитать XLSX: " + error.message); }
    }
    const canonicalHash = canonical ? createHash("sha256").update(canonical).digest("hex") : null;
    // Site settings and the history snapshot are read inside the serialized write, so two
    // imports in flight see each other and a settings change made just before applies.
    return this._mutate(() => {
      const facility = selectOne(this.db, "SELECT id, code, limit_profile_json, reporting_utc_offset_minutes FROM facilities WHERE id=?", [facilityId]);
      const profile = facility.limit_profile_json ? JSON.parse(facility.limit_profile_json) : null;
      // The same instant is the stored created_at and the future-timestamp reference.
      const createdAt = now();
      // XLSX: the validator sees the canonical CSV produced above (same bytes that are stored and replayed).
      const { report, screening } = this._screenedReport(canonical || originalBytes, canonical ? "canonical.csv" : filename, facility, profile, createdAt);
      if (canonical) { report.dataset.filename = filename; report.dataset.sha256 = createHash("sha256").update(originalBytes).digest("hex"); }
      if (selectOne(this.db, "SELECT id FROM imports WHERE facility_id=? AND sha256=?", [facilityId, report.dataset.sha256])) {
        throw new Error("Этот файл уже сохранён для выбранной площадки");
      }
      const id = randomUUID();
      this._insertImport({ id, facility_id: facilityId, filename, sha256: report.dataset.sha256, original_csv: originalBytes,
        summary_json: JSON.stringify(report.summary), records_json: JSON.stringify(report.records), issues_json: JSON.stringify(report.issues),
        totals_json: JSON.stringify(report.totals), timeline_json: JSON.stringify(report.timeline), created_at: createdAt,
        limit_profile_json: profile ? JSON.stringify(profile) : null, validation_ruleset: RULESET, canonical_csv: canonical, canonical_sha256: canonicalHash,
        source_format: canonical ? "xlsx" : null, conversion_version: canonical ? XLSX_CONVERSION : null,
        contract_snapshot_json: JSON.stringify(CONTRACT), contract_sha256: contractHash(CONTRACT), screening_options_json: JSON.stringify(screening) });
      return this.getImport(id);
    });
  }
  _facilityForIntake(facilityId) {
    const facility = selectOne(this.db, "SELECT id, code, limit_profile_json, intake_mapping_json, reporting_utc_offset_minutes FROM facilities WHERE id=?", [facilityId]);
    if (!facility) throw new Error("Площадка не найдена");
    return facility;
  }
  previewGateway(facilityId, bytes) {
    return gateway.inspect(gateway.readSource(bytes), this._facilityForIntake(facilityId).code);
  }
  async importGateway(facilityId, filename, originalBytes, allowSynthetic) {
    checkedFilename(filename);
    // Detach caller-owned bytes before waiting for the serialized write.
    const bytes = Buffer.from(originalBytes), source = gateway.readSource(bytes);
    const mapping = { allow_synthetic: allowSynthetic };
    return this._mutate(() => {
      const facility = this._facilityForIntake(facilityId);
      const canonical = gateway.convert(source, mapping, facility.code);
      const profile = facility.limit_profile_json ? JSON.parse(facility.limit_profile_json) : null;
      const createdAt = now(), sha256 = createHash("sha256").update(bytes).digest("hex");
      if (selectOne(this.db, "SELECT id FROM imports WHERE facility_id=? AND sha256=?", [facilityId, sha256])) throw Error("gateway.duplicate");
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
      this._insertImport({ id, facility_id: facilityId, filename, sha256, original_csv: bytes,
        summary_json: JSON.stringify(report.summary), records_json: JSON.stringify(report.records), issues_json: JSON.stringify(report.issues),
        totals_json: JSON.stringify(report.totals), timeline_json: JSON.stringify(report.timeline), created_at: createdAt,
        limit_profile_json: profile ? JSON.stringify(profile) : null, validation_ruleset: RULESET,
        canonical_csv: canonical, canonical_sha256: createHash("sha256").update(canonical).digest("hex"),
        source_format: "gateway-json", conversion_version: gateway.VERSION, contract_snapshot_json: JSON.stringify(CONTRACT),
        contract_sha256: contractHash(CONTRACT), intake_mapping_json: JSON.stringify(mapping), screening_options_json: JSON.stringify(screening) });
      return this.getImport(id);
    });
  }
  /** Reads any reasonable CSV/XLSX and proposes a column mapping; nothing is stored. */
  previewIntake(facilityId, filename, bytes, sheet = null) {
    checkedFilename(filename);
    const facility = this._facilityForIntake(facilityId);
    const source = intake.readSource(bytes, filename);
    const proposal = intake.suggest(source, facility.code, rememberedLayouts(facility), sheet);
    return { ...proposal, filename, facility_code: facility.code, preview: this.previewMapping(facilityId, filename, bytes, proposal.mapping) };
  }
  previewMapping(facilityId, filename, bytes, mapping) {
    const facility = this._facilityForIntake(facilityId);
    try {
      const { rows, skipped } = intake.inspect(intake.readSource(bytes, filename), mapping, facility.code);
      // The preview must fail exactly where the import would.
      return { rows: rows.slice(0, 5), skipped, error: foreignFacilities(rows.map(r => r.values[1]), facility.code) || undefined };
    } catch (error) { return { rows: [], skipped: [], error: userFacing(String(error?.message || error)) ? error.message : "Неверный запрос" }; }
  }
  async importMapped(facilityId, filename, originalBytes, mapping) {
    checkedFilename(filename);
    const code = this._facilityForIntake(facilityId).code;
    const source = intake.readSource(originalBytes, filename);
    const canonical = intake.convert(source, mapping, code);
    const sha256 = createHash("sha256").update(originalBytes).digest("hex");
    const stored = JSON.stringify({ ...mapping, headers: source.sheets[mapping.sheet].rows[mapping.header_row].map(h => String(h).trim()) });
    const sourceRows = JSON.stringify(intake.sourceRows(source, mapping, code));
    // The site codes confirmed with this layout: the same codes next time need no question.
    const facilityValues = intake.facilityValues(source, mapping);
    return this._mutate(() => {
      // Settings and history are read inside the serialized write (see importCsv).
      const facility = this._facilityForIntake(facilityId);
      const profile = facility.limit_profile_json ? JSON.parse(facility.limit_profile_json) : null;
      const createdAt = now();
      const { report, screening } = this._screenedReport(canonical, "canonical.csv", facility, profile, createdAt);
      const prior = selectOne(this.db, "SELECT intake_mapping_json FROM imports WHERE facility_id=? AND sha256=?", [facilityId, sha256]);
      // One stored copy per file: another sheet of the same workbook is saved as its own file.
      if (prior) throw new Error(parsed(prior.intake_mapping_json)?.sheet !== undefined && parsed(prior.intake_mapping_json).sheet !== mapping.sheet
        ? "intake.otherSheet" : "Этот файл уже сохранён для выбранной площадки");
      const id = randomUUID();
      this._insertImport({ id, facility_id: facilityId, filename, sha256, original_csv: originalBytes, summary_json: JSON.stringify(report.summary),
        records_json: JSON.stringify(report.records), issues_json: JSON.stringify(report.issues), totals_json: JSON.stringify(report.totals),
        timeline_json: JSON.stringify(report.timeline), created_at: createdAt, limit_profile_json: profile ? JSON.stringify(profile) : null,
        validation_ruleset: RULESET, canonical_csv: canonical, canonical_sha256: createHash("sha256").update(canonical).digest("hex"),
        source_format: source.kind, conversion_version: intake.VERSION, contract_snapshot_json: JSON.stringify(CONTRACT), contract_sha256: contractHash(CONTRACT),
        intake_mapping_json: stored, screening_options_json: JSON.stringify(screening), source_rows_json: sourceRows });
      const layout = { ...JSON.parse(stored), facility_values: facilityValues, sheet_name: source.sheets[mapping.sheet].name, source_kind: source.kind };
      const same = m => JSON.stringify(m.headers) === JSON.stringify(layout.headers) && m.sheet === layout.sheet;
      const layouts = [layout, ...rememberedLayouts(facility).filter(m => !same(m))].slice(0, 10);
      this.db.run("UPDATE facilities SET intake_mapping_json=? WHERE id=?", [JSON.stringify(layouts), facilityId]);
      return this.getImport(id);
    });
  }
  imports(facilityId = null) {
    const clause = facilityId ? "WHERE i.facility_id = ?" : "";
    return selectAll(this.db,
      "SELECT i.id, i.facility_id, f.code AS facility_code, f.organization_id, i.filename, i.sha256, i.created_at, i.summary_json FROM imports i JOIN facilities f ON f.id = i.facility_id " + clause + " ORDER BY i.created_at DESC, i.id DESC",
      facilityId ? [facilityId] : []).map(item => ({
        id: item.id, facility_id: item.facility_id, facility_code: item.facility_code,
        organization_id: item.organization_id,
        dataset: { filename: item.filename, sha256: item.sha256, schema: "demo-observations-v0.1", mode: "local" },
        summary: parsed(item.summary_json) ?? { rows: 0, accepted_rows: 0, invalid_rows: 0, errors: 0, warnings: 0, facilities: 0, damaged: true },
        created_at: item.created_at,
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
    return selectAll(this.db, "SELECT id, totals_json FROM imports WHERE facility_id=? ORDER BY created_at DESC, id DESC", [facilityId]).map(row => {
      const totals = parsed(row.totals_json);
      return { id: row.id, source_rows: this._sourceRows(row.id), indicators: Array.isArray(totals) ? totals.map(t => t.indicator) : [] };
    });
  }
  // Corrections carry the file name and the row number as the plant file shows it.
  auditTrail(facilityId=null) {
    return this.imports(facilityId).flatMap(r=>{
      const rows=this._sourceRows(r.id);
      return this.remediationHistory(r.id).map(e=>({...e,filename:r.dataset.filename,file_row:rows?.[e.row_number-2]??e.row_number}));
    }).sort((a,b)=>b.timestamp.localeCompare(a.timestamp)||b.sequence-a.sequence);
  }
  getImport(id) {
    const row = selectOne(this.db, "SELECT id,facility_id,created_at,filename,sha256,canonical_sha256,source_format,summary_json,records_json,issues_json,totals_json,timeline_json,validation_ruleset,contract_sha256,contract_snapshot_json,screening_options_json,source_rows_json,limit_profile_json,remediation_head FROM imports WHERE id=?", [id]);
    if (!row) throw new Error("Импорт не найден");
    for (const key of ["summary_json", "records_json", "issues_json", "totals_json", "timeline_json", "source_rows_json", "limit_profile_json"])
      if (row[key] !== null && parsed(row[key]) === undefined) throw new Error("Данные импорта повреждены: восстановите базу из резервной копии");
    let confirmable = [], reportingDay = null;
    try { confirmable = confirmableCodes(row); reportingDay = importScreening(row)?.reporting_utc_offset_minutes ?? null; } catch { console.warn("IZDAR: import contract unreadable (contract_unreadable)"); confirmable = []; }
    return {
      id: row.id, facility_id: row.facility_id, created_at: row.created_at,
      dataset: { filename: row.filename, sha256: row.sha256, schema: "demo-observations-v0.1", mode: "local", canonical_sha256: row.canonical_sha256, source_format: row.source_format || "csv" },
      validation_ruleset: row.validation_ruleset, contract_sha256: row.contract_sha256, limit_profile_snapshot: row.limit_profile_json ? JSON.parse(row.limit_profile_json) : null,
      confirmable_codes: confirmable, reporting_utc_offset_minutes: reportingDay,
      source_rows: row.source_rows_json ? JSON.parse(row.source_rows_json) : null,
      ...(row.source_format === "gateway-json" ? { gateway_evidence: this.previewGateway(row.facility_id,
        Buffer.from(selectOne(this.db, "SELECT original_csv FROM imports WHERE id=?", [id]).original_csv)) } : {}),
      summary: JSON.parse(row.summary_json), records: JSON.parse(row.records_json),
      issues: JSON.parse(row.issues_json), totals: JSON.parse(row.totals_json),
      timeline: JSON.parse(row.timeline_json),
      remediations: this.remediationHistory(id), remediation_head: row.remediation_head || GENESIS,
      disclaimer: "Локальная проверка таблиц; не является сертифицированным экологическим отчётом.",
    };
  }
  verifyImport(id) {
    const original = selectOne(this.db, "SELECT * FROM imports WHERE id=?", [id]);
    if (!original) throw new Error("Импорт не найден");
    const facility = selectOne(this.db, "SELECT code FROM facilities WHERE id=?", [original.facility_id]);
    const bytes = Buffer.from(original.original_csv);
    const hash = createHash("sha256").update(bytes).digest("hex");
    const events=this.remediationHistory(id);
    const checksChain=verifyChain(events,original.remediation_head,original.sha256,id);
    let canonicalValid = original.source_format === null && original.canonical_csv === null && original.canonical_sha256 === null && original.conversion_version === null;
    if (original.source_format === "xlsx" && ["openxml-v1", "openxml-v2", XLSX_CONVERSION].includes(original.conversion_version) && original.canonical_csv) {
      try {
        const contract = importContract(original);
        const reader = original.conversion_version === XLSX_CONVERSION ? xlsxCsvV3 : xlsxCsv;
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
    const replayBytes = original.canonical_csv ? Buffer.from(original.canonical_csv) : bytes;
    const replayFilename = original.canonical_csv ? "canonical.csv" : original.filename;
    let recalculated;
    try {
      recalculated = replay(replayBytes,replayFilename,facility.code,
        original.limit_profile_json ? JSON.parse(original.limit_profile_json) : null,
        original.validation_ruleset,events,importContract(original),original.created_at,importScreening(original));
    } catch { console.warn("IZDAR: import replay failed (replay_failed)"); recalculated = {}; }
    let saved;
    try { saved = this.getImport(id); } catch { console.warn("IZDAR: stored import unreadable (import_unreadable)"); saved = {}; }
    const checks = {
      // Imports made by intake-v3 always carry a seal; older ones never had one.
      inputs: original.input_seal ? inputSeal(original) === original.input_seal : ![intake.VERSION, gateway.VERSION].includes(original.conversion_version),
      file_sha256: hash === original.sha256,
      canonical_source: canonicalValid,
      remediation_chain: checksChain,
      summary: JSON.stringify(recalculated.summary) === JSON.stringify(saved.summary),
      records: JSON.stringify(recalculated.records) === JSON.stringify(saved.records),
      issues: JSON.stringify(recalculated.issues) === JSON.stringify(saved.issues),
      totals: JSON.stringify(recalculated.totals) === JSON.stringify(saved.totals),
      timeline: JSON.stringify(recalculated.timeline) === JSON.stringify(saved.timeline),
    };
    return { id, checks, status: Object.values(checks).every(Boolean) ? "verified" : "mismatch",
      disclaimer: "Самопроверка локальных данных, не независимая цифровая подпись." };
  }
  async remediateRow(importId,rowNumber,action,newValue,reason) {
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
      if (this.verifyImport(importId).status!=="verified") throw Error("Целостность импорта нарушена, правки заблокированы");
      const current=this.getImport(importId);
      const record=current.records.find(r=>r.row===rowNumber);
      if (!record) throw Error("Строка не найдена");
      const confirmable=confirmableCodes(row);
      if (action==="confirm" && !current.issues.some(x=>x.row===rowNumber&&confirmable.includes(x.code)))
        throw Error("Подтвердить можно только статистическую аномалию");
      const proposed=action==="confirm"?record.value:String(newValue??"").trim();
      if (action==="replace" && (!proposed || proposed===record.value)) throw Error("Укажите новое значение");
      const event=newEvent(importId,rowNumber,record.value,proposed,reason,
        os.userInfo().username,now(),action,current.remediations,row.sha256);
      const facility=selectOne(this.db,"SELECT code FROM facilities WHERE id=?",[row.facility_id]);
      const report=replay(Buffer.from(row.canonical_csv || row.original_csv),row.source_format ? "canonical.csv" : row.filename,facility.code,
        row.limit_profile_json?JSON.parse(row.limit_profile_json):null,
        row.validation_ruleset,[...current.remediations,event],importContract(row),row.created_at,importScreening(row));
      if(action==="replace" && report.issues.some(x=>x.row===rowNumber&&
          ["invalid_number","negative_value","demo_range","below_detection_limit","not_detected","facility_offline"].includes(x.code)))
        throw Error("Исправление должно быть допустимым числом");
      this.db.run("INSERT INTO row_remediations(id,import_id,sequence,payload_json) VALUES(?,?,?,?)",
        [randomUUID(),importId,event.sequence,JSON.stringify(event)]);
      this.db.run("UPDATE imports SET remediation_head=?, summary_json=?, records_json=?, issues_json=?, totals_json=?, timeline_json=? WHERE id=?",
        [event.hash,JSON.stringify(report.summary),JSON.stringify(report.records),
         JSON.stringify(report.issues),JSON.stringify(report.totals),JSON.stringify(report.timeline),importId]);
      return this.getImport(importId);
    });
  }
  exportPek(id,format) {
    if(this.verifyImport(id).status!=="verified")throw Error("Целостность нарушена: экспорт ПЭК заблокирован");
    return Buffer.from(require("./pek-export.cjs").exportPek(this.getImport(id),importContract(selectOne(this.db, "SELECT validation_ruleset,contract_snapshot_json,contract_sha256 FROM imports WHERE id=?", [id])) || archivedContract,format));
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
    const old = (await fsp.readdir(this.backups)).filter(n => n.startsWith("pre-update-") && n.endsWith(".sqlite")).sort();
    for (const name of old.slice(0, -5)) await fsp.rm(path.join(this.backups, name));
    return { destination: dest, persisted: true };
  }
  /** True for the database file and its WAL/shared-memory companions; symlinks, junctions and 8.3 names are resolved first. */
  isDatabasePath(destination) {
    const target = canonicalPath(destination);
    return ["", "-wal", "-shm", "-journal"].some(suffix => canonicalPath(this.path + suffix) === target);
  }
  /** True when the destination lies inside the application data folder (database, backups, preferences). */
  isInsideDataFolder(destination) { return isInside(path.dirname(this.path), destination); }
  async backupTo(destination) {
    await this.flush();
    const resolved = path.resolve(destination);
    if (this.isDatabasePath(resolved)) throw new Error("Нельзя перезаписать рабочую базу");
    // A manual copy named like a daily backup would be rotated away with the automatic ones.
    if (isInside(this.backups, resolved)) throw new Error("Нельзя сохранять копию в папку автоматических резервных копий");
    await this._snapshot(resolved);
    return { success: true, destination };
  }
}
module.exports = { LocalStore, SCHEMA_VERSION, atomicWrite };
