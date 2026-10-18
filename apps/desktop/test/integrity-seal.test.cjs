"use strict";
// Review finding 1 and 2: a cleared input seal must not turn an edited import back into a verified one,
// and the stored inputs of an import cannot be edited or deleted in place.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { LocalStore } = require("../src/storage.cjs");
const { inputSeal } = require("../src/import-integrity-schema-v16.cjs");
const { replay } = require("../src/remediation.cjs");
const { importContract } = require("../src/contracts.cjs");
const { unguard, reguard } = require("./helpers/import-guards.cjs");

const HEAD = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n";
const at = (day, h) => "2026-10-" + String(day).padStart(2, "0") + "T" + String(h).padStart(2, "0") + ":00:00Z";
const day = (d, prefix = "d" + d + "-") => Buffer.from(HEAD + Array.from({ length: 6 }, (_, h) =>
  [prefix + h, "PLANTA", "S1", at(d, h + 17), "CO2", (5 + 0.3 * Math.sin(h * 1.3 + d)).toFixed(3), "kg", "raw"].join(",")).join("\n") + "\n");

async function withStore(t, fn) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-integrity-"));
  const store = await LocalStore.open(folder);
  t.after(async () => { await store.close(); await fs.rm(folder, { recursive: true, force: true }); });
  const org = await store.addOrganization("Synthetic integrity"), site = await store.addFacility(org.id, "PLANTA", "Synthetic site");
  return fn(store, site, folder);
}
const row = (store, id) => store.db.native.prepare("SELECT * FROM imports WHERE id=?").get(id);

// The edit the review described: clear the seal, move the reporting day to UTC, and make the stored
// results agree with the edited input so that only the input seal can notice.
function forgeOffset(store, id) {
  const original = row(store, id), snapshot = JSON.parse(original.screening_options_json);
  const events = store.remediationHistory(id);
  const replayWith = offset => {
    const options = { ...snapshot, reporting_utc_offset_minutes: offset };
    return [options, replay(Buffer.from(original.canonical_csv || original.original_csv), original.canonical_csv ? "canonical.csv" : original.filename, "PLANTA",
      null, original.validation_ruleset, events, importContract(original), original.created_at, options)];
  };
  // UTC first (the review's example); a file whose days do not move at UTC takes the first offset that moves them.
  const [forged, report] = [0, 840, -720].map(replayWith).find(([, r]) => JSON.stringify(r.timeline) !== original.timeline_json);
  unguard(store);
  store.db.run("UPDATE imports SET input_seal=NULL, screening_options_json=?, summary_json=?, records_json=?, issues_json=?, totals_json=?, timeline_json=? WHERE id=?",
    [JSON.stringify(forged), JSON.stringify(report.summary), JSON.stringify(report.records), JSON.stringify(report.issues), JSON.stringify(report.totals), JSON.stringify(report.timeline), id]);
}

test("CSV: clearing the seal and editing offset and timeline is not verified", async t => withStore(t, async (store, site) => {
  const imported = await store.importCsv(site.id, "day1.csv", day(1));
  assert.equal(store.verifyImport(imported.id).status, "verified");
  forgeOffset(store, imported.id);
  const checked = store.verifyImport(imported.id);
  assert.equal(checked.status, "mismatch");
  assert.equal(checked.checks.inputs, false);
  // Everything else agrees with the forged inputs; the seal is the only witness.
  assert.deepEqual(Object.entries(checked.checks).filter(([, ok]) => !ok).map(([name]) => name), ["inputs"]);
  await assert.rejects(store.remediateRow(imported.id, 2, "replace", "1", "Synthetic"), /Целостность импорта нарушена/);
  assert.throws(() => store.exportPek(imported.id, "csv"), /Целостность нарушена/);
}));

test("XLSX: the same edit is not verified", async t => withStore(t, async (store, site) => {
  const source = await fs.readFile(path.resolve(__dirname, "../../../data/synthetic/xlsx-fixture.xlsx"));
  const imported = await store.importCsv(site.id, "lab.xlsx", source);
  assert.equal(store.verifyImport(imported.id).status, "verified");
  forgeOffset(store, imported.id);
  assert.equal(store.verifyImport(imported.id).checks.inputs, false);
  assert.equal(store.verifyImport(imported.id).status, "mismatch");
}));

test("every kind of new import is sealed, and the seal covers each replay input", async t => withStore(t, async (store, site) => {
  const csv = await store.importCsv(site.id, "day1.csv", day(1));
  const xlsx = await store.importCsv(site.id, "lab.xlsx", await fs.readFile(path.resolve(__dirname, "../../../data/synthetic/xlsx-fixture.xlsx")));
  for (const id of [csv.id, xlsx.id]) assert.match(row(store, id).input_seal, /^[0-9a-f]{64}$/);
  // Each stored replay input changes the seal.
  const original = row(store, csv.id);
  for (const column of ["id", "facility_id", "filename", "sha256", "created_at", "limit_profile_json", "validation_ruleset", "canonical_sha256",
    "source_format", "conversion_version", "contract_sha256", "intake_mapping_json", "screening_options_json", "source_rows_json"])
    assert.notEqual(inputSeal({ ...original, [column]: "changed" }), original.input_seal, column);
}));

test("the guards refuse in-place edits and deletes of an import, and an unsealed insert", async t => withStore(t, async (store, site) => {
  const imported = await store.importCsv(site.id, "day1.csv", day(1));
  const raw = store.db.native;
  for (const column of ["original_csv", "filename", "sha256", "created_at", "screening_options_json", "input_seal", "validation_ruleset", "contract_sha256"]) {
    const value = column === "original_csv" ? Buffer.from("x") : "tampered";
    assert.throws(() => raw.prepare("UPDATE imports SET " + column + "=? WHERE id=?").run(value, imported.id), /immutable|constraint|FOREIGN/i, column);
  }
  assert.throws(() => raw.prepare("UPDATE imports SET input_seal=NULL WHERE id=?").run(imported.id), /immutable/);
  // Results cannot change without a new ledger entry ...
  assert.throws(() => raw.prepare("UPDATE imports SET records_json=? WHERE id=?").run("[]", imported.id), /remediation ledger/);
  assert.throws(() => raw.prepare("UPDATE imports SET remediation_head=? WHERE id=?").run("f".repeat(64), imported.id), /remediation ledger/);
  assert.throws(() => raw.prepare("DELETE FROM imports WHERE id=?").run(imported.id), /cannot be deleted/);
  const copy = row(store, imported.id);
  assert.throws(() => raw.prepare("INSERT INTO imports(id,facility_id,filename,sha256,original_csv,summary_json,records_json,issues_json,totals_json,timeline_json,created_at) VALUES('x',?,?,?,?,?,?,?,?,?,?)")
    .run(site.id, "n.csv", "0".repeat(64), Buffer.from("x"), "{}", "[]", "[]", "[]", "[]", copy.created_at), /seal is required/);
  // ... and the application's own remediation, which appends to the ledger first, still works.
  const fixed = await store.remediateRow(imported.id, 2, "replace", "5.5", "Synthetic correction");
  assert.equal(fixed.records[0].value, "5.5");
  assert.equal(fixed.integrity.status, "verified");
  assert.equal(store.verifyImport(imported.id).status, "verified");
  // Replaying the same head with other results is refused.
  assert.throws(() => raw.prepare("UPDATE imports SET records_json=? WHERE id=?").run("[]", imported.id), /remediation ledger/);
}));

test("opening fails closed when a guard was removed outside the application", async t => withStore(t, async (store, site, folder) => {
  await store.importCsv(site.id, "day1.csv", day(1));
  unguard(store);
  await store.close();
  await assert.rejects(LocalStore.open(folder), /защиты импортов/);
  // Put the guard back by hand (the supported recovery is the backup) and the store opens again.
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(path.join(folder, "izdar-data.sqlite"));
  const { createGuards, dropGuards } = require("../src/import-integrity-schema-v16.cjs");
  const adapter = { run: sql => db.exec(sql) };
  dropGuards(adapter); createGuards(adapter); db.close();
  const reopened = await LocalStore.open(folder);
  assert.equal(reopened.imports().length, 1);
  await reopened.close();
  // t.after closes the original store handle again; closing twice is harmless.
}));

test("a clear seal is never legacy: only the upgrade record makes an import old", async t => withStore(t, async (store, site) => {
  const imported = await store.importCsv(site.id, "day1.csv", day(1));
  assert.equal(store.db.native.prepare("SELECT count(*) c FROM import_legacy_seals").get().c, 0, "a new import is not in the upgrade record");
  unguard(store);
  store.db.run("UPDATE imports SET input_seal=NULL WHERE id=?", [imported.id]);
  assert.equal(store.verifyImport(imported.id).checks.inputs, false);
  // Writing a matching legacy record does not help: the record is append-only data written by the migration,
  // but even a forged one must carry the seal that is stored on the import.
  store.db.run("INSERT INTO import_legacy_seals(import_id,seal,sealed_at,origin) VALUES(?,?,?,'migration')", [imported.id, "0".repeat(64), "2026-01-01T00:00:00.000Z"]);
  assert.equal(store.verifyImport(imported.id).checks.inputs, false);
  reguard(store);
  assert.throws(() => store.db.native.prepare("DELETE FROM import_legacy_seals").run(), /append-only/);
}));
