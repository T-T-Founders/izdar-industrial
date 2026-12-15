"use strict";
// Review finding 3 and 4: stored results of earlier imports must not poison later screening, and a
// screen must never show changed numbers without saying so.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { LocalStore } = require("../src/storage.cjs");
const { inputSeal } = require("../src/import-integrity-schema-v16.cjs");
const { raw, unguard } = require("./helpers/import-guards.cjs");

const HEAD = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n";
const at = (day, h) => "2026-10-" + String(day).padStart(2, "0") + "T" + String(h).padStart(2, "0") + ":00:00Z";
const day = (d, scale = 1, prefix = "d" + d + "-") => Buffer.from(HEAD + Array.from({ length: 24 }, (_, h) =>
  [prefix + h, "PLANTA", "S1", at(d, h), "CO2", ((5 + 0.3 * Math.sin(h * 1.3 + d)) * scale).toFixed(3), "kg", "raw"].join(",")).join("\n") + "\n");

async function withStore(t, fn) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-history-"));
  const store = await LocalStore.open(folder);
  t.after(async () => { await store.close(); await fs.rm(folder, { recursive: true, force: true }); });
  const org = await store.addOrganization("Synthetic history"), site = await store.addFacility(org.id, "PLANTA", "Synthetic site");
  return fn(store, site, folder);
}
const get = (store, id) => store.db.native.prepare("SELECT * FROM imports WHERE id=?").get(id);
const scaleStoredRecords = (store, id, factor) => raw(store, db => {
  const records = JSON.parse(get(store, id).records_json).map(r => typeof r.value_kg === "number" ? { ...r, value_kg: r.value_kg * factor } : r);
  db.run("UPDATE imports SET records_json=? WHERE id=?", [JSON.stringify(records), id]);
});

test("a failed replay and an unreadable result cannot verify each other", async t => withStore(t, async (store, site) => {
  const first = await store.importCsv(site.id, "day1.csv", day(1));
  // Simulate a damaged result AND a replay engine that fails to return its result.
  raw(store, db => db.run("UPDATE imports SET timeline_json=? WHERE id=?", ["[", first.id]));
  store._replayRow = () => { throw Error("synthetic replay failure"); };
  const verdict = store.verifyImport(first.id);
  assert.equal(verdict.status, "mismatch");
  for (const field of ["summary", "records", "issues", "totals", "timeline"]) assert.equal(verdict.checks[field], false, field);
  assert.equal(store.imports(site.id)[0].integrity.status, "mismatch");
}));

test("cold replay reads the fingerprint once, without building a second detail card", async t => withStore(t, async (store, site) => {
  const first = await store.importCsv(site.id, "day1.csv", day(1));
  store._localCache.clear(); store._fingerprintCache.clear(); store._integrityCache.clear();
  let reads = 0, cards = 0;
  const fingerprint = store._fingerprint.bind(store), detail = store._importDetail.bind(store);
  store._fingerprint = (...args) => { reads++; return fingerprint(...args); };
  store._importDetail = (...args) => { cards++; return detail(...args); };
  assert.equal(store.verifyImport(first.id).status, "verified");
  assert.equal(reads, 1);
  assert.equal(cards, 0);
  const reopened = store.getImport(first.id);
  assert.equal(cards, 1);
  assert.deepEqual(reopened.records, first.records);
}));

test("replay accepts differently formatted JSON, never a truncated column", async t => withStore(t, async (store, site) => {
  const first = await store.importCsv(site.id, "day1.csv", day(1));
  const pretty = JSON.stringify(first.records, null, 2);
  raw(store, db => db.run("UPDATE imports SET records_json=? WHERE id=?", [pretty, first.id]));
  assert.equal(store.verifyImport(first.id).status, "verified");
  assert.deepEqual(store.getImport(first.id).records, first.records);
  raw(store, db => db.run("UPDATE imports SET records_json=? WHERE id=?", [pretty.slice(0, -1), first.id]));
  const broken = store.verifyImport(first.id);
  assert.equal(broken.status, "mismatch");
  assert.equal(broken.checks.records, false);
  assert.throws(() => store.getImport(first.id), /повреждены/);
}));

test("stored results multiplied by 1000 do not hide a 1000x file: history is rebuilt from the inputs", async t => withStore(t, async (store, site) => {
  const first = await store.importCsv(site.id, "day1.csv", day(1));
  scaleStoredRecords(store, first.id, 1000);
  // The poisoned import is flagged, and its numbers are served with the verdict.
  const shown = store.getImport(first.id);
  assert.equal(shown.integrity.status, "mismatch");
  assert.ok(shown.integrity.failed.includes("records"));
  assert.equal(store.verifyImport(first.id).checks.records, false);
  // The next file is in the wrong unit (5000 kg instead of 5 kg): still caught against the real history.
  const wrong = await store.importCsv(site.id, "day2.csv", day(2, 1000));
  assert.equal(wrong.issues.filter(i => i.code === "scale_suspect").length, 24);
  const snapshot = JSON.parse(get(store, wrong.id).screening_options_json);
  assert.ok(Math.abs(snapshot.history.baselines["S1|CO2"].median - 5) < 0.5, "the baseline is the real ~5 kg, not 5000");
  assert.equal(wrong.integrity.status, "verified");
  assert.equal(store.verifyImport(wrong.id).checks.history, true);
}));

test("history that cannot be rebuilt from stored inputs stops the import explicitly", async t => withStore(t, async (store, site) => {
  const first = await store.importCsv(site.id, "day1.csv", day(1));
  const count = () => store.db.native.prepare("SELECT count(*) c FROM imports").get().c;
  // The original bytes no longer match their hash: nothing derived from that import can be trusted.
  raw(store, db => db.run("UPDATE imports SET original_csv=? WHERE id=?", [day(1, 1000), first.id]));
  await assert.rejects(store.importCsv(site.id, "day2.csv", day(2)), /История площадки не прошла проверку целостности: day1\.csv/);
  assert.equal(count(), 1, "nothing was stored");
  await assert.rejects(store.importMapped(site.id, "j.csv", Buffer.from("Источник;Дата;Вещество;Значение;Ед. изм.\r\nS1;01.10.2026 08:00;CO2;1;кг\r\n"),
    { ...store.previewIntake(site.id, "j.csv", Buffer.from("Источник;Дата;Вещество;Значение;Ед. изм.\r\nS1;01.10.2026 08:00;CO2;1;кг\r\n")).mapping, utc_offset_minutes: 300 }), /История площадки/);
  // Another site is not affected.
  const org = store.organizations()[0], other = await store.addFacility(org.id, "PLANTB", "Other site");
  const ok = await store.importCsv(other.id, "b.csv", Buffer.from(HEAD + "a,PLANTB,S1,2026-10-01T08:00:00Z,CO2,5,kg,raw\n"));
  assert.equal(ok.integrity.status, "verified");
}));

test("the screening snapshot is reproducible from the earlier imports it names, even after they are corrected", async t => withStore(t, async (store, site) => {
  const first = await store.importCsv(site.id, "day1.csv", day(1));
  const second = await store.importCsv(site.id, "day2.csv", day(2));
  assert.equal(store.verifyImport(second.id).checks.history, true);
  // The earlier import is corrected afterwards: the later one still names the state it used.
  await store.remediateRow(first.id, 2, "replace", "9.5", "Synthetic late correction");
  assert.equal(store.verifyImport(second.id).status, "verified");
  assert.equal(store.verifyImport(first.id).status, "verified");
  // Edits to the snapshot are caught even when the seal is recomputed to match (an informed edit).
  const edit = (id, change) => raw(store, db => {
    const row = get(store, id), snapshot = JSON.parse(row.screening_options_json);
    change(snapshot);
    const next = { ...row, screening_options_json: JSON.stringify(snapshot) };
    db.run("UPDATE imports SET screening_options_json=?, input_seal=? WHERE id=?", [next.screening_options_json, inputSeal(next), id]);
  });
  const original = get(store, second.id).screening_options_json;
  const restore = () => raw(store, db => { const row = get(store, second.id); db.run("UPDATE imports SET screening_options_json=?, input_seal=? WHERE id=?", [original, inputSeal({ ...row, screening_options_json: original }), second.id]); });
  edit(second.id, s => { s.history.baselines["S1|CO2"].median *= 1000; });
  assert.deepEqual([store.verifyImport(second.id).checks.inputs, store.verifyImport(second.id).checks.history], [true, false]);
  restore();
  assert.equal(store.verifyImport(second.id).status, "verified");
  edit(second.id, s => { s.history.sources = []; });
  assert.equal(store.verifyImport(second.id).checks.history, false, "a dropped source list is not legacy");
  restore();
  edit(second.id, s => { s.history.sources[0].sha256 = "0".repeat(64); });
  assert.equal(store.verifyImport(second.id).checks.history, false);
  restore();
  edit(second.id, s => { delete s.history.sources; });
  assert.equal(store.verifyImport(second.id).checks.history, false, "only imports recorded as made before schema 16 may have no source list");
  restore();
  assert.equal(store.verifyImport(second.id).status, "verified");
}));

test("getImport carries the integrity state; the list shows broken inputs without a replay", async t => withStore(t, async (store, site) => {
  const a = await store.importCsv(site.id, "day1.csv", day(1));
  const b = await store.importCsv(site.id, "day2.csv", day(2));
  // Cold start: nothing verified in this session yet. Intact imports read "unchecked", never "mismatch".
  store._integrityCache?.clear(); store._localCache?.clear();
  const cold = store.imports(site.id);
  assert.deepEqual(cold.map(i => i.integrity), [b, a].map(() => ({ status: "unchecked", level: "quick", failed: [] })));
  assert.deepEqual(store.getImport(a.id).integrity, { status: "verified", level: "full", failed: [] });
  // The full verdict reaches the list; the other import stays "unchecked" until it is replayed.
  const warm = Object.fromEntries(store.imports(site.id).map(i => [i.id, i.integrity.status]));
  assert.deepEqual(warm, { [a.id]: "verified", [b.id]: "unchecked" });
  // Changed numbers: the detail says so as soon as it is read; the same connection's raw write invalidates the cached verdict.
  scaleStoredRecords(store, a.id, 1000);
  const shown = store.getImport(a.id);
  assert.equal(shown.integrity.status, "mismatch");
  assert.deepEqual(shown.integrity.failed.sort(), ["records", "timeline", "totals"].filter(name => shown.integrity.failed.includes(name)).sort());
  assert.equal(store.getImport(b.id).integrity.status, "verified");
  // Changed bytes: visible in the list at once.
  raw(store, db => db.run("UPDATE imports SET original_csv=? WHERE id=?", [Buffer.from("tampered"), b.id]));
  const list = store.imports(site.id);
  assert.equal(list.find(i => i.id === b.id).integrity.status, "mismatch");
  assert.ok(list.find(i => i.id === b.id).integrity.failed.includes("file_sha256"));
  assert.equal(list.find(i => i.id === a.id).integrity.status, "mismatch", "the full verdict reached the list");
  // A damaged row never reads as verified.
  raw(store, db => db.run("UPDATE imports SET records_json='{oops' WHERE id=?", [b.id]));
  assert.throws(() => store.getImport(b.id), /повреждены/);
}));

test("the full verdict is reused until something in the database changes", async t => withStore(t, async (store, site) => {
  const a = await store.importCsv(site.id, "day1.csv", day(1));
  let replays = 0;
  const original = store._verifyLocal;
  store._verifyLocal = function(...args) { replays++; return original.apply(this, args); };
  store.getImport(a.id); store.getImport(a.id); store.verifyImport(a.id); store.imports(site.id);
  assert.ok(replays <= 1, "replays: " + replays);
  await store.importCsv(site.id, "day2.csv", day(2));
  store.getImport(a.id);
  assert.ok(replays <= 1, "an unchanged import is not replayed again after an unrelated write: " + replays);
}));

test("a second connection's edit is noticed by the next read", async t => withStore(t, async (store, site, folder) => {
  const a = await store.importCsv(site.id, "day1.csv", day(1));
  assert.equal(store.getImport(a.id).integrity.status, "verified");
  const { DatabaseSync } = require("node:sqlite");
  const other = new DatabaseSync(path.join(folder, "izdar-data.sqlite"));
  other.exec("DROP TRIGGER imports_inputs_immutable; DROP TRIGGER imports_results_follow_ledger;");
  other.prepare("UPDATE imports SET totals_json=? WHERE id=?").run(JSON.stringify([{ indicator: "CO2", total_kg: 5000, count: 24 }]), a.id);
  other.close();
  const shown = store.getImport(a.id);
  assert.equal(shown.integrity.status, "mismatch");
  assert.ok(shown.integrity.failed.includes("totals"));
  void unguard;
}));

// Review findings 3-6: only imports sharing a source feed (and can block) a history; caches follow
// what a verdict read, not every write to the database.
const other = (d, source = "S9") => Buffer.from(day(d).toString().replace(/,S1,/g, "," + source + ",").replace(/d(\d+)-/g, source + "-d$1-"));

test("a damaged import of another source neither stops an import nor cascades into later verdicts", async t => withStore(t, async (store, site) => {
  const foreign = await store.importCsv(site.id, "s9.csv", other(1));
  const first = await store.importCsv(site.id, "day1.csv", day(1));
  raw(store, db => db.run("UPDATE imports SET original_csv=? WHERE id=?", [other(1, "S8"), foreign.id]));
  assert.equal(store.verifyImport(foreign.id).status, "mismatch");
  const second = await store.importCsv(site.id, "day2.csv", day(2));
  assert.deepEqual(JSON.parse(get(store, second.id).screening_options_json).history.sources.map(s => s.id), [first.id]);
  assert.equal(store.verifyImport(second.id).status, "verified");
  assert.equal(store.verifyImport(first.id).status, "verified");
  // The damaged import still blocks a file of its own source.
  await assert.rejects(store.importCsv(site.id, "s9-day2.csv", other(2)), /История площадки не прошла проверку целостности: s9\.csv/);
  // A history recorded before the source filter (every earlier import) is not failed by the unrelated damage.
  raw(store, db => {
    const row = get(store, second.id), snapshot = JSON.parse(row.screening_options_json);
    snapshot.history.sources.unshift({ id: foreign.id, head: "0".repeat(64), sha256: "0".repeat(64) });
    const next = { ...row, screening_options_json: JSON.stringify(snapshot) };
    db.run("UPDATE imports SET screening_options_json=?, input_seal=? WHERE id=?", [next.screening_options_json, inputSeal(next), second.id]);
  });
  assert.equal(store.verifyImport(second.id).checks.history, true);
  // A same-source import left out of the recorded history is still caught.
  raw(store, db => {
    const row = get(store, second.id), snapshot = JSON.parse(row.screening_options_json);
    snapshot.history.sources = snapshot.history.sources.filter(s => s.id !== first.id);
    const next = { ...row, screening_options_json: JSON.stringify(snapshot) };
    db.run("UPDATE imports SET screening_options_json=?, input_seal=? WHERE id=?", [next.screening_options_json, inputSeal(next), second.id]);
  });
  assert.equal(store.verifyImport(second.id).checks.history, false);
}));

test("a stored result column alone cannot hide a same-source import from the history check", async t => withStore(t, async (store, site) => {
  const first = await store.importCsv(site.id, "day1.csv", day(1));
  // The stored records no longer name S1, but the stored file still does: the import is still a candidate.
  raw(store, db => db.run("UPDATE imports SET records_json=? WHERE id=?", [get(store, first.id).records_json.replace(/"source_id":"S1"/g, '"source_id":"S7"'), first.id]));
  const second = await store.importCsv(site.id, "day2.csv", day(2));
  assert.deepEqual(JSON.parse(get(store, second.id).screening_options_json).history.sources.map(s => s.id), [first.id]);
  assert.equal(store.verifyImport(second.id).checks.history, true);
}));

test("screening replays only earlier imports that share a source", async t => withStore(t, async (store, site) => {
  const foreign = [];
  for (let d = 1; d <= 3; d++) foreign.push((await store.importCsv(site.id, "s9-" + d + ".csv", other(d))).id);
  const first = await store.importCsv(site.id, "day1.csv", day(1));
  store._localCache.clear(); store._integrityCache.clear(); store._fingerprintCache.clear();
  const replayed = [];
  const original = store._verifyLocal;
  store._verifyLocal = function(row, ...rest) { replayed.push(row.id); return original.call(this, row, ...rest); };
  const second = await store.importCsv(site.id, "day2.csv", day(2));
  assert.equal(second.integrity.status, "verified");
  assert.deepEqual(replayed.filter(id => foreign.includes(id)), [], "no import of S9 was replayed");
  assert.ok(replayed.includes(first.id));
}));

test("the list hashes each import once per state of that import and replays nothing", async t => withStore(t, async (store, site) => {
  const first = await store.importCsv(site.id, "day1.csv", day(1));
  await store.importCsv(site.id, "day2.csv", day(2));
  let hashed = 0, replays = 0;
  const fingerprint = store._fingerprint, verify = store._verifyLocal;
  store._fingerprint = function(...args) { hashed++; return fingerprint.apply(this, args); };
  store._verifyLocal = function(...args) { replays++; return verify.apply(this, args); };
  store._fingerprintCache?.clear(); store._integrityCache?.clear();
  store.imports(site.id);
  assert.equal(hashed, 2);
  store.imports(site.id); store.imports();
  assert.equal(hashed, 2, "an unchanged database is not hashed again");
  await store.setReportingOffset(site.id, 360);
  store.imports(site.id);
  assert.equal(hashed, 2, "a write that changes no import (schema-17 revision counters) hashes nothing again");
  // A raw edit of one import is never missed: that import alone is hashed again and shows the damage.
  raw(store, db => db.run("UPDATE imports SET original_csv=? WHERE id=?", [day(1, 1000), first.id]));
  const listed = store.imports(site.id);
  assert.ok(hashed >= 3, "the edited import is hashed again");
  assert.equal(listed.find(i => i.id === first.id).integrity.status, "mismatch");
  assert.equal(replays, 0);
}));

test("an unrelated write keeps a full verdict without a replay; a change it read does not", async t => withStore(t, async (store, site) => {
  const first = await store.importCsv(site.id, "day1.csv", day(1));
  const second = await store.importCsv(site.id, "day2.csv", day(2));
  assert.equal(store.getImport(second.id).integrity.status, "verified");
  let rebuilt = 0;
  const history = store._historyReproducible;
  store._historyReproducible = function(...args) { rebuilt++; return history.apply(this, args); };
  // Settings, another site and its import: nothing the verdict of `second` read.
  await store.setReportingOffset(site.id, 360);
  const org = store.organizations()[0], plantB = await store.addFacility(org.id, "PLANTB", "Other site");
  await store.importCsv(plantB.id, "b.csv", Buffer.from(HEAD + "a,PLANTB,S1,2026-10-01T08:00:00Z,CO2,5,kg,raw\n"));
  await store.importCsv(site.id, "s9.csv", other(1));
  rebuilt = 0; // (each new import verified its own history)
  assert.deepEqual(store.getImport(second.id).integrity, { status: "verified", level: "full", failed: [] });
  assert.equal(rebuilt, 0, "the verdict was reused");
  // The earlier import the history names is corrected: the verdict is rebuilt (and still holds).
  await store.remediateRow(first.id, 2, "replace", "9.5", "Synthetic late correction");
  rebuilt = 0;
  assert.equal(store.getImport(second.id).integrity.status, "verified");
  assert.equal(rebuilt, 1);
  // A raw edit of the history snapshot is caught at once.
  raw(store, db => db.run("UPDATE imports SET screening_options_json=? WHERE id=?", ["{}", second.id]));
  assert.equal(store.getImport(second.id).integrity.status, "mismatch");
}));

test("a long history checks each named dependency once per screening transaction", async t => withStore(t, async (store, site) => {
  const count = 18;
  for (let i = 1; i <= count; i++) await store.importCsv(site.id, "day-" + i + ".csv", day(i));
  const all = store.db.all.bind(store.db);
  const queries = [];
  store.db.all = (statement, params) => {
    if (statement === "SELECT 1 AS x FROM imports WHERE id=?") queries.push(params[0]);
    return all(statement, params);
  };
  const latest = await store.importCsv(site.id, "new.csv", day(count + 1));
  // The write checks the history and the return value verifies the new import.
  // The 18 earlier files share dependencies; reading every name from every
  // snapshot separately would already take 153 lookups in just the first pass.
  t.diagnostic(queries.length + " dependency lookups for " + count + " prior imports");
  assert.ok(queries.length <= count * 2, queries.length + " dependency lookups for " + count + " prior imports");
  assert.equal(store.verifyImport(latest.id).status, "verified");
}));
