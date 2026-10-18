"use strict";
// End-to-end property of the screening history pre-filter (storage.cjs _historyCandidates / _screening):
// for random sequences of earlier imports, what an import is stored with (history baselines, cross-import
// lookup, findings, totals) equals an independent reference that reads ALL earlier imports of the facility.
//
// The reference is written here from docs/DATA_CONTRACT.md ("v4 screening", "v4 cross-import checks"):
// per source + indicator, median and MAD of the `history_max_values` most recent accepted values of earlier
// imports (accepted: not an error, not rejected, a finite mass >= 0; most recent by time, equal times in
// import order), and per source + indicator + UTC time of the file the first earlier accepted measurement.
// Findings come from the frozen v5 engine fed with that reference (the engine is the oracle; nothing of
// storage.cjs or import-history.cjs is used). The generator covers several sources/indicators/units, ties on
// time (also "...00Z" = "...00.000Z" = "+00:00"), fractional seconds, rejected and error rows, duplicates,
// corrections and confirmations of earlier imports, another facility with the same codes, refused files,
// reporting offsets, more values than history_max_values and damaged earlier imports (inputs: the import
// must be refused exactly when a damaged import can reach it; stored result columns only: no effect).
// Synthetic data only. Seed: IZDAR_PROPERTY_SEED (printed with every failure), cases: IZDAR_PROPERTY_CASES.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { LocalStore } = require("../src/storage.cjs");
const { CONTRACT, validateCsv } = require("../src/validation.cjs");
const { raw } = require("./helpers/import-guards.cjs");

const SEED = Number(process.env.IZDAR_PROPERTY_SEED || 20261018);
const CASES = Number(process.env.IZDAR_PROPERTY_CASES || 24);

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// ---- independent reference ----------------------------------------------------------------------------
const middle = values => {
  const sorted = [...values].sort((a, b) => a - b), half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
};
const accepted = r => r.quality !== "error" && r.status !== "rejected" && typeof r.value_kg === "number" && Number.isFinite(r.value_kg) && r.value_kg >= 0;
/**
 * priors: every earlier import of the facility, any order: { created_at, id, filename, records }.
 * keys: [source_id, indicator, observed_at_utc] of every row of the new file.
 */
function referenceHistory(priors, keys, limit, stats = {}) {
  const ordered = [...priors].sort((a, b) => a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const groups = new Set(keys.map(([s, i]) => s + "|" + i)), wanted = new Set(keys.map(k => k.join("|")));
  const values = new Map(), measurements = {};
  ordered.forEach((prior, position) => prior.records.forEach((r, index) => {
    if (!accepted(r)) return;
    const group = r.source_id + "|" + r.indicator, key = group + "|" + r.observed_at_utc;
    if (wanted.has(key) && !(key in measurements)) measurements[key] = { value_kg: r.value_kg, filename: prior.filename.slice(0, 255) };
    if (!groups.has(group)) return;
    if (!values.has(group)) values.set(group, []);
    values.get(group).push({ time: Date.parse(r.observed_at_utc), position, index, value: r.value_kg });
  }));
  const baselines = {};
  for (const [group, list] of values) {
    list.sort((a, b) => b.time - a.time || a.position - b.position || a.index - b.index);
    const recent = list.slice(0, limit).map(x => x.value), center = middle(recent);
    if (list.length > limit) stats.truncated = (stats.truncated || 0) + 1;
    if (list.length > limit && list[limit].time === list[limit - 1].time) stats.tieAtBound = (stats.tieAtBound || 0) + 1;
    if (center > 0) baselines[group] = { n: recent.length, median: center, mad: middle(recent.map(v => Math.abs(v - center))) };
  }
  return { baselines, measurements };
}

// ---- generator ------------------------------------------------------------------------------------------
const HEADER = ["observation_id", "facility_id", "source_id", "observed_at_utc", "indicator", "value", "unit", "status"];
const SOURCES = ["S1", "S2", "S10", "K-1"], INDICATORS = ["CO2", "SO2", "NOX"];
const FACTOR = { g: 0.001, kg: 1, t: 1000 };
const pad = n => String(n).padStart(2, "0");
/** [written stamp, canonical stamp or null for rows the engine refuses]. Few instants: many ties. */
function stamp(next, hours) {
  const roll = next();
  if (roll < 0.03) return ["1999-12-31T23:59:59Z", null]; // stale_timestamp
  if (roll < 0.05) return ["2099-01-01T00:00:00Z", null]; // future_timestamp
  if (roll < 0.07) return ["2026-09-01 00:00:00", null]; // invalid_timestamp
  const day = 1 + Math.floor(next() * 3), hour = Math.floor(next() * hours), ms = next() < 0.25 ? 500 : 0;
  const base = "2026-09-" + pad(day) + "T" + pad(hour) + ":00:00";
  const canonical = base + (ms ? ".500Z" : "Z");
  const form = next();
  const written = ms ? (form < 0.5 ? base + ".5Z" : base + ".500+00:00") : form < 0.4 ? base + "Z" : form < 0.7 ? base + "+00:00" : base + ".000Z";
  return [written, canonical];
}
/** [literal, unit] for a mass around `level` kg; occasionally a spike, a zero or an unreadable value. */
function value(next, level, delimiter) {
  const roll = next();
  if (roll < 0.04) return ["<0.001", "kg"];
  if (roll < 0.07) return ["н/обн", "kg"];
  if (roll < 0.09) return ["abc", "kg"];
  if (roll < 0.11) return ["-5", "kg"];
  let kg = roll < 0.16 ? 0 : roll < 0.22 ? level * 1000 : roll < 0.28 ? level * 4 : level * (0.6 + next() * 0.8);
  kg = Math.round(kg * 10) / 10;
  const unit = next() < 0.7 ? "kg" : next() < 0.5 ? "g" : "t";
  let literal = String(Math.round(kg / FACTOR[unit] * 1e4) / 1e4);
  const form = next();
  if (form < 0.15 && delimiter === ";") literal = literal.replace(".", ",");
  else if (form < 0.25) literal = "+" + literal;
  else if (form < 0.32 && !literal.includes("e")) literal = literal + "e0";
  return [literal, unit];
}
function generate(next, name, code, limit, hours = 4) {
  const delimiter = next() < 0.5 ? "," : ";";
  const sources = SOURCES.filter(() => next() < 0.45);
  if (!sources.length) sources.push(SOURCES[Math.floor(next() * SOURCES.length)]);
  // Above the history bound now and then, so the "most recent" selection and its ties matter.
  const count = next() < 0.2 ? limit + 2 + Math.floor(next() * 6) : 1 + Math.floor(next() * 8);
  const rows = [], keys = [];
  for (let r = 0; r < count; r++) {
    const source = sources[Math.floor(next() * sources.length)], indicator = INDICATORS[Math.floor(next() * (next() < 0.7 ? 1 : 3))];
    const [written, canonical] = stamp(next, hours), [literal, unit] = value(next, source === "S10" ? 0.5 : 10, delimiter);
    const status = next() < 0.1 ? (next() < 0.5 ? "rejected" : "Rejected") : next() < 0.2 ? "reviewed" : "raw";
    const cells = [name + "-" + r, code, next() < 0.15 ? " " + source + " " : source, written, next() < 0.15 ? indicator.toLowerCase() : indicator, literal, unit, status];
    rows.push(cells.map(cell => cell.includes(delimiter) ? '"' + cell + '"' : cell).join(delimiter));
    keys.push([source, indicator, canonical ?? written]);
  }
  const head = next() < 0.2 ? HEADER.map(h => h === "source_id" ? "Источник" : h) : HEADER;
  return { bytes: Buffer.from(head.join(delimiter) + "\r\n" + rows.join("\r\n") + "\r\n"), delimiter, usedSources: new Set(keys.map(k => k[0])) };
}

// ---- the property -------------------------------------------------------------------------------------------
async function runCase(caseSeed, stats) {
  const count = name => { stats[name] = (stats[name] || 0) + 1; };
  const next = rng(caseSeed), where = "seed " + caseSeed + " (IZDAR_PROPERTY_SEED=" + SEED + ")";
  // Few distinct instants in some cases: many equal times across imports (import order decides).
  const limit = [3, 5, 8][Math.floor(next() * 3)], hours = [1, 2, 4][Math.floor(next() * 3)];
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-href-"));
  const store = await LocalStore.open(folder);
  const original = CONTRACT.screening.history_max_values;
  // An ordinary configuration change: every import binds it in its contract snapshot.
  CONTRACT.screening.history_max_values = limit;
  try {
    const org = await store.addOrganization("Synthetic history property");
    const siteA = await store.addFacility(org.id, "PLANTA", "Synthetic A"), siteB = await store.addFacility(org.id, "PLANTB", "Synthetic B");
    const model = []; // stored imports of PLANTA: { id, created_at, filename, records, sources }
    let offset = 300, checked = 0;
    const steps = 6 + Math.floor(next() * 7);
    for (let step = 0; step < steps; step++) {
      if (next() < 0.15) { offset = [-120, 0, 300, 345, 840][Math.floor(next() * 5)]; await store.setReportingOffset(siteA.id, offset); }
      const other = next() < 0.2, name = "f" + step, file = generate(next, name, other ? "PLANTB" : "PLANTA", limit, hours);
      let bytes = file.bytes;
      // Files refused as a whole never reach the history.
      const refusal = next();
      if (refusal < 0.06) bytes = Buffer.concat([bytes, Buffer.from(["zz" + step, "PLANTZ", "S1", "2026-09-01T00:00:00Z", "CO2", "1", "kg", "raw"].join(file.delimiter) + "\r\n")]);
      else if (refusal < 0.1) bytes = Buffer.concat([bytes, Buffer.from(["zz" + step, "PLANTA", "S1", "2026-09-01T00:00:00Z", "CO2", "١", "kg", "raw"].join(file.delimiter) + "\r\n")]);
      const priors = model.map(m => ({ ...m }));
      let stored = null;
      try { stored = await store.importCsv(other ? siteB.id : siteA.id, name + ".csv", bytes); }
      catch (error) {
        assert.ok(refusal < 0.1, where + ": unexpected refusal of " + name + ": " + error.message);
        count("refused");
        continue;
      }
      assert.ok(refusal >= 0.1, where + ": file " + name + " should have been refused");
      if (other) { count("otherFacility"); continue; }
      // The reference reads the new file's keys as the engine normalizes them (trimmed source, upper-case indicator).
      const keys = stored.records.map(r => [r.source_id, r.indicator, r.observed_at_utc]);
      const expected = referenceHistory(priors, keys, limit, stats);
      if (Object.keys(expected.baselines).length) count("baselines");
      if (Object.keys(expected.measurements).length) count("measurements");
      const row = store.db.native.prepare("SELECT screening_options_json, created_at FROM imports WHERE id=?").get(stored.id);
      const screening = JSON.parse(row.screening_options_json);
      assert.deepEqual({ baselines: screening.history.baselines, measurements: screening.history.measurements }, expected, where + ": history of " + name);
      assert.equal(screening.reporting_utc_offset_minutes, offset, where);
      const oracle = validateCsv(bytes, name + ".csv", "PLANTA", null, row.created_at, { reporting_utc_offset_minutes: offset, history: expected });
      for (const part of ["records", "issues", "totals", "timeline", "summary"]) assert.deepEqual(stored[part], oracle[part], where + ": " + part + " of " + name);
      model.push({ id: stored.id, created_at: stored.created_at, filename: name + ".csv", records: stored.records, sources: new Set(stored.records.map(r => r.source_id)) });
      checked++;
      // Corrections and confirmations of an earlier import change what later imports see.
      if (model.length && next() < 0.45) {
        const target = model[Math.floor(next() * model.length)], detail = store.getImport(target.id);
        const confirmable = detail.issues.filter(i => detail.confirmable_codes.includes(i.code));
        try {
          if (confirmable.length && next() < 0.5) { await store.remediateRow(target.id, confirmable[0].row, "confirm", "", "Synthetic confirmation"); count("confirmed"); }
          else {
            const pick = detail.records[Math.floor(next() * detail.records.length)];
            const literal = ["7.5", "0", "12000", "9,25", "+3", "4e1"][Math.floor(next() * 6)];
            if (pick && pick.value !== literal) { await store.remediateRow(target.id, pick.row, "replace", literal, "Synthetic correction"); count("corrected"); }
          }
        } catch (error) { assert.match(error.message, /допустимым числом|Подтвердить/, where + ": correction refused: " + error.message); }
        target.records = store.getImport(target.id).records;
      }
    }
    // Finally an earlier import is damaged behind the application, and one more file arrives.
    if (model.length && next() < 0.7) {
      const victim = model[Math.floor(next() * model.length)], inputs = next() < 0.6;
      const before = model.map(m => ({ ...m }));
      raw(store, db => inputs
        ? db.run("UPDATE imports SET original_csv=? WHERE id=?", [Buffer.from(store.db.native.prepare("SELECT original_csv FROM imports WHERE id=?").get(victim.id).original_csv.toString("utf8").replace(/,(\d)/, ",9$1").replace(/;(\d)/, ";9$1")), victim.id])
        : db.run("UPDATE imports SET records_json=? WHERE id=?", [JSON.stringify(victim.records.map(r => typeof r.value_kg === "number" ? { ...r, value_kg: r.value_kg + 1 } : r)), victim.id]));
      const file = generate(next, "last", "PLANTA", limit, hours);
      // Damaged inputs also reach every later import sharing a source with the damaged one (its history
      // snapshot no longer rebuilds); any of them sharing a source with the new file stops it.
      const shares = (a, b) => [...a].some(s => b.has(s));
      const reach = inputs ? before.filter(m => m.id === victim.id || (m.created_at > victim.created_at && shares(victim.sources, m.sources))) : [];
      const blocked = reach.some(m => shares(m.sources, file.usedSources));
      let stored = null, failure = null;
      try { stored = await store.importCsv(siteA.id, "last.csv", file.bytes); } catch (error) { failure = error; }
      count(blocked ? "blocked" : inputs ? "damagedOutOfReach" : "resultColumnDamaged");
      if (blocked) assert.match(String(failure?.message), /История площадки не прошла проверку/, where + ": a damaged import within reach was left out");
      else {
        assert.equal(failure, null, where + ": refused although no damaged import can reach it: " + failure?.message);
        const keys = stored.records.map(r => [r.source_id, r.indicator, r.observed_at_utc]);
        const expected = referenceHistory(before, keys, limit, stats);
        const row = store.db.native.prepare("SELECT screening_options_json, created_at FROM imports WHERE id=?").get(stored.id);
        const screening = JSON.parse(row.screening_options_json);
        assert.deepEqual({ baselines: screening.history.baselines, measurements: screening.history.measurements }, expected, where + ": history after damage");
        const oracle = validateCsv(file.bytes, "last.csv", "PLANTA", null, row.created_at, { reporting_utc_offset_minutes: offset, history: expected });
        assert.deepEqual(stored.issues, oracle.issues, where + ": findings after damage");
      }
    }
    return checked;
  } finally {
    CONTRACT.screening.history_max_values = original;
    await store.close();
    await fs.rm(folder, { recursive: true, force: true });
  }
}

test("stored screening history and findings equal a reference over every earlier import (seeded)", async () => {
  let checked = 0;
  const stats = {};
  for (let i = 0; i < CASES; i++) checked += await runCase(SEED + i * 7919, stats);
  // The generator must reach every situation the property is about (not just pass vacuously).
  assert.ok(checked >= CASES * 2, "enough imports were compared: " + checked);
  if (process.env.IZDAR_PROPERTY_STATS) console.log(JSON.stringify({ checked, ...stats }));
  if (CASES >= 24) for (const name of ["baselines", "measurements", "truncated", "tieAtBound", "refused", "otherFacility", "confirmed", "corrected", "blocked", "damagedOutOfReach", "resultColumnDamaged"])
    assert.ok(stats[name] > 0, "the generator never produced: " + name + " " + JSON.stringify(stats));
});
