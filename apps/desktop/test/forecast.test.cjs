"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs/promises"),
  os = require("node:os"),
  path = require("node:path");
const { LocalStore } = require("../src/storage.cjs"),
  { forecastFixture } = require("./helpers/forecast-fixture.cjs"),
  canonical = require("../src/report-canonical-v1.cjs");
async function open(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-forecast-")),
    s = await LocalStore.open(dir);
  t.after(async () => {
    await s.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  return s;
}
test("three interval masses: 6 kg observed, 12 baseline, 9 lower and 15 upper; internal 10 kg reached in two hours", async (t) => {
  const s = await open(t),
    x = await forecastFixture(s),
    out = await s.forecasts.createForecastRun(x.forecastInput),
    r = out.manifest.result;
  assert.equal(r.status, "scenario");
  for (const [key, n] of [
    ["history_mass_kg", "6"],
    ["baseline_mass_kg", "12"],
    ["lower_mass_kg", "9"],
    ["upper_mass_kg", "15"],
    ["rate_kg_per_hour", "2"],
  ])
    assert.deepEqual(r[key], { numerator: n, denominator: "1" });
  assert.equal(r.threshold.estimated_reach_at_utc, x.at(5));
  assert.deepEqual(r.threshold.estimated_remaining_days, {
    numerator: "1",
    denominator: "12",
  });
  assert.equal(r.actual_period_mass_kg, null);
  assert.equal(r.legal_compliance, "NOT_DETERMINED");
  assert.equal(
    r.policy.bounds,
    "observed_interval_rate_extremes_not_confidence",
  );
  assert.equal(
    (await s.forecasts.getForecastRun(out.manifest.id)).output_sha256,
    out.output_sha256,
  );
  for (const format of ["xlsx", "json"]) {
    const a = await s.forecasts.buildForecastExport(out.manifest.id, format),
      b = await s.forecasts.buildForecastExport(out.manifest.id, format);
    assert.deepEqual(a.bytes, b.bytes);
    if (format === "json")
      assert.equal(
        require("node:crypto")
          .createHash("sha256")
          .update(a.bytes)
          .digest("hex"),
        out.output_sha256,
      );
    else {
      const book = new Map(
        require("../src/xlsx.cjs").readWorkbook(Buffer.from(a.bytes)),
      );
      assert.deepEqual(
        [...book.keys()],
        ["Прогноз", "Интервалы", "Происхождение"],
      );
      assert.equal(
        book
          .get("Прогноз")
          .find((row) => row[0] === "Baseline scenario kg (exact)")[1],
        "12/1",
      );
      assert.equal(book.get("Интервалы").length, 5);
      assert.equal(
        book
          .get("Происхождение")
          .find((row) => row[0] === "Forecast JSON SHA-256")[1],
        out.output_sha256,
      );
    }
  }
});
test("time-weighted rate uses real unequal interval durations, not arithmetic mean of rates", async (t) => {
  const s = await open(t),
    x = await forecastFixture(s, "A", ["1", "4", "9"], [1, 2, 3], 12),
    out = await s.forecasts.createForecastRun(x.forecastInput),
    r = out.manifest.result;
  assert.deepEqual(r.rate_kg_per_hour, { numerator: "7", denominator: "3" });
  assert.deepEqual(r.baseline_mass_kg, { numerator: "28", denominator: "1" });
  assert.deepEqual(r.lower_mass_kg, { numerator: "20", denominator: "1" });
  assert.deepEqual(r.upper_mass_kg, { numerator: "32", denominator: "1" });
  assert.equal(r.threshold.reach_status, "already_reached_by_cutoff");
  assert.equal(r.threshold.estimated_reach_at_utc, null);
});
test("known zero remains zero, insufficient history remains null, and a long horizon is unavailable", async (t) => {
  const s = await open(t),
    zero = await forecastFixture(s, "ZERO", ["0", "0", "0"]),
    a = await s.forecasts.createForecastRun(zero.forecastInput);
  assert.deepEqual(a.manifest.result.baseline_mass_kg, {
    numerator: "0",
    denominator: "1",
  });
  assert.equal(
    a.manifest.result.threshold.reach_status,
    "not_reached_in_scenarios",
  );
  const short = await forecastFixture(s, "SHORT", ["1"], [1]),
    b = await s.forecasts.createForecastRun(short.forecastInput);
  assert.equal(b.manifest.result.status, "insufficient_data");
  assert.equal(b.manifest.result.baseline_mass_kg, null);
  assert.ok(b.manifest.result.issues.includes("insufficientHistory"));
  const long = await forecastFixture(s, "LONG", ["1", "2", "3"], [1, 1, 1], 24),
    c = await s.forecasts.createForecastRun(long.forecastInput);
  assert.equal(c.manifest.result.baseline_mass_kg, null);
  assert.ok(c.manifest.result.issues.includes("horizonTooLong"));
});
test("cutoff inside an interval, a gap after the last reading and future cutoffs cannot yield a forecast", async (t) => {
  const s = await open(t),
    x = await forecastFixture(s);
  for (const hour of [2.5, 3.5]) {
    const out = await s.forecasts.createForecastRun({
      ...x.forecastInput,
      as_of: x.at(hour),
    });
    assert.equal(out.manifest.result.baseline_mass_kg, null);
    assert.equal(out.manifest.result.status, "insufficient_data");
  }
  await assert.rejects(
    s.forecasts.createForecastRun({
      ...x.forecastInput,
      as_of: "2099-01-01T00:00:00Z",
    }),
    /invalidCutoff/,
  );
});
test("remediation marks the forecast stale; historical bytes and old Core hash remain exact, new writes require a new Core run", async (t) => {
  const s = await open(t),
    x = await forecastFixture(s),
    out = await s.forecasts.createForecastRun(x.forecastInput),
    bytes = (await s.forecasts.buildForecastExport(out.manifest.id, "xlsx"))
      .bytes;
  await s.remediateRow(
    x.imported.id,
    2,
    "replace",
    "2",
    "Synthetic post-forecast correction",
  );
  assert.equal(
    (await s.forecasts.getForecastRun(out.manifest.id)).source_state,
    "changed_since_snapshot",
  );
  assert.deepEqual(
    (await s.forecasts.buildForecastExport(out.manifest.id, "xlsx")).bytes,
    bytes,
  );
  await assert.rejects(
    s.forecasts.createForecastRun(x.forecastInput),
    /staleRun/,
  );
  assert.equal(
    (await s.core.getCoreRun(x.run.id)).output_sha256,
    x.run.output_sha256,
  );
});
test("foreign limits/extra actor fields rejected; append-only and tampered replay fail closed", async (t) => {
  const s = await open(t),
    x = await forecastFixture(s),
    other = await forecastFixture(s, "B");
  await assert.rejects(
    s.forecasts.createForecastRun({
      ...x.forecastInput,
      limit_revision_id: other.limit.id,
    }),
    /invalidLimit/,
  );
  await assert.rejects(
    s.forecasts.createForecastRun({ ...x.forecastInput, actor: "Director" }),
    /invalidRequest/,
  );
  const out = await s.forecasts.createForecastRun(x.forecastInput);
  assert.deepEqual(s.forecasts.listForecastRuns(other.period.id), []);
  assert.throws(() => s.db.run("DELETE FROM forecast_runs"), /append-only/);
  s.db.run("DROP TRIGGER forecast_runs_no_update");
  const m = structuredClone(out.manifest);
  m.result.baseline_mass_kg.numerator = "999";
  s.db.run(
    "UPDATE forecast_runs SET manifest_json=?,output_sha256=? WHERE id=?",
    [JSON.stringify(m), canonical.sha(m), m.id],
  );
  await assert.rejects(s.forecasts.getForecastRun(m.id), /integrityMismatch/);
});
test("duplicate observations never inflate history; conflicting overlap blocks forecasts", async (t) => {
  const s = await open(t),
    x = await forecastFixture(s);
  const duplicate = await x.importRows([{ value: "1", time: x.at(0.5) }]);
  await x.bind(duplicate, 2, {
    period_id: x.period.id,
    start: x.at(0),
    end: x.at(1),
  });
  let run = await s.core.calculateCore(x.scope),
    out = await s.forecasts.createForecastRun({
      ...x.forecastInput,
      core_run_id: run.id,
    });
  assert.equal(out.manifest.result.interval_count, 3);
  assert.deepEqual(out.manifest.result.baseline_mass_kg, {
    numerator: "12",
    denominator: "1",
  });
  const conflict = await x.importRows([{ value: "99", time: x.at(0.5) }]);
  await x.bind(conflict, 2, {
    period_id: x.period.id,
    start: x.at(0),
    end: x.at(1),
  });
  run = await s.core.calculateCore(x.scope);
  out = await s.forecasts.createForecastRun({
    ...x.forecastInput,
    core_run_id: run.id,
  });
  assert.equal(out.manifest.result.baseline_mass_kg, null);
  assert.ok(out.manifest.result.issues.includes("reviewRequired"));
});
test("upper scenario warning is distinct from baseline, and rejected threshold never yields a reach time", async (t) => {
  const s = await open(t),
    upper = await forecastFixture(s, "UPPER", ["0", "0", "3"]),
    a = await s.forecasts.createForecastRun(upper.forecastInput);
  assert.equal(a.manifest.result.threshold.reach_status, "upper_scenario_only");
  assert.equal(a.manifest.result.threshold.estimated_reach_at_utc, null);
  const x = await forecastFixture(s, "REVIEW"),
    prior = s.core
      .current(x.facility.id)
      .find((r) => r.kind === "review" && r.payload.target_id === x.limit.id);
  await x.revision(
    "review",
    x.limit.id,
    {
      ...prior.payload,
      decision: "rejected",
      reason: "Synthetic review rejection",
    },
    { supersedes_id: prior.id },
  );
  const run = await s.core.calculateCore(x.scope),
    b = await s.forecasts.createForecastRun({
      ...x.forecastInput,
      core_run_id: run.id,
    });
  assert.equal(b.manifest.result.status, "scenario");
  assert.equal(b.manifest.result.threshold.status, "review_required");
  assert.equal(b.manifest.result.threshold.estimated_reach_at_utc, null);
});
test("minimum time span, future-in-period cutoff and oversized/versioned input are checked independently", async (t) => {
  const s = await open(t),
    x = await forecastFixture(s, "A", ["1", "2", "3"], [0.1, 0.1, 0.1], 0.6),
    out = await s.forecasts.createForecastRun(x.forecastInput),
    engine = require("../src/forecast-v1.cjs");
  assert.ok(out.manifest.result.issues.includes("insufficientHistory"));
  const input = structuredClone(out.manifest.result.input_manifest);
  assert.throws(
    () => engine.calculate({ ...input, reference_time: x.at(0.2) }),
    /invalidCutoff/,
  );
  input.run.extra = "x".repeat(8 * 1024 * 1024);
  assert.throws(() => engine.calculate(input), /tooMuchData/);
  assert.throws(
    () => require("../src/forecast.cjs").resolve("future"),
    /unsupportedVersion/,
  );
});
test("SQLite independently rejects a forecast bound to the wrong source", async (t) => {
  const s = await open(t),
    x = await forecastFixture(s),
    other = await forecastFixture(s, "B"),
    out = await s.forecasts.createForecastRun(x.forecastInput);
  const result = s.db.exec(
    "SELECT * FROM forecast_runs WHERE id='" + out.manifest.id + "'",
  )[0];
  const row = Object.fromEntries(
    result.columns.map((k, i) => [k, result.values[0][i]]),
  );
  const m = structuredClone(out.manifest);
  m.id = require("node:crypto").randomUUID();
  m.source_id = other.source.id;
  Object.assign(row, {
    id: m.id,
    source_id: m.source_id,
    manifest_json: JSON.stringify(m),
    output_sha256: canonical.sha(m),
  });
  assert.throws(
    () =>
      s.db.run(
        "INSERT INTO forecast_runs(" +
          Object.keys(row).join(",") +
          ") VALUES(" +
          Object.keys(row)
            .map(() => "?")
            .join(",") +
          ")",
        Object.values(row),
      ),
    /invalid forecast core binding/,
  );
});

test("the newest calculation and forecast follow commits after a workstation clock rollback", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-11-03T17:00:00Z") });
  const store = await open(t), x = await forecastFixture(store);
  const first = await store.forecasts.createForecastRun(x.forecastInput);

  t.mock.timers.setTime(Date.parse("2026-11-01T17:00:00Z"));
  const run = await store.core.calculateCore(x.scope);
  const second = await store.forecasts.createForecastRun({
    ...x.forecastInput, core_run_id: run.id, reason: "Updated synthetic scenario",
  });
  assert.ok(first.manifest.created_at > second.manifest.created_at);
  assert.ok(x.run.created_at > run.created_at);
  assert.deepEqual({
    calculation: store.core.listCoreRuns(x.period.id)[0].id,
    forecast: store.forecasts.listForecastRuns(x.period.id)[0].id,
  }, { calculation: run.id, forecast: second.manifest.id });
  for (const saved of [first, second]) {
    const replay = await store.forecasts.getForecastRun(saved.manifest.id);
    assert.equal(replay.output_sha256, saved.output_sha256);
  }
});
