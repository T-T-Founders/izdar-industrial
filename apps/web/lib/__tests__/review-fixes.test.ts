import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import contract from "../../../../data/data-contract.json";
import { liveApi, requestTimeout } from "../api";
import { resolveApiMode } from "../api-mode";
import { auditActionKey, metadataPairs } from "../audit-view";
import { ApiError, describeError } from "../errors";
import { I18nProvider, translate, LANGS } from "../i18n";
import { issueMessages } from "../locales/issues";
import { ru } from "../locales/ru";
import { mockApi, mockFacilities } from "../mock";
import { retargetSample } from "../sample";
import { integrityGate, runVerification, type Verdict } from "../verdict";
import { facilityListScope } from "../scope";
import type { AuditEvent, ImportReport, IntegrityReport } from "../types";

// tsx compiles the project's `jsx: preserve` components with the classic runtime, which needs React in scope.
(globalThis as { React?: typeof React }).React = React;
const withI18n = (node: React.ReactElement) => renderToStaticMarkup(createElement(I18nProvider, null, node));
const HEADER = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status";
const csvFile = (name: string, body: string) => new File([body], name, { type: "text/csv" });
const verifiedChecks = Object.fromEntries(["original_sha256", "facility_binding", "remediation_chain", "canonical_source", "summary", "totals", "timeline", "measurements", "findings"].map(k => [k, true]));
const integrityReport = (status: "verified" | "mismatch", failed: string[] = []): IntegrityReport => ({
  import_id: "i", status, checks: { ...verifiedChecks, ...Object.fromEntries(failed.map(k => [k, false])) }, method: "sha256-and-revalidation-v1", disclaimer: "INTEGRITY-DISCLAIMER-TEXT",
});

// --- P1: mock must never run in a production build -----------------------------------------------
test("mock API mode is refused in production and allowed in development and test", () => {
  assert.equal(resolveApiMode(undefined, "production"), "live");
  assert.equal(resolveApiMode("live", "production"), "live");
  assert.equal(resolveApiMode("mock", "development"), "mock");
  assert.equal(resolveApiMode("mock", undefined), "mock");
  assert.equal(resolveApiMode("mock", "test"), "mock");
  assert.throws(() => resolveApiMode("mock", "production"), /production/);
});

test("the mock sign-in itself refuses to work when NODE_ENV is production", async () => {
  const env = process.env as Record<string, string | undefined>;
  const before = env.NODE_ENV;
  env.NODE_ENV = "production";
  try {
    await assert.rejects(mockApi.login("admin@example.invalid", "password123"), (e: unknown) => e instanceof ApiError && e.status === 503);
  } finally { if (before === undefined) delete env.NODE_ENV; else env.NODE_ENV = before; }
});

test("the demo banner is permanent in mock mode, absent in live mode, and localized", async () => {
  const { DemoBanner } = await import("../../components/DemoBanner");
  const mock = withI18n(createElement(DemoBanner, { mode: "mock" }));
  assert.ok(mock.includes(translate("ru", "demo.banner")));
  assert.match(mock, /role="status"/);
  assert.equal(withI18n(createElement(DemoBanner, { mode: "live" })), "");
  assert.match(translate("ru", "demo.banner"), /Пробный режим/);
  for (const lang of LANGS) assert.ok(translate(lang, "demo.banner").length > 10);
  assert.notEqual(translate("en", "demo.banner"), translate("ru", "demo.banner"));
});

// --- P2: a manual integrity verdict is authoritative ------------------------------------------------
test("integrity gate: a red verdict blocks, a failed re-check is 'unknown' (blocked), only a verified result unblocks", () => {
  const stored = { status: "verified" as const, checks: verifiedChecks, method: "m" };
  assert.deepEqual(integrityGate(stored, { state: "idle" }), { blocked: false, reason: null, checks: verifiedChecks });
  assert.equal(integrityGate(undefined, { state: "idle" }).blocked, false); // older server without the field
  const red: Verdict = { state: "done", report: integrityReport("mismatch", ["totals"]) };
  const redGate = integrityGate(stored, red);
  assert.deepEqual([redGate.blocked, redGate.reason, redGate.checks.totals], [true, "mismatch", false]);
  // 500/503 on the re-check must not leave the previous green state in charge
  const failed = integrityGate(stored, { state: "failed" });
  assert.deepEqual([failed.blocked, failed.reason], [true, "unknown"]);
  assert.equal(integrityGate(stored, { state: "checking" }).blocked, true);
  assert.equal(integrityGate(stored, { state: "done", report: integrityReport("verified") }).blocked, false);
  // the server's own report said mismatch: a green manual result never overrides it
  assert.equal(integrityGate({ status: "mismatch", checks: { ...verifiedChecks, totals: false }, method: "m" }, { state: "done", report: integrityReport("verified") }).blocked, true);
});

test("runVerification replaces the verdict and turns any error into 'failed', never into the old verdict", async () => {
  assert.deepEqual(await runVerification(async () => integrityReport("mismatch", ["totals"])), { state: "done", report: integrityReport("mismatch", ["totals"]) });
  for (const status of [500, 503, 0, 404]) assert.deepEqual(await runVerification(async () => { throw new ApiError(status, "boom"); }), { state: "failed" });
  assert.deepEqual(await runVerification(async () => { throw new Error("x"); }), { state: "failed" });
});

async function importWithScaleTypo(token: string, tag: string): Promise<ImportReport> {
  const facility = mockFacilities[0];
  const steady = [5, 5.397, 4.898, 4.63, 5.198]; // small enough to stay on one records page
  const rows = [...steady.map((v, i) => `${tag}-${i},${facility.code},${tag}-SRC,2026-10-01T${String(i).padStart(2, "0")}:00:00Z,CO2,${v},kg,raw`),
    `${tag}-TYPO,${facility.code},${tag}-SRC,2026-10-01T12:00:00Z,CO2,5000,kg,raw`, `${tag}-NEG,${facility.code},${tag}-SRC,2026-10-01T13:00:00Z,CO2,-1,kg,raw`];
  return mockApi.createImport(token, facility.id, csvFile(`${tag}.csv`, HEADER + "\n" + rows.join("\n") + "\n"));
}
async function renderReport(report: ImportReport, props: Record<string, unknown> = {}) {
  const { ReportView } = await import("../../components/ReportView");
  return withI18n(createElement(ReportView, { report, initialTab: "records", canRemediate: true, onRemediate: async () => {}, onExport: async () => {}, ...props }));
}

test("ReportView hides fixing and PEK export after a red manual verdict or a failed re-check", async () => {
  const { access_token: token } = await mockApi.login("engineer-rf@example.invalid", "password123");
  const report = await importWithScaleTypo(token, "RF1");
  const stored = report.integrity!;
  const fresh = await renderReport(report, { gate: integrityGate(stored, { state: "idle" }) });
  assert.match(fresh, /Исправить/);
  assert.match(fresh, /Ведомость ПЭК · Excel/);
  const red = await renderReport(report, { gate: integrityGate(stored, { state: "done", report: integrityReport("mismatch", ["measurements"]) }) });
  assert.match(red, /integrity-blocked/);
  assert.doesNotMatch(red, /Исправить|Ведомость ПЭК/);
  assert.ok(red.includes("Измерения"));
  const unknown = await renderReport(report, { gate: integrityGate(stored, { state: "failed" }) });
  assert.match(unknown, /integrity-blocked/);
  assert.ok(unknown.includes(translate("ru", "report.integrityUnknown")));
  assert.doesNotMatch(unknown, /Исправить|Ведомость ПЭК/);
});

test("IntegrityPanel shows the verdict's disclaimer, the checks, and nothing green for a failed check", async () => {
  const { IntegrityPanel } = await import("../../components/IntegrityPanel");
  const panel = (verdict: Verdict) => withI18n(createElement(IntegrityPanel, { verdict, digest: "a".repeat(64) }));
  const red = panel({ state: "done", report: integrityReport("mismatch", ["totals"]) });
  assert.ok(red.includes("INTEGRITY-DISCLAIMER-TEXT"));
  assert.match(red, /integrity bad/);
  assert.ok(red.includes("Итоги по веществам"));
  const green = panel({ state: "done", report: integrityReport("verified") });
  assert.match(green, /integrity ok/);
  const failed = panel({ state: "failed" });
  assert.doesNotMatch(failed, /integrity ok/);
  assert.match(failed, /role="alert"/);
  assert.ok(failed.includes(translate("ru", "report.verifyFailed")));
  assert.equal(panel({ state: "idle" }), "");
});

// --- P2: confirm is not a correction ---------------------------------------------------------------------
test("a confirmed anomaly is badged 'confirmed' in the report, a replaced value 'corrected'", async () => {
  const { access_token: token } = await mockApi.login("engineer-rf@example.invalid", "password123");
  const report = await importWithScaleTypo(token, "RF2");
  const typoRow = report.records.find(r => r.observation_id === "RF2-TYPO")!.row;
  const negRow = report.records.find(r => r.observation_id === "RF2-NEG")!.row;
  await mockApi.remediateImport(token, report.id, { row_number: typoRow, action: "confirm", reason: "Подтверждено по журналу" });
  const done = await mockApi.remediateImport(token, report.id, { row_number: negRow, action: "replace", new_value: "1", reason: "Опечатка" });
  const html = await renderReport(done, { initialTab: "records" });
  const rowHtml = (n: number) => html.split("<tr").find(chunk => new RegExp(`<td class="num mono">${n}</td>`).test(chunk)) ?? "";
  assert.ok(rowHtml(typoRow).includes(translate("ru", "quality.confirmed")), "confirmed row");
  assert.ok(!rowHtml(typoRow).includes(translate("ru", "quality.fixed")));
  assert.ok(rowHtml(negRow).includes(translate("ru", "quality.fixed")), "replaced row");
  assert.ok(!rowHtml(negRow).includes(translate("ru", "quality.confirmed")));
  for (const lang of LANGS) assert.notEqual(translate(lang, "quality.confirmed"), translate(lang, "quality.fixed"));
});

const event = (action: string, metadata: Record<string, unknown>): AuditEvent => ({ id: "e", actor_user_id: "u", action, subject_type: null, subject_id: null, metadata, happened_at: "2026-10-01T00:00:00Z", sequence: 1, previous_hash: "", event_hash: "" });
test("audit labels separate confirmations from corrections and cover every API action in all languages", () => {
  assert.equal(auditActionKey(event("import.row_remediated", { kind: "confirm" })), "audit.a.import.row_confirmed");
  assert.equal(auditActionKey(event("import.row_remediated", { kind: "replace" })), "audit.a.import.row_remediated");
  const apiActions = ["auth.login", "auth.login_mfa_challenge", "auth.logout", "auth.mfa_disabled", "auth.mfa_enabled", "auth.mfa_login", "auth.mfa_recovery_codes_regenerated",
    "auth.mfa_setup_initiated", "auth.mfa_setup_rejected", "evidence.exported", "facility.created", "facility.limits_updated", "import.created", "pek.exported",
    "user.active_changed", "user.created", "user.mfa_admin_reset", "user.password_reset"];
  for (const action of apiActions) {
    const key = auditActionKey(event(action, {}));
    assert.ok(key, action);
    for (const lang of LANGS) assert.notEqual(translate(lang, key!), key, `${lang} ${action}`);
  }
  assert.equal(auditActionKey(event("something.new", {})), null);
});

test("audit metadata shows key scalar fields, bounded, never objects", () => {
  const pairs = metadataPairs({ format: "xlsx", signed: false, rows: 12, nested: { a: 1 }, list: [1], long: "x".repeat(300), nothing: null, a: 1, b: 2, c: 3, d: 4 });
  assert.ok(pairs.length <= 6);
  assert.deepEqual(pairs.slice(0, 3), [["format", "xlsx"], ["signed", "false"], ["rows", "12"]]);
  assert.ok(pairs.every(([, v]) => v.length <= 81));
  assert.ok(!pairs.some(([k]) => ["nested", "list", "nothing"].includes(k)));
});

// --- P2: facility scoping ------------------------------------------------------------------------------------
test("the file list never asks for 'all facilities' when no facility is selected", () => {
  assert.equal(facilityListScope("facility", null, "ready"), "none");
  assert.equal(facilityListScope("facility", null, "loading"), "none");
  assert.equal(facilityListScope("facility", null, "error"), "none");
  assert.equal(facilityListScope("facility", "f1", "ready"), "facility");
  assert.equal(facilityListScope("all", null, "ready"), "all");
});

// --- P3 ---------------------------------------------------------------------------------------------------------
test("every v5 issue code has kk and en text; Russian texts come from the contract", () => {
  const codes = Object.keys(contract.issues);
  for (const lang of ["kk", "en"] as const) {
    const missing = codes.filter(code => !issueMessages[lang][code]);
    assert.deepEqual(missing, [], `${lang} lacks ${missing.join(", ")}`);
  }
  for (const code of codes) assert.ok((contract.messages as Record<string, string>)[code]);
});

test("the sample CSV is retargeted to the selected facility and passes the facility binding", async () => {
  const sample = fs.readFileSync(path.join(__dirname, "../../public/demo-observations.csv"), "utf8");
  const { access_token: token } = await mockApi.login("engineer-sample@example.invalid", "password123");
  for (const facility of mockFacilities) {
    const csv = retargetSample(sample, facility.code);
    const rows = csv.trim().split("\n").slice(1).map(l => l.split(","));
    assert.ok(rows.length > 10 && rows.every(r => r[1] === facility.code));
    const report = await mockApi.createImport(token, facility.id, csvFile(`sample-${facility.code}.csv`, csv));
    assert.equal(report.facility_id, facility.id);
    assert.ok(report.summary.accepted_rows > 0);
  }
  assert.throws(() => retargetSample(sample, "bad code!"), /facility/i);
});

test("a hanging request ends with a clear timeout error instead of waiting forever", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (_input, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  });
  const before = requestTimeout.ms;
  requestTimeout.ms = 30;
  try {
    const error = await liveApi.listImports("tk", 20, 0).catch((e: unknown) => e);
    assert.ok(error instanceof ApiError);
    assert.equal(error.kind, "timeout");
    assert.equal(describeError(error), ru["err.timeout"]);
    assert.notEqual(describeError(error), ru["err.network"]);
  } finally { requestTimeout.ms = before; globalThis.fetch = original; }
});

test("a late verification response for another import is discarded", async () => {
  const { createVerificationGuard, verifyGuarded } = await import("../verdict");
  const report = { status: "verified", checks: {} } as never;
  const guard = createVerificationGuard();
  let shown: { state: string } = { state: "idle" };
  let release!: () => void;
  const slow = new Promise<typeof report>(resolve => { release = () => resolve(report); });
  const pending = verifyGuarded(guard, () => slow, v => { shown = v; });
  assert.equal(shown.state, "checking");
  guard.invalidate(); // navigation to import B resets the page state
  shown = { state: "idle" };
  release();
  assert.equal(await pending, false);
  assert.equal(shown.state, "idle");
});

test("only the newest verification of the same import is applied", async () => {
  const { createVerificationGuard, verifyGuarded } = await import("../verdict");
  const guard = createVerificationGuard();
  let shown: { state: string } = { state: "idle" };
  let releaseOld!: () => void;
  const old = verifyGuarded(guard, () => new Promise(r => { releaseOld = () => r({ status: "verified", checks: {} } as never); }), v => { shown = v; });
  const fresh = await verifyGuarded(guard, () => Promise.reject(new Error("503")), v => { shown = v; });
  assert.equal(fresh, true);
  releaseOld();
  assert.equal(await old, false);
  assert.equal(shown.state, "failed");
});

// ---- Review findings 11 and 12 (web batch save, reporting-day drill-down) ----
import { saveBatch, settlePending, reportingDayRows, retainWhileReloading, type FixRow, type Pending } from "../../components/fix/fix-model";
import { reportingOffset } from "../../components/charts/home-model";

test("finding 11: a batch that fails midway marks saved rows, keeps the failed and untried rows pending, and reports the error", async () => {
  const items = [1, 2, 3, 4].map(row => ({ row, action: "replace" as const, value: String(row) }));
  const calls: number[] = [];
  const result = await saveBatch(items, async item => { calls.push(item.row); if (item.row === 3) throw new Error("boom"); });
  assert.deepEqual(result.saved, [1, 2]);
  assert.equal(result.failedRow, 3);
  assert.equal((result.error as Error).message, "boom");
  assert.deepEqual(calls, [1, 2, 3], "stops at the first failure");
  const pending = new Map<number, Pending>(items.map(i => [i.row, { action: i.action, value: i.value }]));
  assert.deepEqual([...settlePending(pending, result.saved).keys()], [3, 4]);
  const ok = await saveBatch(items, async () => undefined);
  assert.deepEqual(ok.saved, [1, 2, 3, 4]);
  assert.equal(ok.error, null);
});

test("finding 11: the correction screen stays mounted (state kept) while the report reloads after a partial save", () => {
  const prev = { id: "a" }, other = { id: "b" };
  assert.equal(retainWhileReloading(null, prev, "a"), prev);
  assert.equal(retainWhileReloading(null, other, "a"), null, "never shows another file's report");
  const fresh = { id: "a" };
  assert.equal(retainWhileReloading(fresh, prev, "a"), fresh);
});

test("finding 12: a day drill-down matches the reporting day, not the UTC day", () => {
  const rec = (at: string) => ({ rec: { observed_at_utc: at, row: 1 } }) as unknown as FixRow;
  // 2026-10-01T20:00Z is 2026-10-02 01:00 at UTC+5 (300 min); 2026-10-02T19:30Z is 2026-10-03 00:30.
  const rows = [rec("2026-10-01T20:00:00Z"), rec("2026-10-02T10:00:00Z"), rec("2026-10-02T19:30:00Z")];
  assert.deepEqual(reportingDayRows(rows, "2026-10-02", 300).map(r => r.rec.observed_at_utc), ["2026-10-01T20:00:00Z", "2026-10-02T10:00:00Z"]);
  assert.deepEqual(reportingDayRows(rows, "2026-10-03", 300).map(r => r.rec.observed_at_utc), ["2026-10-02T19:30:00Z"]);
  assert.equal(reportingDayRows(rows, "2026-10-02", 0).length, 2);
});

test("finding 12: the reporting offset comes from the report, defaulting to UTC+5", () => {
  assert.equal(reportingOffset({ reporting_utc_offset_minutes: 180 }), 180);
  assert.equal(reportingOffset({ reporting_utc_offset_minutes: 0 }), 0);
  assert.equal(reportingOffset({}), 300);
  assert.equal(reportingOffset({ reporting_utc_offset_minutes: null }), 300);
});

// Finding: web unit recalculation saved a different amount from its confirmation (the question showed 6 significant
// digits, «Да» saved toFixed(4) of a float product). One decimal text now feeds both. Expected values hand-computed.
import { convertedSaved, convertedShown, readUnitValue as readUnit } from "../../components/fix/fix-model";

const unitCases: [string, string, string][] = [
  // [cell, column unit, saved text] — power-of-ten factors move the decimal point of the typed digits.
  ["12.34567 г", "kg", "0,01234567"],
  ["12 кг", "g", "12000"],
  ["1,23456789 кг", "g", "1234,56789"],
  ["12.34567 кг", "t", "0,01234567"],
  ["1.23456789 т", "kg", "1234,56789"],
  ["1,5 т", "kg", "1500"],
  ["12.34567 мг/с", "g/s", "0,01234567"],
  ["1.23456789 г/с", "mg/s", "1234,56789"],
  ["12.34567 мг", "g/s", "0,01234567"],
  ["0 г", "kg", "0"],
  ["-12,5 г", "kg", "-0,0125"],
  ["-0 г", "kg", "0"],
  // кг/ч ↔ г/с (factor 3.6) rounded once: four decimals, more only for small values (desktop fixValueText rule).
  ["12.34567 кг/ч", "g/s", "3,4294"],
  ["1.23456789 г/с", "kg/h", "4,4444"],
  ["0,0001 кг/ч", "g/s", "0,000028"],
  ["0 кг/ч", "g/s", "0"],
  ["-3,6 кг/ч", "g/s", "-1"],
];

test("unit recalculation: «Да» saves the exact amount the question shows (unit pairs, long decimals, comma, zero, negative)", () => {
  for (const [cell, column, saved] of unitCases) {
    const read = readUnit(cell, column);
    assert.ok(read, cell);
    assert.equal(convertedSaved(read), saved, cell + " → " + column);
    for (const lang of ["ru", "en"]) {
      // Same digits: only grouping, the locale separator and the minus sign may differ.
      let digits: string = convertedShown(read, lang).replace(/[\s  ]/g, "").replace("−", "-");
      digits = lang === "en" ? digits.replace(/,/g, "") : digits.replace(",", ".");
      assert.equal(digits, saved.replace(",", "."), `${cell} → ${column} (${lang})`);
    }
  }
  assert.equal(convertedShown(readUnit("12.34567 г", "kg")!, "ru"), "0,01234567");
  assert.equal(convertedShown(readUnit("12.34567 г", "kg")!, "en"), "0.01234567");
  assert.equal(convertedShown(readUnit("-12,5 г", "kg")!, "ru"), "−0,0125");
  assert.equal(convertedShown(readUnit("12.34567 кг/ч", "g/s")!, "ru"), "3,4294");
});

test("unit recalculation: the correction screen derives the question and «Да» from the one converted text", () => {
  const source = fs.readFileSync(path.join(__dirname, "../../components/fix/FixScreen.tsx"), "utf8");
  assert.doesNotMatch(source, /read\.result/);
  assert.match(source, /convertedSaved\(read\)/);
  assert.match(source, /convertedShown\(read, lang\)/);
});

test("unit recalculation: Web and Desktop save the same text for the same cell", () => {
  const app = fs.readFileSync(path.join(__dirname, "../../../desktop/ui/app.js"), "utf8");
  const block = (start: string) => {
    const at = app.indexOf(start);
    assert.ok(at >= 0, start);
    let depth = 0, i = app.indexOf("{", at);
    for (; i < app.length; i++) { if (app[i] === "{") depth++; else if (app[i] === "}" && --depth === 0) break; }
    return app.slice(at, i + 1);
  };
  const source = ["const FIX_RATE", "const FIX_MASS", "const FIX_TOKENS", "function readUnitValue(", "function fixConverted(", "function fixValueText("].map(block).join(";\n");
  // Desktop «Да» saves fixConvertedSaved(read) = read.text with a decimal comma.
  const desktop = new Function(source + "; return { readUnitValue, saved: read => read.text.replace('.', ',') };")() as
    { readUnitValue: (text: string, column: string) => { text: string } | null; saved: (read: { text: string }) => string };
  for (const [cell, column, saved] of unitCases) {
    const read = desktop.readUnitValue(cell, column);
    assert.ok(read, cell);
    assert.equal(desktop.saved(read), saved, "desktop " + cell + " → " + column);
    assert.equal(convertedSaved(readUnit(cell, column)!), desktop.saved(read), "web = desktop for " + cell);
  }
});
