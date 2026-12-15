import assert from "node:assert/strict";
import { test } from "node:test";
import { liveApi } from "../api";
import { ApiError } from "../errors";
import { homeListedReports, listedReports } from "../import-checks";
import { integrity, reportReceipt } from "./api-fixtures";

const site = "site", id = "qa-import";
const receipt = reportReceipt(id);
const summary = { rows: 3, accepted_rows: 1, invalid_rows: 1, errors: 1, warnings: 0, facilities: 1 };
const item = {
  id, facility_id: site, tenant_id: "synthetic", summary, created_at: receipt.created_at,
  dataset: { ...receipt.dataset, schema: "demo-observations-v0.1", mode: "stored" },
};
const page = { items: [item], total: 1, limit: 12, offset: 0 };
const row = {
  row: 2, observation_id: "QA", facility_id: "PLANT", source_id: "sensor",
  observed_at_utc: "2026-10-01T00:00:00Z", indicator: "SO2", unit: "kg", value: "1",
  status: "raw", value_kg: 1, quality: "valid" as const,
};
const report = {
  ...receipt, ...item,
  records: [row, { ...row, row: 3, status: "rejected" }, { ...row, row: 4, quality: "error" as const, value_kg: null, value: "?" }],
  totals: [{ indicator: "SO2", total_kg: 1, count: 1 }],
  timeline: [{ date: "2026-10-01", indicator: "SO2", total_kg: 1 }],
  issues: [{ row: 4, field: "value", code: "invalid_number", severity: "error" as const, message: "QA" }],
};
const invalid = (error: unknown) => error instanceof ApiError && error.status === 502;
const serve = (value: unknown) => { globalThis.fetch = async () => Response.json(value); };

test("a site page is complete, distinct and bound to the requested filter and range", async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const read = () => liveApi.listImports("synthetic", page.limit, 0, site);
  for (const value of [
    null, {}, { ...page, limit: 20 }, { ...page, offset: 12 }, { ...page, total: -1 },
    { ...page, total: 1.5 }, { ...page, items: [] }, { ...page, items: [item, item], total: 2 },
    ...[null, { ...item, id: "" }, { ...item, id: "one,two" }, { ...item, id: "old/new" },
      { ...item, facility_id: "elsewhere" }, { ...item, dataset: {} },
      { ...item, created_at: "unknown" }, { ...item, summary: { rows: 0 } },
      { ...item, summary: { ...summary, accepted_rows: 3 } },
    ].map(bad => ({ ...page, items: [bad] })),
  ]) {
    serve(value);
    await assert.rejects(read(), invalid);
  }
  serve(page);
  assert.deepEqual(await read(), page);
  const second = { ...item, facility_id: "another", id: "other" };
  const all = { ...page, items: [item, second], total: 2 };
  serve(all);
  assert.deepEqual(await liveApi.listImports("synthetic", page.limit, 0), all);
  serve({ ...all, items: [item, { ...second, tenant_id: "other-tenant" }] });
  await assert.rejects(liveApi.listImports("synthetic", page.limit, 0), invalid);
  const last = { ...page, offset: 12, total: 13 };
  serve(last);
  assert.deepEqual(await liveApi.listImports("synthetic", 12, 12, site), last);
  const empty = { ...last, offset: 24, items: [] };
  serve(empty);
  assert.deepEqual(await liveApi.listImports("synthetic", 12, 24, site), empty);
});

test("a nominally verified reply must include the records and findings it claims", async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const read = () => liveApi.getImport("synthetic", id);
  for (const patch of [
    { records: report.records.slice(1) }, { records: [row, row, report.records[2]] },
    { issues: [] }, { totals: [] }, { timeline: [] }, { totals: [{ ...report.totals[0], count: 2 }] },
    { timeline: [{ ...report.timeline[0], indicator: "CO2" }] },
    { summary: { ...summary, warnings: 1 } }, { summary: { ...summary, accepted_rows: 2 } },
    { summary: { ...summary, errors: -1 } }, { summary: { ...summary, facilities: 0 } },
  ]) {
    serve({ ...report, ...patch });
    await assert.rejects(read(), invalid);
  }
  for (const reply of [
    report, reportReceipt(id),
    // A known mismatch remains inspectable and blocked, not a "network issue".
    { ...report, records: report.records.slice(1), integrity: { ...integrity, status: "mismatch", checks: { ...integrity.checks, measurements: false } } },
  ]) {
    serve(reply);
    assert.deepEqual(await read(), reply);
  }
});

test("report cells, findings and daily series are complete without re-running validation", async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const read = () => liveApi.getImport("synthetic", id);
  const [point] = report.timeline, [issue] = report.issues;
  for (const patch of [
    ...["unit", "value", "observation_id", "value_kg"].map(field => ({
      records: report.records.map(r => r.row === 4 ? { ...r, [field]: undefined } : r),
    })),
    ...["field", "code", "message"].map(field => ({ issues: [{ ...issue, [field]: undefined }] })),
    { issues: [{ ...issue, row: 98 }] },
    { timeline: [{ ...point, date: "2026-02-30" }] },
    { timeline: [point, point] },
  ]) {
    serve({ ...report, ...patch });
    await assert.rejects(read(), invalid);
  }
  // A malformed CSV line is a finding without a MeasurementRecord.
  const skipped = {
    ...report, summary: { ...summary, errors: 2 },
    issues: [issue, { ...issue, row: 5, field: "row", code: "column_count" }],
  };
  serve(skipped);
  assert.deepEqual(await read(), skipped);
});

test("listed reports bind immutable file identity without freezing editable data", async () => {
  const current = { ...report, disclaimer: "QA" };
  for (const patch of [
    { id: "elsewhere" }, { tenant_id: "other" }, { facility_id: "other" },
    { created_at: "2026-10-01T00:00:01Z" },
    { dataset: { ...item.dataset, sha256: "e".repeat(64) } },
    { dataset: { ...item.dataset, filename: "different.csv" } },
  ]) {
    await assert.rejects(listedReports([item], async () => ({ ...current, ...patch })), invalid);
  }
  const earlier = { ...item, summary: { ...summary, warnings: 2 } };
  assert.deepEqual(await listedReports([earlier], async () => current), [current]);
  assert.deepEqual(await listedReports([], async () => { throw new Error("read on empty page"); }), []);
});

test("Home keeps valid reports without trusting malformed or mismatched legacy records", async () => {
  const good = { ...report, disclaimer: "QA" };
  const legacy = { ...item, id: "legacy" };
  assert.deepEqual(await homeListedReports([legacy, item], async id => {
    if (id === legacy.id) throw new Error("invalid report");
    return good;
  }), { reports: [good], skipped: 1 });
  assert.deepEqual(await homeListedReports([legacy, item], async () => good), { reports: [good], skipped: 1 });
});
