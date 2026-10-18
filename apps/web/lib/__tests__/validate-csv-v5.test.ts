import assert from "node:assert/strict";
import { test } from "node:test";
import contract from "../../../../data/data-contract.json";
import { createValidator, validateCsvBytes } from "../validate-csv";
import { compareCodePoints, validateCsvBytes as engineValidate } from "../validate-csv-v5";

const HEADER = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status";
const REFERENCE = "2026-10-14T00:00:00.000Z";
const enc = (s: string) => new TextEncoder().encode(s);
const line = (i: number, value: string | number, extra: { ind?: string; unit?: string; src?: string; hour?: number } = {}) =>
  `o${i},PLANTA,${extra.src || "S1"},2026-10-01T${String(extra.hour ?? i % 24).padStart(2, "0")}:00:00Z,${extra.ind || "CO2"},${value},${extra.unit || "kg"},raw`;
const run = (rows: string[], options?: Parameters<typeof validateCsvBytes>[4], header = HEADER) =>
  validateCsvBytes(enc([header, ...rows].join("\n") + "\n"), "t.csv", undefined, REFERENCE, options);
// The bare engine, without the facade's whole-file refusal of lossy / range-ambiguous literals (value-literals.test.ts).
const runEngine = (rows: string[]) => engineValidate(enc([HEADER, ...rows].join("\n") + "\n"), "t.csv", undefined, REFERENCE, undefined);
const codes = (r: Awaited<ReturnType<typeof run>>, row?: number) => r.issues.filter(i => row === undefined || i.row === row).map(i => i.code);
const STEADY = [5, 5.397, 4.898, 4.63, 5.198, 5.319, 4.72, 4.753, 5.344, 5.159];

// --- Locale independence (task item 3) -------------------------------------------------------
// Some Node builds ignore LANG for toLocale*Case, so the Turkish default locale is forced explicitly.
async function underTurkishLocale<T>(body: () => Promise<T>): Promise<T> {
  const lower = String.prototype.toLocaleLowerCase, upper = String.prototype.toLocaleUpperCase, compare = String.prototype.localeCompare;
  String.prototype.toLocaleLowerCase = function (locales?: string | string[]) { return lower.call(this, locales ?? "tr-TR"); };
  String.prototype.toLocaleUpperCase = function (locales?: string | string[]) { return upper.call(this, locales ?? "tr-TR"); };
  String.prototype.localeCompare = function (that: string, locales?: string | string[], options?: Intl.CollatorOptions) { return new Intl.Collator(locales ?? "tr-TR", options).compare(String(this), that); };
  try { return await body(); }
  finally { String.prototype.toLocaleLowerCase = lower; String.prototype.toLocaleUpperCase = upper; String.prototype.localeCompare = compare; }
}

test("the Turkish-locale simulation really changes locale-sensitive case folding", async () => {
  await underTurkishLocale(async () => {
    assert.equal("OBSERVATION_ID".toLocaleLowerCase(), "observatıon_ıd");
    assert.notEqual("OBSERVATION_ID".toLowerCase(), "observatıon_ıd");
  });
});

test("tr-TR: upper-case headers and values resolve exactly as in any other locale", async () => {
  const upperHeader = HEADER.toUpperCase();
  const rows = [line(0, "1", { unit: "KG" }), line(1, "2", { unit: "Kg" })];
  const reference = await run(rows, undefined, upperHeader);
  const turkish = await underTurkishLocale(() => run(rows, undefined, upperHeader));
  assert.deepEqual(turkish, reference);
  assert.equal(turkish.summary.accepted_rows, 2);
  assert.deepEqual(turkish.records.map(r => r.unit), ["kg", "kg"]);
});

test("tr-TR: dotted capital I (U+0130) is not a column alias and ASCII I is", async () => {
  const dotted = HEADER.toUpperCase().replace("INDICATOR", "İNDICATOR");
  await underTurkishLocale(async () => {
    await assert.rejects(run([line(0, 1)], undefined, dotted), /Не хватает: indicator/);
    assert.equal((await run([line(0, 1)], undefined, HEADER.toUpperCase())).summary.accepted_rows, 1);
  });
});

test("totals and timeline are ordered by code point, not by locale collation", async () => {
  const patched = { ...contract, indicators: [...contract.indicators, "Ä", "ZZ"] };
  const validator = createValidator(patched);
  const body = [HEADER, line(0, 1, { ind: "ZZ" }), line(1, 2, { ind: "Ä" }), line(2, 3, { ind: "CO2" })].join("\n") + "\n";
  const expected = ["CO2", "ZZ", "Ä"]; // 0x43 < 0x5A < 0xC4
  for (const turkish of [false, true]) {
    const report = await (turkish ? underTurkishLocale : (f: () => Promise<unknown>) => f())(() => validator.validateCsvBytes(enc(body), "o.csv", undefined, REFERENCE)) as Awaited<ReturnType<typeof validator.validateCsvBytes>>;
    assert.deepEqual(report.totals.map(t => t.indicator), expected);
    assert.deepEqual(report.timeline.map(t => t.indicator), expected);
  }
  assert.ok(compareCodePoints("Z", "Ä") < 0);
  assert.ok("Z".localeCompare("Ä", "de") > 0); // locale collation would have disagreed
  assert.equal(compareCodePoints("a", "a"), 0);
  assert.ok(compareCodePoints("a", "ab") < 0);
  assert.ok(compareCodePoints("𐐀", "ｱ") > 0); // astral code point after BMP, unlike UTF-16 unit order
});

test("header aliases compare as NFC + lower case", async () => {
  const nfd = "Е́".normalize("NFD"); // not an alias, must not crash
  assert.ok(nfd.length > 1);
  const header = "Код наблюдения;Код площадки;Код источника;Время UTC;Вещество;Значение;Единица измерения;Статус";
  const r = await validateCsvBytes(enc(header + "\nR1;PLANT;SRC;2026-10-01T10:00:00Z;SO2;0,05;kg;raw\n"), "ru.csv", undefined, REFERENCE);
  assert.equal(r.summary.accepted_rows, 1);
});

// --- Exponent / Decimal semantics (task item 4) ------------------------------------------------
test("numeric literals are classified like the Python Decimal reference", async () => {
  const table: [string, string[], number | null][] = [
    ["1e1000000", ["demo_range"], null],
    ["1e999999999999999999", ["demo_range"], null],
    ["1e1000000000000000000", ["invalid_number"], null], // Decimal cannot represent the exponent; Number() would say Infinity
    ["1e9999999999999999999999", ["invalid_number"], null],
    ["1e-9999999999999999999999", ["invalid_number"], null],
    ["-1e1000000000000000000", ["invalid_number"], null],
    ["10e999999999999999999", ["invalid_number"], null],
    ["0.1e1000000000000000000", ["demo_range"], null],
    ["0e999999999999999999", [], 0],
    ["0e1000000000000000000", ["invalid_number"], null],
    ["1e-1000000", [], 0],
    ["-1e-400", ["negative_value"], null], // Number() underflows to -0, Decimal stays negative
    ["-0", [], 0],
    ["1e12", [], 1e12],
    ["1000000000000.0000000000000000001", ["demo_range"], null], // doubles round this onto the limit
    ["999999999999.9999999999999999999", [], 1e12],
    ["1e13", ["demo_range"], null],
    ["1,5e1", [], 15],
    ["١٢", [], 12], // Python \d and Decimal accept any Unicode decimal digit
    ["1e１", [], 10],
    ["①", ["invalid_number"], null],
    ["1.2.3", ["invalid_number"], null],
  ];
  const report = await runEngine(table.map(([token], i) => line(i, `"${token}"`, { hour: i, src: `S${i}` })));
  table.forEach(([token, expectedCodes, kg], i) => {
    assert.deepEqual(codes(report, i + 2), expectedCodes, token);
    assert.ok(report.records[i].value_kg === kg, `${token}: ${report.records[i].value_kg}`); // -0 === 0
  });
});

test("an enormous exponent literal does not stall the validator", async () => {
  const token = "1e" + "9".repeat(200000);
  const started = Date.now();
  const report = await runEngine([line(0, token)]);
  assert.deepEqual(codes(report), ["invalid_number"]);
  assert.ok(Date.now() - started < 2000);
});

// --- v5 rules ------------------------------------------------------------------------------------
test("comma thousands are read as a decimal comma but flagged as ambiguous", async () => {
  const r = await run([line(0, '"1,000"'), line(1, '"12,345,678"'), line(2, "1.000"), line(3, '"1,5"')]);
  assert.equal(r.records[0].value_kg, 1);
  assert.deepEqual(codes(r, 2), ["ambiguous_thousands_separator"]);
  assert.equal(r.records[0].quality, "warning");
  assert.deepEqual(codes(r, 3), ["invalid_number"]); // two separators: not a decimal at all
  assert.deepEqual(codes(r, 4), []);
  assert.deepEqual(codes(r, 5), []);
});

test("screening: scale typo, spike, drop and flat-lined sensor", async () => {
  const base = STEADY.map((v, i) => line(i, v, { hour: i }));
  const scale = await run([...base, line(10, 5000, { hour: 10 })]);
  assert.deepEqual(codes(scale, 12), ["scale_suspect"]);
  assert.equal(scale.records[10].quality, "error");
  assert.equal(scale.issues.find(i => i.code === "scale_suspect")?.expected_kg, 5.159);
  const spike = await run([...base, line(10, 12, { hour: 10 })]);
  assert.deepEqual(codes(spike, 12), ["relative_outlier"]);
  const drop = await run([...base, line(10, 1, { hour: 10 })]);
  assert.deepEqual(codes(drop, 12), ["relative_drop"]);
  const stuck = await run([...base, ...Array.from({ length: 8 }, (_, k) => line(10 + k, 5.25, { hour: 10 + k }))]);
  assert.equal(stuck.issues.filter(i => i.code === "flatline").length, 8);
  assert.equal(stuck.issues.find(i => i.code === "flatline")?.run_length, 8);
});

test("operator confirmations are an engine input; history baseline catches a whole file in the wrong unit", async () => {
  const base = STEADY.map((v, i) => line(i, v, { hour: i }));
  const rows = [...base, line(10, 5000, { hour: 10 })];
  const confirmed = await run(rows, { confirmed: [12] });
  assert.deepEqual(codes(confirmed), []);
  assert.equal(confirmed.summary.accepted_rows, 11);
  assert.equal(confirmed.totals[0].count, 11);
  const tonnes = STEADY.map((v, i) => line(i, v / 1000, { hour: i, unit: "t" }));
  assert.deepEqual(codes(await run(tonnes)), []);
  const history = { baselines: { "S1|CO2": { n: 50, median: 5.2, mad: 0.3 } } };
  const flagged = await run(STEADY.map((v, i) => line(i, v, { hour: i, unit: "t" })), { history });
  assert.equal(flagged.issues.filter(i => i.code === "scale_suspect").length, 10);
});

test("measurements already stored by an earlier import are flagged with that file", async () => {
  const history = { measurements: { "S1|CO2|2026-10-01T00:00:00Z": { value_kg: 5, filename: "earlier.csv" } } };
  const same = await run([line(0, 5, { hour: 0 })], { history });
  assert.deepEqual(same.issues.map(i => [i.code, i.severity, i.related_file]), [["duplicate_import", "warning", "earlier.csv"]]);
  const conflict = await run([line(0, 6, { hour: 0 })], { history });
  assert.equal(conflict.issues[0].code, "conflicting_import");
});

test("timeline groups by the facility reporting day (default UTC+5) and honours the offset option", async () => {
  const rows = [`a,PLANTA,S1,2026-10-01T20:00:00Z,CO2,1,kg,raw`, `b,PLANTA,S1,2026-10-01T10:00:00Z,CO2,2,kg,raw`];
  assert.deepEqual((await run(rows)).timeline, [{ date: "2026-10-01", indicator: "CO2", total_kg: 2 }, { date: "2026-10-02", indicator: "CO2", total_kg: 1 }]);
  assert.deepEqual((await run(rows, { reporting_utc_offset_minutes: 0 })).timeline, [{ date: "2026-10-01", indicator: "CO2", total_kg: 3 }]);
});

test("old timestamps are stale and untrusted options are rejected at the boundary", async () => {
  const stale = await run([`a,PLANTA,S1,1999-01-01T00:00:00Z,CO2,1,kg,raw`]);
  assert.deepEqual(codes(stale), ["stale_timestamp"]);
  const bad: unknown[] = [{ reporting_utc_offset_minutes: 900 }, { reporting_utc_offset_minutes: 17.5 }, { confirmed: [1] }, { confirmed: "2" },
    { history: [] }, { history: { baselines: { x: { n: 0, median: 1, mad: 0 } } } }, { history: { measurements: { x: { value_kg: 1, filename: "" } } } }, []];
  for (const options of bad) await assert.rejects(run([line(0, 1)], options as never), /Invalid/, JSON.stringify(options));
  assert.equal((await run([line(0, 1)], null)).summary.accepted_rows, 1);
});
