import { evidenceReceipt } from "./api-fixtures";
import assert from "node:assert/strict";
import { test } from "node:test";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { liveApi } from "../api";
import { kilograms, setFormatLocale } from "../format";
import { ApiError, describeError } from "../errors";
import { I18nProvider, translate } from "../i18n";
import { mockApi, mockFacilities, mockTesting } from "../mock";
import type { ImportReport } from "../types";

const HEADER = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status";
const csvFile = (name: string, body: string) => new File([body], name, { type: "text/csv" });
const ELEVEN = ["audit_binding", "canonical_source", "facility_binding", "findings", "history_binding", "measurements", "original_sha256", "remediation_chain", "summary", "timeline", "totals"]; // eleven since history_binding and audit_binding
const facility = mockFacilities[1];
let n = 0;
async function upload(token: string, tag: string, value = "-5"): Promise<ImportReport> {
  const body = `${HEADER}\nIC-${tag}-${++n},${facility.code},IC-SRC-${n},2026-10-0${1 + (n % 9)}T08:00:00Z,SO2,${value},kg,raw\n`;
  return mockApi.createImport(token, facility.id, csvFile(`ic-${tag}-${n}.csv`, body));
}
// tsx compiles the project's `jsx: preserve` components with the classic runtime, which needs React in scope.
(globalThis as { React?: typeof React }).React = React;
async function render(report: ImportReport, extra: Record<string, unknown> = {}) {
  const { ReportView } = await import("../../components/ReportView");
  return renderToStaticMarkup(createElement(I18nProvider, null, createElement(ReportView, { report, initialTab: "records", editor: { row: null, select: () => {}, save: async () => {} }, onExport: async () => {}, ...extra })));
}

test("import reports carry integrity with all eleven checks, including facility_binding", async () => {
  const { access_token: token } = await mockApi.login("engineer-ic@example.invalid", "password123");
  const report = await upload(token, "shape", "5");
  assert.equal(report.integrity?.status, "verified");
  assert.deepEqual(Object.keys(report.integrity!.checks).sort(), ELEVEN);
  assert.ok(Object.values(report.integrity!.checks).every(Boolean));
  assert.ok(report.confirmable_codes!.length > 0);
  const listed = await mockApi.getImport(token, report.id);
  assert.equal(listed.integrity?.status, "verified");
});

test("kilograms retain the stored precision across supported locales", t => {
  t.after(() => setFormatLocale("ru-RU"));
  for (const locale of ["ru-RU", "kk-KZ", "en-GB"]) {
    setFormatLocale(locale);
    const decimal = locale === "en-GB" ? "." : ",";
    assert.equal(kilograms(0.001), "0" + decimal + "001");
    assert.equal(kilograms(-0.001), "-0" + decimal + "001");
    assert.equal(kilograms(0.00002), "0" + decimal + "00002");
    assert.notEqual(kilograms(1e-12), "0");
    assert.equal(kilograms(-0), "0");
    assert.equal(kilograms(undefined), "—");
    assert.equal(kilograms(null), "—");
  }
});

test("the report distinguishes one gram, measured zero and no accepted mass for the actual indicator", async () => {
  const { access_token: token } = await mockApi.login("engineer-ic@example.invalid", "password123");
  const body = [
    HEADER,
    `gram-1,${facility.code},tiny,2026-10-01T08:00:00Z,SO2,1,g,raw`,
    `gram-2,${facility.code},tiny,2026-10-02T08:00:00Z,SO2,0,g,raw`,
  ].join("\n") + "\n";
  const source = await mockApi.createImport(token, facility.id, csvFile("two-days.csv", body));
  assert.deepEqual(source.timeline.map(p => p.total_kg), [0.001, 0]);
  const html = await render(source, { initialTab: "overview" });
  assert.match(html, /chart-summary"><strong>0,001 /);
  assert.match(html, /title="2026-10-01: 0,001 кг"/);
  assert.match(html, /class="bar" style="height:100%"/);
  assert.match(html, /class="bar" style="height:0%"/);

  const missing = await upload(token, "below", "<0.001");
  assert.deepEqual(missing.totals, []);
  const unavailable = await render(missing, { initialTab: "overview" });
  assert.match(unavailable, /chart-summary"><strong>— <small>кг<\/small><\/strong><span>SO2<\/span>/);
  assert.doesNotMatch(unavailable, /class="bar"/);
});

test("a mismatch shows the blocking banner and offers no fix, confirm or export", async () => {
  const { access_token: token } = await mockApi.login("engineer-ic@example.invalid", "password123");
  const good = await upload(token, "banner");
  const healthy = await render(good, { facilityCode: facility.code });
  assert.doesNotMatch(healthy, /integrity-blocked/);
  assert.match(healthy, /Исправить/);
  assert.match(healthy, /Ведомость ПЭК · Excel/);

  await mockTesting.tamperImport(good.id, ["facility_binding", "totals"]);
  const bad = await mockApi.getImport(token, good.id);
  assert.equal(bad.integrity?.status, "mismatch");
  assert.equal(bad.integrity?.checks.facility_binding, false);
  assert.deepEqual(bad.confirmable_codes, []);
  const html = await render(bad, { facilityCode: facility.code });
  assert.match(html, /integrity-blocked/);
  assert.match(html, /role="alert"/);
  assert.ok(html.includes(translate("ru", "report.integrityBlocked")));
  assert.ok(html.includes("Привязка к площадке") && html.includes("Итоги по веществам"));
  assert.doesNotMatch(html, /Исправить/);
  assert.doesNotMatch(html, /Ведомость ПЭК/);
  // The banner is localized in every language.
  for (const lang of ["kk", "en"] as const) assert.notEqual(translate(lang, "report.integrityBlocked"), translate("ru", "report.integrityBlocked"));
});

test("the API's 409 for blocked actions is mirrored and explained to the user", async () => {
  const { access_token: token } = await mockApi.login("engineer-ic@example.invalid", "password123");
  const report = await upload(token, "blocked");
  await mockTesting.tamperImport(report.id);
  const conflict = (e: unknown) => e instanceof ApiError && e.status === 409;
  await assert.rejects(mockApi.remediateImport(token, report.id, { row_number: 2, action: "replace", new_value: "5", reason: "Сверено" }), conflict);
  await assert.rejects(mockApi.remediateImport(token, report.id, { row_number: 2, action: "confirm", reason: "Сверено" }), conflict);
  await assert.rejects(mockApi.exportPek(token, report.id, "xlsx"), conflict);
  await assert.rejects(mockApi.getEvidence(token, report.id), conflict);
  const verdict = await mockApi.getIntegrity(token, report.id);
  assert.equal(verdict.status, "mismatch");
  assert.deepEqual(Object.keys(verdict.checks).sort(), ELEVEN);
  assert.equal(verdict.checks.totals, false);
  const error = await mockApi.remediateImport(token, report.id, { row_number: 2, action: "replace", new_value: "5", reason: "Сверено" }).catch((e: unknown) => e);
  assert.equal(describeError(error), translate("ru", "err.integrity"));
  assert.equal(describeError(new ApiError(409, "Duplicate import for this facility")), translate("ru", "err.conflict"));
});

test("analytics lists unverified imports as excluded and does not sum them", async () => {
  const { access_token: token } = await mockApi.login("engineer-ic@example.invalid", "password123");
  const before = await mockApi.facilityAnalytics(token, facility.id, 24);
  // Earlier tests in this file already tampered with some imports of this facility.
  const already = before.excluded_imports!.length;
  assert.deepEqual(before.integrity, { verified: before.snapshots.length, excluded: already });
  assert.equal(before.returned_imports, before.snapshots.length + already);
  const extra = await upload(token, "analytics", "7");
  await mockTesting.tamperImport(extra.id, ["totals"]);
  const after = await mockApi.facilityAnalytics(token, facility.id, 24);
  assert.equal(after.returned_imports, before.returned_imports + 1);
  assert.equal(after.snapshots.length, before.snapshots.length);
  assert.deepEqual(after.integrity, { verified: before.snapshots.length, excluded: already + 1 });
  assert.ok(!after.snapshots.some(s => s.import_id === extra.id));
  const entry = after.excluded_imports!.find(e => e.import_id === extra.id)!;
  assert.deepEqual([entry.integrity_status, entry.failed_checks, entry.filename], ["mismatch", ["totals"], extra.dataset.filename]);
  assert.ok(after.total_imports >= after.returned_imports);
});

test("compare answers 409 for an unverified import and the message says why", async () => {
  const { access_token: token } = await mockApi.login("engineer-ic@example.invalid", "password123");
  const history = await mockApi.facilityAnalytics(token, facility.id, 24);
  const ok = history.snapshots[0].import_id;
  const second = await upload(token, "compare", "9");
  assert.equal((await mockApi.compareImports(token, ok, second.id)).facility_id, facility.id);
  await mockTesting.tamperImport(second.id);
  for (const [a, b] of [[ok, second.id], [second.id, ok]]) {
    const error = await mockApi.compareImports(token, a, b).catch((e: unknown) => e);
    assert.ok(error instanceof ApiError && error.status === 409);
    assert.equal(describeError(error, "load", (key, vars) => translate("en", key, vars)), translate("en", "err.integrity"));
  }
});

test("audit events carry a sequence and hash chain, newest first, and the chain is checkable", async () => {
  const admin = await mockApi.login("admin-chain@example.invalid", "password123");
  const engineer = await mockApi.login("engineer-chain@example.invalid", "password123");
  const page = await mockApi.audit(admin.access_token, 100, 0);
  assert.ok(page.items.length >= 3);
  const sequences = page.items.map(e => e.sequence);
  assert.deepEqual(sequences, [...sequences].sort((a, b) => b - a));
  assert.deepEqual(sequences, Array.from({ length: sequences.length }, (_, i) => sequences[0] - i));
  for (let i = 0; i < page.items.length - 1; i++) assert.equal(page.items[i].previous_hash, page.items[i + 1].event_hash);
  assert.ok(page.items.every(e => /^[0-9a-f]{64}$/.test(e.event_hash)));
  assert.equal(page.items[page.items.length - 1].previous_hash, "0".repeat(64));
  const chain = await mockApi.auditIntegrity(admin.access_token);
  assert.equal(chain.status, "verified");
  assert.equal(chain.failure, null);
  assert.equal(chain.head_sequence, sequences[0]);
  assert.equal(chain.head_hash, page.items[0].event_hash);
  assert.equal(chain.events, sequences[0]);
  await assert.rejects(mockApi.auditIntegrity(engineer.access_token), (e: unknown) => e instanceof ApiError && e.status === 403);
  // an auditor may read it too
  const auditor = await mockApi.login("audit-chain@example.invalid", "password123");
  assert.equal((await mockApi.auditIntegrity(auditor.access_token)).status, "verified");
});

test("a broken audit chain is reported with the first failing event (removed newest, edited, removed middle)", async () => {
  const admin = await mockApi.login("admin-chain@example.invalid", "password123");
  const token = admin.access_token;
  const events = (await mockApi.audit(token, 100, 0)).items;
  const head = events[0].sequence;
  await mockTesting.tamperAudit(head, "delete");
  let chain = await mockApi.auditIntegrity(token);
  assert.equal(chain.status, "mismatch");
  assert.equal(chain.failure?.reason, "head_mismatch");
  await mockTesting.tamperAudit(head - 2, "edit");
  chain = await mockApi.auditIntegrity(token);
  assert.deepEqual([chain.failure?.reason, chain.failure?.sequence], ["event_hash_mismatch", head - 2]);
  await mockTesting.tamperAudit(head - 4, "delete");
  chain = await mockApi.auditIntegrity(token);
  assert.deepEqual([chain.failure?.reason, chain.failure?.sequence], ["sequence_gap", head - 3]);
  for (const reason of ["sequence_gap", "previous_hash_mismatch", "event_hash_mismatch", "head_missing", "head_mismatch", "event_beyond_head"]) {
    for (const lang of ["ru", "kk", "en"] as const) assert.notEqual(translate(lang, `audit.reason.${reason}` as never), `audit.reason.${reason}`);
  }
});

test("a control character in the login email is a validation error, not a wrong password", async () => {
  const error = await mockApi.login("a\u0001@example.invalid", "password123").catch((e: unknown) => e);
  assert.ok(error instanceof ApiError && error.status === 422);
  assert.equal(describeError(error, "login"), translate("ru", "err.inputInvalid"));
  assert.notEqual(describeError(error, "login"), translate("ru", "err.loginFailed"));
  const wrong = await mockApi.login("not-an-email", "password123").catch((e: unknown) => e);
  assert.equal(describeError(wrong, "login"), translate("ru", "err.loginFailed"));
});

test("live client reads the new endpoint and the v2 evidence / analytics shapes", async () => {
  const original = globalThis.fetch;
  const paths: string[] = [];
  globalThis.fetch = async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    paths.push(url.pathname);
    const body = url.pathname.endsWith("/audit/integrity")
      ? { tenant_id: "t", status: "verified", events: 3, head_sequence: 3, head_hash: "a".repeat(64), failure: null, method: "audit-chain-v1", disclaimer: "" }
      : evidenceReceipt("imp");
    return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const chain = await liveApi.auditIntegrity("tk");
    assert.equal(chain.head_sequence, 3);
    const evidence = await liveApi.getEvidence("tk", "imp");
    assert.equal(evidence.manifest.format, "izdar-evidence-manifest-v2");
    assert.ok("facility" in evidence.manifest && evidence.manifest.facility.code === "KZ");
  } finally { globalThis.fetch = original; }
  assert.deepEqual(paths, ["/api/v1/audit/integrity", "/api/v1/imports/imp/evidence"]);
});
