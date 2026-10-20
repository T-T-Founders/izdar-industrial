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
  await x.bind(r);
  const permit = await x.revision("permit", "P1", { source_id: x.source.id, authority: "Synthetic authority", reference: "Synthetic permit", ...x.validity, evidence });
  const limit = await x.revision("limit", "L1", { permit_revision_id: permit.id, source_id: x.source.id, catalog_revision_id: x.catalog.id, basis: "period_mass", value: "1", unit: "kg", period_id: x.period.id, ...x.validity, evidence });
  await x.review(permit); await x.review(limit);
  const run = await s.core.calculateCore(x.scope);
  return { s, x, r, run };
}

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
