"use strict";
// Synthetic reporting period workload. Measures an ordinary case, not maximum capacity/Windows acceptance.
const fs = require("node:fs/promises"),
  path = require("node:path"),
  os = require("node:os"),
  assert = require("node:assert/strict");
const { performance, monitorEventLoopDelay } = require("node:perf_hooks"),
  { LocalStore } = require("../src/storage.cjs"),
  { ImportWorker } = require("../src/import-worker.cjs"),
  { setup, evidence } = require("../test/helpers/core-fixture.cjs");
(async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "izdar-readiness-bench-"),
  );
  let s, worker;
  try {
    s = await LocalStore.open(root);
    const x = await setup(s, "BENCH", "interval-mass-v1", "kg");
    await x.review(x.catalog);
    const period = await s.accounting.createReportingPeriod({
      facility_id: x.facility.id,
      name: "Synthetic seven days",
      start: "2026-10-01T00:00:00Z",
      end: "2026-10-08T00:00:00Z",
      time_zone: "UTC",
    });
    await x.review(
      await x.revision("period", period.id, {
        period_id: period.id,
        period_type: "custom",
        calendar: "gregorian",
        regulatory_version: "synthetic-only",
        evidence,
      }),
    );
    const sources = [x.source];
    for (let i = 2; i <= 8; i++) {
      const source = await s.accounting.createEmissionSource({
        facility_id: x.facility.id,
        code: "S" + i,
        name: "Synthetic source " + i,
      });
      sources.push(source);
      await x.review(
        await x.revision("source", source.id, {
          ...x.sourceRevision.payload,
          source_id: source.id,
        }),
      );
    }
    const header =
      "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n";
    const rows = sources.flatMap((source) =>
      Array.from({ length: 168 }, (_, i) =>
        [
          source.code + "-" + i,
          "BENCH",
          source.code,
          new Date(Date.UTC(2026, 9, 1) + i * 3600000).toISOString(),
          "SO2",
          "2",
          "kg",
          "raw",
        ].join(","),
      ),
    );
    const imported = await s.importCsv(
      x.facility.id,
      "synthetic-eight-source-period.csv",
      Buffer.from(header + rows.join("\n") + "\n"),
    );
    for (const source of sources)
      await s.monitor.save(
        x.facility.id,
        JSON.stringify([source.code, "SO2", "mass", "kg"]),
        null,
        {
          interval_minutes: 60,
          maximum: null,
          unit: "kg",
          change_percent: null,
        },
        "Synthetic hourly coverage",
      );
    await s.issues.scan(
      x.facility.id,
      { start: period.start_utc, end: period.end_utc },
      null,
    );
    worker = new ImportWorker(s);
    const input = {
      period_id: period.id,
      expectations: sources.map((source) => ({
        source_id: source.id,
        catalog_revision_id: x.catalog.id,
      })),
      reason: "Synthetic multi-source reporting benchmark",
    };
    const delay = monitorEventLoopDelay({ resolution: 10 });
    delay.enable();
    let peak = process.memoryUsage().rss;
    const sampling = setInterval(() => {
      peak = Math.max(peak, process.memoryUsage().rss);
    }, 10);
    sampling.unref();
    const began = performance.now(),
      one = await worker.run("readiness.assess", [x.facility.id, input, null]),
      cold = performance.now() - began;
    const d = await worker.run("readiness.detail", [
      x.facility.id,
      one.id,
      "coverage",
      0,
    ]);
    assert.equal(d.outcome, "ready");
    assert.equal(d.rows.length, 8);
    assert.ok(
      d.rows.every((c) => c.observations === 168 && c.missing_intervals === 0),
    );
    const began2 = performance.now(),
      two = await worker.run("readiness.assess", [
        x.facility.id,
        input,
        one.head,
      ]),
      warm = performance.now() - began2;
    assert.equal(
      (
        await worker.run("readiness.detail", [
          x.facility.id,
          two.id,
          "observations",
          0,
        ])
      ).count,
      1344,
    );
    clearInterval(sampling);
    delay.disable();
    assert.equal(
      s.getImport(imported.id).dataset.sha256,
      imported.dataset.sha256,
    );
    assert.equal(s.verifyImport(imported.id).status, "verified");
    assert.equal(s.auditTrail(x.facility.id).length, 0);
    assert.ok(
      cold < 30000 && warm < 30000,
      "Synthetic period assessment exceeded the 30-second guard",
    );
    console.log(
      JSON.stringify({
        sources: 8,
        days: 7,
        observations: 1344,
        cold_ms: +cold.toFixed(1),
        warm_ms: +warm.toFixed(1),
        sampled_peak_rss_mib: +(peak / 1048576).toFixed(1),
        main_event_loop_p99_ms: +(delay.percentile(99) / 1e6).toFixed(2),
        result: "ready",
        source_replay: "verified",
        native_windows: false,
      }),
    );
  } finally {
    await worker?.close();
    await s?.close();
    await fs.rm(root, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
