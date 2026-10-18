"use strict";
// Review findings 1 and 2: a value literal the engine would read as 0 or infinity (1e-400 -> a valid
// 0 kg row) is never stored as a measurement: a CSV file is refused like the API refuses it (422),
// a correction with such a literal is refused.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { LocalStore } = require("../src/storage.cjs");
const { lossless, lossyValue, lossyValueRows, lossyMessage } = require("../src/value-literals.cjs");

const HEAD = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n";
const row = (id, value, hour = 8) => [id, "PLANTA", "S1", "2026-10-01T" + String(hour).padStart(2, "0") + ":00:00Z", "CO2", value, "kg", "raw"].join(",");

async function withStore(t, fn) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-literals-"));
  const store = await LocalStore.open(folder);
  t.after(async () => { await store.close(); await fs.rm(folder, { recursive: true, force: true }); });
  const org = await store.addOrganization("Synthetic literals"), site = await store.addFacility(org.id, "PLANTA", "Synthetic site");
  return fn(store, site);
}
const count = store => store.db.native.prepare("SELECT count(*) c FROM imports").get().c;

test("the lossless rule matches intake-v4 and the API", () => {
  for (const text of ["5", "0", "0.000", "0e5", "-0", "1,25", "1e-300", "2.2250738585072014e-308", "1.7e308", "<0.001", "abc", "", " 5 "]) assert.equal(lossless(text), text, text);
  assert.equal(lossless("1e-400"), "unrepresentable:1e-400");
  assert.equal(lossless(" 1E999 "), "unrepresentable:1E999");
  assert.equal(lossless("5e-324"), "unrepresentable:5e-324", "a subnormal keeps almost no digits");
  assert.equal(lossless("1" + "0".repeat(399)), "unrepresentable:1" + "0".repeat(399));
  assert.equal(lossyValue("1e-400"), "1e-400");
  assert.equal(lossyValue("1.5"), null);
});

test("lossy rows are numbered as the validator numbers them; files it cannot read are left to it", () => {
  const csv = text => Buffer.from(text);
  assert.deepEqual(lossyValueRows(csv(HEAD + row("a", "1e-400") + "\n\n" + row("b", "5", 9) + "\n" + row("c", "1e999", 10) + "\n")), [[2, "1e-400"], [4, "1e999"]]);
  // Semicolons, a BOM, a Russian header and Windows-1251 bytes are read like the validator reads them.
  const semicolon = "\ufeffID наблюдения;Площадка;Источник;Дата и время UTC;Показатель;Значение;Единица;Статус\na;PLANTA;S1;2026-10-01T08:00:00Z;CO2;1e-400;kg;raw\n";
  assert.deepEqual(lossyValueRows(csv(semicolon)), [[2, "1e-400"]]);
  // 0xE0 is "а" in Windows-1251 and invalid UTF-8.
  const bytes = Buffer.concat([Buffer.from(HEAD), Buffer.from([0xe0]), Buffer.from(",PLANTA,S1,2026-10-01T08:00:00Z,CO2,1e-400,kg,raw\n")]);
  assert.deepEqual(lossyValueRows(bytes), [[2, "1e-400"]]);
  assert.deepEqual(lossyValueRows(csv(HEAD + row("a", "5") + "\n")), []);
  assert.deepEqual(lossyValueRows(csv('a,b\n"broken,1e-400\n')), [], "unparseable: the validator reports it");
  assert.deepEqual(lossyValueRows(csv("observation_id,facility_id\nx,1e-400\n")), [], "no value column");
  assert.deepEqual(lossyValueRows(csv("value,Value\n1e-400,1\n")), [], "two value columns: the validator refuses the header");
  assert.deepEqual(lossyValueRows(csv(HEAD + "short,row\n")), [], "a short row has no value cell");
  assert.deepEqual(lossyValueRows(Buffer.alloc(0)), []);
  const many = Array.from({ length: 7 }, (_, i) => [i + 2, "1e-400"]);
  assert.match(lossyMessage(many), /^Значение нельзя представить числом .*строка 2: 1e-400, .*строка 6: 1e-400 \(и ещё 2\)\. Исправьте/);
});

test("a CSV file with a value that would become 0 kg or infinity is refused before anything is stored", async t => withStore(t, async (store, site) => {
  await assert.rejects(store.importCsv(site.id, "tiny.csv", Buffer.from(HEAD + row("a", "1e-400") + "\n" + row("b", "5", 9) + "\n")),
    /^Error: Значение нельзя представить числом \(оно стало бы 0 или бесконечностью\): строка 2: 1e-400\. Исправьте значение в файле/);
  await assert.rejects(store.importCsv(site.id, "huge.csv", Buffer.from(HEAD + row("b", "5", 9) + "\n" + row("a", "1e999") + "\n")), /строка 3: 1e999/);
  assert.equal(count(store), 0, "nothing was stored");
  // An ordinary zero is a measurement, not a lost literal.
  const zero = await store.importCsv(site.id, "zero.csv", Buffer.from(HEAD + row("z", "0") + "\n" + row("y", "0.000", 9) + "\n"));
  assert.deepEqual(zero.records.map(r => [r.value_kg, r.quality]), [[0, "valid"], [0, "valid"]]);
}));

test("a correction to 1e-400 is refused instead of becoming a valid 0 kg row", async t => withStore(t, async (store, site) => {
  const imported = await store.importCsv(site.id, "day.csv", Buffer.from(HEAD + row("a", "5") + "\n" + row("b", "abc", 9) + "\n"));
  for (const value of ["1e-400", " 1e-400 ", "1E999", "-5e-324"])
    await assert.rejects(store.remediateRow(imported.id, 3, "replace", value, "Synthetic correction"), /^Error: Исправление нельзя представить числом \(оно стало бы 0 или бесконечностью\): /, value);
  assert.deepEqual(store.remediationHistory(imported.id), []);
  const fixed = await store.remediateRow(imported.id, 3, "replace", "0", "Synthetic correction to zero");
  assert.deepEqual([fixed.records[1].value_kg, fixed.records[1].quality], [0, "valid"]);
  assert.equal(fixed.integrity.status, "verified");
}));

test("the refusals are translated in kk and en", async () => {
  const sandbox = { window: {}, document: { documentElement: {} }, Intl };
  vm.runInNewContext(await fs.readFile(path.resolve(__dirname, "../ui/i18n.js"), "utf8"), sandbox);
  const i18n = sandbox.window.I18N;
  const file = lossyMessage(Array.from({ length: 6 }, (_, i) => [i + 2, "1e-400"]));
  i18n.setLanguage("en");
  assert.equal(i18n.serverText(file), "A value cannot be represented as a number (it would become 0 or infinity): row 2: 1e-400, row 3: 1e-400, row 4: 1e-400, row 5: 1e-400, row 6: 1e-400 (+1 more). Correct the value in the file and load it again.");
  assert.equal(i18n.serverText(lossyMessage([[2, "1.5e-400"]])), "A value cannot be represented as a number (it would become 0 or infinity): row 2: 1.5e-400. Correct the value in the file and load it again.");
  assert.equal(i18n.serverText("Исправление нельзя представить числом (оно стало бы 0 или бесконечностью): 1e-400"), "The correction cannot be represented as a number (it would become 0 or infinity): 1e-400");
  i18n.setLanguage("kk");
  assert.match(i18n.serverText(lossyMessage([[2, "1e-400"]])), /^Мәнді санмен көрсету мүмкін емес .*: 2-жол: 1e-400\. Файлдағы/);
  assert.match(i18n.serverText("Исправление нельзя представить числом (оно стало бы 0 или бесконечностью): 1e-400"), /^Түзетуді санмен/);
  i18n.setLanguage("ru");
  assert.equal(i18n.serverText(file), file);
});
