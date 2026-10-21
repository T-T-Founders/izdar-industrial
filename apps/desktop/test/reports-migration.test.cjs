"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs/promises"),
  os = require("node:os"),
  path = require("node:path"),
  { DatabaseSync } = require("node:sqlite");
const { LocalStore } = require("../src/storage.cjs"),
  { reportFixture } = require("./helpers/report-fixture.cjs");
for (const collision of [false, true])
  test(`schema 9 to 10 preserves closed Core and source ledgers; ${collision ? "late rollback and recovery" : "snapshot restore and restart"}`, async (t) => {
    const dir = await fs.mkdtemp(
      path.join(os.tmpdir(), "izdar-report-upgrade-"),
    );
    let s = await LocalStore.open(dir);
    t.after(async () => {
      if (s) await s.close();
      await fs.rm(dir, { recursive: true, force: true });
    });
    const x = await reportFixture(s, "A");
    if (!collision) {
      await s.remediateRow(
        x.importedReport.id,
        2,
        "replace",
        "6",
        "Synthetic correction before schema-9 closure",
      );
      await x.bind(x.importedReport, 2, {
        period_id: x.period.id,
        start: x.period.start_original,
        end: x.period.end_original,
        supersedes_id: x.fact.id,
      });
      x.run = await s.core.calculateCore(x.scope);
    }
    const rawHead = s.db.native
      .prepare("SELECT remediation_head FROM imports WHERE id=?")
      .get(x.importedReport.id).remediation_head;
    await s.core.closeCorePeriod({
      period_id: x.period.id,
      run_ids: [x.run.id],
      reason: "Synthetic closure before upgrade",
    });
    const before = s.getImport(x.importedReport.id),
      run = await s.core.getCoreRun(x.run.id),
      closure = await s.core.verifyCoreClosure(x.period.id);
    for (const table of ["forecast_runs", "approval_decisions", "approval_packets", "finance_scenarios", "finance_rule_revisions", "report_review_decisions", "report_revisions"])
      s.db.run("DROP TABLE " + table);
    require("./helpers/import-guards.cjs").dropHub(s.db);
    s.db.run("PRAGMA user_version=9");
    if (collision)
      s.db.run("CREATE TABLE report_review_decisions(conflict TEXT)");
    await s.close();
    s = null;
    if (collision) {
      await assert.rejects(LocalStore.open(dir), /already exists/);
      const db = new DatabaseSync(path.join(dir, "izdar-data.sqlite"));
      assert.equal(db.prepare("PRAGMA user_version").get().user_version, 9);
      assert.equal(
        db
          .prepare(
            "SELECT count(*) AS n FROM sqlite_master WHERE name='report_revisions'",
          )
          .get().n,
        0,
      );
      db.exec("DROP TABLE report_review_decisions");
      db.close();
    }
    s = await LocalStore.open(dir);
    assert.equal(s.db.exec("PRAGMA user_version")[0].values[0][0], 22);
    assert.deepEqual(s.getImport(x.importedReport.id), before);
    assert.deepEqual(await s.core.getCoreRun(x.run.id), run);
    assert.deepEqual(await s.core.verifyCoreClosure(x.period.id), closure);
    const file = (await fs.readdir(s.backups)).find((f) =>
        f.startsWith("before-upgrade-v9-"),
      ),
      snapshot = new DatabaseSync(path.join(s.backups, file));
    assert.equal(snapshot.prepare("PRAGMA user_version").get().user_version, 9);
    assert.equal(
      snapshot
        .prepare("SELECT remediation_head FROM imports WHERE id=?")
        .get(x.importedReport.id).remediation_head,
      rawHead,
    );
    snapshot.close();
    if (!collision) {
      const restored = await fs.mkdtemp(
        path.join(os.tmpdir(), "izdar-report-restored-"),
      );
      try {
        await fs.copyFile(
          path.join(s.backups, file),
          path.join(restored, "izdar-data.sqlite"),
        );
        const recovered = await LocalStore.open(restored);
        try {
          assert.equal(
            (await recovered.core.getCoreRun(x.run.id)).output_sha256,
            run.output_sha256,
          );
          assert.deepEqual(recovered.getImport(x.importedReport.id), before);
        } finally {
          await recovered.close();
        }
      } finally {
        await fs.rm(restored, { recursive: true, force: true });
      }
    }
  });
test("missing report append-only guard fails closed without migrations or source rewrite", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-report-guard-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const s = await LocalStore.open(dir);
  s.db.run("DROP TRIGGER report_revisions_no_update");
  await s.close();
  await assert.rejects(LocalStore.open(dir), /report.schemaMismatch/);
  const db = new DatabaseSync(path.join(dir, "izdar-data.sqlite"));
  assert.equal(db.prepare("PRAGMA user_version").get().user_version, 22);
  db.close();
});
