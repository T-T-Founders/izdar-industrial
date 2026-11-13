"use strict";
/**
 * Read-only figures for the Главная and the «Исправить» mini chart.
 *
 * Everything here is read from columns that are already stored: the records, findings and file row numbers
 * of each import (records_json, issues_json, source_rows_json) and the results of calculations that were
 * already run (core_runs.result_json). Nothing is validated, calculated, hashed into a ledger or written:
 * the stored rows are counted per day and per equipment, and the stored limit comparisons are passed on.
 *
 * Speed: an import's rows are read and parsed once and kept in a compact form keyed on the import's
 * fingerprint (the digest the integrity checks already keep per database write, see storage.cjs), so a new
 * import or a correction re-reads that one import only. Whole answers are kept per database write as well.
 */
const { CONTRACT } = require("./validation.cjs");
const { BoundedCache } = require("./bounded-cache.cjs");
const a = require("./accounting.cjs");
const q = require("./quantity-v1.cjs");

const DAY_MS = 86400000;
// Compact rows of at most this many imports and rows stay in memory (about 160 bytes per row: 0.8 MB per
// 5000-row import, so a count bound alone could keep about 400 MB). The Главная reads the rows of the files
// that have rows in its period only; what it needs of every other file is kept without rows (heads).
const COMPACT_LIMIT = 512, COMPACT_ROWS = 500000, HEAD_LIMIT = 8192;
// Answers kept per database write (several sites or periods may be looked at in turn).
const ANSWER_LIMIT = 16;
// Problem rows sent for the «now» card: two are shown, the rest is «ещё N».
const FIRST_PROBLEMS = 2;
// Readings of earlier files for the mini chart (it draws at most 29 before the row itself).
const HISTORY_READINGS = 30;
// Rows asked for in one history request: a page of «Исправить» holds 25.
const HISTORY_ROWS_LIMIT = 200;
// Finished periods looked at for stored limit results when the running one has none.
const FINISHED_PERIODS = 12;
const ROW_LIMIT = 100000;
const ID = /^[0-9A-Za-z_-]{1,64}$/;

function all(db, sql, args = []) {
  const s = db.prepare(sql);
  try { if (args.length) s.bind(args); const rows = []; while (s.step()) rows.push(s.getAsObject()); return rows; }
  finally { s.free(); }
}
const one = (db, sql, args) => all(db, sql, args)[0] || null;
const parsed = text => { try { return JSON.parse(text); } catch { return undefined; } };
const headOf = value => { const head = { ...value }; delete head.rows; delete head.byRow; return head; };
const remember = (cache, key, value, limit) => {
  cache.delete(key); cache.set(key, value);
  while (cache.size > limit) cache.delete(cache.keys().next().value);
};
const offsetOf = facility => Number.isInteger(facility.reporting_utc_offset_minutes)
  ? facility.reporting_utc_offset_minutes : CONTRACT.screening.default_reporting_utc_offset_minutes;
/** The reporting day of an instant: midnight UTC of the site's calendar date. */
const siteDay = (ms, offset) => { const d = new Date(ms + offset * 60000); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); };
const isoDay = ms => new Date(ms).toISOString().slice(0, 10);
const text = value => typeof value === "string" ? value : value === null || value === undefined ? "" : String(value);
const ratio = value => { try { return Number(BigInt(value.numerator)) / Number(BigInt(value.denominator)); } catch { return NaN; } };

class HomeSummary {
  constructor(store) {
    this.store = store;
    this.compacts = new BoundedCache(COMPACT_LIMIT, COMPACT_ROWS, entry => entry.value.rows.length);
    this.heads = new Map();
    this.answers = new Map();
    // Given to the store on the first summary: rows it parses for an import's quick checks become that import's
    // head here (rows are not kept), so a cold start reads each file of the site once instead of twice.
    this.adoptRows = (id, key, records, issues, sourceRowsJson) => {
      try { remember(this.heads, id, { key, value: headOf(this._build(records, issues, parsed(sourceRowsJson))) }, HEAD_LIMIT); }
      catch { /* the head is built from the stored row when asked for */ }
    };
  }
  get db() { return this.store.db; }

  _facility(facilityId) {
    if (typeof facilityId !== "string" || !ID.test(facilityId)) throw new Error("Площадка не найдена");
    const facility = one(this.db, "SELECT id, code, reporting_utc_offset_minutes FROM facilities WHERE id=?", [facilityId]);
    if (!facility) throw new Error("Площадка не найдена");
    return facility;
  }
  /** Imports of a site, oldest first, with the quick integrity state the list already shows. */
  _imports(facilityId, epoch) {
    return all(this.db, "SELECT id, filename, created_at FROM imports WHERE facility_id=? ORDER BY created_at, id", [facilityId])
      .map((row, order) => ({ ...row, order, integrity: this.store._quickIntegrity(row.id, epoch).status }));
  }
  /**
   * The stored rows of one import in a compact form: time, equipment, substance, value as written, unit,
   * whether the row is an error and whether it was accepted. Re-read only when the import's fingerprint changes.
   */
  _compact(id, epoch, keepRows = () => true) {
    let key = null;
    try { key = this.store._fingerprintKey(id, epoch).key; } catch { key = null; }
    const hit = this.compacts.get(id);
    if (key && hit?.key === key) { remember(this.compacts, id, hit, COMPACT_LIMIT); return hit.value; }
    const row = one(this.db, "SELECT records_json, issues_json, source_rows_json FROM imports WHERE id=?", [id]);
    const value = this._build(parsed(row?.records_json), parsed(row?.issues_json), parsed(row?.source_rows_json));
    if (key) {
      if (keepRows(value)) remember(this.compacts, id, { key, value }, COMPACT_LIMIT);
      remember(this.heads, id, { key, value: headOf(value) }, HEAD_LIMIT);
    }
    return value;
  }
  _build(records, issues, sourceRows) {
    // first/last: the earliest and latest readable time of its rows (none: Infinity/-Infinity).
    const value = { readable: Array.isArray(records) && Array.isArray(issues), rows: [], byRow: new Map(), sources: [], problems: [], problemRows: 0, first: Infinity, last: -Infinity };
    if (value.readable) {
      const sources = new Set();
      for (const r of records) {
        if (!r || typeof r !== "object" || !Number.isInteger(r.row)) continue;
        const at = Date.parse(r.observed_at_utc);
        const item = { row: r.row, at: Number.isFinite(at) ? at : NaN, source: text(r.source_id), indicator: text(r.indicator), value: text(r.value), unit: text(r.unit),
          error: r.quality === "error", accepted: r.quality !== "error" && r.status !== "rejected" };
        value.rows.push(item); value.byRow.set(item.row, item); sources.add(item.source);
        if (item.at < value.first) value.first = item.at;
        if (item.at > value.last) value.last = item.at;
      }
      value.sources = [...sources].sort();
      // First finding of each row with an error, rows in file order: a finding of another column before the value (as «Исправить»).
      // Only rows the file's records hold, as «Исправить» lists them and as the file's error count (invalid_rows) counts them.
      const byRow = new Map();
      for (const issue of issues) {
        if (!issue || issue.severity !== "error" || !Number.isInteger(issue.row) || !value.byRow.get(issue.row)?.error) continue;
        const known = byRow.get(issue.row);
        if (!known || (known.field === "value" && issue.field !== "value")) byRow.set(issue.row, issue);
      }
      value.problemRows = byRow.size;
      value.problems = [...byRow.values()].sort((x, y) => x.row - y.row).slice(0, FIRST_PROBLEMS).map(issue => {
        const rec = value.byRow.get(issue.row);
        const fileRow = Array.isArray(sourceRows) && Number.isInteger(sourceRows[issue.row - 2]) ? sourceRows[issue.row - 2] : issue.row;
        return { row: issue.row, file_row: fileRow, field: text(issue.field), code: text(issue.code), value: rec ? rec.value : "", unit: rec ? rec.unit : "" };
      });
    }
    return value;
  }
  /**
   * _compact without the rows (readable, equipment, first problems, time span of the rows), kept for many more
   * imports than rows are; with the rows when `wantRows(head)` (each import is read once either way).
   */
  _head(id, epoch, wantRows = () => false) {
    let key = null;
    try { key = this.store._fingerprintKey(id, epoch).key; } catch { key = null; }
    const hit = this.heads.get(id);
    if (key && hit?.key === key) {
      remember(this.heads, id, hit, HEAD_LIMIT);
      return wantRows(hit.value) ? this._compact(id, epoch) : hit.value;
    }
    const value = this._compact(id, epoch, wantRows);
    return wantRows(value) ? value : headOf(value);
  }
  /** The period the Главная speaks about: the one asked for, else the one running now, else the current month of the site. */
  _period(facility, periodId, now, offset) {
    if (periodId !== null) {
      if (typeof periodId !== "string" || !ID.test(periodId)) throw new Error("Период не найден");
      const row = one(this.db, "SELECT id, name, start_utc, end_utc FROM reporting_periods WHERE id=? AND facility_id=?", [periodId, facility.id]);
      if (!row) throw new Error("Период не найден");
      return row;
    }
    const iso = new Date(now).toISOString();
    const running = one(this.db, "SELECT id, name, start_utc, end_utc FROM reporting_periods WHERE facility_id=? AND start_utc<=? AND end_utc>? ORDER BY start_utc DESC, id LIMIT 1", [facility.id, iso, iso]);
    if (running) return running;
    const today = new Date(siteDay(now, offset));
    const start = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1) - offset * 60000, end = Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 1) - offset * 60000;
    return { id: null, name: null, start_utc: new Date(start).toISOString(), end_utc: new Date(end).toISOString() };
  }
  /**
   * Limit comparisons already stored for the Главная: those of the period asked for or running now; when that period has
   * none yet (a period-mass result exists only once the period is fully covered), those of the latest finished period that
   * has some. The period is returned with them, so the screen names it. Results whose data changed since (stale) are not
   * passed on as current: they are only counted, and the period that holds them is still the one named.
   */
  _storedLimits(facility, period, explicit, now) {
    const own = this._limits(period);
    if (own.rows.length || own.stale || explicit) return { ...own, period: own.rows.length || own.stale ? period : null };
    const iso = new Date(now).toISOString();
    const finished = all(this.db, "SELECT id, name, start_utc, end_utc FROM reporting_periods WHERE facility_id=? AND end_utc<=? ORDER BY end_utc DESC, id LIMIT ?", [facility.id, iso, FINISHED_PERIODS]);
    let damaged = own.damaged;
    for (const candidate of finished) {
      if (candidate.id === period.id) continue;
      const found = this._limits(candidate);
      damaged += found.damaged;
      if (found.rows.length || found.stale) return { rows: found.rows, damaged, stale: found.stale, period: candidate };
    }
    return { rows: [], damaged, stale: 0, period: null };
  }
  /** Whether a stored run still matches the current data (rows, corrections, revisions); unknown counts as changed. */
  _current(run, result) {
    try { return this.store.core.isCurrentRun({ ...run, result }); } catch { return false; }
  }
  /** Limit comparisons of calculations already stored for one period (the latest run per source and substance). */
  _limits(period) {
    if (!period.id) return { rows: [], damaged: 0, stale: 0 };
    const runs = all(this.db, "SELECT id, source_id, period_id, catalog_revision_id, input_sha256, output_sha256, result_json FROM core_runs WHERE period_id=? ORDER BY created_at DESC, id", [period.id]);
    const seen = new Set(), rows = [];
    let damaged = 0, stale = 0;
    for (const run of runs) {
      const stream = run.source_id + "\0" + run.catalog_revision_id;
      if (seen.has(stream)) continue;
      seen.add(stream);
      const result = parsed(run.result_json);
      // A stored result that no longer matches its own digest is not shown.
      if (!result || typeof result !== "object" || a.recordHash(result) !== run.output_sha256) { damaged++; continue; }
      const manifest = result.input_manifest || {}, found = [];
      for (const status of Array.isArray(result.limit_status) ? result.limit_status : []) {
        const limit = (manifest.limits || []).find(l => l?.id === status?.revision_id), p = limit?.payload;
        if (!p || p.basis !== "period_mass" || !status.compared_value) continue;
        let allowed;
        try { allowed = q.normalize(p.value, p.unit).value; } catch { continue; }
        const emitted = ratio(status.compared_value), limitKg = Number(allowed.n) / Number(allowed.d);
        if (!Number.isFinite(emitted) || !(limitKg > 0)) continue;
        found.push({ id: status.revision_id, run_id: run.id, name: text(manifest.catalog?.payload?.name) || text(manifest.catalog?.code),
          catalog_code: text(manifest.catalog?.code), source: text(manifest.source?.name) || text(manifest.source?.code),
          emitted_kg: emitted, limit_kg: limitKg, status: text(status.status) });
      }
      // A result calculated before the data changed (new file, correction, new revision) is not shown as current.
      if (found.length && !this._current(run, result)) { stale++; continue; }
      rows.push(...found);
    }
    rows.sort((x, y) => x.name.localeCompare(y.name, "ru") || x.source.localeCompare(y.source, "ru") || (x.id < y.id ? -1 : 1));
    return { rows, damaged, stale };
  }
  /** Names and order of equipment from Settings (emission sources); other codes follow by code. */
  _equipmentNames(facilityId) {
    let rows = [];
    try { rows = all(this.db, "SELECT code, name FROM emission_sources WHERE facility_id=? ORDER BY code, id", [facilityId]); }
    catch { rows = []; }
    return new Map(rows.map((r, i) => [r.code, { name: r.name, order: i }]));
  }

  homeSummary(facilityId, periodId, now = Date.now()) {
    this.store.rowsParsed ??= this.adoptRows;
    const facility = this._facility(facilityId), offset = offsetOf(facility);
    if (periodId !== null && typeof periodId !== "string") throw new Error("Период не найден");
    const epoch = this.store._epoch(), today = siteDay(now, offset);
    const cacheKey = JSON.stringify([epoch, facility.id, periodId, offset, today]);
    const cached = this.answers.get(cacheKey);
    if (cached) return structuredClone(cached);
    const period = this._period(facility, periodId, now, offset);
    const start = Date.parse(period.start_utc), end = Date.parse(period.end_utc);
    const imports = this._imports(facility.id, epoch);
    const names = this._equipmentNames(facility.id);
    const nameOf = code => names.get(code)?.name || code;
    // Per site day of the period: rows, rows with errors, equipment seen, the newest file holding the day.
    const days = new Map(), equipment = new Map(), periodSources = new Set();
    let excluded = 0, unreadable = 0, first = null, last = null;
    const files = [];
    // Newest first: a day links to the newest file that holds it.
    for (const item of [...imports].reverse()) {
      // A file without a readable time in the period adds nothing (its rows without a time count only when one
      // is in it): its rows are not read.
      const counted = head => head.readable && item.integrity !== "mismatch" && head.last >= start && head.first < end;
      const compact = this._head(item.id, epoch, counted);
      files.push({ id: item.id, sources: compact.sources });
      if (!compact.readable) { unreadable++; continue; }
      if (item.integrity === "mismatch") { excluded++; continue; }
      if (!counted(compact)) continue;
      const inPeriod = compact.rows.some(r => r.at >= start && r.at < end);
      for (const r of compact.rows) {
        const timed = Number.isFinite(r.at);
        // A row without a readable time still counts for its equipment when its file has rows in the period.
        if (timed ? !(r.at >= start && r.at < end) : !inPeriod) continue;
        const e = equipment.get(r.source) || { id: r.source, name: nameOf(r.source), total: 0, bad: 0 };
        e.total++; if (r.error) e.bad++;
        equipment.set(r.source, e);
        if (!timed) continue;
        periodSources.add(r.source);
        const day = siteDay(r.at, offset);
        first = first === null ? day : Math.min(first, day); last = last === null ? day : Math.max(last, day);
        const d = days.get(day) || { n: 0, k: 0, sources: new Set(), fileId: null, errorFileId: null };
        d.n++; d.sources.add(r.source);
        if (r.error) { d.k++; d.errorFileId ??= item.id; }
        d.fileId ??= item.id;
        days.set(day, d);
      }
    }
    // Equipment a past day should have: every one with rows in the period; with none yet, that of the newest readable file.
    let expected = [...periodSources];
    if (!expected.length) {
      for (const item of [...imports].reverse()) {
        if (item.integrity === "mismatch") continue;
        const head = this._head(item.id, epoch);
        if (head.readable && head.sources.length) { expected = head.sources.filter(Boolean); break; }
      }
    }
    expected.sort((x, y) => (names.get(x)?.order ?? Infinity) - (names.get(y)?.order ?? Infinity) || (x < y ? -1 : x > y ? 1 : 0));
    // The calendar shows the month of today when the period holds today, else the period's last month.
    const firstDay = siteDay(start, offset), lastDay = siteDay(end - 1, offset);
    const anchor = new Date(today >= firstDay && today <= lastDay ? today : lastDay);
    const year = anchor.getUTCFullYear(), month = anchor.getUTCMonth(), length = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    let calendar = null;
    if (expected.length) {
      const cells = [];
      for (let d = 1; d <= length; d++) {
        const day = Date.UTC(year, month, d), data = days.get(day);
        if (day < firstDay || day > lastDay || day > today) { cells.push({ d, state: "future" }); continue; }
        if (day === today && !data) { cells.push({ d, state: "today" }); continue; }
        const missing = day === today ? [] : expected.filter(code => !data?.sources.has(code));
        const k = data?.k || 0, state = missing.length ? "gap" : k ? "warn" : "ok";
        cells.push({ d, state, n: data?.n || 0, k, missing: missing.map(nameOf), fileId: (k ? data?.errorFileId : data?.fileId) || null });
      }
      calendar = { year, month, days: cells };
    }
    // The «now» card: the newest file with rows to fix.
    let issues = null;
    for (const item of [...imports].reverse()) {
      const head = this._head(item.id, epoch);
      if (!head.readable || !head.problemRows) continue;
      issues = { fileId: item.id, file: item.filename, rows: head.problemRows, lines: head.problems };
      break;
    }
    const sortedEquipment = [...equipment.values()].sort((x, y) => (names.get(x.id)?.order ?? Infinity) - (names.get(y.id)?.order ?? Infinity) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
    const limits = this._storedLimits(facility, period, periodId !== null, now);
    const answer = {
      facility_id: facility.id, reporting_utc_offset_minutes: offset, today: isoDay(today),
      period: { id: period.id, name: period.name, start_utc: period.start_utc, end_utc: period.end_utc },
      range: first === null ? null : { from: isoDay(first), to: isoDay(last) },
      calendar, equipment: sortedEquipment, issues, limits: limits.rows, files,
      limits_period: limits.period ? { id: limits.period.id, name: limits.period.name, start_utc: limits.period.start_utc, end_utc: limits.period.end_utc } : null,
      excluded_imports: excluded, unreadable_imports: unreadable, damaged_runs: limits.damaged,
      limits_stale: limits.stale > 0, stale_runs: limits.stale,
    };
    remember(this.answers, cacheKey, answer, ANSWER_LIMIT);
    return structuredClone(answer);
  }

  /**
   * Up to 30 readings before each asked row's time, of the same equipment and substance, from the site's
   * files loaded before this one (accepted rows only, newest file first for one instant). Read-only.
   */
  readingHistory(importId, rows) {
    if (typeof importId !== "string" || !ID.test(importId)) throw new Error("Импорт не найден");
    if (!Array.isArray(rows) || !rows.length || rows.length > HISTORY_ROWS_LIMIT || rows.some(r => !Number.isInteger(r) || r < 2 || r > ROW_LIMIT))
      throw new Error("Неверный запрос");
    const target = one(this.db, "SELECT id, facility_id FROM imports WHERE id=?", [importId]);
    if (!target) throw new Error("Импорт не найден");
    const epoch = this.store._epoch(), imports = this._imports(target.facility_id, epoch);
    const own = imports.find(i => i.id === importId), compact = this._compact(importId, epoch);
    const earlier = imports.filter(i => i.order < own.order && i.integrity !== "mismatch").reverse();
    const out = {};
    const wanted = [...new Set(rows)].map(row => compact.byRow.get(row)).filter(r => r && Number.isFinite(r.at));
    const pair = r => r.source + "\0" + r.indicator, keys = new Set(wanted.map(pair));
    // One pass over the earlier files: per equipment and substance, one reading per instant (the newest file's), in time order.
    const series = new Map([...keys].map(key => [key, new Map()]));
    const wantedSources = new Set(wanted.map(r => r.source)), latest = Math.max(...wanted.map(r => r.at));
    for (const item of earlier) {
      // A file without the equipment, or whose rows are all at or after the last asked time, gives no reading shown.
      const shown = head => head.readable && head.sources.some(source => wantedSources.has(source)) && head.first < latest;
      const prior = this._head(item.id, epoch, shown);
      if (!shown(prior)) continue;
      for (const r of prior.rows) {
        const readings = r.accepted && Number.isFinite(r.at) ? series.get(pair(r)) : null;
        if (readings && !readings.has(r.at)) readings.set(r.at, { file: item.filename, source_id: r.source, indicator: r.indicator, unit: r.unit, value: r.value, observed_at_utc: new Date(r.at).toISOString() });
      }
    }
    const sorted = new Map([...series].map(([key, readings]) => [key, [...readings].sort((x, y) => x[0] - y[0])]));
    for (const rec of wanted) {
      const list = sorted.get(pair(rec));
      let low = 0, high = list.length;
      while (low < high) { const mid = (low + high) >> 1; if (list[mid][0] < rec.at) low = mid + 1; else high = mid; }
      out[rec.row] = list.slice(Math.max(0, low - HISTORY_READINGS), low).map(([, reading]) => ({ ...reading }));
    }
    return out;
  }
}

module.exports = { HomeSummary, siteDay, HISTORY_READINGS, HISTORY_ROWS_LIMIT, FIRST_PROBLEMS };
