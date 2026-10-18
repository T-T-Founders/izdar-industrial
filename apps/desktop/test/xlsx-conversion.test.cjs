"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const fixture = require("../../../data/synthetic/xlsx-fixture.json");
const contract = require("../../../data/data-contract.json");
const { LocalStore } = require("../src/storage.cjs");
const { rawRun, raw, downgradeToV15 } = require("./helpers/import-guards.cjs");
const { zipStore } = require("../src/openxml-v3.cjs");
const v1 = require("../src/xlsx-v1.cjs");
const v3 = require("../src/xlsx-v2.cjs");
const v4 = require("../src/openxml-v4.cjs");

const SHEET = "xl/worksheets/sheet2.xml";
const book = edit => {
  const parts = { ...fixture };
  edit(parts);
  return Buffer.from(zipStore(Object.entries(parts)));
};
const folder = async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-xlsx-v3-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
};

test("openxml-v3 reports Excel serial dates and reads the fixture like the frozen reader", () => {
  const raw = book(() => {});
  const current = v3.xlsxResult(raw, contract);
  assert.deepEqual(current.excelDateRows, [2, 3, 4]);
  assert.deepEqual(current.csv, v1.xlsxCsv(raw, contract), "valid files convert byte-identically in v1 and v3");
  const textDates = book(parts => { parts[SHEET] = parts[SHEET].replace(/ s="1"/g, ""); });
  assert.deepEqual(v3.xlsxResult(textDates, contract).excelDateRows, []);
});

test("B-02 inputs: frozen openxml-v1 reader stays lenient for replay, openxml-v3 rejects", () => {
  const cases = [
    ["negative style index", p => { p[SHEET] = p[SHEET].replace('s="1"', 's="-1"'); }, /style index/],
    ["strict OOXML namespace", p => { p["xl/workbook.xml"] = p["xl/workbook.xml"].replace(/spreadsheetml\/2006\/main/, "spreadsheetml/strict"); }, /namespace/],
    ["non-ASCII shared index", p => { p[SHEET] = p[SHEET].replace("<v>11</v>", "<v>١١</v>"); }, /shared string index/],
  ];
  for (const [label, edit, reason] of cases) {
    const raw = book(edit);
    assert.throws(() => v3.xlsxCsv(raw, contract), reason, label);
  }
  // openxml-v1/v2 imports made before this version must keep replaying: accepted exactly as before.
  const legacy = book(p => { p[SHEET] = p[SHEET].replace('s="1"', 's="-1"'); });
  assert.match(v1.xlsxCsv(legacy, contract).toString(), /46296/);
  const strict = book(p => { p["xl/workbook.xml"] = p["xl/workbook.xml"].replace(/spreadsheetml\/2006\/main/, "spreadsheetml/strict"); });
  assert.ok(v1.xlsxCsv(strict, contract).length > 0);
});

test("new Desktop XLSX imports store openxml-v4, verify, and malformed workbooks are refused", async t => {
  const store = await LocalStore.open(await folder(t));
  try {
    const org = await store.addOrganization("Synthetic XLSX v3"), site = await store.addFacility(org.id, "PLANTA", "Synthetic");
    const source = await fs.readFile(path.resolve(__dirname, "../../../data/synthetic/xlsx-fixture.xlsx"));
    const imported = await store.importCsv(site.id, "lab.xlsx", source);
    assert.equal(imported.dataset.sha256, require("node:crypto").createHash("sha256").update(source).digest("hex"));
    assert.equal(imported.dataset.filename, "lab.xlsx");
    assert.equal(store.db.native.prepare("SELECT conversion_version v FROM imports WHERE id=?").get(imported.id).v, "openxml-v4");
    assert.equal(store.verifyImport(imported.id).status, "verified");
    const bad = book(p => { p[SHEET] = p[SHEET].replace('s="1"', 's="-1"'); });
    await assert.rejects(store.importCsv(site.id, "bad.xlsx", bad), /Не удалось прочитать XLSX: .*style index/);
    // Replay of an openxml-v3 or openxml-v2 label uses its frozen reader; an unknown label fails closed.
    rawRun(store, "UPDATE imports SET conversion_version='openxml-v3' WHERE id=?", [imported.id]);
    assert.equal(store.verifyImport(imported.id).checks.canonical_source, true);
    rawRun(store, "UPDATE imports SET conversion_version='openxml-v2' WHERE id=?", [imported.id]);
    assert.equal(store.verifyImport(imported.id).checks.canonical_source, true);
    rawRun(store, "UPDATE imports SET conversion_version='openxml-v9' WHERE id=?", [imported.id]);
    const unknown = store.verifyImport(imported.id);
    assert.equal(unknown.checks.canonical_source, false);
    assert.equal(unknown.status, "mismatch");
  } finally { await store.close(); }
});

test("openxml-v4: boolean and error cells stay text and lossy value literals are marked, as in the API", () => {
  const raw = book(() => {});
  assert.deepEqual(v4.xlsxResult(raw, contract), v3.xlsxResult(raw, contract), "an ordinary workbook converts byte-identically in v3 and v4");
  const boolean = book(p => { p[SHEET] = p[SHEET].replace('<c r="F5" t="n" ><v>1.5</v></c>', '<c r="F5" t="b"><v>1</v></c>'); });
  assert.match(v3.xlsxCsv(boolean, contract).toString(), /,SO2,1,kg,/, "the frozen v3 reader read TRUE as the number 1");
  assert.match(v4.xlsxCsv(boolean, contract).toString(), /,SO2,TRUE,kg,/);
  const error = book(p => { p[SHEET] = p[SHEET].replace('<c r="F5" t="n" ><v>1.5</v></c>', '<c r="F5" t="e"><v>#DIV/0!</v></c>'); });
  assert.match(v4.xlsxCsv(error, contract).toString(), /,SO2,#DIV\/0!,kg,/);
  const tiny = book(p => { p[SHEET] = p[SHEET].replace("<v>1.5</v>", "<v>1e-400</v>"); });
  assert.match(v4.xlsxCsv(tiny, contract).toString(), /,SO2,unrepresentable:1e-400,kg,/);
  for (const [label, edit, reason] of [
    ["boolean payload", p => { p[SHEET] = p[SHEET].replace('<c r="F5" t="n" ><v>1.5</v></c>', '<c r="F5" t="b"><v>2</v></c>'); }, /boolean/],
    ["error payload", p => { p[SHEET] = p[SHEET].replace('<c r="F5" t="n" ><v>1.5</v></c>', '<c r="F5" t="e"><v>DIV</v></c>'); }, /error cell/],
  ]) assert.throws(() => v4.xlsxCsv(book(edit), contract), reason, label);
});

test("a direct XLSX import never stores TRUE as 1 kg or 1e-400 as a valid 0 kg row; the replay verifies", async t => {
  const store = await LocalStore.open(await folder(t));
  try {
    const org = await store.addOrganization("Synthetic XLSX v4"), site = await store.addFacility(org.id, "PLANTA", "Synthetic");
    const boolean = await store.importCsv(site.id, "bool.xlsx", book(p => { p[SHEET] = p[SHEET].replace('<c r="F5" t="n" ><v>1.5</v></c>', '<c r="F5" t="b"><v>1</v></c>'); }));
    assert.equal(boolean.records[0].value, "TRUE");
    assert.equal(boolean.records[0].quality, "error");
    assert.ok(boolean.issues.some(i => i.row === 2 && i.code === "invalid_number"));
    assert.equal(store.verifyImport(boolean.id).status, "verified");
    const tiny = await store.importCsv(site.id, "tiny.xlsx", book(p => { p[SHEET] = p[SHEET].replace("<v>1.5</v>", "<v>1e-400</v>"); }));
    assert.equal(tiny.records[0].value, "unrepresentable:1e-400");
    assert.equal(tiny.records[0].quality, "error");
    assert.notEqual(tiny.records[0].value_kg, 0);
    assert.ok(tiny.issues.some(i => i.row === 2 && i.code === "invalid_number"));
    assert.equal(store.verifyImport(tiny.id).status, "verified");
  } finally { await store.close(); }
});
