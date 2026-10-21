"use strict";
const FIXED_AT = "2026-10-01T00:00:00.000Z"; // frozen: fixtures must not depend on the clock
const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs/promises"),
  os = require("node:os"),
  path = require("node:path"),
  { randomUUID } = require("node:crypto"),
  { DatabaseSync } = require("node:sqlite");
const { LocalStore } = require("../src/storage.cjs"),
  { financeFixture } = require("./helpers/finance-fixture.cjs"),
  { removeApprovalFixture } = require("./helpers/legacy-schema.cjs");
for (const collision of [false, true])
  test(`schema 11→12: ${collision ? "late rollback and retry" : "WAL snapshot and restore"} preserves historical sources, corrections, reports, closure and finance`, async (t) => {
    const dir = await fs.mkdtemp(
      path.join(os.tmpdir(), "izdar-approval-upgrade-"),
    );
    let s = await LocalStore.open(dir),
      writer;
    t.after(async () => {
      writer?.close();
      await s?.close();
      await fs.rm(dir, { recursive: true, force: true });
    });
    const x = await financeFixture(s);
    await s.remediateRow(
      x.importedReport.id,
      2,
      "replace",
      "6",
      "Synthetic pre-upgrade correction",
    );
    await x.bind(x.importedReport, 2, {
      period_id: x.period.id,
      start: x.period.start_original,
      end: x.period.end_original,
      supersedes_id: x.fact.id,
    });
    const run = await s.core.calculateCore(x.scope);
    await s.core.closeCorePeriod({
      period_id: x.period.id,
      run_ids: [run.id],
      reason: "Synthetic closure before upgrade",
    });
    const report = await s.reports.createReportRevision({
      ...x.input("pek"),
      run_ids: [run.id],
    });
    const scenario = await s.finance.createFinanceScenario({
      ...x.scenarioInput,
      bindings: [{ run_id: run.id, rule_revision_id: x.rule.manifest.id }],
    });
    const before = {
      original: s.getImport(x.importedReport.id),
      history: s.remediationHistory(x.importedReport.id),
      closure: await s.core.verifyCoreClosure(x.period.id),
      report: (await s.reports.buildReportExport(report.manifest.id, "xlsx"))
        .bytes,
      finance: (
        await s.finance.buildFinanceExport(scenario.manifest.id, "json")
      ).bytes,
    };
    removeApprovalFixture(s.db);
    s.db.run("PRAGMA user_version=11");
    if (collision) s.db.run("CREATE TABLE approval_decisions(conflict TEXT)");
    writer = new DatabaseSync(s.path);
    writer
      .prepare("INSERT INTO organizations VALUES(?,?,?)")
      .run(randomUUID(), "Synthetic WAL witness", FIXED_AT);
    await s.close();
    s = null;
    if (collision) {
      await assert.rejects(LocalStore.open(dir), /already exists/);
      assert.equal(
        writer.prepare("PRAGMA user_version").get().user_version,
        11,
      );
      assert.equal(
        writer
          .prepare(
            "SELECT count(*) AS n FROM sqlite_master WHERE name='approval_packets'",
          )
          .get().n,
        0,
      );
      writer.exec("DROP TABLE approval_decisions");
    }
    s = await LocalStore.open(dir);
    writer.close();
    writer = null;
    assert.equal(s.db.exec("PRAGMA user_version")[0].values[0][0], 23);
    async function check(store) {
      assert.deepEqual(store.getImport(x.importedReport.id), before.original);
      assert.deepEqual(
        store.remediationHistory(x.importedReport.id),
        before.history,
      );
      assert.deepEqual(
        await store.core.verifyCoreClosure(x.period.id),
        before.closure,
      );
      assert.deepEqual(
        (await store.reports.buildReportExport(report.manifest.id, "xlsx"))
          .bytes,
        before.report,
      );
      assert.deepEqual(
        (await store.finance.buildFinanceExport(scenario.manifest.id, "json"))
          .bytes,
        before.finance,
      );
      assert.equal(store.verifyImport(x.importedReport.id).status, "verified");
      assert.equal(store.db.exec("PRAGMA foreign_key_check").length, 0);
    }
    await check(s);
    const file = (await fs.readdir(s.backups)).find((f) =>
      f.startsWith("before-upgrade-v11-"),
    );
    const snapshot = new DatabaseSync(path.join(s.backups, file));
    assert.equal(
      snapshot.prepare("PRAGMA user_version").get().user_version,
      11,
    );
    assert.equal(
      snapshot
        .prepare(
          "SELECT count(*) AS n FROM organizations WHERE name='Synthetic WAL witness'",
        )
        .get().n,
      1,
    );
    snapshot.close();
    const restored = await fs.mkdtemp(
      path.join(os.tmpdir(), "izdar-approval-restore-"),
    );
    try {
      await fs.copyFile(
        path.join(s.backups, file),
        path.join(restored, "izdar-data.sqlite"),
      );
      if (collision) {
        const db = new DatabaseSync(path.join(restored, "izdar-data.sqlite"));
        db.exec("DROP TABLE IF EXISTS approval_decisions");
        db.close();
      }
      const recovered = await LocalStore.open(restored);
      try {
        await check(recovered);
      } finally {
        await recovered.close();
      }
    } finally {
      await fs.rm(restored, { recursive: true, force: true });
    }
  });
test("missing approval guard refuses open; failed WAL snapshot refuses schema-11 migration", async (t) => {
  const dir = await fs.mkdtemp(
    path.join(os.tmpdir(), "izdar-approval-guards-"),
  );
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const s = await LocalStore.open(dir);
  s.db.run("DROP TRIGGER approval_decisions_chain");
  await s.close();
  await assert.rejects(LocalStore.open(dir), /approval.schemaMismatch/);
  const db = new DatabaseSync(path.join(dir, "izdar-data.sqlite"));
  db.exec(
    "DROP TABLE forecast_runs;DROP TABLE approval_decisions;DROP TABLE approval_packets;PRAGMA user_version=11",
  );
  db.close();
  const snapshot = LocalStore.prototype._snapshot;
  LocalStore.prototype._snapshot = async () => {
    throw Error("synthetic approval snapshot failure");
  };
  try {
    await assert.rejects(
      LocalStore.open(dir),
      /synthetic approval snapshot failure/,
    );
  } finally {
    LocalStore.prototype._snapshot = snapshot;
  }
  const unchanged = new DatabaseSync(path.join(dir, "izdar-data.sqlite"));
  assert.equal(unchanged.prepare("PRAGMA user_version").get().user_version, 11);
  assert.equal(
    unchanged
      .prepare(
        "SELECT count(*) AS n FROM sqlite_master WHERE name LIKE 'approval_%'",
      )
      .get().n,
    0,
  );
  unchanged.close();
});
