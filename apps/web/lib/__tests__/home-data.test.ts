import assert from "node:assert/strict";
import { test } from "node:test";
import { dayList, dayMonth, dayRange, homeCoverage, homeModel, monthName, rangeLabel, reportingOffset } from "../../components/charts/home-model";
import { earlierReadings, fixRows, miniChart, plantDay, plantTime, reportingDayRows } from "../../components/fix/fix-model";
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

test("Home flags an omitted malformed row even when every parsed reading is valid", () => {
  const file = report("cut", "2026-10-04T10:00:00Z", [rec("K1", "2026-10-01T05:00:00Z")]);
  file.issues = [{ row: 3, field: "row", code: "column_count", severity: "error", message: "width" }];
  file.summary.errors = 1;
  const model = homeModel([file], 1, (n, code) => n + ":" + code, { now: NOW });
  assert.equal(model.scene, "issues");
  assert.equal(model.files[0].bad, 1);
  assert.deepEqual(model.issues?.lines, ["3:column_count"]);
});

test("Kazakh calendar, filters and missing days keep month names in reduced-ICU browsers", t => {
  // Node has full ICU. Reproduce a browser that accepts the locale but
  // only has numeric placeholders for month names and comma-only lists.
  const DateFormat = Intl.DateTimeFormat, ListFormat = Intl.ListFormat;
  t.mock.method(Intl, "DateTimeFormat", function (locales: string, options: Intl.DateTimeFormatOptions) {
    return locales === "kk-KZ" ? { format: () => "M10 1" } : new DateFormat(locales, options);
  });
  t.mock.method(Intl, "ListFormat", function (locales: string, options: Intl.ListFormatOptions) {
    return locales === "kk-KZ" ? { format: (values: string[]) => values.join(", ") } : new ListFormat(locales, options);
  });
  const sample = report("oct", "2026-10-04T10:00:00Z", [rec("K1", "2026-10-01T05:00:00Z")]);
  assert.equal(homeModel([sample], 1, () => "", { now: NOW, lang: "kk" }).month, "Қазан 2026");
  assert.equal(monthName("kk", 2026, -1), "желтоқсан");
  assert.equal(dayMonth("kk", 2026, 9, 32), "1 қараша");
  assert.equal(dayList("kk", 2026, 9, [1, 3, 4]), "1, 3 және 4 қазан");
  assert.equal(dayRange("kk", 2026, 9, 1, 28), "1–28 қазан");
  assert.equal(rangeLabel("kk", { from: "2026-12-31", to: "2027-01-01" }), "31 желтоқсан – 1 қаңтар");
  assert.equal(dayMonth("ru", 2026, 9, 1), "1 октября");
  assert.equal(monthName("en", 2026, 9), "October");
});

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
  const m = homeModel([{ ...a, reporting_utc_offset_minutes: 0 }, old], 2, () => "", { now: NOW, lang: "ru" });
  assert.equal(m.scene, "issues", "rows to fix come before gaps");
  assert.equal(m.month, "Октябрь 2026"); assert.equal(m.range, "1–4 октября");
  assert.deepEqual(m.files.map(f => f.equipment), [["K1", "K2"], ["K1"]]);
  const clean = report("clean", "2026-10-04T10:00:00Z", [rec("K1", "2026-10-01T05:00:00Z"), rec("K2", "2026-10-01T06:00:00Z"), rec("K1", "2026-10-02T05:00:00Z")]);
  const gm = homeModel([clean, old], 2, () => "", { now: NOW, lang: "ru" });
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

test("mini chart: only earlier non-rejected points, and a local reading supersedes an older file's copy", () => {
  const hour = (n: number) => "2026-10-01T0" + n + ":00:00Z";
  const current = report("current", hour(9), [
    ...[8, 9, 10, 11, 12].map((value, i) => rec("K1", hour(i + 1), String(value))),
    { ...rec("K1", hour(6), "99"), status: "rejected" },
    rec("K1", hour(7), "-3", "error"), rec("K1", hour(8), "88"),
  ]);
  const older = report("other", hour(7), [rec("K1", hour(1), "97"), rec("K1", hour(7), "96"), rec("K1", hour(0), "0")]);
  const rows = fixRows(current, true, []), history = earlierReadings(current, [older]);
  const mini = miniChart(rows[6], rows, r => r.error, new Map(), history)!;
  assert.deepEqual(mini.points.map(p => [p.file, p.value]), [
    ["other.csv", 0], [null, 8], [null, 9], [null, 10], [null, 11], [null, 12],
  ]);
  assert.deepEqual([mini.bad, mini.from, mini.to], [-3, 0, 20]);
  assert.equal(miniChart(rows[6], rows.slice(1), r => r.error, new Map(), []), null,
    "a rejected reading cannot satisfy the minimum of five");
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

test("a rejected timestamp stays an equipment error, not a day guessed in the workstation's zone", () => {
  const good = rec("K1", "2026-10-01T21:00:00Z");
  const bad = ["2026-10-03T20:45:00", "2026-10-03T20:45:00+03:00", "2026-10-03T20:45:00.123000Z"]
    .map(at => rec("K1", at, "1", "error"));
  const a = report("a", "2026-10-04T10:00:00Z", [good, ...bad], {
    issues: bad.map(x => ({ row: x.row, code: "invalid_timestamp", severity: "error", field: "observed_at_utc", message: "" })),
  });
  const c = homeCoverage([a], 1, NOW)!;
  assert.deepEqual(c.range, { from: "2026-10-02", to: "2026-10-02" });
  assert.deepEqual(c.equipment, [{ id: "K1", name: "K1", total: 4, bad: 3 }]);
  assert.deepEqual(c.calendar?.days.filter(d => d.state === "warn"), []);
  const rows = fixRows(a, false, []);
  assert.deepEqual(reportingDayRows(rows, "2026-10-02", 300).map(r => r.rec.row), [good.row]);
  assert.deepEqual(reportingDayRows(rows, "2026-10-03", 300), []);
  assert.deepEqual(reportingDayRows(rows, "2026-10-04", 300), []);
  assert.equal(plantTime(good.observed_at_utc, reportingOffset(a)), "02.10.2026 02:00");
});

test("display timestamps reject normalization, preserve valid leap days and historical fractional seconds", () => {
  for (const invalid of ["2026-02-30T00:00:00Z", "2026-02-01T24:00:00Z", "2026-10-03T20:45:00",
    "0000-01-01T00:00:00Z", "2026-10-01", "2026-10-01T20:45:00+03:00"]) {
    assert.equal(plantDay(invalid, 300), "");
    assert.equal(plantTime(invalid, 300), invalid);
  }
  assert.equal(plantDay("2024-02-29T19:30:00.123000Z", 300), "2024-03-01");
  assert.equal(plantDay("2026-01-01T00:00:00.099+00:00", -720), "2025-12-31");
  assert.equal(plantTime("2026-01-01T23:45:00.129893+00:00", 345), "02.01.2026 05:30");
  for (const n of [-721, 841, 12.1, Infinity]) assert.equal(reportingOffset({ reporting_utc_offset_minutes: n }), 300);
});

test("calendar and file day filters use each import's frozen offset, never a failed report's", () => {
  const later = report("later", "2026-10-04T10:00:00Z", [rec("K1", "2026-10-04T02:00:00Z")], { reporting_utc_offset_minutes: 0 });
  const earlier = report("earlier", "2026-10-03T10:00:00Z", [rec("K1", "2026-10-01T21:00:00Z")]);
  const failed = report("bad", "2026-10-05T08:00:00Z", [rec("Kx", "2026-10-02T14:00:00Z")], {
    reporting_utc_offset_minutes: -720,
    integrity: { status: "mismatch", checks: {}, method: "x" } as ImportReport["integrity"],
  });
  const c = homeCoverage([failed, later, earlier], 3, NOW)!;
  assert.deepEqual(c.calendar?.days.filter(d => d.state === "ok").map(d => [d.d, d.fileId]), [[2, "earlier"], [4, "later"]]);
  assert.deepEqual(c.sources, { later: ["K1"], earlier: ["K1"] });
  assert.equal(homeCoverage([failed], 1, NOW), null);
  assert.equal(reportingDayRows(fixRows(earlier, false, []), "2026-10-02", reportingOffset(earlier)).length, 1);
});

test("coverage waits out the possible reporting offset and future-reading window at month start", () => {
  const recent = report("recent", "2026-10-04T10:00:00Z", [rec("K1", "2026-10-01T05:00:00Z")]);
  const partial = (at: string) => homeCoverage([recent, report("edge", at, [])], 3, NOW)!;
  // 1 Oct 00:00 at UTC+14 minus the contract's 14-hour future tolerance.
  assert.equal(partial("2026-09-30T18:30:00Z").calendar, null);
  assert.equal(partial("2026-09-29T20:00:00Z").calendar, null);
  assert.ok(partial("2026-09-29T19:59:59.999Z").calendar);
});

test("workspace readiness needs trustworthy reports and enough history to cover this month", () => {
  const ok = report("ok", "2026-10-05T10:00:00Z", [1, 2, 3, 4].map(d => rec("K1", `2026-10-0${d}T06:00:00Z`)));
  const model = (r: ImportReport, total: number) => homeModel([r], total, () => "", { now: NOW });
  assert.equal(model(ok, 1).scene, "ok");
  assert.equal(model(ok, 2).scene, "partial");
  assert.equal(homeModel([], 0, () => "", { now: NOW }).scene, "empty");
  for (const status of ["verified", "mismatch"] as const) {
    const suspect = { ...ok, integrity: { status, checks: { totals: false }, method: "stored" } };
    const blocked = model(suspect, 1);
    assert.equal(blocked.scene, "blocked");
    assert.equal(blocked.files[0].blocked, true);
    assert.equal(blocked.calendar, null);
    assert.equal(blocked.issues, null);
    assert.deepEqual(earlierReadings({ id: "cur", created_at: "2026-10-06T10:00:00Z" }, [suspect]), []);
  }
});

test("a full calendar of rejected rows is not ready, even with accepted readings in an older file", () => {
  const earlier = report("previous", "2026-09-30T10:00:00Z", [rec("K1", "2026-09-30T05:00:00Z")]);
  const excluded = report("rejected", "2026-10-05T10:00:00Z", [1, 2, 3, 4].map(d => ({
    ...rec("K1", `2026-10-0${d}T06:00:00Z`, "1", "warning"), status: "rejected",
  })));
  excluded.summary.accepted_rows = 0;
  excluded.summary.warnings = 4;
  const model = (reports: ImportReport[]) => homeModel(reports, reports.length, () => "", { now: NOW });
  const result = model([excluded, earlier]);
  assert.equal(result.gaps, null);
  assert.equal(result.scene, "unaccepted");
  assert.equal(result.files[0].warnings, 4);
  const accepted = report("new", "2026-10-05T11:00:00Z", [rec("K1", "2026-10-04T07:00:00Z")]);
  assert.equal(model([accepted, excluded, earlier]).scene, "ok");
  const errors = report("errors", "2026-10-05T11:30:00Z", [rec("K1", "2026-10-04T08:00:00Z", "?", "error")]);
  assert.equal(model([errors, excluded]).scene, "issues");
});
