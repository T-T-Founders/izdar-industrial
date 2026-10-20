"use strict";
// Schema 17 source index (import-index-schema-v17.cjs): it answers the history pre-filter only for imports whose
// stored input, seal, records and index rows are those it was built from; any other import is read and decided as
// before the index existed (_scanCandidate). Synthetic data only.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { LocalStore } = require("../src/storage.cjs");
const { scanImport, importIndexIntact } = require("../src/import-index-schema-v17.cjs");
const { sourceIds } = require("../src/value-literals.cjs");
const { raw, downgradeToV15 } = require("./helpers/import-guards.cjs");

const HEAD = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n";
const file = (day, sources) => Buffer.from(HEAD + sources.flatMap((source, s) => Array.from({ length: 6 }, (_, h) =>
  ["d" + day + "-" + s + "-" + h, "PLANTA", source, "2026-10-0" + day + "T0" + h + ":00:00Z", s % 2 ? "SO2" : "CO2", (5 + h * 0.1).toFixed(2), "kg", "raw"].join(","))).join("\n") + "\n");
const ids = list => list.map(c => c.id).sort();
const valid = code => /^[A-Za-z0-9_-]{1,64}$/.test(code);

async function withStore(t, fn) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-index-"));
  let store = await LocalStore.open(folder);
  t.after(async () => { await store?.close(); await fs.rm(folder, { recursive: true, force: true }); });
  const org = await store.addOrganization("Synthetic index"), site = await store.addFacility(org.id, "PLANTA", "Synthetic site");
  return fn(store, site, folder, async () => { await store.close(); store = await LocalStore.open(folder); return store; });
}

test("every import is indexed in its own transaction, with the codes of its records and its input", async t => withStore(t, async (store, site) => {
  const a = await store.importCsv(site.id, "a.csv", file(1, ["S1", "S2"]));
  const rows = store.db.native.prepare("SELECT origin, source_id, indicator FROM import_sources WHERE import_id=? ORDER BY origin, source_id, indicator").all(a.id).map(r => ({ ...r }));
  assert.deepEqual(rows, [
    { origin: "input", source_id: "S1", indicator: "" }, { origin: "input", source_id: "S2", indicator: "" },
    { origin: "records", source_id: "S1", indicator: "CO2" }, { origin: "records", source_id: "S2", indicator: "SO2" }]);
  const stored = store.db.native.prepare("SELECT * FROM imports WHERE id=?").get(a.id);
  const scan = store.db.native.prepare("SELECT input_sha256, input_readable, rows_sha256 FROM import_source_scans WHERE import_id=?").get(a.id);
  const expected = scanImport(stored, valid, sourceIds);
  assert.deepEqual({ ...scan }, { input_sha256: expected.input_sha256, input_readable: 1, rows_sha256: expected.rows_sha256 });
  assert.deepEqual([...store._indexedSources(a.id)].sort(), ["S1", "S2"]);
  // Append-only, like the ledger.
  assert.throws(() => store.db.run("DELETE FROM import_sources WHERE import_id=?", [a.id]), /append-only/);
  assert.throws(() => store.db.run("UPDATE import_source_scans SET input_readable=0"), /append-only/);
  assert.throws(() => store.db.run("DELETE FROM import_revisions"), /only move forward/);
  // A refused file leaves no index rows behind.
  await assert.rejects(store.importCsv(site.id, "a-again.csv", file(1, ["S1", "S2"])), /уже сохранён/);
  assert.equal(store.db.native.prepare("SELECT count(*) c FROM import_source_scans").get().c, 1);
}));

test("the index answers exactly as the stored imports do, and never for an import changed behind it", async t => withStore(t, async (store, site) => {
  const a = await store.importCsv(site.id, "a.csv", file(1, ["S1"]));
  const b = await store.importCsv(site.id, "b.csv", file(2, ["S2", "S3"]));
  const c = await store.importCsv(site.id, "c.csv", file(3, ["S3"]));
  assert.deepEqual(ids(store._historyCandidates(site.id, ["S1"])), [a.id]);
  assert.deepEqual(ids(store._historyCandidates(site.id, ["S3"])), [b.id, c.id].sort());
  assert.deepEqual(ids(store._historyCandidates(site.id, ["S9"])), []);
  // Stored records that name another code (the input still holds S1 only): a candidate for it, as before the index.
  raw(store, db => db.run("UPDATE imports SET records_json=? WHERE id=?",
    [db.native.prepare("SELECT records_json FROM imports WHERE id=?").get(a.id).records_json.replace('"source_id":"S1"', '"source_id":"S9"'), a.id]));
  assert.equal(store._indexedSources(a.id), null, "changed records: the index does not answer");
  assert.deepEqual(ids(store._historyCandidates(site.id, ["S9"])), [a.id]);
  assert.deepEqual(ids(store._historyCandidates(site.id, ["S1"])), [a.id], "the input still holds S1");
  // An input rewritten behind the hash: read as stored now.
  raw(store, db => db.run("UPDATE imports SET original_csv=? WHERE id=?", [file(2, ["S7"]), b.id]));
  assert.equal(store._indexedSources(b.id), null, "changed input: the index does not answer");
  assert.deepEqual(ids(store._historyCandidates(site.id, ["S7"])), [b.id]);
  assert.deepEqual(ids(store._historyCandidates(site.id, ["S2"])), [b.id], "its records still name S2");
  // An index row added behind the application: the scan no longer covers the rows, so it is not used.
  raw(store, db => db.run("INSERT INTO import_sources(import_id,origin,source_id,indicator) VALUES(?,?,?,?)", [c.id, "input", "S8", ""]));
  assert.equal(store._indexedSources(c.id), null, "an added index row: the index does not answer");
  assert.deepEqual(ids(store._historyCandidates(site.id, ["S8"])), []);
  assert.deepEqual(ids(store._historyCandidates(site.id, ["S3"])), [b.id, c.id].sort());
}));

test("schema 17 is built for the imports of an older file, and a broken index refuses the open", async t => withStore(t, async (store, site, folder, reopen) => {
  const a = await store.importCsv(site.id, "a.csv", file(1, ["S1", "K-2"]));
  const before = store.db.native.prepare("SELECT origin, source_id, indicator FROM import_sources ORDER BY rowid").all().map(r => ({ ...r }));
  downgradeToV15(store);
  store = await reopen();
  assert.equal(store.db.native.prepare("PRAGMA user_version").get().user_version, 19);
  assert.deepEqual(store.db.native.prepare("SELECT origin, source_id, indicator FROM import_sources ORDER BY origin, source_id, indicator").all().map(r => ({ ...r })),
    [...before].sort((x, y) => (x.origin + x.source_id + x.indicator < y.origin + y.source_id + y.indicator ? -1 : 1)));
  assert.equal(store.verifyImport(a.id).status, "verified");
  assert.deepEqual([...store._indexedSources(a.id)].sort(), ["K-2", "S1"]);
  assert.ok(importIndexIntact(store.db));
  store.db.run("DROP TRIGGER import_sources_no_delete");
  assert.equal(importIndexIntact(store.db), false);
  assert.equal(store._indexReady(), false, "a schema change is noticed in the open session");
  await store.close();
  await assert.rejects(LocalStore.open(folder), /указателя импортов/);
  store = null;
}));
