"use strict";
// The Главная passes on stored limit results only while they still match the current data (core isCurrentRun).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { LocalStore } = require("../src/storage.cjs");
const { setup, evidence } = require("./helpers/core-fixture.cjs");

const INSIDE = Date.parse("2026-10-01T00:30:00Z");

async function calculated(t, code) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-home-stale-")), s = await LocalStore.open(dir);
  t.after(async () => { await s.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const x = await setup(s, code, "interval-mass-v1"), r = await x.imported([{ value: "2" }]);
  const fact = await x.bind(r);
  const permit = await x.revision("permit", "P1", { source_id: x.source.id, authority: "Synthetic authority", reference: "Synthetic permit", ...x.validity, evidence });
  const limit = await x.revision("limit", "L1", { permit_revision_id: permit.id, source_id: x.source.id, catalog_revision_id: x.catalog.id, basis: "period_mass", value: "1", unit: "kg", period_id: x.period.id, ...x.validity, evidence });
  await x.review(permit); await x.review(limit);
  const run = await s.core.calculateCore(x.scope);
  return { s, x, r, fact, run };
}

test("Home and Core use the same recalculation after the workstation clock goes back", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-11-03T17:00:00Z") });
  const { s, x, r, fact, run } = await calculated(t, "HZ");
  await s.remediateRow(r.id, 2, "replace", "4", "Synthetic laboratory correction");
  await x.bind(r, 2, { supersedes_id: fact.id });
  assert.equal(s.home.homeSummary(x.facility.id, null, INSIDE).limits_stale, true);

  t.mock.timers.setTime(Date.now() - 3_600_000);
  const next = await s.core.calculateCore(x.scope);
  assert.ok(next.created_at < run.created_at);
  assert.equal(s.core.listCoreRuns(x.period.id)[0].id, next.id);
  for (const period of [null, x.period.id]) {
    const h = s.home.homeSummary(x.facility.id, period, INSIDE);
    assert.equal(h.limits_stale, false);
    assert.deepEqual(h.limits.map(row => [row.run_id, row.emitted_kg]), [[next.id, 4]]);
  }
});

test("a current stored result is shown as it is", async t => {
  const { s, x, run } = await calculated(t, "HC");
  const h = s.home.homeSummary(x.facility.id, null, INSIDE);
  assert.equal(h.limits_stale, false);
  assert.equal(h.stale_runs, 0);
  assert.deepEqual(h.limits.map(l => [l.run_id, l.emitted_kg, l.limit_kg]), [[run.id, 2, 1]]);
  assert.equal(h.limits_period.id, x.period.id);
});

test("a correction of a row the result used makes it stale: its numbers are not passed on as current", async t => {
  const { s, x, r } = await calculated(t, "HR");
  assert.equal(s.home.homeSummary(x.facility.id, null, INSIDE).limits.length, 1);
  await s.remediateRow(r.id, 2, "replace", "3", "Synthetic laboratory correction");
  const h = s.home.homeSummary(x.facility.id, null, INSIDE);
  assert.equal(h.limits_stale, true);
  assert.equal(h.stale_runs, 1);
  assert.deepEqual(h.limits, []);
  assert.equal(h.damaged_runs, 0, "stale is not damage: the result still matches its own digest");
  assert.equal(h.limits_period.id, x.period.id, "the period of the stale result is still named");
  // An explicit request for the period says the same.
  assert.equal(s.home.homeSummary(x.facility.id, x.period.id, INSIDE).limits_stale, true);
});

test("a new catalog version after the calculation also makes the result stale", async t => {
  const { s, x } = await calculated(t, "HV");
  await s.core.createCoreRevision({ facility_id: x.facility.id, kind: "catalog", code: "SO2", supersedes_id: x.catalog.id,
    payload: { ...x.catalog.payload, reference: "Synthetic catalog, edition 2" } });
  const h = s.home.homeSummary(x.facility.id, null, INSIDE);
  assert.equal(h.limits_stale, true);
  assert.deepEqual(h.limits, []);
});

test("finished limits become available even if the whole short period passed between two reads", async t => {
  const { s, x } = await calculated(t, "HCLOCK");
  const at = iso => s.home.homeSummary(x.facility.id, null, Date.parse(iso));
  const before = at("2026-09-30T23:59:59Z");
  const after = at("2026-10-01T01:00:00Z");
  assert.equal(before.today, after.today);
  assert.equal(before.period.id, null);
  assert.equal(after.period.id, null);
  assert.equal(before.limits_period, null);
  assert.equal(after.limits_period?.id, x.period.id);
  assert.equal(after.limits.length, 1);
  assert.equal(at("2026-09-30T23:59:59Z").limits_period, null);
});

test("a cold Home comparison checks its bound file, then reads a new snapshot after a competing correction", async t => {
  const { s, x, r, run } = await calculated(t, "HX");
  const { ImportWorker } = require("../src/import-worker.cjs");
  s.historyWorker = new ImportWorker(s);
  t.after(() => s.historyWorker.close());
  const checks = [];
  t.mock.method(s, "_coldCalculationInputs", list => {
    const files = list().map(input => input.import_id);
    checks.push(files);
    return files;
  });
  const visible = await s.workspaceSummary(x.facility.id, x.period.id);
  assert.deepEqual(visible.limits.map(row => row.run_id), [run.id]);
  assert.deepEqual(checks, [[r.id]]);
  assert.equal(s._priorHistoryKeys, null);

  const prepare = s.historyWorker.prepareFiles.bind(s.historyWorker);
  t.mock.method(s.historyWorker, "prepareFiles", async ids => {
    assert.equal(s.db.native.isTransaction, false);
    await prepare(ids);
    await s.remediateRow(r.id, 2, "replace", "9", "Synthetic correction during background read");
  });
  const current = await s.workspaceSummary(x.facility.id, x.period.id);
  assert.equal(current.limits_stale, true);
  assert.deepEqual(current.limits, []);
  assert.equal(s._priorHistoryKeys, null);
  const verify = t.mock.method(s, "_historyReproducible");
  assert.equal(s.verifyImport(r.id).status, "verified");
  assert.equal(verify.mock.callCount(), 1, "a manual verification still checks history");
});

test("Home never borrows verification hints after a failed read", async t => {
  const { s, x } = await calculated(t, "HY");
  s.historyWorker = { prepareFiles() { throw new Error("no large inputs expected"); } };
  t.mock.method(s, "homeSummary", () => { throw new Error("Synthetic unavailable Home"); });
  await assert.rejects(s.workspaceSummary(x.facility.id, x.period.id), /unavailable Home/);
  assert.equal(s._priorHistoryKeys, null);
});
