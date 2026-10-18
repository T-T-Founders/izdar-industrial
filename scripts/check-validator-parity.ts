import assert from "node:assert/strict";
import fs from "node:fs";
import { addExcelDateWarnings, createValidator } from "../apps/web/lib/validate-csv";
import * as webV3 from "../apps/web/lib/validate-csv-v3";
// Web converters: the frozen openxml-v3 module (pre-v5 pipeline, compared with Python v3) and the current facade (openxml-v4).
import { xlsxResult as webXlsxResult } from "../apps/web/lib/xlsx";
import { xlsxResult as webXlsxResultV3 } from "../apps/web/lib/xlsx-v3";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
// Legacy block: the frozen v3 web module is compared through the facade in `legacy()` only for v3 inputs.
const desktop = require("../apps/desktop/src/validation-v3.cjs");
const desktopV4 = require("../apps/desktop/src/validation-v4.cjs");
const desktopV5 = require("../apps/desktop/src/validation-v5.cjs");
const desktopXlsx = require("../apps/desktop/src/xlsx-v2.cjs");
const intakeV4 = require("../apps/desktop/src/intake-v4.cjs");
const { contractHash } = require("../apps/desktop/src/contracts.cjs");
const { payloadHash, verifyChain } = require("../apps/desktop/src/remediation.cjs");
// The pre-v5 web pipeline: frozen v3 rules fed by the current XLSX converter (what the facade did before it moved to v5).
function legacyWebValidator(snapshot: any) {
  const base = webV3.createValidator(snapshot);
  return {
    async validateCsvBytes(data: Uint8Array, filename: string, profile?: any, reference?: string) {
      if (!filename.toLowerCase().endsWith(".xlsx")) return base.validateCsvBytes(data, filename, profile, reference);
      const converted = await webXlsxResultV3(data, snapshot);
      const report = await base.validateCsvBytes(converted.csv, "canonical.csv", profile, reference);
      report.dataset.filename = filename;
      report.dataset.sha256 = createHash("sha256").update(data).digest("hex");
      return addExcelDateWarnings(report, converted.excelDateRows);
    },
  };
}
function semantic(report: any) {
  return {summary:report.summary, records:report.records, totals:report.totals, timeline:report.timeline,
    issues:report.issues.map(({row,field,code,severity,message}:any) => ({row,field,code,severity,message}))};
}
// --v5-only: run under a Turkish process locale (see check-validator-parity.py). Some Node builds ignore
// LANG for String.prototype.toLocale*Case, so force the default locale there to make the check meaningful.
const v5Only = process.argv.includes("--v5-only");
if (v5Only && /^tr/i.test(process.env.LC_ALL || process.env.LANG || "")) {
  const lower = String.prototype.toLocaleLowerCase, upper = String.prototype.toLocaleUpperCase;
  String.prototype.toLocaleLowerCase = function (locales?: any) { return lower.call(this, locales ?? "tr-TR"); };
  String.prototype.toLocaleUpperCase = function (locales?: any) { return upper.call(this, locales ?? "tr-TR"); };
  String.prototype.localeCompare = function (that: string, locales?: any, options?: any) { return Intl.Collator(locales ?? "tr-TR", options).compare(String(this), that); };
}
async function main() {
  const {cases,event,v4,v5,contract,converter,typed} = JSON.parse(fs.readFileSync(0, "utf8"));
  if (!v5Only) await legacy(cases,event,v4,contract,converter,typed);
  let webCases = 0;
  for (const input of v5) {
    const bytes = Buffer.from(input.bytes, "base64"), site = input.facility || "PLANTA";
    const run = () => desktopV5.createValidator(input.contract).validateCsv(bytes,input.filename,site,input.profile,input.reference,input.options ?? {});
    const webRun = () => createValidator(input.contract, { guards: false }).validateCsvBytes(bytes,input.filename,input.profile,input.reference,input.options);
    if (input.error) {
      if (input.desktop !== false) assert.throws(run, `v5 should reject: ${input.name}`);
      await assert.rejects(webRun(), `Web v5 should reject: ${input.name}`);
      webCases++;
      continue;
    }
    // desktop === false: cases pinning Decimal-exact behavior where frozen Desktop (doubles, ASCII digits) differs.
    if (input.desktop !== false) {
      const {summary,records,totals,timeline,issues} = run();
      assert.deepEqual({summary,records,totals,timeline,issues},input.expected,`Desktop v5: ${input.name}`);
    }
    const web = await webRun();
    assert.deepEqual({summary:web.summary,records:web.records,totals:web.totals,timeline:web.timeline,issues:web.issues},input.expected_web,`Web v5: ${input.name}`);
    assert.equal(web.dataset.sha256,createHash("sha256").update(bytes).digest("hex"),`Web v5 source hash: ${input.name}`);
    webCases++;
  }
  console.log(`Python/Desktop v5 parity${v5Only ? " (tr_TR locale)" : ""}: ${v5.length} cases`);
  console.log(`Python/Web v5 parity${v5Only ? " (tr_TR locale)" : ""}: ${webCases} cases (${v5.filter((c: any) => c.desktop === false).length} pinned against Python only)`);
}
// An engine either accepts (canonical CSV + Excel-date rows) or rejects with an ordinary Error.
// TypeError (fatal UTF-8 decoding, DecompressionStream data error) and RangeError (zlib output bound) are the platform's own rejections;
// anything else is a crash and fails the run.
function outcome(run: () => {csv: Uint8Array; excelDateRows: number[]}) {
  try {
    const result = run();
    return {ok: true, csv: Buffer.from(result.csv).toString("base64"), rows: result.excelDateRows};
  } catch (error: any) {
    const allowed = error instanceof RangeError || (error instanceof TypeError && (/not valid for encoding utf-8/.test(error.message) || String(error.code).startsWith("Z_"))) ||
      (error instanceof Error && error.constructor === Error);
    if (!allowed) throw new Error("Converter crash: " + String(error?.stack || error));
    return {ok: false, error: String(error.message)};
  }
}
// API openxml-v4 versus Desktop intake-v4 on the same bytes: a boolean / error / lossy literal in the value
// column must reach the validator as the same text on both sides (and be rejected there the same way).
async function typedCells(cases: any[], contract: any) {
  for (const input of cases) {
    const bytes = Buffer.from(input.bytes, "base64");
    await webTypedCell(input, bytes, contract);
    let csv: string | null = null;
    try {
      const source = intakeV4.readSource(bytes, "typed.xlsx");
      const mapping = { ...intakeV4.suggest(source, "PLANTA").mapping, utc_offset_minutes: 0 };
      csv = Buffer.from(intakeV4.convert(source, mapping, "PLANTA")).toString("utf8");
    } catch { csv = null; }
    assert.equal(csv !== null, input.expected.ok, `Desktop intake-v4 accept/reject differs from the API converter: ${input.name}`);
    if (csv === null) continue;
    assert.equal(csv, Buffer.from(input.expected.csv, "base64").toString("utf8"), `Desktop intake-v4 canonical CSV differs: ${input.name}`);
    const {summary,records,totals,timeline,issues} = desktopV5.createValidator(contract).validateCsv(Buffer.from(csv), "canonical.csv", "PLANTA", null, "2026-10-14T00:00:00.000Z", {});
    assert.deepEqual({summary,records,totals,timeline,issues}, input.expected.v5, `Desktop v5 verdict on the converted bytes differs: ${input.name}`);
  }
}
// The web converter and web v5 validator on the same typed-cell workbook: same accept/reject, same canonical text,
// same verdict on it. A divergence (a boolean read as 1, a lossy literal read as 0) fails the check.
async function webTypedCell(input: any, bytes: Buffer, contract: any) {
  const nativeStream = globalThis.DecompressionStream;
  for (const [label, stream] of [["Web", nativeStream], ["Web (fallback inflater)", undefined]] as const) {
    let csv: Uint8Array | null = null, error = "";
    try {
      globalThis.DecompressionStream = stream as typeof DecompressionStream;
      csv = (await webXlsxResult(bytes, contract)).csv;
    } catch (e: any) { error = String(e?.message ?? e); }
    finally { globalThis.DecompressionStream = nativeStream; }
    assert.equal(csv !== null, input.expected.ok, `${label} accept/reject differs from the API converter: ${input.name} (${error})`);
    if (csv === null) {
      if (input.reason) assert.ok(error.includes(input.reason), `${label} rejected ${input.name} for another reason: ${error}`);
      continue;
    }
    assert.equal(Buffer.from(csv).toString("base64"), input.expected.csv, `${label} canonical CSV differs from the API converter: ${input.name}`);
    const web = await createValidator(contract, { guards: false }).validateCsvBytes(csv, "canonical.csv", null, "2026-10-14T00:00:00.000Z", {});
    assert.deepEqual({summary:web.summary,records:web.records,totals:web.totals,timeline:web.timeline,issues:web.issues}, input.expected.v5, `${label} v5 verdict on the converted bytes differs: ${input.name}`);
  }
}
async function converterAcceptance(cases: any[], contract: any) {
  const nativeStream = globalThis.DecompressionStream;
  for (const input of cases) {
    const bytes = Buffer.from(input.bytes, "base64");
    const started = Date.now();
    const engines: [string, any][] = [["Desktop", outcome(() => desktopXlsx.xlsxResult(bytes, contract))]];
    for (const [label, stream] of [["Web v3", nativeStream], ["Web v3 (fallback inflater)", undefined]] as const) {
      try {
        globalThis.DecompressionStream = stream as typeof DecompressionStream;
        const result = await webXlsxResultV3(bytes, contract).then(r => outcome(() => r), e => outcome(() => { throw e; }));
        engines.push([label, result]);
      } finally { globalThis.DecompressionStream = nativeStream; }
    }
    assert.ok(Date.now() - started < 10000, `Converter hang: ${input.name}`);
    // The current web converter (openxml-v4) answers to the API's openxml-v4 reader on the same workbook.
    const v4: [string, any][] = [];
    for (const [label, stream] of [["Web v4", nativeStream], ["Web v4 (fallback inflater)", undefined]] as const) {
      try {
        globalThis.DecompressionStream = stream as typeof DecompressionStream;
        v4.push([label, await webXlsxResult(bytes, contract).then(r => outcome(() => r), e => outcome(() => { throw e; }))]);
      } finally { globalThis.DecompressionStream = nativeStream; }
    }
    assert.ok(Date.now() - started < 20000, `Converter hang: ${input.name}`);
    for (const [label, got] of v4) {
      const expected = input.expected_v4;
      assert.equal(got.ok, expected.ok, `${label} accept/reject differs from API openxml-v4: ${input.name} (${got.error ?? ""} | ${expected.error ?? ""})`);
      if (got.ok) {
        assert.equal(got.csv, expected.csv, `${label} canonical CSV differs from API openxml-v4: ${input.name}`);
        assert.deepEqual(got.rows, expected.rows, `${label} Excel-date rows differ from API openxml-v4: ${input.name}`);
      }
    }
    for (const [label, got] of engines) {
      assert.equal(got.ok, input.expected.ok, `${label} accept/reject differs from Python: ${input.name} (${got.error ?? ""} | ${input.expected.error ?? ""})`);
      if (got.ok) {
        assert.equal(got.csv, input.expected.csv, `${label} canonical CSV differs: ${input.name}`);
        assert.deepEqual(got.rows, input.expected.rows, `${label} Excel-date rows differ: ${input.name}`);
      } else if (input.reason) {
        assert.ok(got.error.includes(input.reason), `${label} rejected ${input.name} for another reason: ${got.error}`);
      }
    }
  }
}
async function legacy(cases: any[], event: any, v4: any[], contract: any, converter: any[], typed: any[]) {
  for (const input of cases) {
    const bytes = Buffer.from(input.bytes, "base64");
    const site = input.facility || "PLANTA";
    const localValidator = desktop.createValidator(input.contract);
    const webValidator = legacyWebValidator(input.contract);
    if (input.error) {
      assert.throws(()=>localValidator.validateCsv(bytes,input.filename,site,input.profile,input.reference));
      await assert.rejects(webValidator.validateCsvBytes(bytes,input.filename,input.profile,input.reference));
      continue;
    }
    const local = localValidator.validateCsv(bytes,input.filename,site,input.profile,input.reference);
    const web = await webValidator.validateCsvBytes(bytes,input.filename,input.profile,input.reference);
    assert.equal(local.dataset.sha256,input.source_sha256);
    assert.equal(web.dataset.sha256,input.source_sha256);
    assert.deepEqual(semantic(local),input.expected,`Desktop: ${input.name}`);
    assert.deepEqual(semantic(web),input.expected_web,`Web: ${input.name}`);
    assert.equal(contractHash(input.contract),input.contract_hash);
  }
  const engineV4 = desktopV4.createValidator(contract);
  for (const input of v4) {
    const bytes = Buffer.from(input.bytes, "base64"), site = input.facility || "PLANTA";
    const run = () => engineV4.validateCsv(bytes,input.filename,site,input.profile,input.reference,input.options ?? {});
    if (input.error) { assert.throws(run, `v4 should reject: ${input.name}`); continue; }
    const local = run();
    const {summary,records,totals,timeline,issues} = local;
    assert.deepEqual({summary,records,totals,timeline,issues},input.expected,`Desktop v4: ${input.name}`);
  }
  await converterAcceptance(converter, contract);
  await typedCells(typed, contract);
  assert.equal(payloadHash(event), event.hash, "Cross-platform remediation digest");
  assert.ok(verifyChain([event], event.hash, event.source_sha256, event.import_id));
  console.log(`Python/Desktop/Web parity: ${cases.length} cases and shared event hash`);
  console.log(`Python/Desktop v4 parity: ${v4.length} cases`);
  console.log(`Typed cells (API openxml-v4 / Desktop intake-v4 / Web openxml-v4): ${typed.length} workbooks`);
  console.log(`Converter acceptance (Python/Desktop/Web v3, API openxml-v4 / Web v4): ${converter.length} workbooks, ${converter.filter((c: any) => c.expected.ok).length} accepted v3, ${converter.filter((c: any) => c.expected_v4.ok).length} accepted v4`);
}
main().catch(error => {console.error(error); process.exitCode=1;});
