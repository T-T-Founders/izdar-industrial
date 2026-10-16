"use strict";
const FIXED_AT = "2026-10-01T00:00:00.000Z"; // frozen: fixtures must not depend on the clock
// Regression: currentness of runs, closures, reports, approval packets, finance
// scenarios and forecasts must depend only on what they actually use.
//  - Core snapshot schema 2 pins only review decisions targeting revisions in
//    the run's own manifest; schema-1 runs keep their original definition.
//  - Report content `report-site-v1` pins only the rendered site identity;
//    legacy content (whole facility row) keeps verifying and transitioning.
const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs/promises"),
  os = require("node:os"),
  path = require("node:path"),
  { randomUUID } = require("node:crypto");
const { LocalStore } = require("../src/storage.cjs"),
  { evidence, setup } = require("./helpers/core-fixture.cjs"),
  { financeFixture } = require("./helpers/finance-fixture.cjs"),
  { forecastFixture } = require("./helpers/forecast-fixture.cjs"),
  { reportFixture } = require("./helpers/report-fixture.cjs");
const a = require("../src/accounting.cjs"),
  canonical = require("../src/report-canonical-v1.cjs"),
  coreEngine = require("../src/industrial-accounting-v2.cjs"),
  reportEngine = require("../src/report-package-v1.cjs");

async function open(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-scope-")),
    s = await LocalStore.open(dir);
  t.after(async () => {
    await s.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  return s;
}
function row(s, sql, args) {
  const st = s.db.prepare(sql);
  try {
    st.bind(args);
    return st.step() ? st.getAsObject() : null;
  } finally {
    st.free();
  }
}
function insert(s, table, value) {
  const keys = Object.keys(value);
  s.db.run(
    `INSERT INTO ${table}(${keys.join(",")}) VALUES(${keys.map(() => "?").join(",")})`,
    Object.values(value),
  );
}
const reviewOf = (s, x, target) =>
  s.core
    .current(x.facility.id)
    .find((r) => r.kind === "review" && r.payload.target_id === target.id);
const rereview = (s, x, target, decision) =>
  s.core.createCoreRevision({
    facility_id: x.facility.id,
    kind: "review",
    code: target.id,
    supersedes_id: reviewOf(s, x, target).id,
    payload: {
      target_id: target.id,
      decision,
      reason: "Synthetic later internal decision",
      evidence,
    },
  });
// Reviews of revisions that no earlier run uses: another period, another
// source and an unused method at the same site.
async function unrelatedReviews(s, x, name) {
  const period = await s.accounting.createReportingPeriod({
    facility_id: x.facility.id,
    name: "Unrelated " + name,
    start: "2026-10-02T00:00:00Z",
    end: "2026-10-02T01:00:00Z",
    time_zone: "UTC",
  });
  await x.review(
    await x.revision("period", period.id, {
      period_id: period.id,
      period_type: "custom",
      calendar: "gregorian",
      regulatory_version: "SYNTHETIC",
      evidence,
    }),
  );
  const source = await s.accounting.createEmissionSource({
    facility_id: x.facility.id,
    code: "U" + name,
    name: "Unrelated synthetic source",
  });
  await x.review(
    await x.revision("source", source.id, {
      source_id: source.id,
      category: "II",
      source_type: "stationary",
      owner: "Synthetic operator",
      ...x.validity,
      evidence,
    }),
  );
  await x.review(
    await x.revision("method", "UNUSED" + name, {
      algorithm: "interval-rate-v1",
      reference: "Synthetic unused method",
      evidence,
    }),
  );
}
// Report, packet and finance scenario on the quarter period; a separate
// closed one-hour period with its own run.
async function world(s) {
  const x = await financeFixture(s),
    hour = s.accounting
      .listReportingPeriods(x.facility.id)
      .find((p) => p.name === "One hour");
  await x.bind(
    await x.imported([{ value: "5", time: "2026-10-01T00:30:00Z" }]),
  );
  const hourRun = await s.core.calculateCore({
    ...x.scope,
    period_id: hour.id,
  });
  await s.core.closeCorePeriod({
    period_id: hour.id,
    run_ids: [hourRun.id],
    reason: "Synthetic internal closure",
  });
  const report = await s.reports.createReportRevision(x.input("pek")),
    second = await s.reports.createReportRevision(x.input("fno870"));
  const packet = await s.approvals.createApprovalPacket({
    report_revision_id: report.manifest.id,
    reason: "Synthetic internal packet",
  });
  const scenario = await s.finance.createFinanceScenario(x.scenarioInput);
  const append = (p, decision) =>
    s.approvals.appendApprovalDecision({
      packet_id: p.root.id,
      expected_head_sha256: p.head_sha256,
      decision,
      reason: "Synthetic " + decision,
    });
  return { x, hour, hourRun, report, second, packet, scenario, append };
}

test("new runs pin only reviews of revisions they use; unsupported snapshot definitions are refused", async (t) => {
  const s = await open(t),
    x = await reportFixture(s, "A");
  const m = (await s.core.getCoreRun(x.run.id)).result.input_manifest;
  assert.equal(m.schema_version, 3);
  const used = new Set(
    [m.catalog, m.source_revision, m.period_revision, ...m.methods, ...m.limits, ...m.permits, ...m.permit_heads]
      .filter(Boolean)
      .map((r) => r.id),
  );
  assert.ok(m.reviews.length >= 3);
  assert.ok(m.reviews.every((r) => used.has(r.payload.target_id)));
  // The setup's one-hour period is reviewed but unrelated to this quarter run.
  assert.ok(!m.reviews.some((r) => r.payload.target_id === x.periodRevision.id));
  assert.ok(
    s.core
      .current(x.facility.id)
      .some((r) => r.kind === "review" && r.payload.target_id === x.periodRevision.id),
  );
  for (const version of [0, 4, "2", null])
    assert.throws(() => s.core.snapshot(x.scope, version), /integrityMismatch/);
});

test("unrelated reviews keep earlier closure, report, packet and scenario current; decisions, transitions and closing still work", async (t) => {
  const s = await open(t),
    w = await world(s),
    { x } = w;
  await unrelatedReviews(s, x, "1");
  assert.equal((await s.core.verifyCoreClosure(w.hour.id)).source_state, "unchanged");
  assert.equal((await s.reports.getReportRevision(w.report.manifest.id)).source_state, "unchanged");
  let p = await s.approvals.getApprovalPacket(w.packet.root.id);
  assert.equal(p.source_state, "unchanged");
  p = await w.append(p, "REQUESTED");
  await unrelatedReviews(s, x, "2");
  p = await w.append(p, "REVIEWED_INTERNALLY");
  assert.equal(p.state, "REVIEWED_INTERNALLY");
  assert.equal((await s.finance.getFinanceScenario(w.scenario.manifest.id)).source_state, "unchanged");
  const ready = await s.reports.createReportRevision({
    ...x.input("fno870"),
    supersedes_id: w.second.manifest.id,
    approval_state: "READY_FOR_SPECIALIST_REVIEW",
    evidence,
    reason: "Synthetic request after unrelated review",
  });
  assert.equal(ready.manifest.result.content_sha256, w.second.manifest.result.content_sha256);
  // The run calculated before the unrelated reviews still closes its period.
  const closure = await s.core.closeCorePeriod({
    period_id: x.period.id,
    run_ids: [x.run.id],
    reason: "Synthetic internal closure after unrelated review",
  });
  await unrelatedReviews(s, x, "3");
  const state = await s.core.verifyCoreClosure(x.period.id);
  assert.equal(state.source_state, "unchanged");
  assert.equal(state.output_sha256, closure.output_sha256);
  assert.equal((await s.core.getCoreRun(x.run.id)).output_sha256, x.run.output_sha256);
});

for (const change of ["first review of the pinned catalog", "superseded source review"])
  test(`related review (${change}) is still detected everywhere`, async (t) => {
    const s = await open(t),
      w = await world(s),
      { x } = w,
      before = (await s.approvals.buildApprovalExport(w.packet.root.id)).bytes;
    if (change.startsWith("first")) await x.review(x.catalog);
    else await rereview(s, x, x.sourceRevision, "internally_reviewed");
    assert.equal((await s.core.verifyCoreClosure(w.hour.id)).source_state, "changed_since_closure");
    assert.equal((await s.reports.getReportRevision(w.report.manifest.id)).source_state, "changed_since_snapshot");
    const p = await s.approvals.getApprovalPacket(w.packet.root.id);
    assert.equal(p.source_state, "changed_since_snapshot");
    await assert.rejects(w.append(p, "REQUESTED"), /staleReport/);
    assert.deepEqual((await s.approvals.buildApprovalExport(p.root.id)).bytes, before);
    assert.equal((await s.finance.getFinanceScenario(w.scenario.manifest.id)).source_state, "changed_since_snapshot");
    await assert.rejects(
      s.reports.createReportRevision({
        ...x.input("fno870"),
        supersedes_id: w.second.manifest.id,
        approval_state: "READY_FOR_SPECIALIST_REVIEW",
        evidence,
        reason: "Synthetic stale request",
      }),
      /invalidTransition/,
    );
    await assert.rejects(
      s.core.closeCorePeriod({ period_id: x.period.id, run_ids: [x.run.id], reason: "Stale" }),
      /staleRun/,
    );
    const fresh = await s.core.calculateCore(x.scope);
    assert.ok(
      fresh.result.input_manifest.reviews.some(
        (r) => r.payload.target_id === (change.startsWith("first") ? x.catalog.id : x.sourceRevision.id),
      ),
    );
  });

for (const change of ["unrelated", "related"])
  test(`forecast currentness: ${change} review`, async (t) => {
    const s = await open(t),
      x = await forecastFixture(s),
      out = await s.forecasts.createForecastRun(x.forecastInput);
    if (change === "unrelated") await unrelatedReviews(s, x, "F");
    else await rereview(s, x, x.limit, "pending");
    const state = change === "unrelated" ? "unchanged" : "changed_since_snapshot";
    assert.equal((await s.forecasts.getForecastRun(out.manifest.id)).source_state, state);
    if (change === "unrelated") {
      const again = await s.forecasts.createForecastRun(x.forecastInput);
      assert.equal(again.manifest.core_run_sha256, x.run.output_sha256);
    } else await assert.rejects(s.forecasts.createForecastRun(x.forecastInput), /staleRun/);
  });

test("QC limits, reporting offset and remembered intake layouts do not enter reports or block review steps", async (t) => {
  const s = await open(t),
    x = await reportFixture(s, "A"),
    draft = await s.reports.createReportRevision(x.input("pek"));
  const content = draft.manifest.result.input_manifest;
  assert.equal(content.site_projection_version, "report-site-v1");
  assert.deepEqual(Object.keys(content.facility).sort(), ["code", "id", "name", "organization_id"]);
  assert.deepEqual(content.facility, {
    id: x.facility.id,
    organization_id: x.facility.organization_id,
    code: "A",
    name: "Synthetic plant",
  });
  await s.setFacilityLimits(x.facility.id, [{ indicator: "SO2", max_kg_per_observation: 50 }]);
  await s.setReportingOffset(x.facility.id, 360);
  const bytes = Buffer.from(
    "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\nU1,A,S9,2026-10-01T01:00:00Z,CO2,1,kg,raw\n",
  );
  await s.importMapped(x.facility.id, "unrelated.csv", bytes, s.previewIntake(x.facility.id, "unrelated.csv", bytes).mapping);
  const site = row(s, "SELECT * FROM facilities WHERE id=?", [x.facility.id]);
  assert.ok(site.limit_profile_json && site.intake_mapping_json && site.reporting_utc_offset_minutes === 360);
  assert.equal((await s.reports.getReportRevision(draft.manifest.id)).source_state, "unchanged");
  const ready = await s.reports.createReportRevision({
    ...x.input("pek"),
    supersedes_id: draft.manifest.id,
    approval_state: "READY_FOR_SPECIALIST_REVIEW",
    evidence,
    reason: "Synthetic request after site settings change",
  });
  await s.setFacilityLimits(x.facility.id, [{ indicator: "SO2", max_kg_per_observation: 75 }]);
  const reviewed = await s.reports.createReportRevision({
    ...x.input("pek"),
    supersedes_id: ready.manifest.id,
    approval_state: "REVIEWED_INTERNALLY",
    evidence,
    reason: "Synthetic internal review after another site change",
  });
  assert.equal(reviewed.manifest.result.content_sha256, draft.manifest.result.content_sha256);
  const packet = await s.approvals.createApprovalPacket({
    report_revision_id: reviewed.manifest.id,
    reason: "Synthetic packet",
  });
  await s.setReportingOffset(x.facility.id, 300);
  const p = await s.approvals.appendApprovalDecision({
    packet_id: packet.root.id,
    expected_head_sha256: packet.head_sha256,
    decision: "REQUESTED",
    reason: "Synthetic request",
  });
  assert.equal(p.state, "REQUESTED");
  const json = Buffer.from((await s.reports.buildReportExport(reviewed.manifest.id, "json")).bytes).toString("utf8");
  const exported = Buffer.from((await s.approvals.buildApprovalExport(packet.root.id)).bytes).toString("utf8");
  for (const leaked of ["limit_profile_json", "intake_mapping_json", "reporting_utc_offset_minutes"])
    for (const text of [json, JSON.stringify(packet.root), exported]) assert.ok(!text.includes(leaked), leaked);
});

// Previous definitions, restated independently of the new code: schema-1 runs
// pinned every current review of the site; report content embedded the whole
// facility and organization rows and had no site projection version.
async function legacyRun(s, scope) {
  const facility = s.accounting.source(scope.source_id).facility_id;
  const manifest = {
    ...s.core.snapshot(scope, 2),
    schema_version: 1,
    reviews: s.core.current(facility).filter((r) => r.kind === "review"),
  };
  assert.equal(a.recordHash(manifest), a.recordHash(s.core.snapshot(scope, 1)));
  const result = coreEngine.calculate(manifest),
    entry = {
      id: randomUUID(),
      actor: os.userInfo().username,
      created_at: FIXED_AT,
      facility_id: facility,
      source_id: scope.source_id,
      period_id: scope.period_id,
      catalog_revision_id: scope.catalog_revision_id,
      algorithm_version: coreEngine.VERSION,
      parameter_sha256: result.parameter_sha256,
      input_sha256: result.input_sha256,
      output_sha256: a.recordHash(result),
      result_json: JSON.stringify(result),
    };
  await s._mutate(() => insert(s, "core_runs", entry));
  return entry;
}
async function legacyReport(s, input) {
  const attribution = { id: randomUUID(), actor: os.userInfo().username, created_at: FIXED_AT };
  const { manifest } = s.reports.makeDraft({ input, attribution }),
    { site_projection_version, ...content } = manifest.result.input_manifest;
  assert.equal(site_projection_version, "report-site-v1");
  content.facility = row(s, "SELECT * FROM facilities WHERE id=?", [manifest.facility_id]);
  content.organization = row(s, "SELECT * FROM organizations WHERE id=?", [content.facility.organization_id]);
  manifest.result = reportEngine.build(content);
  const output_sha256 = canonical.sha(manifest),
    { result, review_decision, reason, ...fields } = manifest;
  void result;
  void review_decision;
  void reason;
  await s._mutate(() =>
    insert(s, "report_revisions", { ...fields, manifest_json: JSON.stringify(manifest), output_sha256 }),
  );
  return { manifest, output_sha256 };
}

test("schema-1 runs keep verifying and are judged with their original all-reviews definition", async (t) => {
  const s = await open(t),
    x = await financeFixture(s),
    legacy = await legacyRun(s, x.scope);
  const replay = await s.core.getCoreRun(legacy.id);
  assert.equal(replay.output_sha256, legacy.output_sha256);
  assert.equal(replay.result.input_manifest.schema_version, 1);
  const report = await s.reports.createReportRevision({ ...x.input("pek"), run_ids: [legacy.id] });
  assert.equal(report.manifest.result.input_manifest.runs[0].source_state, "unchanged");
  const scenario = await s.finance.createFinanceScenario({
    ...x.scenarioInput,
    bindings: [{ run_id: legacy.id, rule_revision_id: x.rule.manifest.id }],
  });
  assert.equal((await s.finance.getFinanceScenario(scenario.manifest.id)).source_state, "unchanged");
  const closure = await s.core.closeCorePeriod({ period_id: x.period.id, run_ids: [legacy.id], reason: "Legacy run" });
  assert.equal((await s.core.verifyCoreClosure(x.period.id)).source_state, "unchanged");
  await unrelatedReviews(s, x, "L");
  // Exactly as before this change: schema 1 fingerprinted every site review.
  const state = await s.core.verifyCoreClosure(x.period.id);
  assert.equal(state.source_state, "changed_since_closure");
  assert.equal(state.historical_replay, "verified");
  assert.equal(state.output_sha256, closure.output_sha256);
  assert.equal((await s.reports.getReportRevision(report.manifest.id)).source_state, "changed_since_snapshot");
  assert.equal((await s.finance.getFinanceScenario(scenario.manifest.id)).source_state, "changed_since_snapshot");
  assert.equal((await s.core.getCoreRun(legacy.id)).output_sha256, legacy.output_sha256);
  // The schema-2 run of the same stream is unaffected by the same reviews.
  const current = await s.reports.createReportRevision({
    ...x.input("pek"),
    supersedes_id: report.manifest.id,
  });
  assert.equal(current.manifest.result.input_manifest.runs[0].source_state, "unchanged");
});

test("whole-row report revisions keep verifying, transition as before and hand over to the site projection", async (t) => {
  const s = await open(t),
    x = await reportFixture(s, "A"),
    legacy = await legacyReport(s, x.input("pek"));
  assert.ok(Object.hasOwn(legacy.manifest.result.input_manifest.facility, "limit_profile_json"));
  const opened = await s.reports.getReportRevision(legacy.manifest.id);
  assert.equal(opened.output_sha256, legacy.output_sha256);
  assert.equal(opened.source_state, "unchanged");
  assert.deepEqual(
    Buffer.from((await s.reports.buildReportExport(legacy.manifest.id, "json")).bytes),
    Buffer.from(canonical.bytes(legacy.manifest)),
  );
  const ready = await s.reports.createReportRevision({
    ...x.input("pek"),
    supersedes_id: legacy.manifest.id,
    approval_state: "READY_FOR_SPECIALIST_REVIEW",
    evidence,
    reason: "Synthetic request on legacy draft",
  });
  const content = ready.manifest.result.input_manifest;
  assert.equal(content.site_projection_version, undefined);
  assert.deepEqual(content.facility, legacy.manifest.result.input_manifest.facility);
  assert.equal(ready.manifest.result.content_sha256, legacy.manifest.result.content_sha256);
  const packet = await s.approvals.createApprovalPacket({ report_revision_id: ready.manifest.id, reason: "Legacy packet" });
  await s.setFacilityLimits(x.facility.id, [{ indicator: "SO2", max_kg_per_observation: 50 }]);
  // Currentness never depended on the facility row; decisions continue.
  const p = await s.approvals.appendApprovalDecision({
    packet_id: packet.root.id,
    expected_head_sha256: packet.head_sha256,
    decision: "REQUESTED",
    reason: "Synthetic request",
  });
  assert.equal(p.state, "REQUESTED");
  // A legacy chain still compares its own whole-row content, as before.
  await assert.rejects(
    s.reports.createReportRevision({
      ...x.input("pek"),
      supersedes_id: ready.manifest.id,
      approval_state: "REVIEWED_INTERNALLY",
      evidence,
      reason: "Synthetic review after site change",
    }),
    /invalidTransition/,
  );
  const successor = await s.reports.createReportRevision({ ...x.input("pek"), supersedes_id: ready.manifest.id });
  assert.equal(successor.manifest.result.input_manifest.site_projection_version, "report-site-v1");
  await s.setReportingOffset(x.facility.id, 360);
  const next = await s.reports.createReportRevision({
    ...x.input("pek"),
    supersedes_id: successor.manifest.id,
    approval_state: "READY_FOR_SPECIALIST_REVIEW",
    evidence,
    reason: "Synthetic request on projected draft",
  });
  assert.equal(next.manifest.version, 4);
  for (const id of [legacy.manifest.id, ready.manifest.id, next.manifest.id])
    assert.ok((await s.reports.getReportRevision(id)).output_sha256);
  assert.equal((await s.approvals.getApprovalPacket(packet.root.id)).source_state, "superseded_report");
});

// Snapshot schema 2 pins only the coverage mappings (legacy_allocations) of rows
// the run's own facts use. One import holds the run's row, a row of another
// source and a second row of the same source; only the run's row may matter.
test("coverage mappings of unused rows keep the run, report, scenario and closure current; a conflicting allocation of a used row still blocks", async (t) => {
  const s = await open(t),
    x = await setup(s, "A", "interval-mass-v1");
  const quarter = await s.accounting.createReportingPeriod({
    facility_id: x.facility.id,
    name: "Synthetic Q3",
    time_zone: "UTC",
    start: "2026-07-01T00:00:00Z",
    end: "2026-10-01T00:00:00Z",
  });
  await x.review(
    await x.revision("period", quarter.id, {
      period_id: quarter.id,
      period_type: "quarter",
      calendar: "gregorian",
      regulatory_version: "SYNTHETIC-NOT-CERTIFIED",
      evidence,
    }),
  );
  const other = await s.accounting.createEmissionSource({
    facility_id: x.facility.id,
    code: "S2",
    name: "Unrelated synthetic source",
  });
  const mixed = await s.importCsv(
    x.facility.id,
    "mixed.csv",
    Buffer.from(
      "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n" +
        "M1,A,S1,2026-08-02T00:00:00Z,SO2,7,kg,raw\n" + // row 2: the run's fact
        "M2,A,S2,2026-08-02T00:00:00Z,SO2,8,kg,raw\n" + // row 3: another source
        "M3,A,S1,2026-08-03T00:00:00Z,SO2,9,kg,raw\n", // row 4: same source, unused
    ),
  );
  const fact = await x.bind(mixed, 2, {
    period_id: quarter.id,
    start: quarter.start_original,
    end: quarter.end_original,
  });
  const scope = { ...x.scope, period_id: quarter.id },
    run = await s.core.calculateCore(scope);
  assert.equal(run.result.status, "complete");
  assert.deepEqual(run.result.input_manifest.legacy_allocations, []);
  const report = await s.reports.createReportRevision({
    facility_id: x.facility.id,
    period_id: quarter.id,
    report_type: "pek",
    run_ids: [run.id],
    manual_entries: [],
    reason: "Synthetic internal review package",
  });
  const rule = await s.finance.createFinanceRule({
    facility_id: x.facility.id,
    code: "ASSUMPTION",
    source_id: x.source.id,
    catalog_revision_id: x.catalog.id,
    jurisdiction: "KZ",
    effective_from: quarter.start_original,
    effective_to: quarter.end_original,
    basis: "MRP_per_t",
    rate: "2.5",
    mrp_kzt: "4000",
    multiplier: "1.2",
    reason: "Synthetic assumption, not a legal rate",
    evidence,
  });
  const scenario = await s.finance.createFinanceScenario({
    facility_id: x.facility.id,
    period_id: quarter.id,
    bindings: [{ run_id: run.id, rule_revision_id: rule.manifest.id }],
    rounding: { places: 2, mode: "HALF_UP" },
    reason: "Synthetic scenario, not a tax payment",
  });
  const expectState = async (current) => {
    const snapshotState = current ? "unchanged" : "changed_since_snapshot";
    assert.equal(s.core.isCurrentRun(s.core.readRun(run.id)), current);
    assert.equal((await s.reports.getReportRevision(report.manifest.id)).source_state, snapshotState);
    assert.equal((await s.finance.getFinanceScenario(scenario.manifest.id)).source_state, snapshotState);
  };
  // Another source's row of the same import, mapped into the same quarter.
  await s.accounting.createPeriodMeasurement({
    source_id: other.id,
    period_id: quarter.id,
    import_id: mixed.id,
    row_number: 3,
    fact_type: "interval_mass",
    start: "2026-08-02T00:00:00Z",
    end: "2026-08-03T00:00:00Z",
    reason: "Synthetic coverage mapping of another source",
  });
  await expectState(true);
  const closure = await s.core.closeCorePeriod({
    period_id: quarter.id,
    run_ids: [run.id],
    reason: "Synthetic internal closure",
  });
  // After closure: an unused row of the same source mapped into a new, open period.
  const august = await s.accounting.createReportingPeriod({
    facility_id: x.facility.id,
    name: "Synthetic August",
    time_zone: "UTC",
    start: "2026-08-01T00:00:00Z",
    end: "2026-09-01T00:00:00Z",
  });
  await s.accounting.createPeriodMeasurement({
    source_id: x.source.id,
    period_id: august.id,
    import_id: mixed.id,
    row_number: 4,
    fact_type: "instantaneous",
    reason: "Synthetic coverage mapping into another period",
  });
  await expectState(true);
  let state = await s.core.verifyCoreClosure(quarter.id);
  assert.equal(state.source_state, "unchanged");
  assert.equal(state.output_sha256, closure.output_sha256);
  // The run's own row allocated to another period is a conflicting allocation.
  await s.accounting.createPeriodMeasurement({
    source_id: x.source.id,
    period_id: august.id,
    import_id: mixed.id,
    row_number: 2,
    fact_type: "instantaneous",
    reason: "Synthetic conflicting allocation",
  });
  await expectState(false);
  state = await s.core.verifyCoreClosure(quarter.id);
  assert.equal(state.source_state, "changed_since_closure");
  assert.equal(state.historical_replay, "verified");
  assert.equal(state.output_sha256, closure.output_sha256);
  const now = s.core.snapshot(scope);
  assert.deepEqual(now.blocked, [{ code: "conflicting_allocation", fact_ids: [fact.id] }]);
  assert.deepEqual(now.legacy_allocations.map((l) => l.row_number), [2]);
  // Schema 1 keeps its recorded definition: every mapping of the import counts.
  assert.deepEqual(s.core.snapshot(scope, 1).legacy_allocations.map((l) => l.row_number).sort(), [2, 3, 4]);
  // Historical results never change.
  assert.equal((await s.core.getCoreRun(run.id)).output_sha256, run.output_sha256);
});
