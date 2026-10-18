"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const intake = require("../src/intake-v3.cjs");
const { LocalStore } = require("../src/storage.cjs");
const { legacyEdit } = require("./helpers/import-guards.cjs");

async function withStore(t, code = "AZF-01") {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-intake3-"));
  const store = await LocalStore.open(folder);
  t.after(async () => { await store.close(); await fs.rm(folder, { recursive: true, force: true }); });
  const org = await store.addOrganization("Synthetic plant"), site = await store.addFacility(org.id, code, "Synthetic");
  return { store, site };
}
// Synthetic plant journal: Cyrillic source names, Russian substances, local time.
const journal = (rows = ["ИЗА-1;01.10.2026 08:00;Диоксид серы;1,25;кг", "ИЗА №0002;01.10.2026 09:00;Сернистый газ;1,30;кг"]) =>
  Buffer.from("Журнал ПЭК за октябрь;;;;\r\nИсточник;Дата;Вещество;Значение;Ед. изм.\r\n" + rows.join("\r\n") + "\r\n");

test("Cyrillic plant identifiers become stable Latin codes", () => {
  const cases = { "ИЗА-1": "IZA-1", "ИЗА №0001": "IZA-0001", "Источник №1": "ISTOCHNIK-1", "ЖУК": "ZHUK", "Жук": "ZHUK",
    "Қазақ-Ұ": "QAZAQ-U", "SRC-1": "SRC-1", "src_1": "src_1", "12.0": "12", "Котёл 2 (труба)": "KOTEL-2-TRUBA" };
  for (const [raw, code] of Object.entries(cases)) assert.equal(intake.identifier(raw), code, raw);
  assert.equal(intake.identifier("—"), "—", "nothing to keep: the validator reports it");
  const long = intake.identifier("Ә".repeat(80));
  assert.ok(/^A{55}-[0-9a-f]{8}$/.test(long) && long.length === 64);
  assert.notEqual(intake.identifier("Ә".repeat(80)), intake.identifier("Ә".repeat(81)));
});

test("a plant journal with Cyrillic sources imports, verifies and replays", async t => {
  const { store, site } = await withStore(t);
  const bytes = journal();
  const proposal = store.previewIntake(site.id, "journal.csv", bytes);
  assert.match(proposal.preview.error, /intake\.timeZoneRequired/, "local times need an explicit offset first");
  const mapping = { ...proposal.mapping, utc_offset_minutes: 300 };
  assert.deepEqual(store.previewMapping(site.id, "journal.csv", bytes, mapping).rows.map(r => r.values[2]), ["IZA-1", "IZA-0002"]);
  const report = await store.importMapped(site.id, "journal.csv", bytes, mapping);
  assert.equal(report.summary.accepted_rows, 2);
  assert.deepEqual(report.issues, []);
  assert.deepEqual(report.records.map(r => [r.observation_id.replace(/-[0-9a-f]{8}$/, ""), r.source_id, r.indicator, r.observed_at_utc]),
    [["R3", "IZA-1", "SO2", "2026-10-01T03:00:00Z"], ["R4", "IZA-0002", "SO2", "2026-10-01T04:00:00Z"]]);
  assert.equal(store.verifyImport(report.id).status, "verified");
  await store.remediateRow(report.id, 2, "replace", "1,5", "Synthetic journal recheck");
  assert.equal(store.verifyImport(report.id).status, "verified");
  // The same layout is remembered and needs only the facility confirmation next time.
  const again = store.previewIntake(site.id, "journal-2.csv", journal(["ИЗА-1;02.10.2026 08:00;Диоксид серы;1,2;кг"]));
  assert.equal(again.mapping.utc_offset_minutes, 300);
  // New imports use intake-v4 (intake-v3 replays its stored imports only).
  assert.equal(again.mapping.v, "intake-v4");
});

test("two different source names that share a code are rejected", async t => {
  const { store, site } = await withStore(t);
  const bytes = journal(["ИЗА-1;01.10.2026 08:00;SO2;1;кг", "IZA-1;01.10.2026 09:00;SO2;1;кг"]);
  const { mapping } = store.previewIntake(site.id, "clash.csv", bytes);
  await assert.rejects(store.importMapped(site.id, "clash.csv", bytes, { ...mapping, utc_offset_minutes: 300 }), /«ИЗА-1» и «IZA-1» дают одинаковый код IZA-1/);
  assert.equal(store.imports(site.id).length, 0);
});

test("a Cyrillic facility column matches the Latin site code", async t => {
  const { store, site } = await withStore(t);
  const bytes = Buffer.from("Площадка;Источник;Дата;Вещество;Значение;Единица\nАЗФ-01;ИЗА-1;2026-10-01T10:00:00Z;CO2;1;kg\n");
  const proposal = store.previewIntake(site.id, "site.csv", bytes);
  assert.ok(!proposal.reasons.includes("facility_code"));
  const report = await store.importMapped(site.id, "site.csv", bytes, proposal.mapping);
  assert.equal(report.records[0].facility_id, "AZF-01");
});

test("layouts remembered by intake-v2 are reused and v2 imports still replay", async t => {
  const { store, site } = await withStore(t);
  const v2 = require("../src/intake-v2.cjs");
  const bytes = Buffer.from("№;Источник;Дата;Вещество;Значение;Ед. изм.\r\n1;S1;01.10.2026 08:00;SO2;1;кг\r\n");
  const source = v2.readSource(bytes, "old.csv"), old = { ...v2.suggest(source, site.code).mapping, utc_offset_minutes: 300 };
  const imported = await store.importMapped(site.id, "old.csv", bytes, { ...old, v: "intake-v4", excluded_sheets: [] });
  // Simulate a Desktop build that stored this import with intake-v2 (which had no intake-v4 keys).
  const { source_names: _n, excluded_sheets: _e, ambiguous_numbers: _a, source_map: _s, skipped_rows: _k, ...stored } = JSON.parse(store.db.exec("SELECT intake_mapping_json FROM imports")[0].values[0][0]);
  legacyEdit(store, "UPDATE imports SET conversion_version='intake-v2', source_rows_json=NULL, input_seal=NULL, intake_mapping_json=?", [JSON.stringify({ ...stored, v: "intake-v2" })]);
  store.db.run("UPDATE facilities SET intake_mapping_json=?", [JSON.stringify([{ ...stored, v: "intake-v2" }])]);
  assert.equal(store.verifyImport(imported.id).status, "verified");
  const next = store.previewIntake(site.id, "next.csv", Buffer.from("№;Источник;Дата;Вещество;Значение;Ед. изм.\r\n2;S1;02.10.2026 08:00;SO2;1;кг\r\n"));
  assert.equal(next.mapping.v, "intake-v4");
  assert.equal(next.mapping.utc_offset_minutes, 300);
  assert.equal(next.needsReview, false);
  assert.deepEqual(next.reasons, []);
});
