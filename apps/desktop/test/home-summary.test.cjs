"use strict";
// Read-only figures of the Главная and the «Исправить» mini chart (src/home-summary.cjs): computed from stored
// rows and stored calculation results only, never written, and re-read only for imports that changed.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { LocalStore } = require("../src/storage.cjs");
const { setup, evidence } = require("./helpers/core-fixture.cjs");

const HEADER = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n";
const NOW = Date.parse("2026-10-05T12:00:00Z"); // 17:00 on 5 October at UTC+5
const pause = () => new Promise(resolve => setTimeout(resolve, 5));

async function open(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-home-")), s = await LocalStore.open(dir);
  t.after(async () => { await s.close(); await fs.rm(dir, { recursive: true, force: true }); });
  return s;
}
async function site(s, code = "HS") {
  const org = await s.addOrganization("Synthetic home " + code);
  return s.addFacility(org.id, code, "Synthetic plant " + code);
}
let serial = 0;
const csv = (code, rows) => Buffer.from(HEADER + rows.map(([source, time, value, indicator = "CO2", unit = "kg"]) =>
  ["O" + (++serial), code, source, time, indicator, value, unit, "raw"].join(",")).join("\n") + "\n");
function dbDigest(s) {
  const h = createHash("sha256"), n = s.db.native;
  for (const { name } of n.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all())
    for (const row of n.prepare('SELECT * FROM "' + name + '"').all()) h.update(name + JSON.stringify(row, (k, v) => typeof v === "bigint" ? String(v) : v instanceof Uint8Array ? Buffer.from(v).toString("hex") : v));
  return h.digest("hex");
}

test("days, equipment and rows to fix come from the stored rows in the site's reporting day", async t => {
  const s = await open(t), f = await site(s);
  const first = await s.importCsv(f.id, "first.csv", csv("HS", [
    ["K1", "2026-10-01T05:00:00Z", "1"], ["K2", "2026-10-01T06:00:00Z", "2"],
    ["K1", "2026-10-02T05:00:00Z", "abc"], ["K2", "2026-10-02T06:00:00Z", "2"],
    ["K1", "2026-10-03T05:00:00Z", "1"], ["K2", "2026-10-03T06:00:00Z", "2"],
    ["K1", "2026-10-04T05:00:00Z", "1"],
    // 21:00 UTC on 3 October is 02:00 on 4 October at the site (UTC+5).
    ["K2", "2026-10-03T21:00:00Z", "2"],
  ]));
  const before = dbDigest(s);
  const h = s.home.homeSummary(f.id, null, NOW);
  assert.equal(dbDigest(s), before, "the summary writes nothing");
  assert.equal(h.reporting_utc_offset_minutes, 300);
  assert.deepEqual(h.period, { id: null, name: null, start_utc: "2026-09-30T19:00:00.000Z", end_utc: "2026-10-31T19:00:00.000Z" });
  assert.equal(h.today, "2026-10-05");
  assert.deepEqual(h.range, { from: "2026-10-01", to: "2026-10-04" });
  assert.equal(h.calendar.year, 2026); assert.equal(h.calendar.month, 9); assert.equal(h.calendar.days.length, 31);
  const day = d => h.calendar.days[d - 1];
  assert.deepEqual(day(1), { d: 1, state: "ok", n: 2, k: 0, missing: [], fileId: first.id });
  assert.deepEqual(day(2), { d: 2, state: "warn", n: 2, k: 1, missing: [], fileId: first.id });
  assert.equal(day(4).state, "ok", "the late K2 reading belongs to 4 October at UTC+5");
  assert.deepEqual(day(5), { d: 5, state: "today" });
  assert.ok(h.calendar.days.slice(5).every(c => c.state === "future"));
  assert.deepEqual(h.equipment, [{ id: "K1", name: "K1", total: 4, bad: 1 }, { id: "K2", name: "K2", total: 4, bad: 0 }]);
  assert.equal(h.issues.fileId, first.id); assert.equal(h.issues.file, "first.csv"); assert.equal(h.issues.rows, 1);
  assert.deepEqual(h.issues.lines, [{ row: 4, file_row: 4, field: "value", code: "invalid_number", value: "abc", unit: "kg" }]);
  assert.deepEqual(h.files, [{ id: first.id, sources: ["K1", "K2"] }]);
  assert.deepEqual(h.limits, []);

  // At UTC the same reading falls on 3 October: K2 has no reading on 4 October.
  await s.setReportingOffset(f.id, 0);
  const utc = s.home.homeSummary(f.id, null, NOW);
  assert.deepEqual(utc.calendar.days[3], { d: 4, state: "gap", n: 1, k: 0, missing: ["K2"], fileId: first.id });
  assert.equal(utc.period.start_utc, "2026-10-01T00:00:00.000Z");

  // Names and order come from the equipment entered in Settings.
  await s.accounting.createEmissionSource({ facility_id: f.id, code: "K2", name: "Котёл №2" });
  await s.accounting.createEmissionSource({ facility_id: f.id, code: "A0", name: "Аспирация" });
  const named = s.home.homeSummary(f.id, null, NOW);
  assert.deepEqual(named.equipment.map(e => [e.id, e.name]), [["K2", "Котёл №2"], ["K1", "K1"]]);
  assert.deepEqual(named.calendar.days[3].missing, ["Котёл №2"]);
});

test("a period from the accounting settings, a past period and a site without rows", async t => {
  const s = await open(t), f = await site(s, "HP");
  assert.deepEqual(s.home.homeSummary(f.id, null, NOW).calendar, null, "nothing loaded: no calendar");
  assert.equal(s.home.homeSummary(f.id, null, NOW).issues, null);
  const september = await s.accounting.createReportingPeriod({ facility_id: f.id, name: "Сентябрь 2026", start: "2026-09-01T00:00:00+05:00", end: "2026-10-01T00:00:00+05:00", time_zone: "Asia/Almaty" });
  await s.importCsv(f.id, "sept.csv", csv("HP", [["K1", "2026-09-10T05:00:00Z", "1"], ["K1", "2026-09-12T05:00:00Z", "1"]]));
  const h = s.home.homeSummary(f.id, september.id, NOW);
  assert.equal(h.period.id, september.id); assert.equal(h.period.name, "Сентябрь 2026");
  assert.equal(h.calendar.month, 8); assert.equal(h.calendar.days.length, 30);
  // The period is over: every day without a reading is a gap.
  assert.equal(h.calendar.days.filter(d => d.state === "gap").length, 28);
  assert.equal(h.calendar.days[9].state, "ok");
  // Without a choice, the running period wins; none runs on 5 October, so the site's month is used and the
  // equipment of the newest file is expected from its first day.
  const current = s.home.homeSummary(f.id, null, NOW);
  assert.equal(current.period.id, null);
  assert.deepEqual(current.calendar.days.slice(0, 4).map(d => d.state), ["gap", "gap", "gap", "gap"]);
  assert.deepEqual(current.calendar.days[0].missing, ["K1"]);
  assert.deepEqual(current.equipment, []);
  const october = await s.accounting.createReportingPeriod({ facility_id: f.id, name: "Октябрь 2026", start: "2026-10-01T00:00:00+05:00", end: "2026-11-01T00:00:00+05:00", time_zone: "Asia/Almaty" });
  assert.equal(s.home.homeSummary(f.id, null, NOW).period.id, october.id);
});

test("stored limit results of the period are passed on; none stored, none shown", async t => {
  const s = await open(t), x = await setup(s, "HL", "interval-mass-v1"), r = await x.imported([{ value: "2" }]);
  await x.bind(r);
  const inside = Date.parse("2026-10-01T00:30:00Z");
  assert.deepEqual(s.home.homeSummary(x.facility.id, null, inside).limits, []);
  assert.equal(s.home.homeSummary(x.facility.id, null, inside).limits_period, null);
  const permit = await x.revision("permit", "P1", { source_id: x.source.id, authority: "Synthetic authority", reference: "Synthetic permit", ...x.validity, evidence });
  const limit = await x.revision("limit", "L1", { permit_revision_id: permit.id, source_id: x.source.id, catalog_revision_id: x.catalog.id, basis: "period_mass", value: "1", unit: "kg", period_id: x.period.id, ...x.validity, evidence });
  await x.review(permit); await x.review(limit);
  assert.deepEqual(s.home.homeSummary(x.facility.id, null, inside).limits, [], "a limit without a stored calculation is not shown");
  const run = await s.core.calculateCore(x.scope);
  const before = dbDigest(s), h = s.home.homeSummary(x.facility.id, null, inside);
  assert.equal(h.period.id, x.period.id);
  assert.deepEqual(h.limits, [{ id: limit.id, run_id: run.id, name: "Sulfur dioxide", catalog_code: "SO2", source: "Synthetic source", emitted_kg: 2, limit_kg: 1, status: "above_internal_limit" }]);
  assert.equal(dbDigest(s), before);
  assert.equal(h.damaged_runs, 0);
  assert.deepEqual(h.limits_period, { id: x.period.id, name: "One hour", start_utc: x.period.start_utc, end_utc: x.period.end_utc });
  // Once the period is over and no other period runs, its stored results are still shown, named by their period.
  const later = s.home.homeSummary(x.facility.id, null, NOW);
  assert.equal(later.period.id, null); assert.equal(later.limits.length, 1); assert.equal(later.limits_period.id, x.period.id);
  const october = await s.accounting.createReportingPeriod({ facility_id: x.facility.id, name: "October", start: "2026-10-02T00:00:00Z", end: "2026-11-01T00:00:00Z", time_zone: "UTC" });
  const running = s.home.homeSummary(x.facility.id, null, NOW);
  assert.equal(running.period.id, october.id); assert.equal(running.limits_period.id, x.period.id);
  // A period asked for by name shows only its own results.
  const asked = s.home.homeSummary(x.facility.id, october.id, NOW);
  assert.deepEqual(asked.limits, []); assert.equal(asked.limits_period, null);
});

test("a tampered import is left out of the figures and counted", async t => {
  const s = await open(t), f = await site(s, "HT");
  const a = await s.importCsv(f.id, "a.csv", csv("HT", [["K1", "2026-10-01T05:00:00Z", "1"], ["K1", "2026-10-02T05:00:00Z", "1"]]));
  await pause();
  await s.importCsv(f.id, "b.csv", csv("HT", [["K2", "2026-10-01T06:00:00Z", "1"]]));
  assert.equal(s.home.homeSummary(f.id, null, NOW).excluded_imports, 0);
  const records = s.getImport(a.id).records;
  records[0].quality = "error";
  // Simulated damage outside the application: the guard trigger is removed first, as an editor of the file could.
  s.db.run("DROP TRIGGER imports_results_follow_ledger");
  s.db.run("UPDATE imports SET records_json=? WHERE id=?", [JSON.stringify(records), a.id]);
  const h = s.home.homeSummary(f.id, null, NOW);
  assert.equal(h.excluded_imports, 1);
  assert.deepEqual(h.equipment.map(e => e.id), ["K2"]);
});

test("rows are re-read only for imports that changed", async t => {
  const s = await open(t), f = await site(s, "HC");
  await s.importCsv(f.id, "a.csv", csv("HC", [["K1", "2026-10-01T05:00:00Z", "1"]]));
  await pause();
  await s.importCsv(f.id, "b.csv", csv("HC", [["K1", "2026-10-02T05:00:00Z", "1"]]));
  const prepare = s.db.prepare.bind(s.db);
  let reads = 0;
  s.db.prepare = sql => { if (/^SELECT records_json, issues_json/.test(sql)) reads++; return prepare(sql); };
  t.after(() => { s.db.prepare = prepare; });
  const first = s.home.homeSummary(f.id, null, NOW);
  assert.equal(reads, 2);
  assert.deepEqual(s.home.homeSummary(f.id, null, NOW), first);
  assert.equal(reads, 2, "the same answer while nothing changed");
  await pause();
  await s.importCsv(f.id, "c.csv", csv("HC", [["K1", "2026-10-03T05:00:00Z", "1"]]));
  const after = s.home.homeSummary(f.id, null, NOW);
  assert.equal(reads, 3, "only the new import is read");
  assert.equal(after.calendar.days[2].state, "ok");
  // A changed answer does not change the one handed out before.
  first.calendar.days[0].state = "changed";
  assert.equal(s.home.homeSummary(f.id, null, NOW).calendar.days[0].state, "ok");
});

test("mini chart history: up to 30 accepted readings before the row, same equipment and substance, earlier files only", async t => {
  const s = await open(t), f = await site(s, "HM");
  const hours = n => new Date(Date.parse("2026-10-01T00:00:00Z") + n * 3600000).toISOString().replace(".000", "");
  const early = [];
  for (let i = 0; i < 40; i++) early.push(["K1", hours(i), String(10 + i)]);
  early.push(["K2", hours(1), "99"], ["K1", hours(2), "77", "NO2"], ["K1", hours(41), "bad"]);
  await s.importCsv(f.id, "early.csv", csv("HM", early));
  await pause();
  const current = await s.importCsv(f.id, "current.csv", csv("HM", [["K1", hours(30), "12.5 мг"], ["K1", hours(60), "5"], ["K3", hours(60), "1"]]));
  await pause();
  // Loaded after the file: not part of its history even with earlier times.
  await s.importCsv(f.id, "later.csv", csv("HM", [["K1", hours(29) .replace(":00:00", ":30:00"), "500"]]));
  const before = dbDigest(s);
  const history = s.home.readingHistory(current.id, [2, 3, 4, 3, 999]);
  assert.equal(dbDigest(s), before);
  assert.deepEqual(Object.keys(history).sort(), ["2", "3", "4"], "a row the file does not hold is left out");
  // Row 2 (hour 30): the readings of hours 0–29.
  assert.equal(history[2].length, 30);
  assert.deepEqual(history[2].map(h => h.value), Array.from({ length: 30 }, (_, i) => String(10 + i)));
  assert.deepEqual(history[2][0], { file: "early.csv", source_id: "K1", indicator: "CO2", unit: "kg", value: "10", observed_at_utc: "2026-10-01T00:00:00.000Z" });
  // Row 3 (hour 60): the last 30 accepted readings (hours 10–39); the rejected «bad» row is not one.
  assert.deepEqual(history[3].map(h => h.value), Array.from({ length: 30 }, (_, i) => String(20 + i)));
  assert.deepEqual(history[4], [], "no earlier readings of K3");
  assert.deepEqual(s.home.readingHistory(s.imports(f.id).at(-1).id, [2]), { 2: [] }, "the first file has no earlier files");
});

test("malformed requests are refused with operator messages", async t => {
  const s = await open(t), f = await site(s, "HX"), g = await site(s, "HY");
  const imported = await s.importCsv(f.id, "a.csv", csv("HX", [["K1", "2026-10-01T05:00:00Z", "1"]]));
  const other = await s.accounting.createReportingPeriod({ facility_id: g.id, name: "Other", start: "2026-10-01T00:00:00Z", end: "2026-11-01T00:00:00Z", time_zone: "UTC" });
  for (const id of [undefined, null, "", 5, {}, [], "../x", "x".repeat(65), "missing-site"])
    assert.throws(() => s.homeSummary(id, null), /^Error: Площадка не найдена$/, String(id));
  for (const period of [undefined, 5, {}, [], "", "../x", "missing-period", other.id])
    assert.throws(() => s.homeSummary(f.id, period), /^Error: Период не найден$/, String(period));
  for (const id of [undefined, null, "", 5, {}, "../x", "missing-import"])
    assert.throws(() => s.readingHistory(id, [2]), /^Error: Импорт не найден$/, String(id));
  for (const rows of [undefined, null, "2", 2, [], [1], [0], [-2], [2.5], ["2"], [NaN], [Infinity], [100001], Array(201).fill(2), [{}], { 0: 2, length: 1 }])
    assert.throws(() => s.readingHistory(imported.id, rows), /^Error: Неверный запрос$/, JSON.stringify(rows));
  assert.deepEqual(s.readingHistory(imported.id, Array(200).fill(2)), { 2: [] });
});

test("rows to fix are the rows «Исправить» lists: a row cut from the records (wrong column count) is not one", async t => {
  const s = await open(t), f = await site(s, "HR");
  const bytes = Buffer.from(HEADER + "A1,HR,K1,2026-10-01T05:00:00Z,CO2,1,kg,raw\nA2,HR,K1,2026-10-01T06:00:00Z,CO2,1,kg,raw,extra\nA3,HR,K1,2026-10-01T07:00:00Z,CO2,-1,kg,raw\n");
  const imported = await s.importCsv(f.id, "cut.csv", bytes);
  assert.ok(imported.issues.some(i => i.row === 3 && i.code === "column_count"));
  const h = s.home.homeSummary(f.id, null, NOW);
  assert.equal(h.issues.rows, imported.summary.invalid_rows);
  assert.deepEqual(h.issues.lines.map(l => [l.row, l.code]), [[4, "negative_value"]]);
});
