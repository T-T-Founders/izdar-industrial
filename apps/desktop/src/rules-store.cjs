"use strict";
/**
 * Storage and workflow of the rule-pack engine (platform phase 2; schema: rules-schema-v18.cjs, engine: src/rules/).
 *
 * Packs, uploaded tables, runs and corrections are all insert-only. A dataset keeps its original bytes forever; a correction is
 * a ledger entry (old raw, new raw, reason, author, time) hash-chained per dataset, and "the corrected data" is always
 * "the original bytes + the first n corrections". A run records which n it used (and the chain head), so it is replayed from
 * the stored bytes and the ordered corrections alone: replayRun() re-evaluates everything and compares the engine's result digest
 * with the stored one (tamper evidence for the findings, the dataset bytes, the corrections and the pack).
 *
 * Every write is one transaction (LocalStore._mutate): stored entirely or not at all. Heavy calls run in the import worker thread
 * (import-worker.cjs, operations "rules.*"); the engine itself is pure.
 *
 * Errors for people are domain codes "rules.<code>" (security.cjs userFacing); anything else stays internal.
 */
const os = require("node:os");
const { randomUUID } = require("node:crypto");
const { canonicalJson, sha256Hex } = require("./rules/canonical.cjs");
const { validatePack, lintPack, canonicalPackHash, PackError } = require("./rules/pack-schema.cjs");
const { buildTable, suggestMapping, loadCsv, loadXlsx } = require("./rules/table.cjs");
const { evaluate, renderMessage, SEMANTICS, RuleEngineError, ENGINE_VERSION, tableOptions } = require("./rules/engine.cjs");
const { GENESIS } = require("./rules-schema-v18.cjs");
const { LIMIT_BYTES } = require("./validation.cjs");
const { writeWorkbook } = require("./openxml.cjs");

const fail = code => { throw new Error("rules." + code); };
const now = () => new Date().toISOString();
const PACK_LIMIT = 1024 * 1024;
const BATCH_LIMIT = 1000;
const EXPORT_ROWS_LIMIT = 100000;
const READ_ROWS_LIMIT = 20000;
const MAX_CELL = 32767;
const LANGS = ["ru", "kk", "en"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HASH = /^[0-9a-f]{64}$/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const isPlain = value => value !== null && typeof value === "object" && !Array.isArray(value);

const json = value => canonicalJson(value);
const parse = text => JSON.parse(text);
const asBuffer = bytes => Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);

/** Hash of one correction entry (everything but the hash itself). */
const correctionHash = c => sha256Hex(json({
  dataset_id: c.dataset_id, sequence: c.sequence, run_id: c.run_id ?? null, row_number: c.row_number, column_id: c.column_id,
  old_raw: c.old_raw ?? null, new_raw: c.new_raw ?? null, reason: c.reason, author: c.author, created_at: c.created_at, previous_hash: c.previous_hash,
}));
const rawText = cell => cell === undefined || cell === null ? null : String(cell);

function validInputMap(inputs, pack) {
  return isPlain(inputs) && Object.keys(inputs).length === pack.datasets.length &&
    pack.datasets.every(({ id }) => Object.hasOwn(inputs, id) && isPlain(inputs[id]) &&
      typeof inputs[id].dataset_record_id === "string" && UUID.test(inputs[id].dataset_record_id));
}

function validPrefix(used, corrections) {
  const count = used.corrections;
  if (!Number.isSafeInteger(count) || count < 0 || count > corrections.length) return false;
  return used.corrections_head === (count === 0 ? GENESIS : corrections[count - 1].hash);
}

function fileFormat(filename, bytes) {
  const zip = bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
  const xlsx = /\.xlsx$/i.test(filename);
  if (zip !== xlsx) fail("unreadableFile"); // a ZIP named .csv or text named .xlsx is not what the name says
  return xlsx ? "xlsx" : "csv";
}
function loadSource(format, bytes, options) {
  try { return format === "xlsx" ? loadXlsx(new Uint8Array(bytes), { sheet: options?.sheet ?? 0 }) : loadCsv(Buffer.from(bytes)); }
  catch { return fail("unreadableFile"); }
}
/** A copy of the loader output whose cells the corrections may change (the stored bytes are never touched). */
const workingCopy = source => ({ headers: source.headers, rowNumbers: source.rowNumbers, rows: source.rows.map(record => ({ ...record })), kinds: (source.kinds || []).map(kind => ({ ...kind })) });
/** Table build options of an engine version: the pack's decimal setting plus what that version reads (engine.cjs tableOptions). */
const buildOptions = (pack, engineVersion = ENGINE_VERSION) => ({ decimal: pack.decimal, ...tableOptions(engineVersion) });
const PREVIEW_ROWS = 5;

class RulesStore {
  constructor(store) {
    this.store = store;
    this.db = store.db;
  }
  _all(sql, params = []) { return this.db.all(sql, params); }
  _one(sql, params = []) { return this._all(sql, params)[0] || null; }
  _author() { return os.userInfo().username; }

  // ---- packs -------------------------------------------------------------------------------------------------------
  /** The pack stored under `hash`, checked against its hash (a pack edited outside the application is refused). */
  getPack(hash) {
    if (typeof hash !== "string" || !HASH.test(hash)) fail("invalidRequest");
    const row = this._one("SELECT hash, pack_json FROM rule_packs WHERE hash=?", [hash]);
    if (!row) fail("packNotFound");
    return this._verifiedPack(row);
  }
  _verifiedPack(row) {
    let pack;
    try { pack = parse(row.pack_json); } catch { return fail("packTampered"); }
    if (json(pack) !== row.pack_json || canonicalPackHash(pack) !== row.hash || !validatePack(pack).ok) fail("packTampered");
    return pack;
  }
  listPacks() {
    return this._all("SELECT hash, pack_id, version, pack_json, installed_at FROM rule_packs ORDER BY installed_at, hash").map(row => {
      const pack = parse(row.pack_json);
      return {
        hash: row.hash, id: row.pack_id, version: row.version, title: pack.title, description: pack.description ?? null, decimal: pack.decimal ?? "auto",
        datasets: pack.datasets.map(d => ({ id: d.id, title: d.title, key: d.key ?? [], columns: d.columns.map(c => ({ id: c.id, title: c.title, type: c.type, required: c.required === true })) })),
        parameters: pack.parameters ?? {}, rules: pack.rules.length, installed_at: row.installed_at,
      };
    });
  }
  /** Installs a validated pack (idempotent for the same content). A pack id and version name exactly one content. */
  async installPack(input) {
    let pack;
    try { pack = JSON.parse(JSON.stringify(input)); } catch { return fail("packInvalid"); }
    if (!isPlain(pack)) fail("packInvalid");
    const check = validatePack(pack);
    if (!check.ok) { const error = new Error("rules.packInvalid"); error.details = check.errors; throw error; }
    let canonical, hash;
    try { canonical = json(pack); hash = canonicalPackHash(pack); } catch { return fail("packInvalid"); }
    if (Buffer.byteLength(canonical) > PACK_LIMIT) fail("packTooLarge");
    return this.store._mutate(() => {
      const same = this._one("SELECT hash FROM rule_packs WHERE hash=?", [hash]);
      if (same) return { hash, id: pack.id, version: pack.version, created: false };
      // A new pack must also make sense (min <= max, known placeholders, safe rule ids); installed packs are never re-judged.
      const lint = lintPack(pack);
      if (lint.length) { const error = new Error("rules.packInvalid"); error.details = lint; throw error; }
      if (this._one("SELECT hash FROM rule_packs WHERE pack_id=? AND version=?", [pack.id, pack.version])) fail("packVersionConflict");
      this.db.run("INSERT INTO rule_packs(hash,pack_id,version,pack_json,installed_at) VALUES(?,?,?,?,?)", [hash, pack.id, pack.version, canonical, now()]);
      return { hash, id: pack.id, version: pack.version, created: true };
    });
  }

  // ---- datasets ----------------------------------------------------------------------------------------------------
  _facility(facilityId) {
    if (typeof facilityId !== "string" || !UUID.test(facilityId)) fail("invalidRequest");
    if (!this._one("SELECT id FROM facilities WHERE id=?", [facilityId])) fail("facilityNotFound");
  }
  _datasetDef(pack, datasetId) {
    const def = typeof datasetId === "string" ? pack.datasets.find(d => d.id === datasetId) : null;
    if (!def) fail("datasetNotInPack");
    return def;
  }
  _checkFile(filename, bytes) {
    if (typeof filename !== "string" || !filename.trim() || filename.length > 255 || CONTROL.test(filename) || /[\\/]/.test(filename)) fail("invalidRequest");
    if (!(bytes instanceof Uint8Array)) fail("invalidRequest");
    if (bytes.length === 0 || bytes.length > LIMIT_BYTES) fail("fileSize");
  }
  /** Headers, the suggested column mapping and the first look at the data of a file, nothing stored. */
  previewDataset(facilityId, packHash, datasetId, filename, bytes, options = {}) {
    this._facility(facilityId);
    const pack = this.getPack(packHash), def = this._datasetDef(pack, datasetId);
    this._checkFile(filename, bytes);
    const data = asBuffer(bytes), format = fileFormat(filename, data), source = loadSource(format, data, options);
    const mapping = suggestMapping(def, source.headers), table = buildTable(def, source, mapping, buildOptions(pack));
    // How the file was understood: the first rows, each mapped cell as written and as read (or why it could not be read).
    const errors = new Map(table.typeErrors.map(e => [e.row + ":" + e.column, e.code]));
    const sample = table.rows.slice(0, PREVIEW_ROWS).map(r => ({ row: r.row, cells: Object.fromEntries(table.present.map(c => [c, { raw: rawText(r.raw[c]), value: r.dec[c] ?? r.values[c] ?? null, ...(r.typed?.[c] ? { numericCell: true } : {}), ...(errors.has(r.row + ":" + c) ? { error: errors.get(r.row + ":" + c) } : {}) }])) }));
    const outside = table.typeErrors.filter(e => e.column === null).map(e => ({ row: e.row, code: e.code, value: e.raw }));
    return { filename, format, sha256: sha256Hex(data), headers: source.headers, suggestedMapping: mapping, rows: table.rows.length, missing: table.missing, typeErrors: table.typeErrors.length, sample, outside };
  }
  _mappingFor(def, source, mapping) {
    if (mapping === null || mapping === undefined) return suggestMapping(def, source.headers);
    if (!isPlain(mapping)) fail("invalidMapping");
    const ids = new Set(def.columns.map(c => c.id)), out = {};
    for (const [column, header] of Object.entries(mapping)) {
      if (!ids.has(column) || typeof header !== "string" || !source.headers.includes(header)) fail("invalidMapping");
      out[column] = header;
    }
    return out;
  }
  /** Stores an uploaded table as received. `mapping` {columnId: header} or null for the suggestion. */
  async addDataset(facilityId, packHash, datasetId, filename, bytes, mapping = null, options = {}) {
    this._facility(facilityId);
    this._checkFile(filename, bytes);
    const sheet = options?.sheet ?? 0;
    if (!Number.isInteger(sheet) || sheet < 0 || sheet > 255) fail("invalidRequest");
    const data = Buffer.from(asBuffer(bytes));
    return this.store._mutate(() => {
      this.store._stage("reading");
      const pack = this.getPack(packHash), def = this._datasetDef(pack, datasetId);
      const format = fileFormat(filename, data), source = loadSource(format, data, { sheet });
      if (!source.headers.length) fail("unreadableFile");
      const chosen = this._mappingFor(def, source, mapping), table = buildTable(def, source, chosen, buildOptions(pack));
      const id = randomUUID(), at = now(), digest = sha256Hex(data), author = this._author();
      this.store._stage("saving", table.rows.length);
      this.db.run("INSERT INTO rule_datasets(id,facility_id,pack_hash,dataset_id,filename,source_format,source_bytes,sha256,mapping_json,parse_options_json,author,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
        [id, facilityId, packHash, datasetId, filename, format, data, digest, json(chosen), json(format === "xlsx" ? { sheet } : {}), author, at]);
      return { id, facility_id: facilityId, pack_hash: packHash, dataset_id: datasetId, filename, source_format: format, sha256: digest, mapping: chosen, author, created_at: at, rows: table.rows.length, corrections: 0 };
    });
  }
  /**
   * A stored table carried to another pack whose dataset definition is the same (a new version of the rules): a new dataset record with the
   * same original bytes, mapping and parse options, and every correction of the source replayed in order with its own reason plus where it
   * came from. The source record and its ledger stay as they are, so runs made with the old pack still replay.
   */
  async carryDataset(sourceId, targetPackHash) {
    return this.store._mutate(() => {
      const src = this._datasetRow(sourceId), from = this.getPack(src.pack_hash), to = this.getPack(targetPackHash);
      if (src.pack_hash === targetPackHash) fail("samePack");
      const def = this._datasetDef(to, src.dataset_id);
      if (json(this._datasetDef(from, src.dataset_id)) !== json(def) || (from.decimal ?? "auto") !== (to.decimal ?? "auto")) fail("datasetIncompatible");
      const ledger = this._corrections(sourceId);
      this._table(to, src, ledger); // bytes and ledger hold, and the table builds under the new pack
      // The same file may have been mapped differently or corrected twice in different
      // ways. Reuse only the exact interpretation and audited correction sequence.
      const reasonFor = c => c.reason + " [" + from.id + " " + from.version + ", " + c.author + ", " + c.created_at + "]";
      const candidates = this._all(`SELECT d.id FROM rule_datasets d
        WHERE d.facility_id=? AND d.pack_hash=? AND d.dataset_id=? AND d.sha256=? AND d.filename=?
          AND d.source_format=? AND d.mapping_json=? AND d.parse_options_json=?
          AND (SELECT count(*) FROM rule_corrections c WHERE c.dataset_id=d.id)=?
        ORDER BY d.rowid DESC`, [src.facility_id, targetPackHash, src.dataset_id, src.sha256, src.filename,
        src.source_format, src.mapping_json, src.parse_options_json, ledger.length]);
      const done = candidates.find(({ id }) => {
        const copy = this._corrections(id);
        if (!copy.every((c, i) => c.run_id === null && c.row_number === ledger[i].row_number &&
          c.column_id === ledger[i].column_id && c.old_raw === ledger[i].old_raw &&
          c.new_raw === ledger[i].new_raw && c.reason === reasonFor(ledger[i]))) return false;
        if (sha256Hex(asBuffer(this._datasetRow(id).source_bytes)) !== src.sha256) fail("datasetTampered");
        return true;
      });
      if (done) return { id: done.id, source_id: sourceId, pack_hash: targetPackHash, dataset_id: src.dataset_id, filename: src.filename, corrections: ledger.length, existing: true };
      const id = randomUUID(), at = now(), author = this._author();
      this.db.run("INSERT INTO rule_datasets(id,facility_id,pack_hash,dataset_id,filename,source_format,source_bytes,sha256,mapping_json,parse_options_json,author,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
        [id, src.facility_id, targetPackHash, src.dataset_id, src.filename, src.source_format, asBuffer(src.source_bytes), src.sha256, src.mapping_json, src.parse_options_json, author, at]);
      let previous = GENESIS;
      ledger.forEach((c, i) => {
        const entry = { id: randomUUID(), dataset_id: id, sequence: i + 1, run_id: null, row_number: c.row_number, column_id: c.column_id, old_raw: c.old_raw, new_raw: c.new_raw,
          reason: reasonFor(c), author, created_at: at, previous_hash: previous };
        entry.hash = correctionHash(entry);
        this.db.run("INSERT INTO rule_corrections(id,dataset_id,sequence,run_id,row_number,column_id,old_raw,new_raw,reason,author,created_at,previous_hash,hash) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
          [entry.id, id, entry.sequence, null, entry.row_number, entry.column_id, entry.old_raw, entry.new_raw, entry.reason, author, at, previous, entry.hash]);
        previous = entry.hash;
      });
      return { id, source_id: sourceId, pack_hash: targetPackHash, dataset_id: src.dataset_id, filename: src.filename, corrections: ledger.length };
    });
  }
  // The UI selects the last upload and the first run. These append-only tables
  // must follow insertion order, not wall-clock ties, clock rollbacks or random IDs.
  listDatasets(facilityId) {
    this._facility(facilityId);
    return this._all(`SELECT d.id, d.facility_id, d.pack_hash, d.dataset_id, d.filename, d.source_format, d.sha256, d.mapping_json, d.author, d.created_at,
        (SELECT count(*) FROM rule_corrections c WHERE c.dataset_id=d.id) AS corrections FROM rule_datasets d WHERE d.facility_id=? ORDER BY d.rowid`, [facilityId])
      .map(({ mapping_json, ...row }) => ({ ...row, mapping: parse(mapping_json) }));
  }
  _datasetRow(id) {
    if (typeof id !== "string" || !UUID.test(id)) fail("invalidRequest");
    const row = this._one("SELECT * FROM rule_datasets WHERE id=?", [id]);
    if (!row) fail("datasetNotFound");
    return row;
  }
  /** Metadata of a dataset and its correction ledger (the version of the data is the number of corrections). */
  getDataset(id) {
    const { source_bytes, mapping_json, parse_options_json, ...row } = this._datasetRow(id);
    void source_bytes;
    const corrections = this._corrections(id);
    return { ...row, mapping: parse(mapping_json), parse_options: parse(parse_options_json), corrections, version: corrections.length, head: corrections.at(-1)?.hash ?? GENESIS };
  }
  _reviewedInput(row, pack, run) {
    if (run.facility_id !== row.facility_id) fail("mixedFacilities");
    if (run.pack_hash !== row.pack_hash) fail("datasetNotInRun");
    const inputs = parse(run.inputs_json);
    if (!validInputMap(inputs, pack)) fail("integrity");
    const used = inputs[row.dataset_id];
    if (used?.dataset_record_id !== row.id) fail("datasetNotInRun");
    if (used.sha256 !== row.sha256 || used.filename !== row.filename) fail("datasetTampered");
    return used;
  }

  /**
   * Current cells by original row numbers (null for all), or the full register as
   * reviewed in {runId}. Historical findings must not acquire a later person's name.
   */
  getDatasetRows(id, rows = null) {
    const row = this._datasetRow(id), pack = this.getPack(row.pack_hash);
    const historical = isPlain(rows) && Object.keys(rows).length === 1 && Object.hasOwn(rows, "runId");
    if (!historical && rows !== null && (!Array.isArray(rows) || rows.length > BATCH_LIMIT || rows.some(n => !Number.isSafeInteger(n) || n < 1))) fail("invalidRequest");
    const corrections = this._corrections(id);
    let version = corrections.length, engineVersion = ENGINE_VERSION;
    if (historical) {
      const run = this._runRow(rows.runId);
      const used = this._reviewedInput(row, pack, run);
      if (!validPrefix(used, corrections)) fail("correctionsTampered");
      if (!Object.hasOwn(SEMANTICS, run.engine_version)) fail("integrity");
      version = used.corrections;
      engineVersion = run.engine_version;
      rows = null;
    }
    const table = this._table(pack, row, corrections, version, engineVersion);
    if (rows === null && table.rows.length > READ_ROWS_LIMIT) fail("tooMuchData");
    const wanted = rows === null ? null : new Set(rows);
    const cells = r => Object.fromEntries(table.present.map(c => [c, rawText(r.raw[c])]));
    return { dataset_id: id, dataset: row.dataset_id, version, columns: [...table.present], rows: table.rows.filter(r => !wanted || wanted.has(r.row)).map(r => ({ row: r.row, cells: cells(r) })) };
  }
  /** The ledger of a dataset, verified link by link; throws rules.correctionsTampered when it does not hold. */
  _corrections(datasetId) {
    const list = this._all("SELECT * FROM rule_corrections WHERE dataset_id=? ORDER BY sequence", [datasetId]);
    let previous = GENESIS;
    list.forEach((c, i) => {
      if (c.sequence !== i + 1 || c.previous_hash !== previous || correctionHash(c) !== c.hash) fail("correctionsTampered");
      previous = c.hash;
    });
    return list;
  }
  /** The table of a dataset after its first `count` corrections (default all). Throws on any mismatch of the stored facts. */
  _table(pack, row, corrections, count = corrections.length, engineVersion = ENGINE_VERSION) {
    const data = asBuffer(row.source_bytes);
    if (sha256Hex(data) !== row.sha256) fail("datasetTampered");
    const def = this._datasetDef(pack, row.dataset_id), mapping = parse(row.mapping_json);
    const source = workingCopy(loadSource(row.source_format, data, parse(row.parse_options_json)));
    this._apply(source, mapping, corrections.slice(0, count));
    return buildTable(def, source, mapping, buildOptions(pack, engineVersion));
  }
  /** Applies ledger entries to a working copy; an entry that does not match the cell it claims to replace is a damaged ledger. */
  _apply(source, mapping, entries) {
    const at = new Map(source.rowNumbers.map((n, i) => [n, i]));
    for (const c of entries) {
      const index = at.get(c.row_number), header = mapping[c.column_id];
      if (index === undefined || typeof header !== "string") fail("correctionsTampered");
      if ((rawText(source.rows[index][header]) ?? "") !== (c.old_raw ?? "")) fail("correctionsTampered");
      source.rows[index][header] = c.new_raw ?? "";
      // A corrected cell is typed-in text from now on, read with the pack's decimal setting like any CSV value.
      if (source.kinds?.[index]) delete source.kinds[index][header];
    }
  }

  // ---- runs --------------------------------------------------------------------------------------------------------
  _resolveInputs(pack, datasetIds) {
    const map = {};
    if (Array.isArray(datasetIds)) {
      for (const id of datasetIds) {
        const row = this._datasetRow(id);
        if (Object.hasOwn(map, row.dataset_id)) fail("duplicateDataset");
        map[row.dataset_id] = id;
      }
    } else if (isPlain(datasetIds)) Object.assign(map, datasetIds);
    else fail("invalidRequest");
    const known = new Set(pack.datasets.map(d => d.id));
    for (const key of Object.keys(map)) if (!known.has(key)) fail("datasetNotInPack");
    for (const d of pack.datasets) if (!Object.hasOwn(map, d.id)) fail("datasetMissing");
    return map;
  }
  /**
   * Evaluates `packHash` over stored datasets and stores the run, in one transaction. `datasetIds`: {packDatasetId: datasetRecordId}
   * (or a list of record ids, one per pack dataset); `expectedFacility`, when given, must be the site of all of them. The current corrections of every dataset are part of the input and are recorded.
   */
  async run(packHash, datasetIds, runDate, parameters = {}, expectedFacility = null) {
    if (expectedFacility !== null && (typeof expectedFacility !== "string" || !UUID.test(expectedFacility))) fail("invalidRequest");
    if (typeof runDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(runDate) || !isPlain(parameters)) fail("invalidRequest");
    return this.store._mutate(() => {
      this.store._stage("reading");
      const pack = this.getPack(packHash), map = this._resolveInputs(pack, datasetIds);
      const tables = {}, used = {};
      let facilityId = null;
      for (const d of pack.datasets) {
        const row = this._datasetRow(map[d.id]);
        if (row.pack_hash !== packHash || row.dataset_id !== d.id) fail("datasetNotInPack");
        if (facilityId !== null && facilityId !== row.facility_id) fail("mixedFacilities");
        facilityId = row.facility_id;
        if (expectedFacility !== null && expectedFacility !== facilityId) fail("mixedFacilities");
        const corrections = this._corrections(row.id);
        tables[d.id] = this._table(pack, row, corrections);
        used[d.id] = { dataset_record_id: row.id, sha256: row.sha256, filename: row.filename, corrections: corrections.length, corrections_head: corrections.at(-1)?.hash ?? GENESIS };
      }
      this.store._stage("evaluating");
      let result;
      try { result = evaluate(pack, tables, { runDate, parameters }); } catch (error) { throw this._engineError(error); }
      for (const d of pack.datasets) used[d.id].input_digest = result.inputDigests[d.id];
      const id = randomUUID(), at = now(), author = this._author();
      this.store._stage("saving", result.findings.length);
      this.db.run("INSERT INTO rule_runs(id,facility_id,pack_hash,engine_version,run_date,parameters_json,inputs_json,findings_json,summary_json,result_digest,author,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
        [id, facilityId, packHash, result.engineVersion, runDate, json(result.parameters), json(used), json(result.findings), json(result.summary), result.resultDigest, author, at]);
      return { id, facility_id: facilityId, pack_hash: packHash, engine_version: result.engineVersion, run_date: runDate, result_digest: result.resultDigest, summary: result.summary, author, created_at: at };
    });
  }
  _engineError(error) {
    if (error instanceof PackError) return new Error("rules.packInvalid");
    if (error instanceof RuleEngineError) {
      if (error.code === "invalid_run_date") return new Error("rules.invalidRunDate");
      if (["unknown_parameter", "parameter_type", "parameter_invalid", "invalid_parameters"].includes(error.code)) return new Error("rules.invalidParameters");
    }
    return error;
  }
  _runRow(id) {
    if (typeof id !== "string" || !UUID.test(id)) fail("invalidRequest");
    const row = this._one("SELECT * FROM rule_runs WHERE id=?", [id]);
    if (!row) fail("runNotFound");
    return row;
  }
  getRun(id) {
    const row = this._runRow(id);
    return {
      id: row.id, facility_id: row.facility_id, pack_hash: row.pack_hash, engine_version: row.engine_version, run_date: row.run_date,
      parameters: parse(row.parameters_json), inputs: parse(row.inputs_json), findings: parse(row.findings_json), summary: parse(row.summary_json),
      result_digest: row.result_digest, author: row.author, created_at: row.created_at,
    };
  }
  listRuns(facilityId) {
    this._facility(facilityId);
    return this._all("SELECT id, facility_id, pack_hash, engine_version, run_date, summary_json, result_digest, author, created_at FROM rule_runs WHERE facility_id=? ORDER BY rowid DESC LIMIT 200", [facilityId])
      .map(({ summary_json, ...row }) => ({ ...row, summary: parse(summary_json) }));
  }
  /**
   * Re-evaluates a stored run from the stored pack, dataset bytes and the first n corrections it recorded, and compares the engine's result
   * digest with the stored one. Never throws for damaged data: `status` says what no longer holds. "verified" is the only good answer.
   */
  replayRun(id) {
    const row = this._runRow(id), out = { run_id: id, status: "verified", ok: true, stored_digest: row.result_digest, recomputed_digest: null };
    const bad = status => ({ ...out, status, ok: false });
    let pack, parameters, inputs, findings, summary;
    try {
      pack = this.getPack(row.pack_hash);
      parameters = parse(row.parameters_json); inputs = parse(row.inputs_json); findings = parse(row.findings_json); summary = parse(row.summary_json);
    } catch (error) { return bad(String(error?.message) === "rules.packTampered" || String(error?.message) === "rules.packNotFound" ? "pack_tampered" : "run_unreadable"); }
    // 1. The stored findings are the ones the stored digest was made from (the digest covers engine, pack, date, parameters, input digests, findings).
    if (!validInputMap(inputs, pack)) return bad("run_unreadable");
    const inputDigests = {};
    for (const d of pack.datasets) inputDigests[d.id] = inputs[d.id].input_digest;
    let stored;
    try { stored = sha256Hex(json({ engineVersion: row.engine_version, packHash: row.pack_hash, runDate: row.run_date, parameters, inputDigests, findings })); } catch { return bad("findings_tampered"); }
    if (stored !== row.result_digest) return bad("findings_tampered");
    if (!Object.hasOwn(SEMANTICS, row.engine_version)) return bad("engine_version_unsupported");
    // 2. Inputs: bytes, correction ledger, the n corrections the run used.
    const tables = {};
    for (const d of pack.datasets) {
      const used = inputs[d.id];
      const record = this._one("SELECT * FROM rule_datasets WHERE id=?", [used.dataset_record_id]);
      if (!record) return bad("dataset_missing");
      if (sha256Hex(asBuffer(record.source_bytes)) !== record.sha256 || record.sha256 !== used.sha256) return bad("dataset_tampered");
      // The record is the one the run used: same site, pack, dataset and file name (the provenance shown in the report).
      if (record.facility_id !== row.facility_id || record.pack_hash !== row.pack_hash || record.dataset_id !== d.id || record.filename !== used.filename) return bad("dataset_tampered");
      let corrections;
      try { corrections = this._corrections(record.id); } catch { return bad("corrections_tampered"); }
      if (!validPrefix(used, corrections)) return bad("corrections_tampered");
      try { tables[d.id] = this._table(pack, record, corrections, used.corrections, row.engine_version); }
      catch (error) { return bad(String(error?.message) === "rules.datasetTampered" ? "dataset_tampered" : String(error?.message) === "rules.correctionsTampered" ? "corrections_tampered" : "run_unreadable"); }
    }
    // 3. The same evaluation again.
    // The run's own engine version decides the behaviour (a newer engine never re-judges an old run). A version shipped with more than one
    // behaviour under its label (see engine.cjs SEMANTICS) is verified when one of them reproduces the stored digest, findings and summary.
    let first = null;
    for (let variant = 0; variant < SEMANTICS[row.engine_version].length; variant++) {
      let result;
      try { result = evaluate(pack, tables, { runDate: row.run_date, parameters, engineVersion: row.engine_version, variant }); } catch { continue; }
      first ??= result.resultDigest;
      // `variant` says which behaviour of a multi-behaviour version reproduced the run (audit F-05: a 1.0.0 "verified" is weaker, say which).
      if (result.resultDigest === row.result_digest && json(result.findings) === json(findings) && json(result.summary) === json(summary)) return { ...out, recomputed_digest: result.resultDigest, engine_version: row.engine_version, variant };
    }
    return { ...bad("result_mismatch"), recomputed_digest: first };
  }

  // ---- corrections -------------------------------------------------------------------------------------------------
  /**
   * Appends corrections to a dataset in one transaction: [{row, column, newRaw, reason, oldRaw?}]. The old value is the cell as it is now
   * (original plus earlier corrections); `oldRaw`, when given, must equal it (a screen that is out of date is refused). The original bytes are
   * never changed; the next run takes the new version of the data, earlier runs keep theirs. `runId`: the run whose finding is being fixed.
   */
  async addCorrections(datasetId, corrections, runId = null) {
    if (!Array.isArray(corrections) || !corrections.length || corrections.length > BATCH_LIMIT) fail("invalidRequest");
    if (runId !== null && (typeof runId !== "string" || !UUID.test(runId))) fail("invalidRequest");
    for (const c of corrections) {
      if (!isPlain(c) || !Number.isInteger(c.row) || c.row < 1 || typeof c.column !== "string" || typeof c.newRaw !== "string" || c.newRaw.length > 1000 || CONTROL.test(c.newRaw)) fail("invalidCorrection");
      if (typeof c.reason !== "string" || !c.reason.trim() || c.reason.trim().length > 1000 || CONTROL.test(c.reason)) fail("reasonRequired");
      if (c.oldRaw !== undefined && c.oldRaw !== null && typeof c.oldRaw !== "string") fail("invalidCorrection");
    }
    return this.store._mutate(() => {
      const row = this._datasetRow(datasetId), pack = this.getPack(row.pack_hash);
      if (runId !== null) {
        // Re-check inside the write transaction. A check at the same site but on
        // a different upload is not an audit reference for this correction.
        this._reviewedInput(row, pack, this._runRow(runId));
        if (!this.replayRun(runId).ok) fail("integrity");
      }
      const existing = this._corrections(datasetId);
      if (sha256Hex(asBuffer(row.source_bytes)) !== row.sha256) fail("datasetTampered");
      const mapping = parse(row.mapping_json), def = this._datasetDef(pack, row.dataset_id);
      const source = workingCopy(loadSource(row.source_format, asBuffer(row.source_bytes), parse(row.parse_options_json)));
      this._apply(source, mapping, existing);
      // Rows that exist for the engine (fully blank rows are skipped by the table builder and cannot be corrected).
      const live = new Set(buildTable(def, source, mapping, buildOptions(pack)).rows.map(r => r.row));
      const at = new Map(source.rowNumbers.map((n, i) => [n, i]));
      let previous = existing.at(-1)?.hash ?? GENESIS, sequence = existing.length;
      const created = [], stamp = now(), author = this._author();
      for (const c of corrections) {
        const header = mapping[c.column];
        if (typeof header !== "string") fail("columnNotMapped");
        if (!live.has(c.row)) fail("rowNotFound");
        const index = at.get(c.row), current = rawText(source.rows[index][header]);
        if (c.oldRaw !== undefined && (c.oldRaw ?? "") !== (current ?? "")) fail("correctionStale");
        if (c.newRaw === (current ?? "")) fail("correctionUnchanged");
        source.rows[index][header] = c.newRaw;
        const entry = { id: randomUUID(), dataset_id: datasetId, sequence: ++sequence, run_id: runId, row_number: c.row, column_id: c.column, old_raw: current, new_raw: c.newRaw, reason: c.reason.trim(), author, created_at: stamp, previous_hash: previous };
        entry.hash = correctionHash(entry);
        this.db.run("INSERT INTO rule_corrections(id,dataset_id,sequence,run_id,row_number,column_id,old_raw,new_raw,reason,author,created_at,previous_hash,hash) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
          [entry.id, datasetId, entry.sequence, runId, entry.row_number, entry.column_id, entry.old_raw, entry.new_raw, entry.reason, author, stamp, previous, entry.hash]);
        previous = entry.hash;
        created.push(entry);
      }
      return { dataset_id: datasetId, version: sequence, head: previous, corrections: created };
    });
  }

  // ---- report ------------------------------------------------------------------------------------------------------
  /** XLSX findings report of a run (summary, findings, audit) with RU/KK/EN headers; refused unless the run replays to its digest. */
  exportRunXlsx(id, lang = "ru") {
    if (!LANGS.includes(lang)) fail("invalidRequest");
    const replay = this.replayRun(id);
    if (!replay.ok) fail("integrity");
    const run = this.getRun(id), pack = this.getPack(run.pack_hash), T = REPORT[lang];
    if (run.findings.length > EXPORT_ROWS_LIMIT) fail("tooMuchData");
    const label = text => text[lang];
    const summary = [
      [T.disclaimer], [T.title + ": " + label(pack.title)],
      [T.pack, pack.id + " " + pack.version], [T.packHash, run.pack_hash], [T.engine, run.engine_version], [T.runDate, run.run_date],
      [T.author, run.author], [T.created, run.created_at], [T.digest, run.result_digest], [T.verified, replay.status],
      [T.total, run.summary.total], ...["error", "warning", "info"].map(s => [T.severity[s], run.summary.bySeverity[s]]), [],
      [T.rule, T.title2, T.severityCol, T.count],
      ...pack.rules.map(r => [r.id, label(r.message), T.severity[r.severity], run.summary.byRule[r.id] || 0]),
    ];
    const findings = [T.findingHeaders];
    for (const f of run.findings) {
      findings.push([T.severity[f.severity], f.ruleId, f.dataset, f.rows.join(", "), f.key ?? "", renderMessage(pack, withColumnTitles(pack, f, lang), lang), json(f.observed ?? null), json(f.expected ?? null)]);
    }
    const audit = [[T.disclaimer], [T.runId, run.id], [T.parameters, json(run.parameters)], [], T.auditHeaders];
    for (const d of pack.datasets) {
      const used = run.inputs[d.id];
      audit.push([d.id, used.filename, used.sha256, used.input_digest, used.corrections, used.corrections_head]);
    }
    audit.push([], T.correctionHeaders);
    for (const d of pack.datasets) {
      const used = run.inputs[d.id];
      for (const c of this._corrections(used.dataset_record_id).slice(0, used.corrections))
        audit.push([d.id, c.sequence, c.row_number, c.column_id, c.old_raw ?? "", c.new_raw ?? "", c.reason, c.author, c.created_at, c.hash]);
    }
    const sheets = [[T.sheets.summary, summary], [T.sheets.findings, findings], [T.sheets.audit, audit]];
    if (sheets.some(([, rows]) => rows.some(row => row.some(value => String(value ?? "").length > MAX_CELL)))) fail("tooMuchData");
    return Buffer.from(writeWorkbook(sheets.map(([name, rows]) => [name, rows.map(row => row.map(cell => typeof cell === "string" ? cell.toWellFormed().replace(/[￾￿]/g, "�") : cell))])));
  }
}

/**
 * A copy of the finding whose `column`/`with_column` params carry the column titles in `lang` instead of column ids, for human-readable reports.
 * Only the rendering is affected; the stored finding, its params and the result digest are not.
 */
function withColumnTitles(pack, finding, lang) {
  const params = finding.params;
  if (!params || (params.column === undefined && params.with_column === undefined)) return finding;
  const rule = pack.rules.find(r => r.id === finding.ruleId);
  const titles = (datasetId, ids) => String(ids).split(", ").map(id => pack.datasets.find(d => d.id === datasetId)?.columns.find(c => c.id === id)?.title[lang] ?? id).join(", ");
  const next = { ...params };
  if (typeof params.column === "string") next.column = titles(finding.dataset, params.column);
  if (typeof params.with_column === "string") next.with_column = titles(rule?.params?.with, params.with_column);
  return { ...finding, params: next };
}

const SEVERITY = {
  ru: { error: "Нужно исправить", warning: "Проверьте", info: "Информация" },
  kk: { error: "Түзету керек", warning: "Тексеріңіз", info: "Ақпарат" },
  en: { error: "Must fix", warning: "Check", info: "Info" },
};
const REPORT = {
  ru: {
    disclaimer: "Результат проверки качества данных по правилам пакета; не юридическое заключение и не государственная отчётность. Сформировано в IZDAR Industrial.",
    title: "Отчёт проверки", pack: "Пакет правил", packHash: "SHA-256 пакета", engine: "Версия движка", runDate: "Дата проверки", author: "Автор запуска", created: "Создано (UTC)",
    digest: "Контрольная сумма результата", verified: "Повторный расчёт", total: "Всего замечаний", rule: "Правило", title2: "Описание", severityCol: "Серьёзность", count: "Количество",
    severity: SEVERITY.ru, runId: "ID запуска", parameters: "Параметры",
    findingHeaders: ["Серьёзность", "Правило", "Набор данных", "Строки", "Ключ", "Сообщение", "Наблюдаемое", "Ожидаемое"],
    auditHeaders: ["Набор данных", "Файл", "SHA-256 файла", "Контрольная сумма данных", "Исправлений", "Цепочка исправлений"],
    correctionHeaders: ["Набор данных", "№", "Строка", "Колонка", "Было", "Стало", "Причина", "Автор", "Время (UTC)", "Хеш"],
    sheets: { summary: "Итоги", findings: "Замечания", audit: "Аудит" },
  },
  kk: {
    disclaimer: "Деректер сапасын пакет ережелері бойынша тексеру нәтижесі; заңдық қорытынды емес және мемлекеттік есептілік емес. IZDAR Industrial жүйесінде жасалды.",
    title: "Тексеру есебі", pack: "Ереже пакеті", packHash: "Пакеттің SHA-256", engine: "Қозғалтқыш нұсқасы", runDate: "Тексеру күні", author: "Іске қосқан", created: "Жасалған (UTC)",
    digest: "Нәтиженің бақылау сомасы", verified: "Қайта есептеу", total: "Барлық ескертулер", rule: "Ереже", title2: "Сипаттама", severityCol: "Маңыздылығы", count: "Саны",
    severity: SEVERITY.kk, runId: "Іске қосу ID", parameters: "Параметрлер",
    findingHeaders: ["Маңыздылығы", "Ереже", "Деректер жиыны", "Жолдар", "Кілт", "Хабарлама", "Байқалған", "Күтілген"],
    auditHeaders: ["Деректер жиыны", "Файл", "Файлдың SHA-256", "Деректердің бақылау сомасы", "Түзетулер", "Түзетулер тізбегі"],
    correctionHeaders: ["Деректер жиыны", "№", "Жол", "Баған", "Болған", "Болды", "Себебі", "Автор", "Уақыты (UTC)", "Хэш"],
    sheets: { summary: "Қорытынды", findings: "Ескертулер", audit: "Аудит" },
  },
  en: {
    disclaimer: "Result of a data-quality check against the pack's rules; not a legal conclusion and not statutory reporting. Produced by IZDAR Industrial.",
    title: "Check report", pack: "Rule pack", packHash: "Pack SHA-256", engine: "Engine version", runDate: "Run date", author: "Run by", created: "Created (UTC)",
    digest: "Result digest", verified: "Replay", total: "Total findings", rule: "Rule", title2: "Description", severityCol: "Severity", count: "Count",
    severity: SEVERITY.en, runId: "Run ID", parameters: "Parameters",
    findingHeaders: ["Severity", "Rule", "Dataset", "Rows", "Key", "Message", "Observed", "Expected"],
    auditHeaders: ["Dataset", "File", "File SHA-256", "Data digest", "Corrections", "Corrections chain"],
    correctionHeaders: ["Dataset", "No.", "Row", "Column", "Was", "Now", "Reason", "Author", "Time (UTC)", "Hash"],
    sheets: { summary: "Summary", findings: "Findings", audit: "Audit" },
  },
};

module.exports = { RulesStore, correctionHash };
