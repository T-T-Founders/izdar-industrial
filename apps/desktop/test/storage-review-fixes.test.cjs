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
