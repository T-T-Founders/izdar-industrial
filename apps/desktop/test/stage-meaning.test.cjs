"use strict";
// Same meaning of a value, unit and time across Desktop stages (shared corpus).
// data/contracts/stage-meaning-cases.json (also run by services/api/tests/test_stage_meaning.py and
// apps/web/lib/__tests__/stage-meaning.test.ts) lists one data row per case with the stored import it must
// give (refused, or the row: quality, value_kg, finding codes, normalized time, PEK export total), typed by
// hand from docs/DATA_CONTRACT.md. Each case goes through: the plant-file intake preview and the mapped
// import it proposes (`mapped` lists the documented intake differences), the plain CSV import, a correction
// that sets the literal as the NEW value of a row with the same unit and time, the replay of that correction
// (verifyImport) and the unsigned PEK export of the imports. `corrections` pins input-profile
// correctionValueProblem. Synthetic data only.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { LocalStore } = require("../src/storage.cjs");
const profile = require("../src/input-profile.cjs");
const CORPUS = require("../../../data/contracts/stage-meaning-cases.json");

const COLUMNS = ["observation_id", "facility_id", "source_id", "observed_at_utc", "indicator", "value", "unit", "status"];
// Findings a corrected value can cause on its own: Desktop refuses a correction that leaves one (it records
// a correction that leaves another error, such as a stale time; the API and Web refuse that one too).
const VALUE_CODES = new Set(["invalid_number", "negative_value", "demo_range", "below_detection_limit", "not_detected", "facility_offline"]);
const csvText = (rows, delimiter) => [COLUMNS, ...rows].map(row => row.map(cell => cell.includes(delimiter) || cell.includes('"') ? '"' + cell + '"' : cell).join(delimiter)).join("\r\n") + "\r\n";
const dataRow = (c, observation, source, value, code = "PLANTA") => [observation, code, source, c.observed_at_utc, "CO2", value, c.unit, "raw"];
const placeholder = c => c.value === "н/обн" ? "abc" : "н/обн";
const meaning = (record, issues) => ({ quality: record.quality, value_kg: record.value_kg, codes: issues.filter(i => i.row === record.row).map(i => i.code).sort(), observed_at_utc: record.observed_at_utc });
const wanted = e => ({ quality: e.quality, value_kg: e.value_kg, codes: [...e.codes].sort(), observed_at_utc: e.observed_at_utc });
// -0 and 0 are one mass: the comparison is numeric.
const same = (a, b) => JSON.stringify({ ...a, value_kg: a.value_kg === 0 ? 0 : a.value_kg }) === JSON.stringify({ ...b, value_kg: b.value_kg === 0 ? 0 : b.value_kg });
function exportTotals(store, id) {
  const lines = Buffer.from(store.exportPek(id, "csv")).toString("utf8").replace(/^﻿/, "").split("\n").map(line => line.split(";"));
  const start = lines.findIndex(r => r[0] === "facility") + 1;
  return Object.fromEntries(lines.slice(start).filter(r => r.length > 5).map(r => [r[1], r[5]]));
}

test("correction values are refused by the same profile rules as file cells", () => {
  for (const item of CORPUS.corrections) {
    assert.ok(typeof profile.correctionValueProblem === "function", "input-profile exports correctionValueProblem");
    assert.deepEqual(profile.correctionValueProblem(item.value, item.row), item.expect, JSON.stringify(item.value));
  }
});

test("preview, mapped import, import, correction, replay and export give the same meaning", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(CORPUS.created_at) });
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-stage-"));
  const store = await LocalStore.open(folder);
  t.after(async () => { await store.close(); await fs.rm(folder, { recursive: true, force: true }); });
  const org = await store.addOrganization("Synthetic stages");
  const site = await store.addFacility(org.id, "PLANTA", "Synthetic"), plant = await store.addFacility(org.id, "PLANTM", "Synthetic plant files");
  const failures = [];
  const expect = (ok, message) => { if (!ok) failures.push(message); };
  const imported = new Map();
  for (const [index, c] of CORPUS.cases.entries()) {
    // 1. Plant-file intake: the preview must fail exactly where the mapped import does, with the same meaning.
    const plantBytes = Buffer.from(csvText([dataRow(c, "o1", "M" + index, c.value, "PLANTM")], c.delimiter));
    const mappedWant = c.mapped ?? c.expect;
    let review = null;
    try { review = store.previewIntake(plant.id, "m" + index + ".csv", plantBytes); } catch (error) { review = { error }; }
    let mapped = null, mappedError = null;
    try { mapped = await store.importMapped(plant.id, "m" + index + ".csv", plantBytes, review.mapping); } catch (error) { mappedError = error; }
    expect(Boolean(review.preview?.error) === Boolean(mappedError), c.name + ": preview " + JSON.stringify(review.preview?.error) + " vs mapped import " + mappedError?.message);
    if (mappedWant.kind === "refused") expect(mappedError !== null, c.name + ": mapped import must be refused");
    else if (mappedError) failures.push(c.name + ": mapped import refused: " + mappedError.message);
    else {
      expect(same(meaning(mapped.records[0], mapped.issues), wanted(mappedWant)), c.name + ": mapped " + JSON.stringify(meaning(mapped.records[0], mapped.issues)));
      expect(exportTotals(store, mapped.id)["M" + index] === (mappedWant.export_total ?? undefined), c.name + ": mapped export");
    }
    // 2. Plain CSV import.
    const bytes = Buffer.from(csvText([dataRow(c, "o1", "I" + index, c.value)], c.delimiter));
    let stored = null, error = null;
    try { stored = await store.importCsv(site.id, "i" + index + ".csv", bytes); } catch (e) { error = e; }
    if (c.expect.kind === "refused") { expect(error !== null, c.name + ": import must be refused"); continue; }
    if (error) { failures.push(c.name + ": import refused: " + error.message); continue; }
    imported.set(c.name, stored.records[0]);
    expect(same(meaning(stored.records[0], stored.issues), wanted(c.expect)), c.name + ": import " + JSON.stringify(meaning(stored.records[0], stored.issues)));
    expect(store.verifyImport(stored.id).status === "verified", c.name + ": import not verified");
    expect(exportTotals(store, stored.id)["I" + index] === (c.expect.export_total ?? undefined), c.name + ": export " + JSON.stringify(exportTotals(store, stored.id)));
  }
  // 3. Correction: one file holds a placeholder row per case (same unit and time); each row is set to the
  // case literal. Cases whose time refuses the whole file have no row to correct.
  const correctable = CORPUS.cases.filter(c => !["t-arabic-digits", "t-year-zero"].includes(c.name));
  const target = await store.importCsv(site.id, "corrections.csv", Buffer.from(csvText(correctable.map((c, i) => dataRow(c, "c" + i, "C" + i, placeholder(c))), ",")));
  for (const [position, c] of correctable.entries()) {
    const row = position + 2, want = c.expect;
    const refused = want.kind === "refused" || want.codes.some(code => VALUE_CODES.has(code));
    let after = null, error = null;
    try { after = await store.remediateRow(target.id, row, "replace", c.value, "Synthetic"); } catch (e) { error = e; }
    if (refused) { expect(error !== null, c.name + ": correction must be refused, got " + JSON.stringify(after && meaning(after.records.find(r => r.row === row), after.issues))); continue; }
    if (error) { failures.push(c.name + ": correction refused: " + error.message); continue; }
    const record = after.records.find(r => r.row === row), got = meaning(record, after.issues);
    expect(same(got, wanted(want)), c.name + ": correction gives " + JSON.stringify(got));
    expect(record.value === imported.get(c.name)?.value, c.name + ": stored literal " + JSON.stringify(record.value));
    // 4. Replay of the ledger through the frozen engine.
    expect(store.verifyImport(target.id).status === "verified", c.name + ": replay mismatch");
    const detail = store.getImport(target.id);
    expect(same(meaning(detail.records.find(r => r.row === row), detail.issues), got), c.name + ": stored after correction");
  }
  // 5. Export of the corrected import.
  const totals = exportTotals(store, target.id);
  for (const [position, c] of correctable.entries())
    expect(totals["C" + position] === (c.expect.kind === "row" && c.expect.export_total !== null ? c.expect.export_total : undefined), c.name + ": corrected export " + totals["C" + position]);
  assert.deepEqual(failures, []);
});
