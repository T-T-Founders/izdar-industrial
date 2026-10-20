"use strict";
const FIXED_AT = "2026-10-01T00:00:00.000Z"; // frozen: fixtures must not depend on the clock
const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs/promises"),
  os = require("node:os"),
  path = require("node:path"),
  { DatabaseSync } = require("node:sqlite"),
  { randomUUID } = require("node:crypto");
const { LocalStore } = require("../src/storage.cjs"),
  { financeFixture } = require("./helpers/finance-fixture.cjs"),
  { removeForecastFixture } = require("./helpers/legacy-schema.cjs");
for (const collision of [false, true])
  test(`schema 12→13: ${collision ? "late DDL rollback" : "WAL snapshot"} and restore preserve imports/corrections/Core/finance/reports/approval bytes`, async (t) => {
    const dir = await fs.mkdtemp(
      path.join(os.tmpdir(), "izdar-forecast-upgrade-"),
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
    const finance = await s.finance.createFinanceScenario({
      ...x.scenarioInput,
      bindings: [{ run_id: run.id, rule_revision_id: x.rule.manifest.id }],
    });
    const packet = await s.approvals.createApprovalPacket({
      report_revision_id: report.manifest.id,
      reason: "Synthetic pre-upgrade approval",
    });
    await s.approvals.appendApprovalDecision({
      packet_id: packet.root.id,
      expected_head_sha256: packet.head_sha256,
      decision: "REQUESTED",
      reason: "Synthetic request",
    });
    const before = {
      original: s.getImport(x.importedReport.id),
      history: s.remediationHistory(x.importedReport.id),
      closure: await s.core.verifyCoreClosure(x.period.id),
      report: (await s.reports.buildReportExport(report.manifest.id, "xlsx"))
        .bytes,
      finance: (await s.finance.buildFinanceExport(finance.manifest.id, "json"))
        .bytes,
      approval: (await s.approvals.buildApprovalExport(packet.root.id)).bytes,
    };
    removeForecastFixture(s.db);
    s.db.run("PRAGMA user_version=12");
    if (collision)
      s.db.run("CREATE INDEX forecast_period ON organizations(name)");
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
        12,
      );
      assert.equal(
        writer
          .prepare(
            "SELECT count(*) AS n FROM sqlite_master WHERE name='forecast_runs'",
          )
          .get().n,
        0,
      );
      writer.exec("DROP INDEX forecast_period");
    }
    s = await LocalStore.open(dir);
    writer.close();
    writer = null;
    async function check(store) {
      assert.equal(store.db.exec("PRAGMA user_version")[0].values[0][0], 21);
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
        (await store.finance.buildFinanceExport(finance.manifest.id, "json"))
          .bytes,
        before.finance,
      );
      assert.deepEqual(
        (await store.approvals.buildApprovalExport(packet.root.id)).bytes,
        before.approval,
      );
      assert.equal(store.verifyImport(x.importedReport.id).status, "verified");
      assert.equal(store.db.exec("PRAGMA foreign_key_check").length, 0);
    }
    await check(s);
    const file = (await fs.readdir(s.backups)).find((f) =>
        f.startsWith("before-upgrade-v12-"),
      ),
      backup = new DatabaseSync(path.join(s.backups, file));
    assert.equal(backup.prepare("PRAGMA user_version").get().user_version, 12);
    assert.equal(
      backup
        .prepare(
          "SELECT count(*) AS n FROM organizations WHERE name='Synthetic WAL witness'",
        )
        .get().n,
      1,
    );
    backup.close();
    const restored = await fs.mkdtemp(
      path.join(os.tmpdir(), "izdar-forecast-restore-"),
    );
    try {
      await fs.copyFile(
        path.join(s.backups, file),
        path.join(restored, "izdar-data.sqlite"),
      );
      if (collision) {
        const repair = new DatabaseSync(
          path.join(restored, "izdar-data.sqlite"),
        );
        repair.exec("DROP INDEX IF EXISTS forecast_period");
        repair.close();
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
test("missing forecast binding guard refuses open and snapshot failure refuses a schema-12 upgrade", async (t) => {
  const dir = await fs.mkdtemp(
    path.join(os.tmpdir(), "izdar-forecast-guards-"),
  );
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const s = await LocalStore.open(dir);
  s.db.run("DROP TRIGGER forecast_core_binding");
  await s.close();
  await assert.rejects(LocalStore.open(dir), /forecast.schemaMismatch/);
  const db = new DatabaseSync(path.join(dir, "izdar-data.sqlite"));
  db.exec("DROP TABLE forecast_runs;PRAGMA user_version=12");
  db.close();
  const snapshot = LocalStore.prototype._snapshot;
  LocalStore.prototype._snapshot = async () => {
    throw Error("synthetic forecast snapshot failure");
  };
  try {
    await assert.rejects(
      LocalStore.open(dir),
      /synthetic forecast snapshot failure/,
    );
  } finally {
    LocalStore.prototype._snapshot = snapshot;
  }
  const unchanged = new DatabaseSync(path.join(dir, "izdar-data.sqlite"));
  assert.equal(unchanged.prepare("PRAGMA user_version").get().user_version, 12);
  assert.equal(
    unchanged
      .prepare(
        "SELECT count(*) AS n FROM sqlite_master WHERE name='forecast_runs'",
      )
      .get().n,
    0,
  );
  unchanged.close();
});
