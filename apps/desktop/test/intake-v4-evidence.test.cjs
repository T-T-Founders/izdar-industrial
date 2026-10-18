"use strict";
// Review findings P3: what the converter leaves out is sealed with the import and replayed, and a number
// that loses its value in conversion is rejected as invalid_number before it can become 0 or infinity.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const intake = require("../src/intake-v4.cjs");
const { LocalStore } = require("../src/storage.cjs");
const { inputSeal } = require("../src/import-integrity-schema-v16.cjs");
const { raw } = require("./helpers/import-guards.cjs");

const HEAD = "ID измерения;Источник;Дата и время;Вещество;Значение;Ед. изм.\n";
const csv = lines => Buffer.from(HEAD + lines.join("\n") + "\n");

async function open(t) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-v4-evidence-"));
  const store = await LocalStore.open(folder);
  t.after(async () => { await store.close(); await fs.rm(folder, { recursive: true, force: true }); });
  const org = await store.addOrganization("Synthetic"), site = await store.addFacility(org.id, "PLANT_A", "Synthetic");
  return { store, site };
}
const load = async (store, site, name, bytes, patch = {}) => {
  const proposal = store.previewIntake(site.id, name, bytes);
  return store.importMapped(site.id, name, bytes, { ...proposal.mapping, utc_offset_minutes: 300, ...patch });
};
const mappingRow = (store, id) => JSON.parse(store.db.native.prepare("SELECT intake_mapping_json m FROM imports WHERE id=?").get(id).m);

const WITH_SKIPPED = csv([
  "A1;S1;01.10.2026 08:00;CO2;10;кг",
  ";Итого за сутки;01.10.2026;;10;кг",
  "ID измерения;Источник;Дата и время;Вещество;Значение;Ед. изм.",
  "Подпись;Подпись;Подпись;Подпись;Подпись;Подпись",
  "A2;S1;01.10.2026 09:00;CO2;11;кг",
]);

test("skipped rows are stored sealed with their file row, reason and cells, shown by the import and replayed", async t => {
  const { store, site } = await open(t);
  const report = await load(store, site, "skip.csv", WITH_SKIPPED);
  assert.equal(report.summary.accepted_rows, 2);
  assert.deepEqual(report.skipped_rows, { count: 3, rows: [
    { row: 3, reason: "totals", cells: ["", "Итого за сутки", "01.10.2026", "", "10", "кг"] },
    { row: 4, reason: "header", cells: ["ID измерения", "Источник", "Дата и время", "Вещество", "Значение", "Ед. изм."] },
    { row: 5, reason: "text", cells: Array(6).fill("Подпись") },
  ] });
  assert.equal(report.integrity.status, "verified");
  // A file with nothing skipped records that too.
  const clean = await load(store, site, "clean.csv", csv(["B1;S1;02.10.2026 08:00;CO2;10;кг"]));
  assert.deepEqual(clean.skipped_rows, { count: 0, rows: [] });
  // A layout remembered for the next file carries no row evidence.
  const layout = JSON.parse(store.db.native.prepare("SELECT intake_mapping_json m FROM facilities").get().m);
  assert.ok(layout.every(l => l.skipped_rows === undefined));
});

test("the evidence is part of the seal and of the replay", async t => {
  const { store, site } = await open(t);
  const report = await load(store, site, "skip.csv", WITH_SKIPPED);
  const forge = change => raw(store, db => {
    const row = store.db.native.prepare("SELECT * FROM imports WHERE id=?").get(report.id), mapping = JSON.parse(row.intake_mapping_json);
    change(mapping);
    const next = { ...row, intake_mapping_json: JSON.stringify(mapping) };
    db.run("UPDATE imports SET intake_mapping_json=?, input_seal=? WHERE id=?", [next.intake_mapping_json, inputSeal(next), report.id]);
  });
  const original = mappingRow(store, report.id);
  // Even with the seal recomputed, the replay skips other rows than the stored list says.
  forge(m => { m.skipped_rows.rows.pop(); });
  assert.equal(store.verifyImport(report.id).checks.canonical_source, false);
  forge(m => { m.skipped_rows = structuredClone(original.skipped_rows); m.skipped_rows.rows[0].cells[1] = "Другое"; });
  assert.equal(store.verifyImport(report.id).status, "mismatch");
  forge(m => { m.skipped_rows = structuredClone(original.skipped_rows); });
  assert.equal(store.verifyImport(report.id).status, "verified");
  // Without recomputing the seal the edit is the input check's.
  raw(store, db => db.run("UPDATE imports SET intake_mapping_json=? WHERE id=?", [JSON.stringify({ ...original, skipped_rows: { count: 0, rows: [] } }), report.id]));
  assert.equal(store.verifyImport(report.id).checks.inputs, false);
  // The mapping check bounds the shape.
  const source = intake.readSource(WITH_SKIPPED, "skip.csv"), p = intake.suggest(source, "PLANT_A");
  const mapping = { ...p.mapping, utc_offset_minutes: 300 };
  for (const bad of [{ count: 1 }, { count: 1, rows: [{ row: 0, reason: "totals", cells: [] }] }, { count: 1, rows: [{ row: 3, reason: "other", cells: [] }] },
    { count: 1, rows: [{ row: 3, reason: "totals", cells: Array(17).fill("x") }] }, { count: 0, rows: [{ row: 3, reason: "totals", cells: [] }] }])
    assert.throws(() => intake.convert(source, { ...mapping, skipped_rows: bad }, "PLANT_A"), /intake\.invalidMapping/);
  assert.throws(() => intake.convert(source, { ...mapping, skipped_rows: { count: 0, rows: [] } }, "PLANT_A"), /intake\.skippedRowsChanged/);
});

test("the evidence is bounded: 200 rows, 16 cells of 100 characters", async t => {
  const lines = ["A1;S1;01.10.2026 08:00;CO2;10;кг"];
  for (let i = 0; i < 230; i++) lines.push(";Итого " + i + " " + "я".repeat(150) + ";01.10.2026;;1;кг");
  const source = intake.readSource(csv(lines), "many.csv"), p = intake.suggest(source, "PLANT_A");
  const evidence = intake.skippedRows(source, { ...p.mapping, utc_offset_minutes: 300 }, "PLANT_A");
  assert.equal(evidence.count, 230);
  assert.equal(evidence.rows.length, 200);
  assert.ok(evidence.rows.every(r => r.cells.every(c => [...c].length <= 101)));
  assert.ok(evidence.rows[0].cells[1].endsWith("…"));
});

// --- numbers that lose their value ------------------------------------------------------------
test("a literal that underflows or overflows is invalid_number, not 0 or infinity", async t => {
  const { store, site } = await open(t);
  const values = ["1e-400", "1e999", "-1e999", "1E-320", "5e-324", "1e5000", "0.5", "1.5e0", "0e5", "0,25"];
  const report = await load(store, site, "lossy.csv", csv(values.map((v, i) => "L" + i + ";S1;01.10.2026 " + String(8 + i).padStart(2, "0") + ":00;CO2;" + v + ";кг")));
  const byValue = Object.fromEntries(report.records.map(r => [r.value.replace(/^unrepresentable:/, ""), r]));
  for (const lost of ["1e-400", "1e999", "-1e999", "1E-320", "5e-324", "1e5000"]) {
    assert.match(byValue[lost].value, /^unrepresentable:/, lost);
    assert.equal(byValue[lost].value_kg, null, lost);
    assert.ok(report.issues.some(i => i.row === byValue[lost].row && i.code === "invalid_number"), lost);
  }
  // Ordinary values, including a true zero in exponent form, are untouched.
  assert.deepEqual(["0.5", "1.5e0", "0e5", "0,25"].map(v => byValue[v].value), ["0.5", "1.5e0", "0e5", "0,25"]);
  assert.deepEqual(["0.5", "1.5e0", "0e5", "0,25"].map(v => byValue[v].value_kg), [0.5, 1.5, 0, 0.25]);
  assert.equal(report.summary.accepted_rows, 4);
  assert.equal(store.verifyImport(report.id).status, "verified");
  // The operator decides the real value, recorded in the ledger.
  const row = byValue["1e-400"].row;
  // 0.0001 is at most 1/500 of the file's typical level: the row would stay in error (scale_suspect), so the
  // replacement is refused as on the API; a value of the usual size is recorded.
  await assert.rejects(store.remediateRow(report.id, row, "replace", "0.0001", "Synthetic: value read from the logbook"),
    /в строке остаются ошибки: scale_suspect$/);
  const fixed = await store.remediateRow(report.id, row, "replace", "0.3", "Synthetic: value read from the logbook");
  assert.equal(fixed.records.find(r => r.row === row).value_kg, 0.3);
  assert.equal(store.verifyImport(report.id).status, "verified");
});
