"use strict";
// Every released Desktop schema (1-16) upgrades on open without changing what its imports mean.
// The fixtures were written by the storage code of each schema (scripts/historical-fixtures.cjs);
// "before" is read from the old file with plain SQL and node:crypto, never through LocalStore.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const { LocalStore, SCHEMA_VERSION } = require("../src/storage.cjs");
const { unguard, reguard } = require("./helpers/import-guards.cjs");
const data = require("./helpers/historical-data.cjs");

const FIXTURES = path.join(__dirname, "fixtures/historical");
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
// The schema-16 input seal as import-integrity-schema-v16.cjs documents it, written out here.
const SEALED = ["id", "facility_id", "filename", "sha256", "created_at", "limit_profile_json", "validation_ruleset", "canonical_sha256",
  "source_format", "conversion_version", "contract_sha256", "intake_mapping_json", "screening_options_json", "source_rows_json"];
const seal = row => sha(JSON.stringify(SEALED.map(key => row[key] ?? null)));
// Remediation event digest: insertion-order JSON before "hash_version", sorted keys with it.
function eventHash({ hash, ...fields }) {
  const canonical = fields.hash_version === "sorted-json-v1" ? Object.fromEntries(Object.keys(fields).sort().map(k => [k, fields[k]])) : fields;
  return sha(JSON.stringify(canonical));
}

async function folder(t, prefix) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}
const tables = db => db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(r => r.name);
const columns = (db, table) => db.prepare(`PRAGMA table_info("${table}")`).all().map(c => c.name);
/** Every row of every table, as [columns, sorted rows] (BLOBs as hex). */
function state(db, only = null) {
  const out = {};
  for (const table of only ? Object.keys(only) : tables(db)) {
    const names = only ? only[table][0] : columns(db, table);
    const rows = db.prepare(`SELECT ${names.map(n => `"${n}"`).join(",")} FROM "${table}"`).all()
      .map(r => names.map(n => r[n] instanceof Uint8Array ? "x:" + Buffer.from(r[n]).toString("hex") : r[n]));
    out[table] = [names, rows.map(r => JSON.stringify(r)).sort()];
  }
  return out;
}
function ledger(db, id) {
  if (!tables(db).includes("row_remediations")) return [];
  return db.prepare("SELECT sequence, payload_json FROM row_remediations WHERE import_id=? ORDER BY sequence").all(id).map(r => {
    const event = JSON.parse(r.payload_json);
    assert.equal(event.sequence, r.sequence);
    return event;
  });
}
function assertLedger(events, head, source, id) {
  let previous = "0".repeat(64);
  events.forEach((event, index) => {
    assert.equal(event.sequence, index + 1); assert.equal(event.import_id, id); assert.equal(event.source_sha256, source);
    assert.equal(event.previous_hash, previous); assert.equal(event.hash, eventHash(event));
    previous = event.hash;
  });
  assert.equal(previous, head || "0".repeat(64));
}
/** The facts of the old file, read without the application. */
function before(db) {
  const facilities = new Map(db.prepare("SELECT id, code FROM facilities").all().map(f => [f.id, f.code]));
  const imports = db.prepare("SELECT * FROM imports ORDER BY created_at, id").all().map(row => {
    const events = ledger(db, row.id);
    assertLedger(events, row.remediation_head, row.sha256, row.id);
    const original = Buffer.from(row.original_csv);
    assert.equal(sha(original), row.sha256, "stored digest of " + row.filename);
    if (row.canonical_csv) assert.equal(sha(Buffer.from(row.canonical_csv)), row.canonical_sha256);
    return { row, events, code: facilities.get(row.facility_id), original, canonical: row.canonical_csv ? Buffer.from(row.canonical_csv) : null };
  });
  const legacy = tables(db).includes("import_legacy_seals")
    ? new Map(db.prepare("SELECT import_id, seal, origin FROM import_legacy_seals").all().map(r => [r.import_id, { ...r }])) : new Map();
  return { imports, legacy, state: state(db) };
}
/** PEK groups this import must show, from the synthetic rows of the fixture generator. */
function expected(item) {
  const { filename, conversion_version: conversion } = item.row;
  if (filename === "lab.xlsx") return data.expectedGroups(item.code, data.ROWS_XLSX);
  // Cyrillic source codes (ИЗА-1) are identifiers since intake-v3; earlier converters made every row an error.
  if (filename === "journal.csv") return ["intake-v3", "intake-v4"].includes(conversion) ? data.JOURNAL_GROUPS : new Map();
  if (item.code === "PLANTB") return data.expectedGroups(item.code, data.ROWS_B);
  const replaced = item.events.find(e => e.kind === "replace");
  if (replaced) assert.deepEqual([replaced.row_number, replaced.new_value], [data.BROKEN_ROW, data.CORRECTED]);
  return data.expectedGroups(item.code, data.ROWS_A, replaced ? { c7: data.CORRECTED } : {});
}
function assertGroups(actual, wanted, label) {
  assert.deepEqual([...actual.keys()].sort(), [...wanted.keys()].sort(), label);
  for (const [key, [count, total]] of wanted) {
    assert.equal(actual.get(key)[0], count, label + " " + key);
    assert.ok(Math.abs(actual.get(key)[1] - total) < 1e-9, label + " " + key + ": " + actual.get(key)[1] + " != " + total);
  }
}
const versions = Array.from({ length: SCHEMA_VERSION - 1 }, (_, i) => i + 1);

test("every schema below the current one has a historical fixture", async () => {
  assert.deepEqual((await fs.readdir(FIXTURES)).sort(), versions.map(v => "desktop-v" + v + ".sql").sort());
});

for (const version of versions) test(`schema ${version} written by its own release upgrades to ${SCHEMA_VERSION} with unchanged meaning`, async t => {
  const directory = await folder(t, "izdar-historical-v" + version + "-");
  const file = path.join(directory, "izdar-data.sqlite");
  data.loadDump(file, await fs.readFile(path.join(FIXTURES, "desktop-v" + version + ".sql"), "utf8"));
  const old = new DatabaseSync(file);
  assert.equal(old.prepare("PRAGMA user_version").get().user_version, version);
  const facts = before(old);
  old.close();
  assert.ok(facts.imports.length >= 2);

  let store = await LocalStore.open(directory);
  t.after(() => store?.close());
  const db = store.db.native;
  assert.equal(db.prepare("PRAGMA user_version").get().user_version, SCHEMA_VERSION);

  // 1. Every old row and column is unchanged; only a missing input seal may have been filled in.
  const upgraded = state(db, facts.state);
  for (const [table, [names, rows]] of Object.entries(facts.state)) {
    if (table !== "imports" || !names.includes("input_seal")) { assert.deepEqual(upgraded[table], [names, rows], table); continue; }
    const without = list => list.map(r => { const v = JSON.parse(r); v.splice(names.indexOf("input_seal"), 1); return JSON.stringify(v); }).sort();
    assert.deepEqual(without(upgraded[table][1]), without(rows), table);
  }
  const legacy = new Map(db.prepare("SELECT import_id, seal, origin FROM import_legacy_seals").all().map(r => [r.import_id, r]));
  for (const item of facts.imports) {
    const now = db.prepare("SELECT * FROM imports WHERE id=?").get(item.row.id);
    assert.deepEqual(Buffer.from(now.original_csv), item.original, "original bytes");
    assert.equal(sha(Buffer.from(now.original_csv)), item.row.sha256);
    if (item.canonical) assert.deepEqual(Buffer.from(now.canonical_csv), item.canonical);
    assert.deepEqual(ledger(db, item.row.id), item.events);
    // 2. Sealed imports keep their seal ("existing"); older ones are sealed once by the upgrade ("migration").
    const record = legacy.get(item.row.id);
    if (version >= 16) {
      // Schema 16 files already hold their upgrade records; imports made at schema 16 have none.
      assert.deepEqual(record ? { ...record } : null, facts.legacy.get(item.row.id) ?? null, item.row.filename + " upgrade record");
      assert.equal(now.input_seal, item.row.input_seal);
    } else if (item.row.input_seal) {
      assert.deepEqual([record?.origin, record?.seal, now.input_seal], ["existing", item.row.input_seal, item.row.input_seal]);
    } else {
      assert.equal(record?.origin, "migration", item.row.filename + " has no upgrade record");
      assert.equal(now.input_seal, seal(now));
      assert.equal(record.seal, now.input_seal);
    }
  }
  assert.equal(legacy.size, version >= 16 ? facts.legacy.size : facts.imports.length);
  // Schema 17: every import is in the source index, and the index answers for each intact one.
  const scans = new Set(db.prepare("SELECT import_id FROM import_source_scans").all().map(r => r.import_id));
  for (const item of facts.imports) {
    assert.ok(scans.has(item.row.id), item.row.filename + " is indexed");
    assert.ok(store._indexedSources(item.row.id), item.row.filename + " is answered by the index");
  }

  // 3. Each import replays to the findings and totals the old file stored; PEK exports carry the
  //    totals of the synthetic rows.
  for (const item of facts.imports) {
    const label = "v" + version + " " + item.code + "/" + item.row.filename;
    const verdict = store.verifyImport(item.row.id);
    assert.equal(verdict.status, "verified", label + " " + JSON.stringify(verdict.checks));
    const detail = store.getImport(item.row.id);
    for (const key of ["summary", "records", "issues", "totals", "timeline"])
      assert.deepEqual(detail[key], JSON.parse(item.row[key + "_json"]), label + " " + key);
    assert.deepEqual(detail.remediations, item.events);
    assertGroups(data.pekCsvGroups(store.exportPek(item.row.id, "csv")), expected(item), label + " csv");
    assertGroups(data.pekXlsxGroups(store.exportPek(item.row.id, "xlsx")), expected(item), label + " xlsx");
  }

  // 4. The pre-upgrade snapshot is an exact copy of the old file and upgrades to the same state.
  const snapshots = (await fs.readdir(store.backups)).filter(name => name.startsWith("before-upgrade-v" + version + "-"));
  assert.equal(snapshots.length, 1);
  const snapshot = new DatabaseSync(path.join(store.backups, snapshots[0]), { readOnly: true });
  try {
    assert.equal(snapshot.prepare("PRAGMA user_version").get().user_version, version);
    assert.equal(snapshot.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    assert.deepEqual(state(snapshot), facts.state);
  } finally { snapshot.close(); }
  const restored = await folder(t, "izdar-historical-restore-v" + version + "-");
  await fs.copyFile(path.join(store.backups, snapshots[0]), path.join(restored, "izdar-data.sqlite"));
  const copy = await LocalStore.open(restored);
  try {
    for (const item of facts.imports) assert.equal(copy.verifyImport(item.row.id).status, "verified", "restored " + item.row.filename);
  } finally { await copy.close(); }

  // 5. The upgraded imports are guarded, and an edit made around the guards is detected.
  const target = facts.imports[0];
  assert.throws(() => db.prepare("UPDATE imports SET original_csv=? WHERE id=?").run(Buffer.from("forged"), target.row.id), /immutable/);
  assert.throws(() => db.prepare("DELETE FROM imports WHERE id=?").run(target.row.id), /cannot be deleted/);
  if (target.events.length) assert.throws(() => db.prepare("DELETE FROM row_remediations").run(), /append-only/);
  unguard(store);
  const records = JSON.parse(target.row.records_json);
  records[0].value_kg = (records[0].value_kg ?? 0) + 1;
  db.prepare("UPDATE imports SET records_json=? WHERE id=?").run(JSON.stringify(records), target.row.id);
  assert.equal(store.verifyImport(target.row.id).status, "mismatch");
  db.prepare("UPDATE imports SET records_json=?, original_csv=? WHERE id=?").run(target.row.records_json, Buffer.from("forged"), target.row.id);
  assert.equal(store.verifyImport(target.row.id).checks.file_sha256, false);
  db.prepare("UPDATE imports SET original_csv=? WHERE id=?").run(target.original, target.row.id);
  reguard(store);
  assert.equal(store.verifyImport(target.row.id).status, "verified");

  // 6. It keeps working: a correction after the upgrade extends the old ledger.
  const row = JSON.parse(target.row.records_json).find(r => r.quality !== "error" && !target.events.some(e => e.row_number === r.row));
  const corrected = await store.remediateRow(target.row.id, row.row, "replace", "3.5", "Synthetic correction after the upgrade");
  assert.equal(corrected.integrity.status, "verified");
  assert.deepEqual(ledger(db, target.row.id).slice(0, target.events.length), target.events);
  await store.close(); store = null;
  store = await LocalStore.open(directory);
  for (const item of facts.imports) assert.equal(store.verifyImport(item.row.id).status, "verified", "reopened " + item.row.filename);
  // t.after hooks run in registration order, so the folder removal registered first would run while the
  // store is still open: Windows refuses to delete an open database file (EBUSY).
  await store.close(); store = null;
});
