"use strict";
// The workstation clock can move backwards, for instance after a long
// offline shift. A new file must not invalidate an already verified one.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises"), os = require("node:os"), path = require("node:path");
const { LocalStore } = require("../src/storage.cjs");

const firstTime = Date.parse("2026-12-14T10:00:00Z");
const csv = (id, source, day, code = "PLANT_A") => Buffer.from(
  "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n" +
  [id, code, source, "2026-11-" + day + "T12:00:00Z", "CO2", "5", "kg", "raw"].join(",") + "\n");
const page = name => fs.readFile(path.join(__dirname, "fixtures/gateway", "page-" + name + ".json"));

for (const route of ["csv", "mapped", "gateway"]) {
  test(route + ": a clock correction cannot put new history ahead of an existing snapshot", async t => {
    t.mock.timers.enable({ apis: ["Date"], now: firstTime });
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-history-clock-"));
    let store = await LocalStore.open(folder);
    t.after(async () => { await store.close(); await fs.rm(folder, { recursive: true, force: true }); });
    const org = await store.addOrganization("Synthetic"), site = await store.addFacility(org.id, "PLANT_A", "Test site");
    const first = route === "gateway"
      ? await store.importGateway(site.id, "one.json", await page("one"), true)
      : await store.importCsv(site.id, "first.csv", csv("F", "K1", "01"));
    if (route !== "gateway") await store.remediateRow(first.id, 2, "replace", "7.25", "Synthetic correction");
    const before = store.getImport(first.id);
    assert.equal(store.verifyImport(first.id).status, "verified");
    const submit = async () => {
      if (route === "gateway") return store.importGateway(site.id, "two.json", await page("two"), true);
      if (route === "csv") return store.importCsv(site.id, "next.csv", csv("N", "K1", "02"));
      const raw = Buffer.from("Источник;Дата;Вещество;Значение;Единица\nK1;02.11.2026 17:00;CO2;5;kg\n");
      const { mapping } = store.previewIntake(site.id, "local.csv", raw);
      return store.importMapped(site.id, "local.csv", raw, { ...mapping, utc_offset_minutes: 300 });
    };

    t.mock.timers.setTime(firstTime - 86400000);
    await assert.rejects(submit(), /^Error: intake\.clockBehind$/);
    assert.equal(store.imports(site.id).length, 1);
    assert.equal(store.verifyImport(first.id).status, "verified");
    await store.close();
    store = await LocalStore.open(folder);
    assert.equal(store.verifyImport(first.id).status, "verified");
    const preserved = store.getImport(first.id);
    assert.equal(preserved.dataset.sha256, before.dataset.sha256);
    assert.equal(preserved.created_at, before.created_at);
    assert.equal(preserved.remediation_head, before.remediation_head);

    // The refusal must not burn the file or a Gateway page ID.
    t.mock.timers.setTime(firstTime + 1);
    const retried = await submit();
    assert.equal(store.imports(site.id).length, 2);
    for (const { id } of [first, retried]) assert.equal(store.verifyImport(id).status, "verified");
  });
}

test("the gate compares contributing history only, and allows the same UTC millisecond", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: firstTime });
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-history-clock-"));
  const s = await LocalStore.open(folder);
  t.after(async () => { await s.close(); await fs.rm(folder, { recursive: true, force: true }); });
  const org = await s.addOrganization("Test"), a = await s.addFacility(org.id, "PLANT_A", "One");
  const b = await s.addFacility(org.id, "PLANT_B", "Two");
  const first = await s.importCsv(a.id, "one.csv", csv("A", "K1", "01"));
  t.mock.timers.setTime(firstTime - 60000);
  const unrelated = await s.importCsv(a.id, "two.csv", csv("B", "K2", "02"));
  const other = await s.importCsv(b.id, "three.csv", csv("C", "K1", "03", "PLANT_B"));
  t.mock.timers.setTime(firstTime);
  const same = await s.importCsv(a.id, "four.csv", csv("D", "K1", "04"));
  assert.equal(same.created_at, first.created_at);
  for (const { id } of [first, unrelated, other, same]) assert.equal(s.verifyImport(id).status, "verified");
});
