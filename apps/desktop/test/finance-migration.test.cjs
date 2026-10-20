"use strict";
const FIXED_AT = "2026-10-01T00:00:00.000Z"; // frozen: fixtures must not depend on the clock
const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs/promises"),
  os = require("node:os"),
  path = require("node:path"),
  { DatabaseSync } = require("node:sqlite");
const { LocalStore } = require("../src/storage.cjs"),
  { reportFixture } = require("./helpers/report-fixture.cjs");
for (const collision of [false, true])
  test(`schema 10→11: ${collision ? "late rollback/recovery" : "WAL snapshot/restore"}, reports/closure/corrections keep exact bytes`, async (t) => {
    const dir = await fs.mkdtemp(
      path.join(os.tmpdir(), "izdar-finance-upgrade-"),
    );
    let s = await LocalStore.open(dir);
    t.after(async () => {
      if (s) await s.close();
      await fs.rm(dir, { recursive: true, force: true });
    });
    const x = await reportFixture(s, "A");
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
      reason: "Synthetic closed period",
    });
    const report = await s.reports.createReportRevision({
        ...x.input("pek"),
        run_ids: [run.id],
      }),
      exported = await s.reports.buildReportExport(report.manifest.id, "xlsx"),
      original = s.getImport(x.importedReport.id),
      history = s.remediationHistory(x.importedReport.id),
      closure = await s.core.verifyCoreClosure(x.period.id);
    require("./helpers/import-guards.cjs").dropHub(s.db);
    for (const table of ["forecast_runs", "approval_decisions", "approval_packets", "finance_scenarios", "finance_rule_revisions"])
      s.db.run("DROP TABLE " + table);
    s.db.run("PRAGMA user_version=10");
    if (collision) s.db.run("CREATE TABLE finance_scenarios(conflict TEXT)");
    // A second writer commits data in WAL; upgrade snapshots must retain it.
    const writer = new DatabaseSync(s.path);
    writer
      .prepare("INSERT INTO organizations VALUES(?,?,?)")
      .run(
        require("node:crypto").randomUUID(),
        "Synthetic WAL witness",
        FIXED_AT,
      );
    await s.close();
    s = null;
    if (collision) {
      await assert.rejects(LocalStore.open(dir), /already exists/);
      assert.equal(
        writer.prepare("PRAGMA user_version").get().user_version,
        10,
      );
      assert.equal(
        writer
          .prepare(
            "SELECT count(*) AS n FROM sqlite_master WHERE name='finance_rule_revisions'",
          )
          .get().n,
        0,
      );
      writer.exec("DROP TABLE finance_scenarios");
    }
    s = await LocalStore.open(dir);
    writer.close();
    assert.equal(s.db.exec("PRAGMA user_version")[0].values[0][0], 21);
    assert.deepEqual(s.getImport(x.importedReport.id), original);
    assert.deepEqual(s.remediationHistory(x.importedReport.id), history);
    assert.deepEqual(await s.core.verifyCoreClosure(x.period.id), closure);
    assert.deepEqual(
      (await s.reports.buildReportExport(report.manifest.id, "xlsx")).bytes,
      exported.bytes,
    );
    assert.equal(s.db.exec("PRAGMA foreign_key_check").length, 0);
    const name = (await fs.readdir(s.backups)).find((f) =>
        f.startsWith("before-upgrade-v10-"),
      ),
      snapshot = new DatabaseSync(path.join(s.backups, name));
    assert.equal(
      snapshot.prepare("PRAGMA user_version").get().user_version,
      10,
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
      path.join(os.tmpdir(), "izdar-finance-restore-"),
    );
    try {
      await fs.copyFile(
        path.join(s.backups, name),
        path.join(restored, "izdar-data.sqlite"),
      );
      // Collision fixture captures the conflicting table intentionally; remove it
      // only in the disposable restored fixture before the real migration retry.
      if (collision) {
        const repair = new DatabaseSync(
          path.join(restored, "izdar-data.sqlite"),
        );
        repair.exec("DROP TABLE IF EXISTS finance_scenarios");
        repair.close();
      }
      const recovered = await LocalStore.open(restored);
      try {
        assert.deepEqual(recovered.getImport(x.importedReport.id), original);
        assert.deepEqual(
          (
            await recovered.reports.buildReportExport(
              report.manifest.id,
              "xlsx",
            )
          ).bytes,
          exported.bytes,
        );
      } finally {
        await recovered.close();
      }
    } finally {
      await fs.rm(restored, { recursive: true, force: true });
    }
  });
test("missing financial guards fail closed; snapshot failure refuses a schema-10 upgrade", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-finance-guards-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const s = await LocalStore.open(dir);
  s.db.run("DROP TRIGGER finance_rule_revisions_chain");
  await s.close();
  await assert.rejects(LocalStore.open(dir), /finance.schemaMismatch/);
  const db = new DatabaseSync(path.join(dir, "izdar-data.sqlite"));
  db.exec(
    "DROP TABLE forecast_runs;DROP TABLE approval_decisions;DROP TABLE approval_packets;DROP TABLE finance_scenarios;DROP TABLE finance_rule_revisions;PRAGMA user_version=10",
  );
  db.close();
  const snapshot = LocalStore.prototype._snapshot;
  LocalStore.prototype._snapshot = async () => {
    throw Error("synthetic snapshot failure");
  };
  try {
    await assert.rejects(LocalStore.open(dir), /synthetic snapshot failure/);
  } finally {
    LocalStore.prototype._snapshot = snapshot;
  }
  const unchanged = new DatabaseSync(path.join(dir, "izdar-data.sqlite"));
  assert.equal(unchanged.prepare("PRAGMA user_version").get().user_version, 10);
  assert.equal(
    unchanged
      .prepare(
        "SELECT count(*) AS n FROM sqlite_master WHERE name LIKE 'finance_%'",
      )
      .get().n,
    0,
  );
  unchanged.close();
});
