"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { LocalStore } = require("../src/storage.cjs");
const { rawRun, raw, downgradeToV15 } = require("./helpers/import-guards.cjs");
const { periodInput, calculateCoverage, recordHash } = require("../src/accounting.cjs");

const HEAD = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n";
const time = hour => `2026-10-01T${String(hour).padStart(2, "0")}:00:00Z`;
const period = { start_utc: time(0), end_utc: time(4) };
const makeFact = (id, a, b, value = "1", extra = {}) => ({ id, fact_type: "interval_mass", start_utc: time(a), end_utc: time(b),
  value_text: value, unit: "kg", observation_id: id, observed_at_utc: time(b), ...extra });

async function setup(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-period-"));
  const store = await LocalStore.open(dir);
  t.after(async () => { await store.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const org = await store.addOrganization("Synthetic accounting"), facility = await store.addFacility(org.id, "PLANTA", "Test site");
  const source = await store.accounting.createEmissionSource({ facility_id: facility.id, code: "S1", name: "Қазандық / Котёл" });
  const reporting = await store.accounting.createReportingPeriod({ facility_id: facility.id, name: "Synthetic four hours", start: time(0), end: time(4), time_zone: "UTC" });
  const importRows = (name, rows) => store.importCsv(facility.id, name, Buffer.from(HEAD + rows.join("\n") + "\n"));
  const bind = (imported, start = time(0), end = time(2), extra = {}) => store.accounting.createPeriodMeasurement({
    source_id: source.id, period_id: reporting.id, import_id: imported.id, row_number: 2,
    fact_type: "interval_mass", start, end, reason: "Synthetic verified interval evidence", ...extra });
  const request = { source_id: source.id, period_id: reporting.id, indicator: "CO2" };
  return { dir, store, org, facility, source, reporting, importRows, bind, request };
}

test("coverage uses half-open intervals, exact gaps and no fabricated mass", () => {
  const facts = [makeFact("a", 0, 1), makeFact("b", 2, 4)];
  const result = calculateCoverage(period, facts, {});
  assert.equal(result.covered_ms, 3 * 3600000);
  assert.deepEqual(result.gaps, [{ start_utc: "2026-10-01T01:00:00.000Z", end_utc: "2026-10-01T02:00:00.000Z" }]);
  assert.equal(result.status, "partial"); assert.equal(result.accounted_mass, null);
  assert.equal(result.mass_status, "methodology_required");
  assert.equal(recordHash(result), recordHash(calculateCoverage(period, [...facts].reverse(), {})));
});

test("duplicate intervals collapse; conflicts and transitive overlaps cannot pick a winner", () => {
  let result = calculateCoverage(period, [makeFact("a", 0, 2), makeFact("b", 0, 2)], {});
  assert.equal(result.covered_ms, 2 * 3600000); assert.ok(result.findings.some(f => f.code === "duplicate_interval"));
  result = calculateCoverage(period, [makeFact("a", 0, 2), makeFact("b", 0, 2, "2")], {});
  assert.equal(result.covered_ms, 0); assert.equal(result.status, "requires_review");
  assert.ok(result.findings.some(f => f.code === "conflicting_interval"));
  result = calculateCoverage(period, [makeFact("a", 0, 2), makeFact("b", 1, 3), makeFact("c", 2, 4)], {});
  assert.equal(result.covered_ms, 0);
  assert.ok(result.findings.some(f => f.code === "overlapping_interval" && f.fact_ids.length === 3));
  // Conflicting exact duplicates must still invalidate their overlapping neighbor.
  result = calculateCoverage(period, [makeFact("a", 0, 2), makeFact("b", 0, 2, "2"), makeFact("c", 1, 3)], {});
  assert.equal(result.covered_ms, 0);
});

test("repeated observation identity cannot be relabelled into two disjoint intervals", () => {
  const result = calculateCoverage(period, [makeFact("a", 0, 2, "1", { observation_id: "same" }),
    makeFact("b", 2, 4, "1", { observation_id: "same" })], {});
  assert.equal(result.covered_ms, 0);
  assert.ok(result.findings.some(f => f.code === "conflicting_observation"));
});

test("legacy UTC timestamp spellings cannot hide conflicting assignments", () => {
  const result = calculateCoverage(period, [
    makeFact("a", 0, 1, "1", { observed_at_utc: "2026-10-01T01:00:00.1Z" }),
    makeFact("b", 2, 3, "1", { observed_at_utc: "2026-10-01T01:00:00.100+00:00" }),
  ], {});
  assert.equal(result.covered_ms, 0);
  assert.ok(result.findings.some(f => f.code === "conflicting_observation"));
});

test("instantaneous, estimated and cumulative readings never imply period coverage", () => {
  const result = calculateCoverage(period, ["instantaneous", "estimated", "cumulative_meter"].map((fact_type, i) =>
    makeFact(String(i), 0, 4, "100", { fact_type, observed_at_utc: time(i + 1) })), {});
  assert.equal(result.status, "insufficient_data"); assert.equal(result.covered_ms, 0);
  assert.equal(result.findings.filter(f => f.code === "no_interval_semantics").length, 3);
  assert.equal(result.accounted_mass, null);
});

test("period boundaries validate calendar, offsets, IANA zones and DST", () => {
  const base = { facility_id: "12345678-1234-1234-1234-123456789abc", name: "DST", time_zone: "Europe/Berlin",
    start: "2026-03-29T00:00:00+01:00", end: "2026-03-30T00:00:00+02:00" };
  const p = periodInput(base);
  assert.equal(Date.parse(p.end_utc) - Date.parse(p.start_utc), 23 * 3600000);
  assert.equal(p.start_original, base.start);
  const autumn = periodInput({ ...base, start: "2026-10-25T00:00:00+02:00", end: "2026-10-26T00:00:00+01:00" });
  assert.equal(Date.parse(autumn.end_utc) - Date.parse(autumn.start_utc), 25 * 3600000);
  for (const patch of [{ start: "2026-02-30T00:00:00+01:00" }, { start: "2026-03-29T02:30:00+01:00" },
    { start: "2026-03-29T00:00:00" }, { end: base.start }, { time_zone: "Fake/Zone" },
    { start: "2026-03-29T00:00:00+14:01" }, { start: "2026-03-29T00:00:00-00:00" }]) assert.throws(() => periodInput({ ...base, ...patch }), /accounting\./);
  assert.throws(() => periodInput({ ...base, sql: "SELECT *" }), /invalidRequest/);
});

test("two overlapping imports retain provenance, dedup coverage and deterministic persisted run", async t => {
  const { store, importRows, bind, request } = await setup(t);
  const a = await importRows("a.csv", ["obsA,PLANTA,S1," + time(2) + ",CO2,5,kg,raw"]);
  const b = await importRows("b.csv", ["obsB,PLANTA,S1," + time(2) + ",CO2,5,kg,reviewed"]);
  const fa = await bind(a), fb = await bind(b);
  const first = await store.accounting.getPeriodCoverage(request);
  assert.equal(first.covered_ms, 2 * 3600000); assert.equal(first.accounted_mass, null);
  assert.deepEqual(first.findings.find(f => f.code === "duplicate_interval").fact_ids.sort(), [fa.id, fb.id].sort());
  assert.equal(first.input_manifest.imports.length, 2);
  const second = await store.accounting.getPeriodCoverage(request);
  assert.equal(second.output_sha256, first.output_sha256); assert.notEqual(second.id, first.id);
  assert.equal(store.db.exec("SELECT count(*) AS n FROM coverage_runs")[0].values[0][0], 2);
  for (const table of ["emission_sources", "reporting_periods", "period_measurements", "coverage_runs"]) {
    assert.throws(() => store.db.run("DELETE FROM " + table), /append-only/);
    assert.throws(() => store.db.run("UPDATE " + table + " SET id=id"), /append-only/);
  }
  assert.equal(store.verifyImport(a.id).status, "verified"); assert.equal(store.verifyImport(b.id).status, "verified");
});

test("remediation makes pinned facts stale; explicit superseding metadata restores coverage", async t => {
  const { store, importRows, bind, request } = await setup(t);
  const imported = await importRows("correct.csv", ["obs,PLANTA,S1," + time(2) + ",CO2,5,kg,raw"]);
  const fact = await bind(imported);
  const changed = await store.remediateRow(imported.id, 2, "replace", "6", "Synthetic laboratory recheck");
  const stale = await store.accounting.getPeriodCoverage(request);
  assert.equal(stale.covered_ms, 0); assert.equal(stale.status, "requires_review");
  assert.ok(stale.findings.some(f => f.code === "stale_measurement"));
  await assert.rejects(bind(imported), /revisionRequired/);
  const next = await bind(imported, time(0), time(2), { supersedes_id: fact.id });
  assert.equal(next.value_text, "6"); assert.equal(next.remediation_head, changed.remediation_head);
  assert.equal((await store.accounting.getPeriodCoverage(request)).covered_ms, 2 * 3600000);
  assert.equal(store.db.exec("SELECT count(*) FROM period_measurements")[0].values[0][0], 2);
  assert.equal(store.getImport(imported.id).dataset.sha256, imported.dataset.sha256);
});

test("cross-site bindings, wrong source, bad rows, nonfinite fields and invented dimensions fail", async t => {
  const { store, org, source, reporting, importRows, bind, request } = await setup(t);
  const foreign = await store.addFacility(org.id, "PLANTB", "Foreign synthetic site");
  const foreignSource = await store.accounting.createEmissionSource({ facility_id: foreign.id, code: "S1", name: "Other" });
  const imported = await importRows("valid.csv", ["obs,PLANTA,S1," + time(2) + ",CO2,5,kg,raw"]);
  await assert.rejects(bind(imported, time(0), time(2), { source_id: foreignSource.id }), /facilityMismatch/);
  const wrongSource = await store.accounting.createEmissionSource({ facility_id: source.facility_id, code: "S2", name: "Other source" });
  await assert.rejects(bind(imported, time(0), time(2), { source_id: wrongSource.id }), /sourceMismatch/);
  await assert.rejects(bind(imported, time(0), time(2), { row_number: Infinity }), /invalidRequest/);
  await assert.rejects(bind(imported, time(0), time(2), { unit: "mg/m3", value: 5 }), /invalidRequest/);
  await assert.rejects(bind(imported, time(0), time(5)), /outsidePeriod/);
  for (const [index, value, status, unit] of [[1, "<0.001", "raw", "kg"], [2, "1", "rejected", "kg"], [3, "Infinity", "raw", "kg"], [4, "1", "raw", "mg/m3"]]) {
    const bad = await importRows("bad" + index + ".csv", [`bad${index},PLANTA,S1,${time(2)},CO2,${value},${unit},${status}`]);
    await assert.rejects(bind(bad), /invalidObservation/);
  }
  assert.equal(store.accounting.listEmissionSources(foreign.id).length, 1);
  assert.equal(store.accounting.listReportingPeriods(foreign.id).length, 0);
  assert.equal(store.accounting.listPeriodMeasurements(request).length, 0);
  assert.equal(reporting.facility_id, source.facility_id);
});

test("tampered source blocks coverage and further mappings; evidence never becomes zero mass", async t => {
  const { store, importRows, bind, request } = await setup(t);
  const imported = await importRows("tamper.csv", ["obs,PLANTA,S1," + time(2) + ",CO2,5,kg,raw"]);
  await bind(imported);
  rawRun(store, "UPDATE imports SET original_csv=? WHERE id=?", [Buffer.from("tampered"), imported.id]);
  const result = await store.accounting.getPeriodCoverage(request);
  assert.equal(result.covered_ms, 0); assert.equal(result.accounted_mass, null);
  assert.ok(result.findings.some(f => f.code === "integrity_mismatch"));
  await assert.rejects(bind(imported), /integrityMismatch/);
});

test("coverage worker refuses a third concurrent calculation without blocking normal data reads", async t => {
  const { store, request } = await setup(t);
  const jobs = [store.accounting.getPeriodCoverage(request), store.accounting.getPeriodCoverage(request), store.accounting.getPeriodCoverage(request)];
  assert.equal(store.organizations().length, 1);
  const results = await Promise.allSettled(jobs);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 2);
  assert.match(results.find(r => r.status === "rejected").reason.message, /accounting.busy/);
});

test("one imported row cannot start independent accounting histories in different periods", async t => {
  const { store, facility, importRows, bind } = await setup(t);
  const imported = await importRows("one-row.csv", ["obs,PLANTA,S1," + time(2) + ",CO2,1,kg,raw"]);
  await bind(imported);
  const other = await store.accounting.createReportingPeriod({ facility_id: facility.id, name: "Another overlapping report",
    start: time(0), end: time(4), time_zone: "UTC" });
  await assert.rejects(bind(imported, time(0), time(2), { period_id: other.id }), /revisionRequired/);
  assert.equal(store.db.exec("SELECT count(*) FROM period_measurements")[0].values[0][0], 1);
});

test("point mappings are bound by their observation time and refused outside the period", async t => {
  const { store, source, reporting, importRows } = await setup(t);
  let n = 0;
  const point = async (when, fact_type = "instantaneous", indicator = "CO2") => {
    const imported = await importRows("point" + ++n + ".csv", [`p${n},PLANTA,S1,${when},${indicator},1,kg,raw`]);
    return store.accounting.createPeriodMeasurement({ source_id: source.id, period_id: reporting.id, import_id: imported.id, row_number: 2,
      fact_type, reason: "Synthetic point evidence" });
  };
  // Period is [00:00, 04:00) UTC; a cumulative meter may read exactly at its end, as in Core.
  // Distinct pollutants keep the synthetic rows free of cross-file duplicate findings.
  for (const [when, type, indicator] of [["2026-09-30T23:59:59Z", "instantaneous", "CO2"], [time(5), "instantaneous", "CO2"],
    [time(5), "estimated", "SO2"], [time(4), "instantaneous", "CO2"], [time(4), "estimated", "SO2"], ["2026-07-05T07:00:00Z", "cumulative_meter", "CO2"]])
    await assert.rejects(point(when, type, indicator), /accounting\.outsidePeriod/);
  assert.equal(store.db.exec("SELECT count(*) FROM period_measurements")[0].values[0][0], 0);
  assert.equal((await point(time(0))).observed_at_utc, time(0));
  assert.equal((await point(time(3), "estimated")).fact_type, "estimated");
  assert.equal((await point(time(4), "cumulative_meter", "NOX")).fact_type, "cumulative_meter");
  assert.equal(store.db.exec("SELECT count(*) FROM period_measurements")[0].values[0][0], 3);
});

test("calculation rejects over-limit input instead of silently dropping measurements", () => {
  const facts = Array.from({ length: 5001 }, (_, i) => makeFact(String(i), 0, 1));
  assert.throws(() => calculateCoverage(period, facts, {}), /tooMuchData/);
});

test("canonical PM2.5 rows can be bound, listed and replay-verified for coverage", async t => {
  const { store, importRows, bind, request } = await setup(t);
  const imported = await importRows("particulate.csv", ["pm,PLANTA,S1," + time(2) + ",PM2.5,0.5,kg,raw"]);
  await bind(imported);
  const particulate = { ...request, indicator: "PM2.5" };
  assert.equal(store.accounting.listPeriodMeasurements(particulate).length, 1);
  const result = await store.accounting.getPeriodCoverage(particulate);
  assert.equal(result.covered_ms, 2 * 3600000);
  assert.equal(result.input_manifest.facts[0].indicator, "PM2.5");
});
