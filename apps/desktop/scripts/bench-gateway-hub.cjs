"use strict";
// Complete synthetic offline pipeline, including actual stdlib pyz exports. No installers or publication.
const fs = require("node:fs/promises"),
  os = require("node:os"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const { performance, monitorEventLoopDelay } = require("node:perf_hooks"),
  { createHash } = require("node:crypto");
const { LocalStore } = require("../src/storage.cjs"),
  { ImportWorker } = require("../src/import-worker.cjs"),
  { IntakeHub } = require("../src/intake-hub.cjs"),
  { setup, evidence } = require("../test/helpers/core-fixture.cjs");
(async () => {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "gateway-hub-bench-")),
  );
  let s, w, hub;
  try {
    const began = performance.now(),
      fixture = await require("./gateway-hub-fixture.cjs").create(root, {
        count: 60,
        channels: 8,
        pageSize: 20,
      });
    const exportMs = performance.now() - began;
    s = await LocalStore.open(path.join(root, "desktop"));
    const x = await setup(s, "PLANT_A", "interval-mass-v1", "kg");
    await x.review(x.catalog);
    const sources = [x.source];
    for (let i = 2; i <= 8; i++) {
      const source = await s.accounting.createEmissionSource({
        facility_id: x.facility.id,
        code: "S" + i,
        name: "Synthetic " + i,
      });
      sources.push(source);
      await x.review(
        await x.revision("source", source.id, {
          ...x.sourceRevision.payload,
          source_id: source.id,
        }),
      );
    }
    for (const source of sources)
      await s.monitor.save(
        x.facility.id,
        JSON.stringify([source.code, "SO2", "mass", "kg"]),
        null,
        {
          interval_minutes: 1,
          maximum: source.code === "S1" ? "9" : null,
          unit: "kg",
          change_percent: null,
        },
        "Synthetic internal quality screen; no legal threshold",
      );
    w = new ImportWorker(s);
    let clock = Date.now() + 10000;
    hub = new IntakeHub(s, w, { stableMs: 1, clock: () => clock });
    await hub.addFolder(x.facility.id, fixture.input, "gateway-evidence-v1");
    const delay = monitorEventLoopDelay({ resolution: 10 });
    delay.enable();
    let peak = process.memoryUsage().rss;
    const timer = setInterval(() => {
      peak = Math.max(peak, process.memoryUsage().rss);
    }, 10);
    timer.unref();
    const start = performance.now();
    await hub.tick();
    clock += 10;
    await hub.tick();
    const jobs = s.hub.list(x.facility.id).jobs;
    assert.equal(jobs.length, 3);
    assert.ok(jobs.every((j) => j.state === "needs_review"));
    assert.equal(s.imports(x.facility.id).length, 0);
    for (const packet of fixture.packages) {
      const job = jobs.find(
        (j) =>
          j.sha256 === createHash("sha256").update(packet.raw).digest("hex"),
      );
      const p = await w.run("hub.gatewayPreview", [x.facility.id, job.id]);
      assert.equal(p.blockers.length, 0);
      assert.ok(p.source_mapping.every((m) => m.accounting_source_id));
      await w.run("hub.commitGateway", [
        x.facility.id,
        job.id,
        p.queue_head,
        true,
        false,
      ]);
    }
    const captureCommitMs = performance.now() - start;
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
    const monitor = await w.run("monitor.query", [x.facility.id, filter]);
    assert.equal(monitor.count, 480);
    assert.equal(monitor.summary.duplicate_groups, 0);
    assert.equal(s.db.all("SELECT * FROM core_facts").length, 0);
    await w.run("issues.scan", [
      x.facility.id,
      { start: filter.start, end: filter.end },
      null,
    ]);
    const issue = [...s.issues.state(x.facility.id).issues.values()][0];
    assert.ok(issue);
    await w.run("issues.review", [
      x.facility.id,
      issue.id,
      issue.latest.hash,
      "note",
      null,
      "Synthetic quality investigation; no measurement changed",
    ]);
    const assessment = await w.run("readiness.assess", [
      x.facility.id,
      {
        period_id: x.period.id,
        expectations: sources.map((source) => ({
          source_id: source.id,
          catalog_revision_id: x.catalog.id,
        })),
        reason: "Synthetic end-to-end assessment",
      },
      null,
    ]);
    const detail = await w.run("readiness.detail", [
      x.facility.id,
      assessment.id,
      "coverage",
      0,
    ]);
    assert.equal(detail.outcome, "attention");
    assert.ok(
      detail.rows.every(
        (r) => r.observations === 60 && r.missing_intervals === 0,
      ),
    );
    const first = s
      .imports(x.facility.id)
      .find((r) =>
        s
          .getImport(r.id)
          .records[0].observed_at_utc.startsWith("2026-10-01T00:00:00"),
      );
    const original = s.getImport(first.id),
      before = s.db.all(
        "SELECT id,sha256,input_seal,remediation_head FROM imports ORDER BY id",
      );
    // Reuse existing explicit Core API as a reference, never an automatic Gateway operation.
    await x.bind(original);
    const core = await s.core.calculateCore(x.scope),
      coreBefore = await s.core.getCoreRun(core.id);
    const folder = s.hub.folders(x.facility.id)[0],
      duplicate = await w.run("hub.gatewayCapture", [
        folder.id,
        "renamed.json",
        fixture.packages[0].raw,
        "synthetic-duplicate",
      ]);
    const p = await w.run("hub.gatewayPreview", [x.facility.id, duplicate.id]);
    await w.run("hub.commitGateway", [
      x.facility.id,
      duplicate.id,
      p.queue_head,
      true,
      false,
    ]);
    assert.equal(
      (await w.run("monitor.query", [x.facility.id, filter])).count,
      480,
    );
    assert.deepEqual(await s.core.getCoreRun(core.id), coreBefore);
    assert.deepEqual(
      s.db.all(
        "SELECT id,sha256,input_seal,remediation_head FROM imports ORDER BY id",
      ),
      before,
    );
    assert.equal(s.auditTrail(x.facility.id).length, 0);
    for (const j of s.hub.list(x.facility.id).jobs) {
      assert.equal(j.state, "completed");
      assert.equal(s.verifyImport(j.import_id).status, "verified");
      assert.ok(j.gateway_receipt);
    }
    clearInterval(timer);
    delay.disable();
    const total = performance.now() - began;
    assert.ok(
      total < 60000,
      "Synthetic complete handoff exceeded 60-second guard",
    );
    console.log(
      JSON.stringify({
        synthetic: true,
        sources: 8,
        observations: 480,
        pages: 3,
        duplicate_links: 1,
        pyz_export_ms: +exportMs.toFixed(1),
        capture_review_commit_ms: +captureCommitMs.toFixed(1),
        complete_workflow_ms: +total.toFixed(1),
        sampled_peak_rss_mib: +(peak / 1048576).toFixed(1),
        main_event_loop_p99_ms: +(delay.percentile(99) / 1e6).toFixed(2),
        readiness: detail.outcome,
        core_reference_preserved: true,
        native_windows: false,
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
