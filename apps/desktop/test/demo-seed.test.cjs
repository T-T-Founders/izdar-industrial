"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { LocalStore } = require("../src/storage.cjs");
const { seedDemo, demoFiles } = require("../src/demo-seed.cjs");

test("the demo database is complete, verifiable and only seeded once", async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-demo-"));
  const store = await LocalStore.open(folder);
  t.after(async () => { await store.close(); await fs.rm(folder, { recursive: true, force: true }); });
  const { facility } = await seedDemo(store);
  assert.equal(await seedDemo(store), null, "an existing database is never touched");
  const imports = store.imports(facility.id);
  assert.equal(imports.length, 4);
  for (const item of imports) assert.equal(store.verifyImport(item.id).status, "verified", item.dataset.filename);
  const september = store.getImport(imports.find(i => i.dataset.filename.includes("сентябрь")).id);
  assert.deepEqual([...new Set(september.issues.map(i => i.code))].sort(), ["below_detection_limit", "duplicate_import", "not_detected"]);
  assert.equal(september.remediations.length, 2);
  const periods = store.accounting.listReportingPeriods(facility.id);
  const quarter = periods.find(p => p.name.startsWith("III")), october = periods.find(p => p.name.startsWith("Октябрь"));
  assert.equal((await store.reports.listReportRevisions(quarter.id)).length, 1);
  assert.equal((await store.finance.listFinanceScenarios(quarter.id)).length, 1);
  assert.equal((await store.approvals.listApprovalPackets(quarter.id)).length, 1);
  assert.equal((await store.forecasts.listForecastRuns(october.id)).length, 1);
  // Live upload files: one clean, one with typical errors, one new layout that needs the mapping step.
  const outcomes = {};
  for (const [name, bytes] of Object.entries(demoFiles())) {
    const proposal = store.previewIntake(facility.id, name, bytes);
    const report = await store.importMapped(facility.id, name, bytes, { ...proposal.mapping, utc_offset_minutes: proposal.mapping.utc_offset_minutes ?? 300 });
    outcomes[name[0]] = { review: proposal.needsReview, codes: [...new Set(report.issues.map(i => i.code))].sort(), status: store.verifyImport(report.id).status };
  }
  assert.deepEqual(outcomes, {
    1: { review: false, codes: [], status: "verified" },
    2: { review: false, codes: ["below_detection_limit", "negative_value", "scale_suspect", "stale_timestamp", "unknown_indicator"], status: "verified" },
    3: { review: true, codes: ["relative_outlier"], status: "verified" },
  });
});
