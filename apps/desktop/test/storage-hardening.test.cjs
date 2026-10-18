"use strict";
// Regression tests for storage defects found by the fuzzing run (synthetic data only).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { LocalStore } = require("../src/storage.cjs");
const { rawRun, raw, downgradeToV15 } = require("./helpers/import-guards.cjs");

const HEAD = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n";
const day = (prefix, values, start = Date.UTC(2026, 9, 1)) => Buffer.from(HEAD + values.map((v, i) =>
  [prefix + i, "PLANTA", "S1", new Date(start + i * 3600000).toISOString().replace(".000Z", "Z"), "CO2", v, "kg", "raw"].join(",")).join("\n") + "\n");
const normal = n => Array.from({ length: n }, (_, i) => (5 + 0.2 * Math.sin(i)).toFixed(3));

async function open(t) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-hardening-"));
  const store = await LocalStore.open(folder);
  t.after(async () => { await store.close(); await fs.rm(folder, { recursive: true, force: true }); });
  const org = await store.addOrganization("Synthetic"), site = await store.addFacility(org.id, "PLANTA", "Synthetic");
  return { store, site, org };
}

test("a CRLF header with LF rows imports every row", async t => {
  const { store, site } = await open(t);
  const rows = Array.from({ length: 24 }, (_, i) => "01.10.2026 " + String(i).padStart(2, "0") + ":00;S1;CO2;" + (5 + i % 3) + ";кг;");
  const bytes = Buffer.from("Дата и время;Источник;Вещество;Значение;Единица;Примечание\r\n" + rows.join("\n") + "\n");
  const proposal = store.previewIntake(site.id, "mixed.csv", bytes);
  assert.equal(proposal.rows, 24);
  const report = await store.importMapped(site.id, "mixed.csv", bytes, { ...proposal.mapping, utc_offset_minutes: 300 });
  assert.equal(report.summary.rows, 24);
});

test("one damaged import is reported, not contagious", async t => {
  const { store, site } = await open(t);
  const bad = await store.importCsv(site.id, "a.csv", day("a", normal(24)));
  const good = await store.importCsv(site.id, "b.csv", day("b", normal(24), Date.UTC(2026, 9, 2)));
  rawRun(store, "UPDATE imports SET records_json='{oops', summary_json='{oops' WHERE id=?", [bad.id]);
  assert.equal(store.verifyImport(bad.id).status, "mismatch");
  assert.throws(() => store.getImport(bad.id), /повреждены/);
  await assert.rejects(store.remediateRow(bad.id, 2, "replace", "1", "Synthetic"), /Целостность импорта нарушена/);
  assert.equal(store.imports(site.id).find(i => i.id === bad.id).summary.damaged, true);
  assert.equal(store.verifyImport(good.id).status, "verified");
  const next = await store.importCsv(site.id, "c.csv", day("c", normal(24), Date.UTC(2026, 9, 3)));
  assert.equal(store.verifyImport(next.id).status, "verified");
});

test("edits to stored inputs are caught even when today's result does not change", async t => {
  const { store, site } = await open(t);
  const report = await store.importCsv(site.id, "a.csv", day("a", normal(24)));
  const original = store.db.exec("SELECT screening_options_json, created_at, filename FROM imports")[0].values[0];
  for (const [column, value] of [["screening_options_json", JSON.stringify({ ...JSON.parse(original[0]), reporting_utc_offset_minutes: 301 })],
    ["created_at", original[1].replace(/\.(\d{3})Z$/, (_, ms) => "." + String((Number(ms) + 1) % 1000).padStart(3, "0") + "Z")], ["filename", "other.csv"]]) {
    rawRun(store, "UPDATE imports SET " + column + "=? WHERE id=?", [value, report.id]);
    assert.equal(store.verifyImport(report.id).status, "mismatch", column);
    rawRun(store, "UPDATE imports SET screening_options_json=?, created_at=?, filename=? WHERE id=?", [...original, report.id]);
    assert.equal(store.verifyImport(report.id).status, "verified");
  }
});

test("imports in flight see each other and settings changed just before", async t => {
  const { store, site } = await open(t);
  const [a, b] = await Promise.all([store.importCsv(site.id, "a.csv", day("a", normal(24))), store.importCsv(site.id, "b.csv", day("b", normal(24)))]);
  assert.equal([a, b].reduce((n, r) => n + r.issues.filter(i => i.code === "duplicate_import").length, 0), 24);
  store.setReportingOffset(site.id, 0);
  const c = await store.importCsv(site.id, "c.csv", day("c", ["1", "2"], Date.UTC(2026, 9, 5, 22)));
  assert.equal(c.reporting_utc_offset_minutes, 0);
});

test("a history of zeros does not switch off screening of the next file", async t => {
  const { store, site } = await open(t);
  await store.importCsv(site.id, "stopped.csv", day("z", Array(24).fill("0")));
  const next = await store.importCsv(site.id, "next.csv", day("n", [...normal(11), "5000"], Date.UTC(2026, 9, 2)));
  assert.deepEqual(next.issues.map(i => i.code), ["scale_suspect"]);
});

test("corrections need a visible reason and a real row and action; names stay unique and clean", async t => {
  const { store, site, org } = await open(t);
  const report = await store.importCsv(site.id, "a.csv", day("a", ["-1", "5"]));
  await assert.rejects(store.remediateRow(report.id, 2, "replace", "1", "​​"), /непустая причина/);
  await assert.rejects(store.remediateRow(report.id, 2, "replace", "1", "ok\u0000"), /непустая причина/);
  await assert.rejects(store.remediateRow(report.id, 1, "replace", "1", "Synthetic"), /Строка не найдена/);
  await assert.rejects(store.remediateRow(report.id, 2, "delete", "1", "Synthetic"), /Неизвестное действие/);
  await assert.rejects(store.addOrganization(" synthetic "), /уже есть/);
  await assert.rejects(store.addOrganization("Name\r=1+1"), /служебных знаков/);
  await assert.rejects(store.addFacility(org.id, "-2-3", "Formula-like"), /Код площадки/);
  const limits = await store.setFacilityLimits(site.id, [{ indicator: "CO2", max_kg_per_observation: 10, junk: "x".repeat(1000) }]);
  assert.deepEqual(limits.limits, [{ indicator: "CO2", max_kg_per_observation: 10 }]);
});

// Windows: a rename over a file that is open elsewhere fails with EPERM until the handle closes.
async function withWindowsRename(t, failures) {
  const { atomicWrite } = require("../src/storage.cjs");
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-rename-"));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const file = path.join(folder, "preferences.json");
  await fs.writeFile(file, "old\n");
  const realRename = fs.rename, platform = Object.getOwnPropertyDescriptor(process, "platform");
  let calls = 0;
  fs.rename = async (...args) => {
    if (calls++ < failures) throw Object.assign(new Error("EPERM: operation not permitted, rename"), { code: "EPERM" });
    return realRename(...args);
  };
  Object.defineProperty(process, "platform", { value: "win32" });
  t.after(() => { fs.rename = realRename; Object.defineProperty(process, "platform", platform); });
  return { atomicWrite, file, folder, calls: () => calls };
}

test("a locked file is replaced once the Windows rename succeeds", async t => {
  const { atomicWrite, file, folder, calls } = await withWindowsRename(t, 2);
  await atomicWrite(file, Buffer.from("new\n"));
  assert.equal(await fs.readFile(file, "utf8"), "new\n");
  assert.equal(calls(), 3);
  assert.deepEqual(await fs.readdir(folder), ["preferences.json"]);
});

test("a file that stays locked keeps its old content and leaves no temp file", async t => {
  const { atomicWrite, file, folder } = await withWindowsRename(t, 100);
  await assert.rejects(atomicWrite(file, Buffer.from("new\n")), { code: "EPERM" });
  assert.equal(await fs.readFile(file, "utf8"), "old\n");
  assert.deepEqual(await fs.readdir(folder), ["preferences.json"]);
});
