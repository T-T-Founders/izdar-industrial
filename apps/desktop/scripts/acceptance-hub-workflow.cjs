"use strict";
// Synthetic end-to-end acceptance; production never invokes Python or this script.
const assert = require("node:assert/strict"),
  fs = require("node:fs/promises"),
  os = require("node:os"),
  path = require("node:path"),
  { createHash } = require("node:crypto");
const { LocalStore } = require("../src/storage.cjs"),
  { ImportWorker } = require("../src/import-worker.cjs"),
  { IntakeHub } = require("../src/intake-hub.cjs"),
  { setup, evidence } = require("../test/helpers/core-fixture.cjs");
const sha = (b) => createHash("sha256").update(b).digest("hex");
(async () => {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "hub-workflow-acceptance-")),
  );
  let s, w, hub;
  try {
    const producer = await require("./gateway-hub-fixture.cjs").create(root, {
      count: 3,
      channels: 1,
      pageSize: 2,
    });
    s = await LocalStore.open(path.join(root, "data"));
    const x = await setup(s, "PLANT_A", "interval-mass-v1", "kg");
    await x.review(x.catalog);
    const other = await s.addFacility(
      x.facility.organization_id,
      "OTHER",
      "Other synthetic facility",
    );
    await s.monitor.save(
      x.facility.id,
      JSON.stringify(["S1", "SO2", "mass", "kg"]),
      null,
      { interval_minutes: 60, maximum: "9", unit: "kg", change_percent: null },
      "Synthetic internal screen; no legal threshold",
    );
    w = new ImportWorker(s);
    let clock = Date.now() + 10000;
    hub = new IntakeHub(s, w, { clock: () => clock, stableMs: 1 });
    const folder = await hub.addFolder(
      x.facility.id,
      producer.input,
      "gateway-evidence-v1",
    );
    await hub.tick();
    clock += 10;
    await hub.tick();
    const jobs = s.hub.list(x.facility.id).jobs;
    assert.equal(jobs.length, 2);
    assert.equal(s.imports(x.facility.id).length, 0);
    let first;
    for (const packet of producer.packages) {
      const j = jobs.find((j) => j.sha256 === sha(packet.raw)),
        p = await w.run("hub.gatewayPreview", [x.facility.id, j.id]);
      if (!first) {
        await assert.rejects(
          w.run("hub.commitGateway", [
            x.facility.id,
            j.id,
            p.queue_head,
            false,
            false,
          ]),
          /syntheticAcknowledgement/,
        );
        const next = await w.run("hub.gatewayPreview", [x.facility.id, j.id]);
        first = await w.run("hub.commitGateway", [
          x.facility.id,
          j.id,
          next.queue_head,
          true,
          false,
        ]);
      } else
        await w.run("hub.commitGateway", [
          x.facility.id,
          j.id,
          p.queue_head,
          true,
          false,
        ]);
    }
    const filter = {
      source: "",
      substance: "",
      parameter: "",
      start: x.period.start_utc,
      end: x.period.end_utc,
      quality: "all",
      page: 0,
      gap_page: 0,
    };
    assert.equal(
      (await w.run("monitor.query", [x.facility.id, filter])).count,
      3,
    );
    await w.run("issues.scan", [
      x.facility.id,
      { start: filter.start, end: filter.end },
      null,
    ]);
    let issue = [...s.issues.state(x.facility.id).issues.values()][0];
    assert.ok(issue);
    await w.run("issues.review", [
      x.facility.id,
      issue.id,
      issue.latest.hash,
      "status",
      "under_review",
      "Synthetic investigation of internal screen",
    ]);
    issue = s.issues.state(x.facility.id).issues.get(issue.id);
    await w.run("issues.review", [
      x.facility.id,
      issue.id,
      issue.latest.hash,
      "note",
      null,
      "Synthetic original evidence and quantity reviewed; no regulatory conclusion",
    ]);
    const assessment = await w.run("readiness.assess", [
      x.facility.id,
      {
        period_id: x.period.id,
        expectations: [
          { source_id: x.source.id, catalog_revision_id: x.catalog.id },
        ],
        reason: "Synthetic controlled readiness assessment",
      },
      null,
    ]);
    const detail = () =>
      s.readiness.detail(x.facility.id, assessment.id, "observations", 0);
    assert.equal(detail().count, 3);
    assert.equal(detail().outcome, "attention");
    assert.equal(detail().stale, false);
    const proposal = {
      import_id: first.id,
      row_number: 2,
      source_id: x.source.id,
      catalog_revision_id: x.catalog.id,
      method_revision_id: x.method.id,
      start: x.period.start_utc,
      end: x.period.end_utc,
      evidence,
      uncertainty: "Synthetic interval interpretation only",
      reason: "Explicit synthetic paper interval mass evidence",
    };
    await assert.rejects(
      w.run("readiness.propose", [other.id, assessment.id, null, proposal]),
      /notFound|facilityMismatch|staleWrite/,
    );
    const binding = await w.run("readiness.propose", [
      x.facility.id,
      assessment.id,
      detail().head,
      proposal,
    ]);
    const accepted = await w.run("readiness.accept", [
      x.facility.id,
      assessment.id,
      detail().head,
      [binding.id],
      "Explicit internal review of source, quantity and interval",
    ]);
    assert.equal(s.core.listCoreFacts(x.scope).length, 0);
    await assert.rejects(
      w.run("readiness.createDraft", [
        x.facility.id,
        assessment.id,
        detail().head,
        accepted.id,
        { confirmed: false, reason: "Confirmation intentionally omitted" },
      ]),
      /invalidRequest/,
    );
    // Inject a late storage error after the draft receipt INSERT. Existing transaction must roll everything back.
    const run = s.db.run.bind(s.db),
      before = s.db.all("SELECT * FROM readiness_events ORDER BY sequence");
    s.db.run = (sql, params = []) => {
      const result = run(sql, params);
      if (
        sql.startsWith("INSERT INTO readiness_events(") &&
        params[3] === "draft"
      )
        throw Object.assign(Error("Synthetic late ENOSPC"), { code: "ENOSPC" });
      return result;
    };
    try {
      await assert.rejects(
        s.readiness.createDraft(
          x.facility.id,
          assessment.id,
          detail().head,
          accepted.id,
          {
            confirmed: true,
            reason: "Explicit internal draft; synthetic only",
          },
        ),
        /ENOSPC/,
      );
    } finally {
      s.db.run = run;
    }
    assert.equal(s.core.listCoreFacts(x.scope).length, 0);
    assert.equal(s.core.listCoreRuns(x.period.id).length, 0);
    assert.deepEqual(
      s.db.all("SELECT * FROM readiness_events ORDER BY sequence"),
      before,
    );
    assert.equal(s.db.native.isTransaction, false);
    const draft = await w.run("readiness.createDraft", [
      x.facility.id,
      assessment.id,
      detail().head,
      accepted.id,
      {
        confirmed: true,
        reason: "Explicit internal draft after storage recovery; no approval",
      },
    ]);
    assert.equal(draft.facts.length, 1);
    assert.equal(draft.runs[0].mass, "10");
    assert.equal(detail().stale, true);
    await assert.rejects(
      w.run("readiness.createDraft", [
        x.facility.id,
        assessment.id,
        detail().head,
        accepted.id,
        { confirmed: true, reason: "Stale duplicate draft must be refused" },
      ]),
      /staleAssessment|alreadyUsed/,
    );
    const runId = draft.runs[0].id,
      coreBefore = await s.core.getCoreRun(runId),
      duplicate = await w.run("hub.gatewayCapture", [
        folder.id,
        "repeated.json",
        producer.packages[0].raw,
        "repeat",
      ]),
      review = await w.run("hub.gatewayPreview", [x.facility.id, duplicate.id]);
    await w.run("hub.commitGateway", [
      x.facility.id,
      duplicate.id,
      review.queue_head,
      true,
      false,
    ]);
    assert.equal(s.imports(x.facility.id).length, 2);
    assert.equal(
      (await w.run("monitor.query", [x.facility.id, filter])).count,
      3,
    );
    assert.equal(s.core.listCoreFacts(x.scope).length, 1);
    assert.equal(
      (await s.core.getCoreRun(runId)).output_sha256,
      coreBefore.output_sha256,
    );
    await w.run("remediateRow", [
      first.id,
      2,
      "replace",
      "12",
      "Synthetic source checked after draft",
    ]);
    assert.equal(s.remediationHistory(first.id).length, 1);
    assert.equal(
      (await s.core.getCoreRun(runId)).output_sha256,
      coreBefore.output_sha256,
    );
    assert.equal(
      s.issues.state(x.facility.id).issues.get(issue.id).latest.status,
      "under_review",
    );
    for (const p of producer.packages)
      assert.deepEqual(await fs.readFile(p.target), p.raw);
    const backup = path.join(root, "verified-offline.sqlite");
    await s.backupTo(backup);
    const expected = {
      imports: s.db.all(
        "SELECT id,sha256,remediation_head FROM imports ORDER BY id",
      ),
      issues: s.db.all("SELECT * FROM issue_events ORDER BY issue_id,sequence"),
      readiness: s.db.all("SELECT * FROM readiness_events ORDER BY sequence"),
      queue: s.db.all("SELECT * FROM hub_job_events ORDER BY job_id,sequence"),
      receipts: s.db.all("SELECT * FROM hub_gateway_receipts ORDER BY job_id"),
    };
    await hub.stop();
    await w.close();
    await s.close();
    hub = w = s = null;
    const restoredDir = path.join(root, "restored");
    await fs.mkdir(restoredDir);
    await fs.copyFile(backup, path.join(restoredDir, "izdar-data.sqlite"));
    s = await LocalStore.open(restoredDir);
    for (const [key, sql] of Object.entries({
      imports: "SELECT id,sha256,remediation_head FROM imports ORDER BY id",
      issues: "SELECT * FROM issue_events ORDER BY issue_id,sequence",
      readiness: "SELECT * FROM readiness_events ORDER BY sequence",
      queue: "SELECT * FROM hub_job_events ORDER BY job_id,sequence",
      receipts: "SELECT * FROM hub_gateway_receipts ORDER BY job_id",
    }))
      assert.deepEqual(s.db.all(sql), expected[key]);
    assert.equal(s.getImport(first.id).records[0].value, "12");
    assert.equal(s.getImport(first.id).dataset.sha256, first.dataset.sha256);
    assert.equal(s.remediationHistory(first.id).length, 1);
    for (const i of s.imports(x.facility.id))
      assert.equal(s.verifyImport(i.id).status, "verified");
    assert.equal(
      (await s.core.getCoreRun(runId)).output_sha256,
      coreBefore.output_sha256,
    );
    assert.equal(s.hub.list(other.id).count, 0);
    assert.equal(s.readiness.list(other.id, 0).count, 0);
    assert.equal(s.db.all("PRAGMA integrity_check")[0].integrity_check, "ok");
    console.log(
      JSON.stringify({
        status: "PASS",
        synthetic: true,
        platform: process.platform,
        observations: 3,
        pages: 2,
        duplicate_links: 1,
        explicit_core_facts: 1,
        core_mass_kg: "10",
        corrections: 1,
        late_draft_rollback: true,
        stale_draft_refused: true,
        offline_restore:
          "all Hub/issue/readiness/receipt rows and source/correction/Core hashes verified",
        native_windows: process.platform === "win32",
      }),
    );
  } finally {
    await hub?.stop();
    await w?.close();
    await s?.close();
    await fs.rm(root, { recursive: true, force: true });
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
