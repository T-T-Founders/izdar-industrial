"use strict";
// Review finding 2: schema 16 must keep every import a Microsoft Store 1.0.1 user already has.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { LocalStore, SCHEMA_VERSION } = require("../src/storage.cjs");
const { unguard, downgradeToV15 } = require("./helpers/import-guards.cjs");

const HEAD = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n";
const at = (day, h) => "2026-10-" + String(day).padStart(2, "0") + "T" + String(h).padStart(2, "0") + ":00:00Z";
const day = (d, scale = 1) => Buffer.from(HEAD + Array.from({ length: 24 }, (_, h) =>
  ["d" + d + "-" + h, "PLANTA", "S1", at(d, h), "CO2", ((5 + 0.3 * Math.sin(h * 1.3 + d)) * scale).toFixed(3), "kg", "raw"].join(",")).join("\n") + "\n");
const journal = Buffer.from("Журнал ПЭК;;;;\r\nИсточник;Дата;Вещество;Значение;Ед. изм.\r\nИЗА-1;01.10.2026 08:00;Диоксид серы;1,25;кг\r\nИЗА-1;01.10.2026 09:00;Сернистый газ;1,30;кг\r\n");
const strip = ({ integrity, ...detail }) => detail;

test("schema 15 → 16 keeps every import readable, verified and exportable, and records which were sealed by the upgrade", async t => {
  assert.equal(SCHEMA_VERSION, 21);
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-v16-"));
  let store = await LocalStore.open(folder);
  t.after(async () => { await store?.close(); await fs.rm(folder, { recursive: true, force: true }); });
  const org = await store.addOrganization("Synthetic Store user"), site = await store.addFacility(org.id, "PLANTA", "Synthetic site");
  const csv = await store.importCsv(site.id, "day1.csv", day(1));
  const second = await store.importCsv(site.id, "day2.csv", day(2));
  const xlsx = await store.importCsv(site.id, "lab.xlsx", await fs.readFile(path.resolve(__dirname, "../../../data/synthetic/xlsx-fixture.xlsx")));
  const proposal = store.previewIntake(site.id, "journal.csv", journal);
  const mapped = await store.importMapped(site.id, "journal.csv", journal, { ...proposal.mapping, utc_offset_minutes: 300 });
  await store.remediateRow(second.id, 3, "replace", "5.25", "Synthetic correction before the upgrade");
  const ids = [csv.id, second.id, xlsx.id, mapped.id];
  const before = new Map(ids.map(id => [id, { detail: strip(store.getImport(id)), pek: store.exportPek(id, "xlsx"), events: store.remediationHistory(id) }]));

  // What a 1.0.1 database looks like: schema 15, no guards, no upgrade record. The first CSV was made
  // before the seal existed; the others carry one.
  downgradeToV15(store);
  store.db.run("UPDATE imports SET input_seal=NULL WHERE id=?", [csv.id]);
  await store.close(); store = null;

  store = await LocalStore.open(folder);
  assert.equal(store.db.exec("PRAGMA user_version")[0].values[0][0], 21);
  for (const id of ids) {
    assert.equal(store.verifyImport(id).status, "verified", id);
    assert.deepEqual(strip(store.getImport(id)), before.get(id).detail, id);
    assert.deepEqual(store.exportPek(id, "xlsx"), before.get(id).pek, id);
    assert.deepEqual(store.remediationHistory(id), before.get(id).events, id);
    assert.equal(store.getImport(id).integrity.status, "verified");
  }
  const record = Object.fromEntries(store.db.native.prepare("SELECT import_id, origin FROM import_legacy_seals").all().map(r => [r.import_id, r.origin]));
  assert.deepEqual(record, { [csv.id]: "migration", [second.id]: "existing", [xlsx.id]: "existing", [mapped.id]: "existing" });
  // The upgrade snapshot exists, opens as a v15 database, and itself upgrades to the same verified state.
  const backup = (await fs.readdir(store.backups)).find(name => name.startsWith("before-upgrade-v15-"));
  assert.ok(backup);
  const restored = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-v16-restore-"));
  try {
    await fs.copyFile(path.join(store.backups, backup), path.join(restored, "izdar-data.sqlite"));
    const copy = await LocalStore.open(restored);
    try { for (const id of ids) assert.equal(copy.verifyImport(id).status, "verified", "restored " + id); } finally { await copy.close(); }
  } finally { await fs.rm(restored, { recursive: true, force: true }); }
  // A manual copy made after the upgrade keeps the guards.
  const manual = path.join(folder, "manual.sqlite");
  await store.backupTo(manual);
  const { DatabaseSync } = require("node:sqlite");
  const raw = new DatabaseSync(manual);
  assert.throws(() => raw.prepare("UPDATE imports SET filename='x'").run(), /immutable/);
  raw.close();

  // The upgraded database keeps working: corrections, and new imports screened against the old ones.
  const corrected = await store.remediateRow(csv.id, 2, "replace", "5.5", "Synthetic correction after the upgrade");
  assert.equal(corrected.integrity.status, "verified");
  const third = await store.importCsv(site.id, "day3.csv", day(3));
  assert.equal(store.verifyImport(third.id).status, "verified");
  // Screened against the upgraded imports of its source (S1); the XLSX ("sensor") and journal (IZA-1) imports share none.
  assert.deepEqual(JSON.parse(store.db.native.prepare("SELECT screening_options_json s FROM imports WHERE id=?").get(third.id).s).history.sources.map(s => s.id), [csv.id, second.id]);
  assert.equal(store.verifyImport(second.id).status, "verified");

  // After the upgrade a cleared seal is damage, not age.
  unguard(store);
  store.db.run("UPDATE imports SET input_seal=NULL WHERE id=?", [xlsx.id]);
  assert.equal(store.verifyImport(xlsx.id).checks.inputs, false);
});

test("an unsealed intake-v3 or gateway import is damaged, not old: the upgrade does not seal it", async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-v16-damaged-"));
  let store = await LocalStore.open(folder);
  t.after(async () => { await store?.close(); await fs.rm(folder, { recursive: true, force: true }); });
  const org = await store.addOrganization("Synthetic Store user"), site = await store.addFacility(org.id, "PLANTA", "Synthetic site");
  const proposal = store.previewIntake(site.id, "journal.csv", journal);
  const mapped = await store.importMapped(site.id, "journal.csv", journal, { ...proposal.mapping, utc_offset_minutes: 300 });
  downgradeToV15(store);
  store.db.run("UPDATE imports SET input_seal=NULL WHERE id=?", [mapped.id]);
  await store.close(); store = null;
  store = await LocalStore.open(folder);
  assert.equal(store.db.native.prepare("SELECT input_seal s FROM imports WHERE id=?").get(mapped.id).s, null);
  assert.equal(store.verifyImport(mapped.id).checks.inputs, false);
  assert.equal(store.getImport(mapped.id).integrity.status, "mismatch");
});

test("a failed schema 16 upgrade changes nothing and the next open retries it", async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-v16-fail-"));
  let store = await LocalStore.open(folder);
  t.after(async () => { await store?.close(); await fs.rm(folder, { recursive: true, force: true }); });
  const org = await store.addOrganization("Synthetic Store user"), site = await store.addFacility(org.id, "PLANTA", "Synthetic site");
  const imported = await store.importCsv(site.id, "day1.csv", day(1));
  downgradeToV15(store);
  store.db.run("UPDATE imports SET input_seal=NULL WHERE id=?", [imported.id]);
  await store.close(); store = null;
  const { DiskDatabase } = require("../src/sqlite.cjs");
  const run = DiskDatabase.prototype.run;
  DiskDatabase.prototype.run = function(sql, ...args) {
    if (typeof sql === "string" && sql.startsWith("PRAGMA user_version=16")) throw Error("synthetic late schema16 failure");
    return run.call(this, sql, ...args);
  };
  try { await assert.rejects(LocalStore.open(folder), /late schema16 failure/); } finally { DiskDatabase.prototype.run = run; }
  const { DatabaseSync } = require("node:sqlite");
  const probe = new DatabaseSync(path.join(folder, "izdar-data.sqlite"));
  assert.equal(probe.prepare("PRAGMA user_version").get().user_version, 15);
  assert.equal(probe.prepare("SELECT input_seal s FROM imports").get().s, null, "the rollback also undid the sealing");
  assert.equal(probe.prepare("SELECT count(*) c FROM sqlite_master WHERE name LIKE 'imports_%' OR name='import_legacy_seals'").get().c, 0);
  probe.close();
  store = await LocalStore.open(folder);
  assert.equal(store.verifyImport(imported.id).status, "verified");
});
