"use strict";
// Regression tests for the final module acceptance run (synthetic data only).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { LocalStore } = require("../src/storage.cjs");
const { openDemoProfile, DEMO_PROFILE } = require("../src/demo-seed.cjs");

async function open(t, name = "izdar-final-") {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), name));
  const store = await LocalStore.open(folder);
  t.after(async () => { await store.close().catch(() => {}); await fs.rm(folder, { recursive: true, force: true }); });
  return store;
}
const bytes = Buffer.from("observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\no1,PLANTA,S1,2026-10-01T00:00:00Z,CO2,5,kg,raw\n");

test("an array with holes is not a list of values", async t => {
  const store = await open(t);
  const site = await store.addFacility((await store.addOrganization("Synthetic")).id, "PLANTA", "Synthetic");
  const units = []; units[1] = "kg";
  assert.throws(() => store.core.createCoreRevision({ facility_id: site.id, kind: "catalog", code: "SO2", payload: { name: "SO2", aliases: ["SO2"], units, reference: "Synthetic" } }), /core\.invalidRequest/);
  assert.deepEqual(store.core.listCoreRevisions(site.id), []);
});

test("file names that cannot be sealed are refused before anything is stored", async t => {
  const store = await open(t);
  const site = await store.addFacility((await store.addOrganization("Synthetic")).id, "PLANTA", "Synthetic");
  for (const name of ["a\ud800b.csv", "a\u0000b.csv", "a\nb.csv"]) await assert.rejects(store.importCsv(site.id, name, bytes), /Неверное имя файла/);
  const report = await store.importCsv(site.id, "a.csv", bytes);
  assert.equal(store.verifyImport(report.id).status, "verified");
});

test("backups never overwrite the database or its WAL files; limit source codes are text", async t => {
  const store = await open(t);
  const site = await store.addFacility((await store.addOrganization("Synthetic")).id, "PLANTA", "Synthetic");
  for (const suffix of ["", "-wal", "-shm", "-journal"]) await assert.rejects(store.backupTo(store.path + suffix), /рабочую базу/);
  for (const source_id of [5, true, 0, Number.NaN]) await assert.rejects(store.setFacilityLimits(site.id, [{ indicator: "CO2", source_id, max_kg_per_observation: 1 }]), /Неверный порог/);
});

test("a demo folder holding another company's data is never wiped", async t => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-demo-guard-")), folder = path.join(parent, DEMO_PROFILE);
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  await fs.mkdir(folder);
  const real = await LocalStore.open(folder);
  await real.addOrganization("Real company");
  await real.close();
  await assert.rejects(openDemoProfile(folder, LocalStore), /не демо-данные/);
  const again = await LocalStore.open(folder);
  assert.deepEqual(again.organizations().map(o => o.name), ["Real company"]);
  await again.close();
});
