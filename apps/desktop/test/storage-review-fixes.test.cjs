"use strict";
// Release review fixes (DO-NOT-SHIP findings 1-3). Synthetic data only; expected values are written out by hand.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { createHash } = require("node:crypto");
const { LocalStore } = require("../src/storage.cjs");

const HEAD = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n";
const file = (day, source, prefix = "o") => Buffer.from(HEAD + Array.from({ length: 6 }, (_, h) =>
  [prefix + day + "-" + h, "PLANTA", source, "2026-10-0" + day + "T0" + h + ":00:00Z", "CO2", (5 + h * 0.1).toFixed(2), "kg", "raw"].join(",")).join("\n") + "\n");
const ids = list => list.map(c => c.id).sort();

async function withStore(t, fn) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-review-fixes-"));
  const store = await LocalStore.open(folder);
  t.after(async () => { await store.close(); await fs.rm(folder, { recursive: true, force: true }); });
  const org = await store.addOrganization("Synthetic review"), site = await store.addFacility(org.id, "PLANTA", "Synthetic site");
  return fn(store, site);
}

// ---------- Finding 1: the unit recalculation saves the amount the confirmation shows ----------

/** The «Исправить» unit helpers of ui/app.js and the two expressions that matter: the amount the question shows, the value «Да» sends. */
async function fixUi() {
  const app = await fs.readFile(path.resolve(__dirname, "../ui/app.js"), "utf8");
  const sandbox = { window: {}, document: { documentElement: {} }, Intl };
  vm.runInNewContext(await fs.readFile(path.resolve(__dirname, "../ui/i18n.js"), "utf8"), sandbox);
  sandbox.window.I18N.setLanguage("ru");
  sandbox.formatDecimal = sandbox.window.I18N.formatDecimal;
  const start = app.indexOf("const FIX_RATE"), end = app.indexOf("const zoneLabel");
  assert.ok(start > 0 && end > start, "unit helpers found in ui/app.js");
  vm.runInNewContext(app.slice(start, end).replace(/^const /gm, "var "), sandbox);
  const shown = /data-fix-yes|fix\.unitAsk", \{ from: [^}]*?, to: (.+?) \+ " " \+ fixUnit\(rec\.unit\) \}/.exec(app)?.[1];
  const saved = /if \(read\) \{ fixState\.pending\.set\(row, \{ action: "replace", value: (.+?) \}\); fixDone\(row\); \}/.exec(app)?.[1];
  assert.ok(shown && saved, "the confirmation and the «Да» handler found in ui/app.js");
  const evaluate = (expr, read) => vm.runInNewContext("(" + expr + ")", Object.assign(sandbox, { read }));
  return { read: (text, column) => sandbox.readUnitValue(text, column), shown: read => evaluate(shown, read), saved: read => evaluate(saved, read) };
}
/** "12 345,67" / "−0,5" / "70" as a canonical decimal string ("12345.67"). */
function decimal(text) {
  const plain = String(text).replace(/[\s  ]/g, "").replace("−", "-").replace(",", ".");
  assert.match(plain, /^-?\d+(\.\d+)?$/, "a plain decimal: " + text);
  return plain.includes(".") ? plain.replace(/\.?0+$/, "") : plain;
}

test("finding 1: «Да» saves exactly the amount the recalculation question shows", async () => {
  const ui = await fixUi();
  // [cell text, column unit, exact amount in the column unit, worked out by hand]
  const cases = [
    ["12.5 мг", "g/s", "0.0125"], ["0,07 т", "kg", "70"], ["12.34567 кг", "g", "12345.67"], ["1.23456789 т", "kg", "1234.56789"],
    ["3.6 кг/ч", "g/s", "1"], ["250 г", "kg", "0.25"], ["5 мг", "t", "0.000000005"],
  ];
  for (const [text, column, exact] of cases) {
    const read = ui.read(text, column);
    assert.ok(read, text);
    const shown = decimal(ui.shown(read)), saved = decimal(ui.saved(read));
    assert.equal(saved, shown, text + " → " + column + ": the saved amount is the confirmed one");
    assert.equal(saved, exact, text + " → " + column + ": the exact amount");
  }
  // A recalculation with no finite decimal (kg/h to g/s): whatever is shown is exactly what is saved.
  for (const text of ["1 кг/ч", "7 кг/ч", "0.5 кг/ч"]) {
    const read = ui.read(text, "g/s");
    assert.equal(decimal(ui.saved(read)), decimal(ui.shown(read)), text);
  }
});

// ---------- Finding 2: a replaced index row never takes valid history away ----------

test("finding 2: a replaced source-index scan cannot drop a valid import from a screening history", async t => withStore(t, async (store, site) => {
  const a = await store.importCsv(site.id, "a.csv", file(1, "S1", "a"));
  const b = await store.importCsv(site.id, "b.csv", file(2, "S2", "b"));
  const n = await store.importCsv(site.id, "n.csv", file(3, "S1", "n"));
  assert.equal((await store.getImport(n.id)).integrity.status, "verified");
  // The index is append-only: an INSERT OR REPLACE is the delete-and-insert its triggers exist to refuse.
  const scan = store.db.native.prepare("SELECT * FROM import_source_scans WHERE import_id=?").get(b.id);
  const forged = [["input", "S1", ""], ["input", "S2", ""], ["records", "S2", "CO2"]];
  const digest = createHash("sha256").update(JSON.stringify(forged)).digest("hex");
  let refused = 0;
  try { store.db.run("INSERT INTO import_sources(import_id,origin,source_id,indicator) VALUES(?,?,?,?)", [b.id, "input", "S1", ""]); } catch { refused++; }
  try {
    store.db.run("INSERT OR REPLACE INTO import_source_scans(import_id,input_sha256,input_readable,rows_sha256,scanned_at) VALUES(?,?,?,?,?)",
      [b.id, scan.input_sha256, 1, digest, scan.scanned_at]);
  } catch (error) { refused++; assert.match(error.message, /append-only/); }
  // b holds no S1 row: the history of S1 is a and n, and n (screened with a only) still verifies.
  assert.deepEqual(ids(store._historyCandidates(site.id, ["S1"])), [a.id, n.id].sort());
  assert.equal((await store.getImport(n.id)).integrity.status, "verified");
  const m = await store.importCsv(site.id, "m.csv", file(4, "S1", "m"));
  const named = JSON.parse(store.db.native.prepare("SELECT screening_options_json FROM imports WHERE id=?").get(m.id).screening_options_json).history.sources.map(s => s.id);
  assert.deepEqual(named.sort(), [a.id, n.id].sort(), "the later file is screened with both valid imports");
  assert.ok(refused >= 1, "a replaced scan row is refused");
  assert.throws(() => store.db.run("REPLACE INTO import_sources(import_id,origin,source_id,indicator) VALUES(?,?,?,?)", [b.id, "records", "S2", "CO2"]), /append-only/);
}));

// ---------- Finding 3: a replaced revision counter never keeps a stale full verdict ----------

test("finding 3: a replaced revision counter does not keep a stale «verified» full verification", async t => withStore(t, async (store, site) => {
  const a = await store.importCsv(site.id, "a.csv", file(1, "S1"));
  assert.deepEqual((await store.getImport(a.id)).integrity, { status: "verified", level: "full", failed: [] });
  const revision = store.db.native.prepare("SELECT revision FROM import_revisions WHERE import_id=?").get(a.id).revision;
  // What the verification reads changes (the site code: rows say PLANTA), then the counter is put back by REPLACE.
  store.db.run("UPDATE facilities SET code='PLANTB' WHERE id=?", [site.id]);
  try { store.db.run("INSERT OR REPLACE INTO import_revisions(import_id,revision) VALUES(?,?)", [a.id, revision]); }
  catch (error) { assert.match(error.message, /only move forward/); }
  assert.notEqual((await store.getImport(a.id)).integrity.status, "verified", "the stale verdict is not reused");
  // The same through a replaced site row (a delete-and-insert fires no update trigger).
  store.db.run("UPDATE facilities SET code='PLANTA' WHERE id=?", [site.id]);
  assert.equal((await store.getImport(a.id)).integrity.status, "verified");
  const facility = store.db.native.prepare("SELECT * FROM facilities WHERE id=?").get(site.id);
  store.db.run("PRAGMA foreign_keys=OFF");
  try {
    const keys = Object.keys(facility);
    store.db.run("INSERT OR REPLACE INTO facilities(" + keys.join(",") + ") VALUES(" + keys.map(() => "?").join(",") + ")",
      keys.map(k => k === "code" ? "PLANTC" : facility[k]));
  } finally { store.db.run("PRAGMA foreign_keys=ON"); }
  assert.notEqual((await store.getImport(a.id)).integrity.status, "verified", "a replaced site row is a change too");
}));

// ---------- Re-review: writes through another connection never keep a stale «verified» or drop history ----------

const { DatabaseSync } = require("node:sqlite");
/** A second connection to the store's file, as another program would open it (foreign keys off: the SQLite default). */
function otherConnection(t, store) {
  const other = new DatabaseSync(store.path);
  other.exec("PRAGMA busy_timeout=5000; PRAGMA foreign_keys=OFF");
  t.after(() => { try { other.close(); } catch { /* closed */ } });
  return other;
}
const attempt = fn => { try { fn(); return null; } catch (error) { return error; } };
const ignoreCounter = other => {
  other.exec("CREATE TEMP TRIGGER skip_insert BEFORE INSERT ON main.import_revisions BEGIN SELECT RAISE(IGNORE); END");
  other.exec("CREATE TEMP TRIGGER skip_update BEFORE UPDATE ON main.import_revisions BEGIN SELECT RAISE(IGNORE); END");
};
const replaceImport = (other, id, change) => {
  const row = other.prepare("SELECT * FROM imports WHERE id=?").get(id), keys = Object.keys(row);
  return attempt(() => other.prepare("INSERT OR REPLACE INTO imports(" + keys.join(",") + ") VALUES(" + keys.map(() => "?").join(",") + ")")
    .run(...keys.map(k => k in change ? change[k] : row[k])));
};

test("re-review B1: a site row deleted by UPDATE OR REPLACE of another site does not keep «verified»", async t => withStore(t, async (store, site) => {
  const spare = await store.addFacility(site.organization_id, "PLANTX", "Spare site");
  const a = await store.importCsv(site.id, "a.csv", file(1, "S1"));
  assert.equal(store.getImport(a.id).integrity.status, "verified");
  const other = otherConnection(t, store);
  // The spare site takes the code PLANTA: the conflicting row (the import's site) is deleted, no delete trigger fires.
  other.prepare("UPDATE OR REPLACE facilities SET code='PLANTA' WHERE id=?").run(spare.id);
  assert.equal(other.prepare("SELECT count(*) AS n FROM facilities WHERE id=?").get(site.id).n, 0, "the import's site row is gone");
  assert.notEqual(store.getImport(a.id).integrity.status, "verified");
}));

test("re-review B2: a ledger entry deleted by INSERT OR REPLACE for another import does not keep «verified»", async t => withStore(t, async (store, site) => {
  const a = await store.importCsv(site.id, "a.csv", file(1, "S1"));
  await store.remediateRow(a.id, 2, "replace", "6", "Synthetic laboratory recheck");
  const b = await store.importCsv(site.id, "b.csv", file(2, "S2", "b"));
  assert.equal(store.getImport(a.id).integrity.status, "verified");
  const other = otherConnection(t, store);
  const entry = other.prepare("SELECT * FROM row_remediations WHERE import_id=?").get(a.id);
  // Same primary key, another import: a's entry is deleted by the conflict, only b's insert trigger fires.
  other.prepare("INSERT OR REPLACE INTO row_remediations(id,import_id,sequence,payload_json) VALUES(?,?,?,?)").run(entry.id, b.id, 77, entry.payload_json);
  assert.equal(other.prepare("SELECT count(*) AS n FROM row_remediations WHERE import_id=?").get(a.id).n, 0);
  assert.notEqual(store.getImport(a.id).integrity.status, "verified");
}));

test("re-review B3: a TEMP trigger that ignores the counter update cannot keep «verified»", async t => withStore(t, async (store, site) => {
  const a = await store.importCsv(site.id, "a.csv", file(1, "S1"));
  assert.equal(store.getImport(a.id).integrity.status, "verified");
  const other = otherConnection(t, store);
  ignoreCounter(other);
  const refused = attempt(() => other.prepare("UPDATE facilities SET code='PLANTB' WHERE id=?").run(site.id));
  const code = other.prepare("SELECT code FROM facilities WHERE id=?").get(site.id).code;
  assert.ok(refused || code === "PLANTB");
  if (code === "PLANTB") assert.notEqual(store.getImport(a.id).integrity.status, "verified", "the site code the rows carry changed");
  else assert.equal(store.getImport(a.id).integrity.status, "verified");
}));

test("re-review B4: the counter cannot be put back through the replacement helper (TEMP trigger on it)", async t => withStore(t, async (store, site) => {
  const a = await store.importCsv(site.id, "a.csv", file(1, "S1"));
  assert.equal(store.getImport(a.id).integrity.status, "verified");
  const other = otherConnection(t, store);
  const before = other.prepare("SELECT max(revision) AS r FROM import_revisions WHERE import_id=?").get(a.id).r;
  other.prepare("UPDATE facilities SET code='PLANTB' WHERE id=?").run(site.id);
  // Whatever helper a replacement guard uses, a TEMP trigger empties it before the guard looks.
  attempt(() => other.exec("CREATE TEMP TRIGGER forget AFTER INSERT ON main.import_revision_inserts BEGIN DELETE FROM import_revision_inserts WHERE import_id=NEW.import_id; END"));
  attempt(() => other.prepare("INSERT OR REPLACE INTO import_revisions(import_id,revision) VALUES(?,?)").run(a.id, before));
  attempt(() => other.prepare("UPDATE OR REPLACE import_revisions SET revision=? WHERE import_id=?").run(before, a.id));
  assert.notEqual(store.getImport(a.id).integrity.status, "verified");
}));

test("re-review B5: an import row replaced while TEMP triggers ignore the counter does not keep «verified»", async t => withStore(t, async (store, site) => {
  const a = await store.importCsv(site.id, "a.csv", file(1, "S1"));
  assert.equal(store.getImport(a.id).integrity.status, "verified");
  const other = otherConnection(t, store);
  ignoreCounter(other);
  const refused = replaceImport(other, a.id, { totals_json: "[]" });
  const totals = other.prepare("SELECT totals_json FROM imports WHERE id=?").get(a.id).totals_json;
  assert.ok(refused || totals === "[]");
  if (totals === "[]") assert.notEqual(store.getImport(a.id).integrity.status, "verified", "the stored totals no longer replay");
}));

test("re-review A1: an import replaced to name a source while the counter is ignored is not left out of that source's history", async t => withStore(t, async (store, site) => {
  const a = await store.importCsv(site.id, "a.csv", file(1, "S1", "a"));
  const b = await store.importCsv(site.id, "b.csv", file(2, "S2", "b"));
  assert.deepEqual(ids(store._historyCandidates(site.id, ["S1"])), [a.id]);
  const other = otherConnection(t, store);
  ignoreCounter(other);
  const row = other.prepare("SELECT records_json FROM imports WHERE id=?").get(b.id);
  // b's stored records now name S1 (the records text with S2 swapped for S1).
  const records = row.records_json.split('"source_id":"S2"').join('"source_id":"S1"');
  assert.notEqual(records, row.records_json);
  replaceImport(other, b.id, { records_json: records });
  const stored = other.prepare("SELECT records_json FROM imports WHERE id=?").get(b.id).records_json;
  if (stored === records) assert.deepEqual(ids(store._historyCandidates(site.id, ["S1"])), [a.id, b.id].sort(), "b's records name S1");
  else assert.deepEqual(ids(store._historyCandidates(site.id, ["S1"])), [a.id]);
}));

test("re-review: a trigger added to an import table makes the application refuse the file", async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-review-fixes-"));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const store = await LocalStore.open(folder);
  const org = await store.addOrganization("Synthetic review"), site = await store.addFacility(org.id, "PLANTA", "Synthetic site");
  const a = await store.importCsv(site.id, "a.csv", file(1, "S1"));
  assert.equal(store.getImport(a.id).integrity.status, "verified");
  const other = new DatabaseSync(store.path);
  try {
    other.exec("CREATE TRIGGER zz_skip BEFORE UPDATE ON import_revisions BEGIN SELECT RAISE(IGNORE); END");
    store.getImport(a.id);
    attempt(() => other.prepare("UPDATE facilities SET code='PLANTB' WHERE id=?").run(site.id));
    if (other.prepare("SELECT code FROM facilities WHERE id=?").get(site.id).code === "PLANTB")
      assert.notEqual(store.getImport(a.id).integrity.status, "verified");
  } finally { other.close(); }
  await store.close();
  await assert.rejects(LocalStore.open(folder), /указателя импортов/);
});

test("re-review B6: no SQL write path lowers, resets or replaces a counter (count and sum of the log never go back)", async t => withStore(t, async (store, site) => {
  const a = await store.importCsv(site.id, "a.csv", file(1, "S1"));
  const other = otherConnection(t, store);
  other.prepare("UPDATE facilities SET code='PLANTB' WHERE id=?").run(site.id);
  other.prepare("UPDATE facilities SET code='PLANTA' WHERE id=?").run(site.id);
  const state = () => other.prepare("SELECT count(*) AS n, sum(revision) AS s, (SELECT max(revision) FROM import_revisions WHERE import_id=?) AS m FROM import_revisions").get(a.id);
  const start = state();
  assert.ok(start.m >= 3, "three writes raised a's counter");
  const paths = [
    "INSERT OR REPLACE INTO import_revisions(import_id,revision) VALUES($id,1)",
    "REPLACE INTO import_revisions(import_id,revision) VALUES($id,1)",
    "INSERT OR IGNORE INTO import_revisions(import_id,revision) VALUES($id,1)",
    "INSERT INTO import_revisions(import_id,revision) VALUES($id,1) ON CONFLICT DO UPDATE SET revision=1",
    "UPDATE import_revisions SET revision=1 WHERE import_id=$id",
    "UPDATE OR REPLACE import_revisions SET revision=1 WHERE import_id=$id",
    "UPDATE OR IGNORE import_revisions SET revision=1 WHERE import_id=$id",
    "UPDATE import_revisions SET import_id='other' WHERE import_id=$id",
    "DELETE FROM import_revisions WHERE import_id=$id",
    "DELETE FROM import_revisions WHERE import_id=$id AND revision>1",
  ];
  for (const recursive of ["OFF", "ON"]) {
    other.exec("PRAGMA recursive_triggers=" + recursive);
    for (const sql of paths) {
      attempt(() => other.prepare(sql).run({ id: a.id }));
      attempt(() => { other.exec("BEGIN"); try { other.prepare(sql).run({ id: a.id }); other.prepare("INSERT INTO import_revisions(import_id,revision) VALUES(?,1)").run(a.id); other.exec("COMMIT"); } catch (e) { other.exec("ROLLBACK"); throw e; } });
      const now = state();
      assert.ok(now.n >= start.n && now.s >= start.s && now.m >= start.m, sql + " (recursive_triggers=" + recursive + ")");
    }
  }
  // An import's counter is never written below its largest value, and a write that cannot raise it is refused.
  attempt(() => other.prepare("INSERT INTO import_revisions(import_id,revision) VALUES(?,?)").run(a.id, 2 ** 40));
  const big = state();
  const refused = attempt(() => other.prepare("UPDATE facilities SET code='PLANTC' WHERE id=?").run(site.id));
  const after = state();
  assert.ok(refused || (after.n > big.n && after.m > big.m), "a raise of a's counter happened or the write was refused");
  assert.equal(other.prepare("SELECT count(*) AS n FROM import_revisions WHERE typeof(revision)<>'integer'").get().n, 0);
}));

// ---------- Reviewer evidence e13aa27 (R01, R02): conflicts on SQLite's rowid ----------

const indexSchema = require("../src/import-index-schema-v17.cjs");
const { csvBytes } = require("./helpers/historical-data.cjs");
const { randomUUID } = require("node:crypto");
const reviewDay = (d, scale = 1) => csvBytes("PLANTA", Array.from({ length: 24 }, (_, h) =>
  ["d" + d + "-" + h, "S1", `2026-10-${String(d).padStart(2, "0")}T${String(h).padStart(2, "0")}:00:00Z`, "CO2", ((5 + 0.3 * Math.sin(h * 1.3 + d)) * scale).toFixed(3), "kg"]));
function replaceRow(db, table, row) {
  const keys = Object.keys(row);
  db.prepare(`INSERT OR REPLACE INTO ${table}(${keys.join(",")}) VALUES(${keys.map(() => "?").join(",")})`).run(...Object.values(row));
}

test("R01 ROWID-INDEX: replacement guards preserve the history of sealed imports", async t => withStore(t, async (store, site) => {
  const first = await store.importCsv(site.id, "day1.csv", reviewDay(1)), db = store.db.native;
  const original = { ...db.prepare("SELECT * FROM imports WHERE id=?").get(first.id) };
  replaceRow(db, "imports", { ...original, records_json: JSON.stringify(JSON.parse(original.records_json), null, 2) });
  const rows = db.prepare("SELECT rowid,* FROM import_sources WHERE import_id=?").all(first.id);
  const forged = rows.map((r, i) => ["input", "FORGED-" + i, ""]);
  rows.forEach((r, i) => attempt(() => replaceRow(db, "import_sources", { ...r, origin: "input", source_id: forged[i][1], indicator: "" })));
  const scan = { ...db.prepare("SELECT rowid,* FROM import_source_scans WHERE import_id=?").get(first.id) };
  attempt(() => replaceRow(db, "import_source_scans", { ...scan, import_id: randomUUID() }));
  const { rowid, ...restore } = scan;
  attempt(() => replaceRow(db, "import_source_scans", { ...restore, rows_sha256: indexSchema.rowsDigest(forged) }));
  assert.equal(indexSchema.importIndexIntact(store.db), true);
  const priorStatus = store.verifyImport(first.id).status;
  const next = await store.importCsv(site.id, "1000x.csv", reviewDay(2, 1000));
  const observed = { priorStatus, accepted: next.summary.accepted_rows, scaleSuspect: next.issues.filter(x => x.code === "scale_suspect").length };
  assert.deepEqual(observed, { priorStatus: "verified", accepted: 0, scaleSuspect: 24 });
}));

test("R01b: index rows that leave out a code the sealed input holds never drop the import (index forged with its guards lifted)", async t => withStore(t, async (store, site) => {
  const first = await store.importCsv(site.id, "day1.csv", reviewDay(1)), db = store.db.native;
  // What an editor can do with the triggers dropped and put back exactly (no schema check can tell).
  const saved = db.prepare("SELECT name, sql FROM sqlite_master WHERE type='trigger' AND tbl_name IN ('import_sources','import_source_scans')").all();
  for (const { name } of saved) db.exec("DROP TRIGGER " + name);
  const forged = [["records", "S9", "CO2"]];
  db.prepare("DELETE FROM import_sources WHERE import_id=?").run(first.id);
  db.prepare("INSERT INTO import_sources(import_id,origin,source_id,indicator) VALUES(?,?,?,?)").run(first.id, ...forged[0]);
  db.prepare("UPDATE import_source_scans SET rows_sha256=? WHERE import_id=?").run(indexSchema.rowsDigest(forged), first.id);
  for (const { sql } of saved) db.exec(sql);
  assert.equal(indexSchema.importIndexIntact(store.db), true);
  // Now the stored records no longer name S1 (an edit the replay reports), the input still does.
  const original = { ...db.prepare("SELECT * FROM imports WHERE id=?").get(first.id) };
  const records = original.records_json.split('"source_id":"S1"').join('"source_id":"S9"');
  assert.notEqual(records, original.records_json);
  replaceRow(db, "imports", { ...original, records_json: records });
  assert.deepEqual(ids(store._historyCandidates(site.id, ["S1"])), [first.id], "the sealed input holds S1");
}));

test("R02 ROWID-REVISION: rowid conflict cannot restore a stale full-verification result", async t => withStore(t, async (store, site) => {
  const first = await store.importCsv(site.id, "day1.csv", reviewDay(1)), db = store.db.native;
  store.verifyImport(first.id);
  const revision = { ...db.prepare("SELECT rowid,* FROM import_revisions WHERE import_id=?").get(first.id) };
  const original = { ...db.prepare("SELECT * FROM imports WHERE id=?").get(first.id) }, records = JSON.parse(original.records_json);
  records[0].value_kg = 5000;
  replaceRow(db, "imports", { ...original, records_json: JSON.stringify(records) });
  attempt(() => replaceRow(db, "import_revisions", { ...revision, import_id: randomUUID() }));
  const { rowid, ...restore } = revision;
  attempt(() => replaceRow(db, "import_revisions", restore));
  assert.equal(indexSchema.importIndexIntact(store.db), true);
  const observed = { value: store.getImport(first.id).records[0].value_kg, get: store.getImport(first.id).integrity.status, verify: store.verifyImport(first.id).status };
  assert.deepEqual(observed, { value: 5000, get: "mismatch", verify: "mismatch" });
}));

test("R01/R02: an INSERT that collides with an existing rowid of the index or the counters is refused", async t => withStore(t, async (store, site) => {
  const a = await store.importCsv(site.id, "a.csv", file(1, "S1")), db = store.db.native;
  const count = table => db.prepare("SELECT count(*) AS n FROM " + table).get().n;
  for (const [table, row] of [
    ["import_sources", { origin: "input", source_id: "ZZ", indicator: "" }],
    ["import_source_scans", { input_sha256: "a".repeat(64), input_readable: 1, rows_sha256: "b".repeat(64), scanned_at: "2026-10-19T00:00:00Z" }],
    ["import_revisions", { revision: 1 }]]) {
    const existing = db.prepare("SELECT rowid FROM " + table + " WHERE import_id=?").get(a.id).rowid, before = count(table);
    assert.throws(() => replaceRow(db, table, { rowid: existing, import_id: randomUUID(), ...row }), /append-only|only move forward/, table);
    assert.equal(count(table), before, table);
    assert.equal(db.prepare("SELECT count(*) AS n FROM " + table + " WHERE rowid=? AND import_id=?").get(existing, a.id).n, 1, table);
  }
}));
