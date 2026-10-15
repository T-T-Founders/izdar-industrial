"use strict";
// Every screen names a row by its number in the plant file (synthetic files only).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { LocalStore } = require("../src/storage.cjs");

test("the corrections log and the import index use the file's row numbers and name the file", async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-rows-"));
  const store = await LocalStore.open(folder);
  t.after(async () => { await store.close(); await fs.rm(folder, { recursive: true, force: true }); });
  const org = await store.addOrganization("Synthetic rows"), site = await store.addFacility(org.id, "PLANTA", "Synthetic site");
  // Title rows and a blank line: the two measurements are file rows 5 and 7, canonical rows 2 and 3.
  const bytes = Buffer.from("Журнал ПЭК\nПериод: октябрь 2026\n\nИсточник;Дата и время;Вещество;Значение;Ед. изм.\nS5;2026-10-01T08:00:00Z;CO;1;кг\n\nS5;2026-10-01T09:00:00Z;SO2;abc;кг\n");
  const proposal = store.previewIntake(site.id, "journal.csv", bytes);
  const plant = await store.importMapped(site.id, "journal.csv", bytes, proposal.mapping);
  await store.remediateRow(plant.id, 3, "replace", "2", "Synthetic typo");
  // A legacy canonical CSV numbers its rows as the file does.
  const legacy = await store.importCsv(site.id, "legacy.csv", Buffer.from("observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\no1,PLANTA,S1,2026-10-01T00:00:00Z,SO2,<0.001,kg,raw\n"));
  await store.remediateRow(legacy.id, 2, "replace", "0.2", "Synthetic legacy fix");

  const log = store.auditTrail(site.id);
  const byFile = Object.fromEntries(log.map(e => [e.filename, e]));
  assert.equal(byFile["journal.csv"].row_number, 3, "the ledger keeps the canonical row");
  assert.equal(byFile["journal.csv"].file_row, 7);
  assert.equal(byFile["legacy.csv"].file_row, 2);

  const index = Object.fromEntries(store.importIndex(site.id).map(i => [i.id, i]));
  assert.deepEqual(index[plant.id].source_rows, [5, 7]);
  assert.equal(index[legacy.id].source_rows, null);
  assert.deepEqual(index[plant.id].indicators.sort(), ["CO", "SO2"]);
  assert.throws(() => store.importIndex("missing"), /Площадка не найдена/);
});
