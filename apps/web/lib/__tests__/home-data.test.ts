import assert from "node:assert/strict";
import { test } from "node:test";
import { homeCoverage, homeModel, rangeLabel } from "../../components/charts/home-model";
import { earlierReadings } from "../../components/fix/fix-model";
import type { ImportReport, MeasurementRecord } from "../types";

// Synthetic reports only: the Главная and the mini chart read stored rows through the existing endpoints.
const NOW = Date.parse("2026-10-05T12:00:00Z"); // 17:00 on 5 October at UTC+5
let serial = 0;
function rec(source: string, at: string, value = "1", quality: MeasurementRecord["quality"] = "valid", indicator = "CO2"): MeasurementRecord {
  serial++;
  return { row: serial + 1, observation_id: "O" + serial, facility_id: "SITE", source_id: source, observed_at_utc: at, indicator, value, unit: "kg", status: "raw", value_kg: quality === "error" ? null : Number(value), quality };
}
function report(id: string, created: string, records: MeasurementRecord[], extra: Partial<ImportReport> = {}): ImportReport {
  return { id, tenant_id: "t", facility_id: "f", created_at: created, dataset: { filename: id + ".csv", sha256: "0".repeat(64), schema: "s", mode: "stored" },
    summary: { rows: records.length, accepted_rows: records.filter(r => r.quality !== "error").length, invalid_rows: records.filter(r => r.quality === "error").length, errors: 0, warnings: 0, facilities: 1 },
    reporting_utc_offset_minutes: 300, totals: [], timeline: [], issues: [], records, disclaimer: "", ...extra } as ImportReport;
}

test("coverage: days in the site's reporting day, errors, gaps, today and future", () => {
  const a = report("a", "2026-10-04T10:00:00Z", [
    rec("K1", "2026-10-01T05:00:00Z"), rec("K2", "2026-10-01T06:00:00Z"),
    rec("K1", "2026-10-02T05:00:00Z", "abc", "error"), rec("K2", "2026-10-02T06:00:00Z"),
    rec("K1", "2026-10-03T05:00:00Z"), rec("K2", "2026-10-03T06:00:00Z"),
    rec("K1", "2026-10-04T05:00:00Z"),
    // 21:00 UTC on 3 October is 4 October at UTC+5.
    rec("K2", "2026-10-03T21:00:00Z"),
  ]);
  const old = report("old", "2026-09-20T10:00:00Z", [rec("K1", "2026-09-20T05:00:00Z")]);
  const c = homeCoverage([a, old], 2, NOW)!;
  const day = (d: number) => c.calendar!.days[d - 1];
  assert.equal(c.calendar!.month, 9); assert.equal(c.calendar!.days.length, 31);
  assert.deepEqual(day(1), { d: 1, state: "ok", n: 2, k: 0, missing: "", fileId: "a" });
  assert.deepEqual(day(2), { d: 2, state: "warn", n: 2, k: 1, missing: "", fileId: "a" });
  assert.equal(day(4).state, "ok");
  assert.deepEqual(day(5), { d: 5, state: "today" });
  assert.ok(c.calendar!.days.slice(5).every(x => x.state === "future"));
  assert.deepEqual(c.equipment, [{ id: "K1", name: "K1", total: 4, bad: 1 }, { id: "K2", name: "K2", total: 4, bad: 0 }]);
  assert.deepEqual(c.range, { from: "2026-10-01", to: "2026-10-04" });
  assert.deepEqual(c.sources, { a: ["K1", "K2"], old: ["K1"] });
  assert.equal(c.gaps, null);
  // At UTC the late reading falls on 3 October: K2 is missing on 4 October.
  const utc = homeCoverage([{ ...a, reporting_utc_offset_minutes: 0 }, old], 2, NOW)!;
  assert.equal(utc.calendar!.days[3].state, "gap"); assert.equal(utc.calendar!.days[3].missing, "K2");
  assert.deepEqual(utc.gaps, { equipment: "K2", days: [4], year: 2026, month: 9 });
  const m = homeModel([a, old], { ...a, reporting_utc_offset_minutes: 0 }, () => "", { coverage: utc, lang: "ru" });
  assert.equal(m.scene, "issues", "rows to fix come before gaps");
  assert.equal(m.month, "Октябрь 2026"); assert.equal(m.range, "1–4 октября");
  assert.deepEqual(m.files.map(f => f.equipment), [["K1", "K2"], ["K1"]]);
  const clean = report("clean", "2026-10-04T10:00:00Z", [rec("K1", "2026-10-01T05:00:00Z"), rec("K2", "2026-10-01T06:00:00Z"), rec("K1", "2026-10-02T05:00:00Z")]);
  const gm = homeModel([clean, old], clean, () => "", { coverage: homeCoverage([clean, old], 2, NOW), lang: "ru" });
  assert.equal(gm.scene, "gaps"); assert.deepEqual(gm.gaps?.days, [2, 3, 4]);
});

test("coverage is not drawn while a file of the month was not read, and leaves out a failed integrity check", () => {
  const a = report("a", "2026-10-04T10:00:00Z", [rec("K1", "2026-10-01T05:00:00Z")]);
  const b = report("b", "2026-10-02T10:00:00Z", [rec("K2", "2026-10-01T05:00:00Z")]);
  const partial = homeCoverage([a, b], 3, NOW)!;
  assert.equal(partial.calendar, null); assert.equal(partial.equipment, null); assert.deepEqual(partial.sources, { a: ["K1"], b: ["K2"] });
  const tampered = homeCoverage([a, { ...b, integrity: { status: "mismatch", checks: {}, method: "x" } as ImportReport["integrity"] }], 2, NOW)!;
  assert.deepEqual(tampered.equipment?.map(e => e.id), ["K1"]);
  assert.equal(homeCoverage([], 0, NOW), null);
  assert.equal(rangeLabel("ru", { from: "2026-09-28", to: "2026-10-03" }), "28 сентября – 3 октября");
});

test("mini chart readings: earlier files only, accepted rows, one per instant, newest file wins, time order", () => {
  const current = report("cur", "2026-10-05T10:00:00Z", [rec("K1", "2026-10-05T05:00:00Z", "12.5 г", "error")]);
  const older = report("older", "2026-10-01T10:00:00Z", [rec("K1", "2026-10-01T05:00:00Z", "1"), rec("K1", "2026-10-01T06:00:00Z", "bad", "error")]);
  const newer = report("newer", "2026-10-03T10:00:00Z", [rec("K1", "2026-10-01T05:00:00Z", "2"), rec("K1", "2026-10-02T05:00:00Z", "3")]);
  const later = report("later", "2026-10-06T10:00:00Z", [rec("K1", "2026-10-04T05:00:00Z", "9")]);
  const rejected = report("rej", "2026-10-02T10:00:00Z", [{ ...rec("K1", "2026-09-30T05:00:00Z", "7"), status: "rejected" }]);
  const tampered = report("bad", "2026-10-02T11:00:00Z", [rec("K1", "2026-09-29T05:00:00Z", "8")], { integrity: { status: "mismatch", checks: {}, method: "x" } as ImportReport["integrity"] });
  const readings = earlierReadings(current, [later, current, newer, rejected, tampered, older]);
  assert.deepEqual(readings.map(r => [r.file, r.value]), [["newer.csv", "2"], ["newer.csv", "3"]]);
  assert.deepEqual(readings[0], { file: "newer.csv", source_id: "K1", indicator: "CO2", observed_at_utc: "2026-10-01T05:00:00Z", value: "2", unit: "kg" });
  assert.deepEqual(earlierReadings(older, [older, newer]), []);
});
