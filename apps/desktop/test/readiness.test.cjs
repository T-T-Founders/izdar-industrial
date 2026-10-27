"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs/promises"),
  os = require("node:os"),
  path = require("node:path");
const { LocalStore } = require("../src/storage.cjs"),
  { setup, evidence } = require("./helpers/core-fixture.cjs");
const { ImportWorker } = require("../src/import-worker.cjs"),
  { rawRun } = require("./helpers/import-guards.cjs");
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "readiness-")),
    s = await LocalStore.open(dir);
  t.after(async () => {
    await s.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const x = await setup(s, "READY", "interval-mass-v1", "kg");
  await x.review(x.catalog);
  return { s, x, dir };
}
const opts = (s, x) => s.readiness.options(x.facility.id);
const input = (x) => ({
  period_id: x.period.id,
  expectations: [{ source_id: x.source.id, catalog_revision_id: x.catalog.id }],
  reason: "Synthetic technical period assessment",
});
const query = (s, x, id, section = "reasons", page = 0) =>
  s.readiness.detail(x.facility.id, id, section, page);
async function prepare(s, x, rows = [{ value: "2" }]) {
  const r = await x.imported(rows);
  const stream = JSON.stringify(["S1", "SO2", "mass", "kg"]);
  await s.monitor.save(
    x.facility.id,
    stream,
    null,
    { interval_minutes: 60, maximum: null, unit: "kg", change_percent: null },
    "Synthetic sampling schedule",
  );
  await scan(s, x);
  return r;
}
const scan = (s, x) =>
  s.issues.scan(
    x.facility.id,
    { start: x.period.start_utc, end: x.period.end_utc },
    s.issues.list(x.facility.id, {
      search: "",
      source: "",
      substance: "",
      status: "",
      severity: "",
      category: "",
      basis: "",
      presence: "",
      start: null,
      end: null,
      page: 0,
    }).scan?.hash ?? null,
  );
const assess = (s, x) =>
  s.readiness.assess(x.facility.id, input(x), opts(s, x).head);
const proposal = (x, r, extra = {}) => ({
  import_id: r.id,
  row_number: 2,
  source_id: x.source.id,
  catalog_revision_id: x.catalog.id,
  method_revision_id: x.method.id,
  start: x.period.start_utc,
  end: x.period.end_utc,
  evidence,
  uncertainty: "Synthetic interval evidence; uncertainty not evaluated",
  reason: "Explicit synthetic interval mass interpretation",
  ...extra,
});
async function propose(s, x, id, p) {
  return s.readiness.propose(x.facility.id, id, query(s, x, id).head, p);
}
async function accept(s, x, id, ids) {
  return s.readiness.accept(
    x.facility.id,
    id,
    query(s, x, id).head,
    ids,
    "Reviewed values, units and explicit interval evidence",
  );
}
async function draft(s, x, id, accepted) {
  return s.readiness.createDraft(
    x.facility.id,
    id,
    query(s, x, id).head,
    accepted,
    {
      confirmed: true,
      reason: "Explicit internal accounting draft; no regulatory approval",
    },
  );
}

test("readiness is explicit, facility-scoped, reproducible and read-only on browse", async (t) => {
  const { s, x } = await fixture(t);
  assert.equal(s.readiness.list(x.facility.id, 0).count, 0);
  const r = await prepare(s, x),
    one = await assess(s, x),
    d = query(s, x, one.id);
  assert.equal(d.outcome, "ready");
  assert.equal(d.legal_compliance, "NOT_DETERMINED");
  assert.equal(d.stale, false);
  assert.equal(
    query(s, x, one.id, "observations").rows[0].source_sha256,
    r.dataset.sha256,
  );
  const changes = s.db.all("SELECT total_changes() n")[0].n;
  query(s, x, one.id, "sources");
  s.readiness.list(x.facility.id, 0);
  assert.equal(s.db.all("SELECT total_changes() n")[0].n, changes);
  const o = await s.addOrganization("Other"),
    f = await s.addFacility(o.id, "OTHER", "Other");
  assert.throws(
    () => s.readiness.detail(f.id, one.id, "reasons", 0),
    /notFound/,
  );
  assert.throws(
    () => s.readiness.assess(f.id, input(x), null),
    /facilityMismatch/,
  );
  assert.equal(s.readiness.list(f.id, 0).count, 0);
  assert.equal(s.getImport(r.id).dataset.sha256, r.dataset.sha256);
  assert.equal(s.verifyImport(r.id).status, "verified");
});
test("projected readiness reads match full replay, preserve selected bindings and never retain other snapshot payloads", async (t) => {
  const { s, x } = await fixture(t), r = await prepare(s, x);
  const older = await assess(s, x), p = await propose(s, x, older.id, proposal(x, r));
  const accepted = await accept(s, x, older.id, [p.id]);
  await draft(s, x, older.id, accepted.id);
  const newer = await assess(s, x), facility = x.facility.id;
  const before = s.db.all("SELECT total_changes() n")[0].n;
  const full = s.readiness.state(facility), selected = s.readiness.state(facility, older.id),
    summaries = s.readiness.state(facility, null), fp = s.readiness.basis(facility).fingerprint;
  assert.equal(full.rows.length, selected.rows.length);
  assert.equal(full.head, summaries.head);
  for (const row of full.rows) {
    if (row.kind === "assessment") {
      assert.deepEqual(s.readiness.summary(summaries.byId.get(row.id), fp), s.readiness.summary(row, fp));
      assert.equal(summaries.byId.get(row.id).payload, undefined);
      assert.equal(summaries.byId.get(row.id).payload_json, undefined);
    } else {
      assert.deepEqual(selected.byId.get(row.id), row);
      assert.deepEqual(summaries.byId.get(row.id), row);
    }
  }
  assert.deepEqual(selected.byId.get(older.id), full.byId.get(older.id));
  assert.equal(selected.byId.get(newer.id).payload, undefined);
  const optimized = query(s, x, older.id, "history");
  const originalState = s.readiness.state.bind(s.readiness);
  s.readiness.state = f => originalState(f); // Reference full replay; no production cache.
  try {
    assert.deepEqual(query(s, x, older.id, "history"), optimized);
    assert.deepEqual(s.readiness.list(facility, 0).rows,
      full.rows.filter(e => e.kind === "assessment").reverse().map(e => s.readiness.summary(e, fp)));
  } finally { s.readiness.state = originalState; }
  assert.equal(s.db.all("SELECT total_changes() n")[0].n, before);
  assert.equal(s.verifyImport(r.id).status, "verified");
});
test("summary and selected reads replay unselected historical assessments even with a consistently rehashed chain", async (t) => {
  const { s, x } = await fixture(t);
  await prepare(s, x);
  const older = await assess(s, x), newer = await assess(s, x), facility = x.facility.id;
  const rows = s.db.all("SELECT * FROM readiness_events WHERE facility_id=? ORDER BY sequence", [facility]);
  const canonical = require("../src/rules/canonical.cjs").canonicalJson;
  const payload = JSON.parse(rows[0].payload_json);
  payload.result.outcome = "blocked"; // Model says ready; hashing alone cannot catch a forged replay result.
  rows[0].payload_json = canonical(payload);
  s.db.run("DROP TRIGGER readiness_no_update");
  s.db.run("DROP TRIGGER readiness_head_forward");
  try {
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (i) row.previous_hash = rows[i - 1].hash;
      row.hash = require("../src/issues.cjs").digest(Object.fromEntries(Object.entries(row).filter(([k]) => k !== "hash")));
      s.db.run("UPDATE readiness_events SET payload_json=?,previous_hash=?,hash=? WHERE id=?",
        [row.payload_json, row.previous_hash, row.hash, row.id]);
    }
    s.db.run("UPDATE readiness_heads SET hash=? WHERE facility_id=?", [rows.at(-1).hash, facility]);
  } finally {
    const { OBJECTS } = require("../src/readiness-schema-v23.cjs");
    s.db.run(OBJECTS.readiness_no_update);
    s.db.run(OBJECTS.readiness_head_forward);
  }
  assert.notEqual(older.id, newer.id);
  assert.throws(() => s.readiness.list(facility, 0), /integrity/);
  assert.throws(() => query(s, x, newer.id), /integrity/);
});
test("four outcomes explain missing schedules, observations, gaps, validation and duplicate evidence", async (t) => {
  const { s, x } = await fixture(t);
  let a = await assess(s, x);
  assert.equal(query(s, x, a.id).outcome, "insufficient");
  assert.ok(query(s, x, a.id).rows.some((r) => r.code === "no_observations"));
  await prepare(s, x, [
    { value: "2", time: "2026-10-01T00:00:00Z" },
    { value: "3", time: "2026-10-01T00:00:00Z" },
  ]);
  a = await assess(s, x);
  assert.equal(query(s, x, a.id).outcome, "blocked");
  assert.ok(
    query(s, x, a.id).rows.some((r) =>
      r.details?.includes("duplicate_observation"),
    ),
  );
});
test("explicit bindings require acceptance and confirmation; existing Core performs the atomic calculation", async (t) => {
  const { s, x } = await fixture(t),
    r = await prepare(s, x),
    a = await assess(s, x),
    p = await propose(s, x, a.id, proposal(x, r));
  assert.equal(s.core.listCoreFacts(x.scope).length, 0);
  const accepted = await accept(s, x, a.id, [p.id]);
  assert.equal(s.core.listCoreFacts(x.scope).length, 0);
  assert.throws(
    () =>
      s.readiness.createDraft(
        x.facility.id,
        a.id,
        query(s, x, a.id).head,
        accepted.id,
        { confirmed: false, reason: "Not confirmed" },
      ),
    /invalidRequest/,
  );
  const result = await draft(s, x, a.id, accepted.id);
  assert.equal(result.facts.length, 1);
  assert.equal(result.runs[0].status, "complete");
  assert.equal(result.runs[0].mass, "2");
  assert.equal(
    (await s.core.getCoreRun(result.runs[0].id)).result.accounted_mass_display,
    "2",
  );
  assert.equal(s.core.getCorePeriodState(x.period.id).status, "open");
  assert.equal(query(s, x, a.id).stale, true);
  await assert.rejects(
    draft(s, x, a.id, accepted.id),
    /staleAssessment|alreadyUsed/,
  );
  assert.equal(s.core.listCoreFacts(x.scope).length, 1);
  assert.equal(s.getImport(r.id).dataset.sha256, r.dataset.sha256);
});
test("a correction, issue decision, configuration or profile mapping state makes old assessments stale without changing them", async (t) => {
  const { s, x } = await fixture(t),
    r = await prepare(s, x),
    a = await assess(s, x),
    saved = query(s, x, a.id, "observations");
  await s.remediateRow(
    r.id,
    2,
    "replace",
    "3",
    "Synthetic original evidence checked",
  );
  assert.equal(query(s, x, a.id).stale, true);
  assert.equal(
    query(s, x, a.id, "observations").rows[0].value,
    saved.rows[0].value,
  );
  await assert.rejects(propose(s, x, a.id, proposal(x, r)), /staleAssessment/);
  await scan(s, x);
  const b = await assess(s, x);
  assert.equal(query(s, x, b.id).stale, false);
  await s.monitor.save(
    x.facility.id,
    JSON.stringify(["S1", "SO2", "mass", "kg"]),
    s.monitor
      .history(x.facility.id, JSON.stringify(["S1", "SO2", "mass", "kg"]))
      .at(-1).hash,
    { interval_minutes: 60, maximum: "4", unit: "kg", change_percent: null },
    "Synthetic threshold revision",
  );
  assert.equal(query(s, x, b.id).stale, true);
  assert.equal(s.auditTrail(x.facility.id).length, 1);
});
test("UTC half-open boundaries preserve explicit period timezone and never guess local time", async (t) => {
  const { s, x } = await fixture(t);
  await prepare(s, x, [
    { value: "2", time: "2026-10-01T00:00:00Z" },
    { value: "3", time: "2026-10-01T01:00:00Z" },
  ]);
  const a = await assess(s, x),
    rows = query(s, x, a.id, "observations");
  assert.equal(rows.count, 1);
  assert.equal(rows.rows[0].value, "2");
  const p = await s.accounting.createReportingPeriod({
    facility_id: x.facility.id,
    name: "Almaty same hour",
    start: "2026-10-01T05:00:00+05:00",
    end: "2026-10-01T06:00:00+05:00",
    time_zone: "Asia/Almaty",
  });
  const b = await s.readiness.assess(
    x.facility.id,
    { ...input(x), period_id: p.id },
    opts(s, x).head,
  );
  assert.equal(query(s, x, b.id).period.time_zone, "Asia/Almaty");
  assert.equal(query(s, x, b.id, "observations").count, 1);
  assert.throws(
    () =>
      s.accounting.createReportingPeriod({
        facility_id: x.facility.id,
        name: "Wrong offset",
        start: "2026-10-01T05:00:00Z",
        end: "2026-10-01T06:00:00Z",
        time_zone: "Asia/Almaty",
      }),
    /zoneMismatch/,
  );
});
test("no concentration/rate inference, censored values, signed zero conversion or guessed semantic evidence", async (t) => {
  const { s, x } = await fixture(t),
    r = await prepare(s, x),
    a = await assess(s, x);
  await assert.rejects(
    propose(s, x, a.id, proposal(x, r, { start: "2026-09-30T23:00:00Z" })),
    /invalidRequest/,
  );
  await assert.rejects(
    propose(
      s,
      x,
      a.id,
      proposal(x, r, {
        evidence: { reference: "Missing digest", sha256: "bad" },
      }),
    ),
    /invalidRequest/,
  );
  await assert.rejects(
    propose(s, x, a.id, proposal(x, r, { method_revision_id: x.catalog.id })),
    /ineligibleBinding/,
  );
  const model = require("../src/readiness-v1.cjs"),
    event = s.readiness.state(x.facility.id).byId.get(a.id),
    copy = structuredClone(event.payload.input);
  copy.observations[0].value = "-0";
  assert.ok(
    model
      .evaluate(copy)
      .bindings[0].reasons.includes("core_quantity_unsupported"),
  );
  for (const unit of ["g/s", "mg/m3"]) {
    copy.observations[0].value = "1";
    copy.observations[0].unit = unit;
    assert.equal(model.evaluate(copy).bindings[0].eligible, false);
  }
});
test("CAS, immutable guards, injected failures and ledger tail removal fail closed", async (t) => {
  const { s, x } = await fixture(t),
    r = await prepare(s, x),
    a = await assess(s, x),
    old = query(s, x, a.id).head,
    p = await propose(s, x, a.id, proposal(x, r));
  await assert.rejects(
    s.readiness.accept(x.facility.id, a.id, old, [p.id], "Stale approval"),
    /staleWrite/,
  );
  for (const sql of [
    "DELETE FROM readiness_events",
    "UPDATE readiness_events SET reason=reason",
    "DELETE FROM readiness_heads",
    "UPDATE readiness_heads SET sequence=sequence-1",
  ])
    assert.throws(() => s.db.run(sql), /append-only|head/);
  const accepted = await accept(s, x, a.id, [p.id]),
    before = s.readiness.state(x.facility.id).head;
  s.db.run(
    "CREATE TRIGGER synthetic_draft_failure BEFORE INSERT ON readiness_events WHEN NEW.kind='draft' BEGIN SELECT RAISE(ABORT,'synthetic rollback'); END",
  );
  await assert.rejects(draft(s, x, a.id, accepted.id), /synthetic rollback/);
  assert.equal(s.core.listCoreFacts(x.scope).length, 0);
  assert.equal(s.core.listCoreRuns(x.period.id).length, 0);
  assert.equal(s.readiness.state(x.facility.id).head, before);
  s.db.run("DROP TRIGGER synthetic_draft_failure");
  await draft(s, x, a.id, accepted.id);
  s.db.run("DROP TRIGGER readiness_no_delete");
  s.db.run(
    "DELETE FROM readiness_events WHERE sequence=(SELECT max(sequence) FROM readiness_events)",
  );
  s.db.run(
    require("../src/readiness-schema-v23.cjs").OBJECTS.readiness_no_delete,
  );
  assert.throws(() => s.readiness.list(x.facility.id, 0), /integrity/);
});
test("all evidence pages remain reachable, including more than 150 measurements; worker uses controlled operations", async (t) => {
  const { s, x } = await fixture(t);
  await prepare(
    s,
    x,
    Array.from({ length: 160 }, (_, i) => ({
      id: "P" + i,
      value: "2",
      time: new Date(Date.UTC(2026, 9, 1) + i * 20000).toISOString(),
    })),
  );
  const a = await assess(s, x),
    ids = [];
  for (let page = 0; page < 7; page++)
    ids.push(
      ...query(s, x, a.id, "observations", page).rows.map(
        (r) => r.observation_id,
      ),
    );
  assert.equal(ids.length, 160);
  assert.equal(new Set(ids).size, 160);
  assert.equal(query(s, x, a.id, "observations", 999).page, 6);
  const worker = new ImportWorker(s);
  t.after(() => worker.close());
  assert.equal(
    (await worker.run("readiness.list", [x.facility.id, 0])).count,
    1,
  );
  assert.equal(
    (await worker.run("readiness.detail", [x.facility.id, a.id, "coverage", 0]))
      .rows[0].observations,
    160,
  );
});

test("attention from gaps is separate from technical errors, and an issue decision stales prior assessments", async (t) => {
  const { s, x } = await fixture(t),
    r = await prepare(s, x),
    key = JSON.stringify(["S1", "SO2", "mass", "kg"]);
  await s.monitor.save(
    x.facility.id,
    key,
    s.monitor.history(x.facility.id, key).at(-1).hash,
    { interval_minutes: 30, maximum: null, unit: "kg", change_percent: null },
    "Synthetic half-hour schedule",
  );
  await scan(s, x);
  const a = await assess(s, x);
  assert.equal(query(s, x, a.id).outcome, "attention");
  assert.equal(query(s, x, a.id, "coverage").rows[0].missing_intervals, 1);
  const issues = query(s, x, a.id, "issues").rows;
  assert.ok(issues.length);
  const i = s.issues.detail(x.facility.id, issues[0].id, 0);
  await s.issues.review(
    x.facility.id,
    i.id,
    i.head,
    "note",
    null,
    "Synthetic investigation note does not change measurement",
  );
  assert.equal(query(s, x, a.id).stale, true);
  assert.equal(query(s, x, a.id).hash, a.head);
  await assert.rejects(propose(s, x, a.id, proposal(x, r)), /staleAssessment/);
});
test("invalid source integrity blocks new assessments and never supplies trusted values", async (t) => {
  const { s, x } = await fixture(t),
    r = await prepare(s, x);
  rawRun(s, "UPDATE imports SET filename=? WHERE id=?", ["tampered.csv", r.id]);
  const a = await assess(s, x);
  assert.equal(query(s, x, a.id).outcome, "blocked");
  assert.ok(
    query(s, x, a.id).rows.some((r) => r.code === "integrity_failures"),
  );
  assert.equal(query(s, x, a.id, "observations").count, 0);
});
test("more than 20000 current Core facts never lock readiness reads, and a snapshot keeps only assessed allocations", async (t) => {
  const { s, x } = await fixture(t),
    r = await prepare(s, x),
    before = await assess(s, x),
    template = await x.bind(r);
  // Core facts are append-only: a facility keeps accumulating them across periods.
  const others = [];
  for (let i = 0; i < 5; i++)
    others.push((await x.imported([{ value: "1", time: "2026-09-0" + (i + 1) + "T00:00:00Z" }])).id);
  const row = s.db.all("SELECT * FROM core_facts WHERE id=?", [template.id])[0],
    columns = Object.keys(row),
    insert = s.db.native.prepare(
      "INSERT INTO core_facts(" + columns.join(",") + ") VALUES(" + columns.map(() => "?").join(",") + ")",
    );
  s.db.native.exec("BEGIN");
  for (let n = 0; n < 20001; n++)
    insert.run(...columns.map((c) => (c === "id" ? require("node:crypto").randomUUID() : c === "import_id" ? others[n % 5] : c === "row_number" ? 2 + Math.floor(n / 5) : row[c])));
  s.db.native.exec("COMMIT");
  assert.ok(s.db.all("SELECT count(*) n FROM core_facts")[0].n > 20000);
  assert.ok(opts(s, x).periods.length);
  assert.equal(s.readiness.list(x.facility.id, 0).count, 1);
  assert.equal(query(s, x, before.id).stale, true);
  const after = await assess(s, x),
    stored = s.readiness.state(x.facility.id, after.id).byId.get(after.id).payload;
  assert.deepEqual(stored.input.allocations, [{ import_id: r.id, row_number: 2 }]);
  assert.ok(Buffer.byteLength(JSON.stringify(stored)) < 1048576);
  assert.ok(
    query(s, x, after.id, "observations").rows[0].binding.reasons.includes("already_allocated"),
  );
});

test("closed periods stay immutable; original masses normalize exactly and drafts cannot overwrite allocations", async (t) => {
  const { s, x } = await fixture(t),
    r = await prepare(s, x),
    f = await x.bind(r),
    run = await s.core.calculateCore(x.scope);
  await s.core.closeCorePeriod({
    period_id: x.period.id,
    run_ids: [run.id],
    reason: "Synthetic original closure",
  });
  const a = await assess(s, x);
  assert.equal(query(s, x, a.id).outcome, "blocked");
  assert.ok(
    query(s, x, a.id, "observations").rows[0].binding.reasons.includes(
      "already_allocated",
    ),
  );
  await assert.rejects(
    propose(s, x, a.id, proposal(x, r)),
    /ineligibleBinding/,
  );
  assert.equal(s.core.listCoreFacts(x.scope)[0].id, f.id);
  const { evaluate } = require("../src/readiness-v1.cjs"),
    event = s.readiness.state(x.facility.id).byId.get(a.id),
    copy = structuredClone(event.payload.input);
  copy.observations[0].value = "2000";
  copy.observations[0].unit = "g";
  copy.scopes[0].catalog.payload.units.push("g");
  copy.allocations = [];
  assert.equal(evaluate(copy).bindings[0].eligible, true);
});
test("assessment and draft INSERT failures roll back; tampered saved output fails replay verification", async (t) => {
  const { s, x } = await fixture(t);
  await prepare(s, x);
  const before = opts(s, x).head;
  s.db.run(
    "CREATE TRIGGER synthetic_assessment_failure BEFORE INSERT ON readiness_events WHEN NEW.kind='assessment' BEGIN SELECT RAISE(ABORT,'assessment rollback'); END",
  );
  await assert.rejects(assess(s, x), /assessment rollback/);
  assert.equal(opts(s, x).head, before);
  s.db.run("DROP TRIGGER synthetic_assessment_failure");
  const a = await assess(s, x);
  const row = s.db.all("SELECT * FROM readiness_events WHERE id=?", [a.id])[0],
    payload = JSON.parse(row.payload_json);
  payload.result.outcome = "blocked";
  row.payload_json = require("../src/rules/canonical.cjs").canonicalJson(
    payload,
  );
  row.hash = require("../src/issues.cjs").digest(
    Object.fromEntries(Object.entries(row).filter(([k]) => k !== "hash")),
  );
  s.db.run("DROP TRIGGER readiness_no_update");
  s.db.run("UPDATE readiness_events SET payload_json=?,hash=? WHERE id=?", [
    row.payload_json,
    row.hash,
    a.id,
  ]);
  s.db.run(
    require("../src/readiness-schema-v23.cjs").OBJECTS.readiness_no_update,
  );
  assert.throws(() => s.readiness.list(x.facility.id, 0), /integrity/);
});

test("unassigned required source/substance values cannot silently disappear from readiness", async (t) => {
  const { s, x } = await fixture(t);
  await prepare(s, x);
  await s.importCsv(
    x.facility.id,
    "unassigned.csv",
    Buffer.from(
      "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\nunknown,READY,,2026-10-01T00:00:00Z,SO2,2,kg,raw\n",
    ),
  );
  await scan(s, x);
  const a = await assess(s, x);
  assert.equal(query(s, x, a.id).outcome, "blocked");
  assert.ok(
    query(s, x, a.id).rows.some((r) => r.code === "unassigned_observation"),
  );
});

test("named mapping provenance and title-row references stay pinned; profile revisions stale assessments, exact queue links do not add observations", async (t) => {
  const { s, x, dir } = await fixture(t),
    { approveDirectory } = require("../src/hub-paths.cjs"),
    source = path.join(dir, "approved");
  await fs.mkdir(source);
  const folder = await s.hub.addFolder(
    x.facility.id,
    await approveDirectory(source),
  );
  const bytes = (value) =>
    Buffer.from(
      "Журнал ПЭК;;;;\nИсточник;Дата;Вещество;Значение;Единица\nS1;01.10.2026 00:00;SO2;" +
        value +
        ";kg\n",
    );
  const first = await s.hub.enqueue(
    folder.id,
    "LAB-first.csv",
    bytes("1"),
    "first",
  );
  const preview = s.previewIntake(
    x.facility.id,
    "LAB-first.csv",
    bytes("1"),
    null,
    { skipProfiles: true },
  );
  preview.mapping.utc_offset_minutes = 0;
  const form = {
    name: "Synthetic lab",
    reason: "Synthetic reviewed mapping",
    filename_prefix: "LAB-",
    enabled: true,
    mapping: preview.mapping,
  };
  const profile = await s.profiles.save(
    x.facility.id,
    first.id,
    null,
    null,
    form,
  );
  const next = await s.hub.enqueue(
    folder.id,
    "LAB-next.csv",
    bytes("2"),
    "next",
  );
  await s.hub.process(next.id);
  const report = s.getImport(s.hub.job(next.id).import_id);
  assert.equal(report.source_rows[0], 3);
  await s.monitor.save(
    x.facility.id,
    JSON.stringify(["S1", "SO2", "mass", "kg"]),
    null,
    { interval_minutes: 60, maximum: null, unit: "kg", change_percent: null },
    "Synthetic mapping interval",
  );
  await scan(s, x);
  const a = await assess(s, x),
    pinned = query(s, x, a.id, "sources").rows.find((r) => r.id === report.id);
  assert.equal(pinned.profile_use.revision_id, profile.id);
  assert.equal(query(s, x, a.id, "observations").rows[0].file_row, 3);
  await s.profiles.save(
    x.facility.id,
    first.id,
    profile.profile_id,
    profile.id,
    { ...form, name: "Reviewed revision", reason: "Synthetic profile rename" },
  );
  assert.equal(query(s, x, a.id).stale, true);
  assert.equal(
    query(s, x, a.id, "sources").rows.find((r) => r.id === report.id)
      .profile_use.revision_id,
    profile.id,
  );
  const b = await assess(s, x),
    duplicate = await s.hub.enqueue(
      folder.id,
      "LAB-copy.csv",
      bytes("2"),
      "copy",
    );
  await s.hub.process(duplicate.id);
  assert.equal(s.hub.job(duplicate.id).import_id, report.id);
  assert.equal(query(s, x, b.id).stale, false);
  assert.equal(query(s, x, b.id, "observations").count, 1);
  assert.equal(s.getImport(report.id).dataset.sha256, report.dataset.sha256);
});

test("attention can produce only an explicitly confirmed internal draft; partial Core coverage never becomes a period total", async (t) => {
  const { s, x } = await fixture(t),
    r = await prepare(s, x),
    stream = JSON.stringify(["S1", "SO2", "mass", "kg"]);
  await s.monitor.save(
    x.facility.id,
    stream,
    s.monitor.history(x.facility.id, stream).at(-1).hash,
    { interval_minutes: 30, maximum: null, unit: "kg", change_percent: null },
    "Synthetic schedule with a gap",
  );
  await scan(s, x);
  const a = await assess(s, x);
  assert.equal(query(s, x, a.id).outcome, "attention");
  const issueHeads = [...s.issues.state(x.facility.id).issues.values()].map(
    (i) => i.latest.hash,
  );
  const p = await propose(
      s,
      x,
      a.id,
      proposal(x, r, { end: "2026-10-01T00:30:00Z" }),
    ),
    accepted = await accept(s, x, a.id, [p.id]),
    result = await draft(s, x, a.id, accepted.id);
  assert.notEqual(result.runs[0].status, "complete");
  assert.equal(result.runs[0].mass, null);
  assert.deepEqual(
    [...s.issues.state(x.facility.id).issues.values()].map(
      (i) => i.latest.hash,
    ),
    issueHeads,
  );
  assert.equal(s.auditTrail(x.facility.id).length, 0);
  assert.equal(s.core.getCorePeriodState(x.period.id).status, "open");
});
test("real censored/unsupported quantities remain unbound and cannot be accepted as exact mass", async (t) => {
  const { s, x } = await fixture(t);
  await prepare(s, x, [
    { value: "<0.001", id: "censored" },
    {
      value: "2",
      unit: "ppm",
      id: "unsupported",
      time: "2026-10-01T00:30:00Z",
    },
  ]);
  const a = await assess(s, x),
    rows = query(s, x, a.id, "observations").rows;
  assert.equal(rows[0].value, "<0.001");
  assert.ok(rows.every((r) => !r.binding.eligible));
  assert.equal(s.core.listCoreFacts(x.scope).length, 0);
  assert.equal(query(s, x, a.id).outcome, "blocked");
});

test("draft receipts verify retained Core fact links as well as historical run outputs", async (t) => {
  const { s, x } = await fixture(t),
    r = await prepare(s, x),
    a = await assess(s, x),
    p = await propose(s, x, a.id, proposal(x, r)),
    accepted = await accept(s, x, a.id, [p.id]),
    result = await draft(s, x, a.id, accepted.id);
  s.db.run("DROP TRIGGER core_facts_no_delete");
  s.db.run("DELETE FROM core_facts WHERE id=?", [result.facts[0].id]);
  s.db.run(
    "CREATE TRIGGER core_facts_no_delete BEFORE DELETE ON core_facts BEGIN SELECT RAISE(ABORT,'industrial evidence is append-only'); END",
  );
  assert.throws(
    () => s.readiness.list(x.facility.id, 0),
    /readiness.integrity/,
  );
});
