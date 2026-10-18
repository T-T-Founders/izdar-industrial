"use strict";
// Review finding 5: PEK sums and means must not carry binary-float artifacts (0.1+0.2+0.3).
const test = require("node:test");
const assert = require("node:assert/strict");
const { exportSheets, exportPek } = require("../src/pek-export.cjs");

const contract = { units_kg: { kg: 1, t: 1000 } };
const detail = (values, unit = "kg") => ({
  id: "i", validation_ruleset: "unified-2026-10-14-v5", dataset: { sha256: "0".repeat(64) }, issues: [], remediations: [], limit_profile_snapshot: null, source_rows: null,
  records: values.map((v, i) => ({ row: i + 2, observation_id: "o" + i, facility_id: "F", source_id: "S", observed_at_utc: "2026-10-01T0" + i + ":00:00Z",
    indicator: "NOx", value: String(v), unit, status: "raw", value_kg: v * contract.units_kg[unit], quality: "ok" })),
});
const summary = (values, unit) => exportSheets(detail(values, unit), contract)[0][1][3];

test("PEK totals and means are free of float artifacts", () => {
  for (const [values, total, mean] of [[[0.1, 0.2, 0.3], 0.6, 0.2], [[1.1, 2.2, 3.3], 6.6, 2.2], [[0.7, 0.1, 0.2], 1, 0.333333333], [[1.005, 1.005, 1.005], 3.015, 1.005]]) {
    const row = summary(values, "kg");
    assert.equal(row[5], total, values.join("+"));
    assert.equal(row[6], mean, values.join("+"));
    assert.ok(String(row[5]).length <= 12 && String(row[6]).length <= 12);
  }
  // 1.005 t is 1005 kg, not 1004.9999999999999.
  assert.equal(summary([1.005], "t")[5], 1005);
  const csv = exportPek(detail([0.1, 0.2, 0.3]), contract, "csv");
  assert.match(new TextDecoder().decode(csv), /;3;0,6;0,2;0,3;/);
});
