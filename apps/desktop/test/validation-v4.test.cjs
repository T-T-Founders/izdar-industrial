"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { validateCsv, validateScreeningOptions } = require("../src/validation-v4.cjs");

const HEAD = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n";
const REFERENCE = "2026-10-14T00:00:00.000Z";
const hour = i => "2026-10-0" + (1 + Math.floor(i / 24)) + "T" + String(i % 24).padStart(2, "0") + ":00:00Z";
// Synthetic hourly series around 5 kg with small natural variation.
const series = (n, edit = () => null) => Array.from({ length: n }, (_, i) => {
  const [value, unit] = edit(i) || [(5 + 0.4 * Math.sin(i * 1.7)).toFixed(3), "kg"];
  return ["o" + i, "PLANTA", "S1", hour(i), "CO2", value, unit, "raw"].join(",");
});
const run = (rows, options = {}) => validateCsv(Buffer.from(HEAD + rows.join("\n") + "\n"), "s.csv", "PLANTA", null, REFERENCE, options);
const codes = report => report.issues.map(i => [i.row, i.code]);

test("a tonne typo among kilograms is held out of totals until corrected or confirmed", () => {
  const report = run(series(12, i => i === 4 ? ["14", "t"] : null));
  assert.deepEqual(codes(report), [[6, "scale_suspect"]]);
  assert.equal(report.issues[0].severity, "error");
  assert.ok(Math.abs(report.issues[0].expected_kg - 5) < 0.2);
  assert.equal(report.records.find(r => r.row === 6).quality, "error");
  assert.ok(report.totals[0].total_kg < 60, "the 14 000 kg typo is not in the total");
  const confirmed = run(series(12, i => i === 4 ? ["14", "t"] : null), { confirmed: [6] });
  assert.deepEqual(codes(confirmed), []);
  assert.ok(confirmed.totals[0].total_kg > 14000);
});

test("moderate spikes, drops to zero and sharp falls are flagged; normal variation is not", () => {
  const report = run(series(16, i => ({ 6: ["11.5", "kg"], 10: ["0", "kg"], 12: ["1.2", "kg"] })[i] || null));
  assert.deepEqual(codes(report), [[8, "relative_outlier"], [12, "relative_drop"], [14, "relative_drop"]]);
  assert.ok(report.issues.every(i => i.severity === "warning"));
  assert.deepEqual(codes(run(series(48))), []);
});

test("a stuck sensor is flagged, a constant calculated series is not", () => {
  const stuck = run([...series(24), ...Array.from({ length: 10 }, (_, i) => ["f" + i, "PLANTA", "S1", hour(24 + i), "CO2", "5.123", "kg", "raw"].join(","))]);
  assert.deepEqual(stuck.issues.map(i => i.code), Array(10).fill("flatline"));
  assert.equal(stuck.issues[0].run_length, 10);
  const calculated = run(Array.from({ length: 24 }, (_, i) => ["c" + i, "PLANTA", "S2", hour(i), "NOX", "1.25", "kg", "raw"].join(",")));
  assert.deepEqual(calculated.issues, []);
});

test("small files and whole files in the wrong unit are screened against the stored history", () => {
  const history = { baselines: { "S1|CO2": { n: 240, median: 5, mad: 0.3 } } };
  const small = run(["n1,PLANTA,S1,2026-10-05T00:00:00Z,CO2,5.1,kg,raw", "n2,PLANTA,S1,2026-10-05T01:00:00Z,CO2,16,kg,raw"], { history });
  assert.deepEqual(codes(small), [[3, "relative_outlier"]]);
  assert.deepEqual(codes(run(["n2,PLANTA,S1,2026-10-05T01:00:00Z,CO2,16,kg,raw"])), [], "no history, no basis for one row");
  const tonnes = run(series(8, i => [(5 + 0.1 * i).toFixed(1), "t"]), { history });
  assert.ok(tonnes.issues.every(i => i.code === "scale_suspect"));
  assert.equal(tonnes.summary.accepted_rows, 0);
});

test("measurements stored by earlier imports are flagged with the related file", () => {
  const measurements = {
    "S1|CO2|2026-10-01T00:00:00Z": { value_kg: 5, filename: "september.xlsx" },
    "S1|CO2|2026-10-01T01:00:00Z": { value_kg: 1, filename: "old.csv" },
  };
  const report = run(["a,PLANTA,S1,2026-10-01T00:00:00Z,CO2,0.005,t,raw", "b,PLANTA,S1,2026-10-01T01:00:00+00:00,CO2,7,kg,raw",
    "c,PLANTA,S1,2026-10-01T02:00:00Z,CO2,5,kg,raw"], { history: { measurements } });
  assert.deepEqual(report.issues.map(i => [i.row, i.code, i.related_file]), [[2, "duplicate_import", "september.xlsx"], [3, "conflicting_import", "old.csv"]]);
  assert.ok(report.issues.every(i => i.severity === "warning"));
});

test("dates before 2000 are rejected; the reporting day follows the facility offset", () => {
  const stale = run(["a,PLANTA,S1,1970-01-01T00:00:00Z,CO2,5,kg,raw", "b,PLANTA,S1,1999-12-31T23:59:59Z,CO2,5,kg,raw", "c,PLANTA,S1,2000-01-01T00:00:00Z,CO2,5,kg,raw"]);
  assert.deepEqual(codes(stale), [[2, "stale_timestamp"], [3, "stale_timestamp"]]);
  const rows = ["a,PLANTA,S1,2026-10-01T18:59:59Z,CO2,1,kg,raw", "b,PLANTA,S1,2026-10-01T19:00:00Z,CO2,2,kg,raw"];
  assert.deepEqual(run(rows).timeline.map(t => [t.date, t.total_kg]), [["2026-10-01", 1], ["2026-10-02", 2]]);
  assert.deepEqual(run(rows, { reporting_utc_offset_minutes: 0 }).timeline.map(t => [t.date, t.total_kg]), [["2026-10-01", 3]]);
});

test("screening options are an untrusted boundary", () => {
  for (const bad of [null, [], { reporting_utc_offset_minutes: 17.5 }, { reporting_utc_offset_minutes: 900 }, { confirmed: [1] },
    { confirmed: "2" }, { history: [] }, { history: { baselines: { "S1|CO2": { n: 0, median: 1, mad: 0 } } } },
    { history: { baselines: { "S1|CO2": { n: 5, median: -1, mad: 0 } } } }, { history: { measurements: { k: { value_kg: 1, filename: "" } } } },
    { history: { measurements: { k: { value_kg: Number.NaN, filename: "a.csv" } } } }]) {
    assert.throws(() => validateScreeningOptions(bad), undefined, JSON.stringify(bad));
  }
  assert.equal(validateScreeningOptions({}).offset, 300);
});
