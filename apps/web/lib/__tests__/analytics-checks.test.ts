import assert from "node:assert/strict";
import test from "node:test";
import { sameHistory, validComparison, validHistory } from "../analytics-checks";
import type { FacilityHistory, ImportComparison } from "../types";
import { comparison, history } from "./api-fixtures";

const valid = (pair: unknown) => validComparison(pair, "import-a", "import-b", "facility-a");
const listed = (result: unknown) => validHistory(result, "facility-a", 12);

test("history keeps every import exactly once including exclusions, and preserves legacy pages", () => {
  const input = history();
  const excluded = {
    import_id: "other", created_at: input.snapshots[0].created_at,
    filename: "another.csv", integrity_status: "mismatch", failed_checks: ["totals"],
  };
  const mixed: FacilityHistory = {
    ...input, total_imports: 3, returned_imports: 3, integrity: { verified: 2, excluded: 1 }, excluded_imports: [excluded],
  };
  assert.ok(listed(input));
  assert.ok(listed({ ...input, integrity: undefined }));
  assert.ok(listed(mixed));
  assert.ok(validHistory({ ...input, total_imports: 25, limit: 2 }, "facility-a", 2));
  const [a, b] = input.snapshots;
  for (const bad of [
    null, {}, { ...input, facility_id: "other" }, { ...input, limit: 13 }, { ...input, total_imports: 3 },
    { ...input, order: "wrong" }, { ...input, snapshots: [b, a] }, { ...input, snapshots: [b, b] },
    { ...mixed, integrity: null }, { ...mixed, integrity: { verified: 3, excluded: 0 } },
    { ...mixed, excluded_imports: [{ ...excluded, import_id: a.import_id }] },
    { ...mixed, excluded_imports: [{ ...excluded, failed_checks: [] }] },
    { ...input, indicator_codes: ["CH4"] },
  ]) assert.equal(listed(bad), false);
  for (const bad of [
    null, {}, { ...a, created_at: "bad" }, { ...a, source: { ...a.source, sha256: "x" } },
    { ...a, quality: { ...a.quality, accepted_percent: 100 } }, { ...a, indicators: null },
    { ...a, indicators: [null] }, { ...a, indicators: [...a.indicators, ...a.indicators] },
    { ...a, indicators: [{ indicator: "CO2", total_kg: Infinity }] },
  ]) assert.equal(listed({ ...input, snapshots: [bad, b] }), false);
});

test("a comparison describes the requested pair and cannot reverse a delta or invent an indicator", () => {
  const pair = comparison();
  assert.ok(valid(pair));
  const delta = pair.indicator_deltas[0];
  for (const bad of [
    null, {}, { ...pair, base: pair.against }, { ...pair, base: pair.against, against: pair.base },
    { ...pair, facility_id: "other" }, { ...pair, comparison_basis: "production" },
    { ...pair, quality_delta: { ...pair.quality_delta, warnings: 20 } },
    { ...pair, indicator_deltas: [] }, { ...pair, indicator_deltas: [null] },
  ]) assert.equal(valid(bad), false);
  for (const change of [
    { indicator: "CH4" }, { base_total_kg: null }, { against_total_kg: 99 },
    { delta_kg: -1 }, { delta_kg: null }, { delta_percent: 24.99 },
  ]) assert.equal(valid({ ...pair, indicator_deltas: [{ ...delta, ...change }] }), false);
});

test("zero and missing quantities are distinct and rounded percentages need not be exact", () => {
  const pair: ImportComparison = comparison();
  pair.base.indicators[0].total_kg = 3;
  pair.indicator_deltas[0] = { indicator: "CO2", base_total_kg: 3, against_total_kg: 5, delta_kg: 2, delta_percent: 66.67 };
  assert.ok(valid(pair));
  pair.base.indicators[0].total_kg = 0;
  pair.indicator_deltas[0] = { indicator: "CO2", base_total_kg: 0, against_total_kg: 5, delta_kg: 5, delta_percent: null };
  assert.ok(valid(pair));
  pair.indicator_deltas[0].delta_percent = 0;
  assert.equal(valid(pair), false);
  pair.base.indicators = [];
  pair.indicator_deltas[0] = { indicator: "CO2", base_total_kg: null, against_total_kg: 5, delta_kg: null, delta_percent: null };
  assert.ok(valid(pair));
  pair.indicator_deltas[0].delta_kg = 5;
  assert.equal(valid(pair), false);
});

test("a correction can change the sign of a comparison without changing either source digest", () => {
  const options = history().snapshots;
  const pair = comparison();
  assert.ok(sameHistory(options, pair));
  pair.base.indicators[0].total_kg = 5.25;
  pair.indicator_deltas[0] = { indicator: "CO2", base_total_kg: 5.25, against_total_kg: 5, delta_kg: -0.25, delta_percent: -4.76 };
  assert.ok(valid(pair));
  assert.equal(sameHistory(options, pair), false);
  options[0] = structuredClone(pair.base);
  assert.ok(sameHistory(options, pair));
  pair.against.quality.warnings++;
  assert.equal(sameHistory(options, pair), false);
});
