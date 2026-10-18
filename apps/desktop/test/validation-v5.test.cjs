"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { LocalStore } = require("../src/storage.cjs");
const { legacyEdit } = require("./helpers/import-guards.cjs");
const { createValidator: createV5, CONTRACT } = require("../src/validation-v5.cjs");
const { createValidator: createV4 } = require("../src/validation-v4.cjs");
const { RULESET, RULESET_V4, baseline } = require("../src/remediation.cjs");
const { contractHash } = require("../src/contracts.cjs");

const HEAD = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n";
const REFERENCE = "2026-10-14T00:00:00.000Z";
const row = (i, indicator, value, unit = "kg", day = "01") =>
  ["o" + i, "PLANTA", "S1", "2026-10-" + day + "T" + String(i % 24).padStart(2, "0") + ":00:00Z", indicator, value, unit, "raw"].join(",");
const csv = (rows, head = HEAD) => Buffer.from(head + rows.join("\n") + "\n");
const v5 = createV5(CONTRACT);
const run = (rows, validator = v5, head = HEAD) => validator.validateCsv(csv(rows, head), "s.csv", "PLANTA", null, REFERENCE, {});
// The contract as it was before the v5 finding existed: what a stored v4 snapshot looks like.
const oldContract = () => {
  const old = JSON.parse(JSON.stringify(CONTRACT));
  delete old.issues.ambiguous_thousands_separator; delete old.messages.ambiguous_thousands_separator;
  return old;
};

test("B-03: comma plus three digits is flagged but still parsed as today", () => {
  const report = run([row(0, "CO2", '"1,000"'), row(1, "CO2", '"1,5"'), row(2, "CO2", "1.000"), row(3, "CO2", '"12,345,678"')]);
  assert.deepEqual(report.issues.map(i => [i.row, i.code, i.severity]), [[2, "ambiguous_thousands_separator", "warning"], [5, "invalid_number", "error"]]);
  assert.equal(report.issues[0].message, CONTRACT.messages.ambiguous_thousands_separator);
  const kg = Object.fromEntries(report.records.map(r => [r.row, r.value_kg]));
  assert.deepEqual([kg[2], kg[3], kg[4], kg[5]], [1, 1.5, 1, null]);
  assert.equal(report.records[0].value, "1,000");
  assert.equal(report.records[0].quality, "warning");
  assert.equal(report.summary.warnings, 1);
  // v4 stays silent on the same input.
  const old = createV4(oldContract()).validateCsv(csv([row(0, "CO2", '"1,000"')]), "s.csv", "PLANTA", null, REFERENCE, {});
  assert.deepEqual(old.issues, []);
});

test("B-03: an engine bound to a snapshot without the finding fails closed", () => {
  assert.throws(() => createV5(oldContract()), /ambiguous thousands separator/);
  const noMessage = JSON.parse(JSON.stringify(CONTRACT)); delete noMessage.messages.ambiguous_thousands_separator;
  assert.throws(() => createV5(noMessage), /issue messages/);
});

test("C-02: totals and timeline use binary code point order", () => {
  const contract = { ...JSON.parse(JSON.stringify(CONTRACT)) };
  contract.indicators.push("PM_2", "PMX", "Ä", "ПЫЛЬ", "2X", "ｱ", "\u{10400}");
  const rows = ["pm_2", "pmx", "ä", "пыль", "2x", "ｱ", "\u{10428}", "co2", "NOX", "pm10", "pm2.5"].map((name, i) => row(i, name, String(i + 1)));
  const report = run(rows, createV5(contract));
  const expected = ["2X", "CO2", "NOX", "PM10", "PM2.5", "PMX", "PM_2", "Ä", "ПЫЛЬ", "ｱ", "\u{10400}"];
  assert.deepEqual(report.totals.map(t => t.indicator), expected);
  assert.deepEqual(report.timeline.map(t => t.indicator), expected);
  // Code point order differs from UTF-16 order for astral characters.
  assert.ok("\u{10400}" < "ｱ" && "\u{10400}".codePointAt(0) > "ｱ".codePointAt(0));
});

test("C-04: no locale dependent case mapping, even under a Turkish default locale", () => {
  assert.ok(!/toLocale/.test(fs.readFileSync(path.resolve(__dirname, "../src/validation-v5.cjs"), "utf8").replace(/^\/\/.*$/gm, "")));
  const lower = String.prototype.toLocaleLowerCase, upper = String.prototype.toLocaleUpperCase, compare = String.prototype.localeCompare;
  const head = "OBSERVATION_ID,FACILITY_ID,SOURCE_ID,OBSERVED_AT_UTC,INDICATOR,VALUE,UNIT,STATUS\n";
  try {
    String.prototype.toLocaleLowerCase = function () { return lower.call(this, "tr-TR"); };
    String.prototype.toLocaleUpperCase = function () { return upper.call(this, "tr-TR"); };
    String.prototype.localeCompare = function (that) { return Intl.Collator("tr-TR").compare(String(this), that); };
    assert.equal("INDICATOR".toLocaleLowerCase(), "ındıcator");
    const report = run([row(0, "co2", "3", "KG"), row(1, "CO2", "4")], createV5(CONTRACT), head);
    assert.deepEqual(report.issues, []);
    assert.deepEqual(report.totals, [{ indicator: "CO2", total_kg: 7, count: 2 }]);
  } finally {
    String.prototype.toLocaleLowerCase = lower; String.prototype.toLocaleUpperCase = upper; String.prototype.localeCompare = compare;
  }
  // The dotted capital I is not an alias character under NFC + lower().
  assert.throws(() => run([row(0, "CO2", "3")], v5, HEAD.replace("indicator", "İNDICATOR")), /Не хватает: indicator/);
  // A decomposed header (NFD) matches an NFC alias.
  const contract = JSON.parse(JSON.stringify(CONTRACT)); contract.columns.value.push("Значение й");
  const nfd = HEAD.replace("value", "Значение й".normalize("NFD"));
  assert.deepEqual(run([row(0, "CO2", "3")], createV5(contract), nfd).issues, []);
});

test("v3/v4 corpus cases give the same report in v4 and v5 (no unintended change)", () => {
  const root = path.resolve(__dirname, "../../..");
  const corpus = JSON.parse(fs.readFileSync(path.join(root, "data/synthetic/validator-parity-v4.json"), "utf8"));
  const old = oldContract(), engineV4 = createV4(old), engineV5 = createV5(CONTRACT);
  let compared = 0;
  for (const c of corpus) {
    if (c.file) continue;
    const bytes = Buffer.from((c.header || HEAD) + c.rows, c.encoding || "utf-8");
    const args = [bytes, "p.csv", c.facility || "PLANTA", c.profile, c.reference || REFERENCE, c.options || {}];
    let a, b;
    try { a = engineV4.validateCsv(...args); } catch (e) { a = String(e.message); }
    try { b = engineV5.validateCsv(...args); } catch (e) { b = String(e.message); }
    assert.deepEqual(b, a, c.name);
    compared++;
  }
  assert.ok(compared > 20);
});

test("resolver: v4 imports replay through the archived v4 module with their own snapshot; v5 through v5", () => {
  const bytes = csv([row(0, "CO2", '"1,000"'), row(1, "CO2", "2")]);
  const screening = { reporting_utc_offset_minutes: 300, history: {} };
  const viaV4 = baseline(bytes, "s.csv", "PLANTA", null, RULESET_V4, oldContract(), REFERENCE, screening);
  assert.deepEqual(viaV4, createV4(oldContract()).validateCsv(bytes, "s.csv", "PLANTA", null, REFERENCE, screening));
  assert.deepEqual(viaV4.issues, []);
  const viaV5 = baseline(bytes, "s.csv", "PLANTA", null, RULESET, CONTRACT, REFERENCE, screening);
  assert.deepEqual(viaV5.issues.map(i => i.code), ["ambiguous_thousands_separator"]);
  assert.equal(RULESET, "unified-2026-10-14-v5");
  assert.throws(() => baseline(bytes, "s.csv", "PLANTA", null, RULESET, CONTRACT, REFERENCE, null), /screening snapshot are required/);
});

test("a stored v4 import still verifies and accepts remediation after the v5 switch", async t => {
  const folder = await fsp.mkdtemp(path.join(os.tmpdir(), "izdar-v5-"));
  const store = await LocalStore.open(folder);
  t.after(async () => { await store.close(); await fsp.rm(folder, { recursive: true, force: true }); });
  const org = await store.addOrganization("Synthetic v4"), site = await store.addFacility(org.id, "PLANTA", "Synthetic site");
  const input = csv([row(0, "CO2", '"1,000"'), row(1, "CO2", "-1"), row(2, "CO2", "3")]);
  const fresh = await store.importCsv(site.id, "v4.csv", input);
  assert.equal(fresh.validation_ruleset, RULESET);
  assert.ok(fresh.issues.some(i => i.code === "ambiguous_thousands_separator"));
  // Re-store the same import as Desktop 0.8 (v4) would have: old snapshot, v4 results.
  const old = oldContract();
  const screening = JSON.parse(store.db.exec("SELECT screening_options_json FROM imports WHERE id='" + fresh.id + "'")[0].values[0][0]);
  const v4 = createV4(old).validateCsv(input, "v4.csv", "PLANTA", null, fresh.created_at, screening);
  legacyEdit(store, "UPDATE imports SET validation_ruleset=?, contract_snapshot_json=?, contract_sha256=?, input_seal=NULL, summary_json=?,records_json=?,issues_json=?,totals_json=?,timeline_json=? WHERE id=?",
    [RULESET_V4, JSON.stringify(old), contractHash(old), JSON.stringify(v4.summary), JSON.stringify(v4.records), JSON.stringify(v4.issues), JSON.stringify(v4.totals), JSON.stringify(v4.timeline), fresh.id]);
  assert.equal(store.verifyImport(fresh.id).status, "verified");
  const stored = store.getImport(fresh.id);
  assert.equal(stored.validation_ruleset, RULESET_V4);
  assert.ok(!stored.issues.some(i => i.code === "ambiguous_thousands_separator"));
  const corrected = await store.remediateRow(fresh.id, 3, "replace", "1", "Synthetic correction");
  assert.ok(!corrected.issues.some(i => i.code === "ambiguous_thousands_separator"));
  assert.equal(corrected.validation_ruleset, RULESET_V4);
  assert.equal(store.verifyImport(fresh.id).status, "verified");
});
