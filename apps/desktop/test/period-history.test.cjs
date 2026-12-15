"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { LocalStore } = require("../src/storage.cjs");
const { ImportWorker } = require("../src/import-worker.cjs");
const { activeFiles } = require("../src/period-history.cjs");
const { financeFixture } = require("./helpers/finance-fixture.cjs");
const { forecastFixture } = require("./helpers/forecast-fixture.cjs");

async function open(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-period-history-"));
  const store = await LocalStore.open(dir);
  t.after(async () => {
    await store.historyWorker?.close();
    await store.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  return store;
}

test("draft, reopen, export and closure precheck only the selected streams, outside the write lock", async t => {
  const s = await open(t);
  const a = await financeFixture(s);
  const b = await forecastFixture(s, "OTHER");
  const file = a.importedReport.id;
  const selected = [];
  // Exercise the actual read and calculation workers with tiny files. Skip
  // only the size estimate, checked separately in accounting.test.cjs.
  s.historyWorker = new ImportWorker(s);
  t.mock.method(s, "_coldCalculationInputs", list => {
    assert.equal(s.db.native.isTransaction, false);
    const files = list().map(row => row.import_id);
    selected.push(files);
    return files;
  });
  const checked = async (action, expected = file) => {
    const answer = await action;
    assert.deepEqual(selected.splice(0), [[expected]]);
    return answer;
  };

  const draft = await checked(s.reports.createReportRevision(a.input("pek")));
  const id = draft.manifest.id;
  const revision = await checked(s.reports.getReportRevision(id));
  assert.equal(revision.output_sha256, draft.output_sha256);
  await checked(s.reports.buildReportExport(id, "xlsx"));
  const packet = await checked(s.approvals.createApprovalPacket({
    report_revision_id: id, reason: "Synthetic review",
  }));
  const packetId = packet.root.id;
  await checked(s.approvals.appendApprovalDecision({
    packet_id: packetId, expected_head_sha256: packet.head_sha256,
    decision: "REQUESTED", reason: "Synthetic request",
  }));
  await checked(s.approvals.getApprovalPacket(packetId));
  await checked(s.approvals.buildApprovalExport(packetId));
  const scenario = await checked(s.finance.createFinanceScenario(a.scenarioInput));
  await checked(s.finance.getFinanceScenario(scenario.manifest.id));
  await checked(s.finance.buildFinanceExport(scenario.manifest.id, "json"));
  const forecast = await checked(s.forecasts.createForecastRun(b.forecastInput), b.imported.id);
  await checked(s.forecasts.getForecastRun(forecast.manifest.id), b.imported.id);
  await checked(s.forecasts.buildForecastExport(forecast.manifest.id, "xlsx"), b.imported.id);

  await checked(s.core.closeCorePeriod({
    period_id: a.period.id, run_ids: [a.run.id], reason: "Synthetic closure",
  }));
  const status = await checked(s.core.verifyCoreClosure(a.period.id));
  assert.equal(status.source_state, "unchanged");
  assert.deepEqual(activeFiles(s.db, { report: b.period.id }), []);
  assert.deepEqual(activeFiles(s.db, { runs: [a.run.id, a.run.id] }), [{ import_id: file }]);
  assert.deepEqual(activeFiles(s.db, { runs: Array(25).fill(a.run.id) }), []);
  assert.deepEqual(activeFiles(s.db, { runs: [] }), []);
});

test("prechecking a draft preserves call order; a failed check cannot publish a revision or block retry", async t => {
  const s = await open(t);
  const a = await financeFixture(s);
  s.historyWorker = new ImportWorker(s);
  t.mock.method(s, "_coldCalculationInputs", list => list().map(row => row.import_id));
  const gate = Promise.withResolvers();
  const check = t.mock.method(s.historyWorker, "run", () => gate.promise);
  const failed = s.reports.createReportRevision(a.input("pek"));
  const retried = s.reports.createReportRevision(a.input("pek"));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(check.mock.callCount(), 1);
  assert.equal(s.db.native.isTransaction, false);
  check.mock.restore();
  gate.reject(new Error("Synthetic unavailable input"));
  await assert.rejects(failed, /unavailable input/);
  const saved = await retried;
  await s.flush();
  assert.equal(saved.manifest.version, 1);
  assert.equal(s.reports.listReportRevisions(a.period.id).length, 1);
});
