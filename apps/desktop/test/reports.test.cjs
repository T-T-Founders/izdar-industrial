"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs/promises"),
  os = require("node:os"),
  path = require("node:path");
const { LocalStore } = require("../src/storage.cjs"),
  { reportFixture } = require("./helpers/report-fixture.cjs"),
  { evidence } = require("./helpers/core-fixture.cjs");
const { exportRevision } = require("../src/report-export-v1.cjs"),
  canonical = require("../src/report-canonical-v1.cjs"),
  { createHash } = require("node:crypto");
async function open(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-reports-")),
    s = await LocalStore.open(dir);
  t.after(async () => {
    await s.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  return s;
}
test("three synthetic draft workflows have exact traceable quantities and truthful missing/verification states", async (t) => {
  const s = await open(t);
  for (const [type, period, year] of [
    ["pek", "quarter", 2026],
    ["fno870", "quarter", 2026],
    ["air2tp", "year", 2025],
  ]) {
    const x = await reportFixture(s, type, period, year),
      draft = await s.reports.createReportRevision(x.input(type)),
      r = draft.manifest.result;
    assert.equal(r.technical_ready_for_specialist_review, true);
    assert.equal(draft.source_state, "unchanged");
    assert.equal(r.regulator_aligned, false);
    assert.equal(r.machine_submittable, false);
    assert.deepEqual(r.totals[0].value_kg, {
      numerator: "5",
      denominator: "1",
    });
    assert.deepEqual(r.totals[0].value_t, {
      numerator: "1",
      denominator: "200",
    });
    assert.equal(r.lines[0].run_id, x.run.id);
    assert.equal(
      r.lines[0].import_provenance[0].source_sha256,
      x.importedReport.dataset.sha256,
    );
    assert.ok(
      r.validation_issues.some((i) => i.code === "official_mapping_unverified"),
    );
    assert.equal(draft.manifest.approval_state, "DRAFT");
    assert.equal(r.unavailable_fields[0].value, null);
    assert.ok(r.disclaimer.includes("NOT SUBMITTED"));
    assert.equal(
      (await s.reports.getReportRevision(draft.manifest.id)).source_state,
      "unchanged",
    );
    assert.deepEqual(
      exportRevision(draft, "xlsx"),
      exportRevision(draft, "xlsx"),
    );
    assert.equal(
      createHash("sha256").update(exportRevision(draft, "json")).digest("hex"),
      draft.output_sha256,
    );
  }
});
test("missing metadata remains missing, wrong reporting period/year and duplicate streams block readiness", async (t) => {
  const s = await open(t),
    x = await reportFixture(s, "A"),
    missing = await s.reports.createReportRevision(x.input("pek", false));
  assert.equal(missing.manifest.result.totals[0].value_kg, null);
  assert.equal(
    missing.manifest.result.technical_ready_for_specialist_review,
    false,
  );
  await assert.rejects(
    s.reports.createReportRevision({
      ...x.input("pek", false),
      supersedes_id: missing.manifest.id,
      approval_state: "READY_FOR_SPECIALIST_REVIEW",
      evidence,
    }),
    /blockingIssues/,
  );
  const another = await s.core.calculateCore(x.scope),
    duplicate = await s.reports.createReportRevision({
      ...x.input("pek"),
      run_ids: [x.run.id, another.id],
      supersedes_id: missing.manifest.id,
    });
  assert.ok(
    duplicate.manifest.result.validation_issues.some(
      (i) => i.code === "duplicate_stream",
    ),
  );
  assert.equal(duplicate.manifest.result.totals[0].value_kg, null);
  const annual = await s.reports.createReportRevision(x.input("air2tp"));
  assert.ok(
    annual.manifest.result.validation_issues.some(
      (i) => i.code === "candidate_period_mismatch",
    ),
  );
  const old = await reportFixture(s, "OLD", "quarter", 2025),
    wrongYear = await s.reports.createReportRevision(old.input("fno870"));
  assert.ok(
    wrongYear.manifest.result.validation_issues.some(
      (i) => i.code === "candidate_year_mismatch",
    ),
  );
});
test("review appends immutable revisions and attributed decisions; exporting never fabricates signature or submission", async (t) => {
  const s = await open(t),
    x = await reportFixture(s, "A"),
    draft = await s.reports.createReportRevision(x.input("pek"));
  const ready = await s.reports.createReportRevision({
    ...x.input("pek"),
    supersedes_id: draft.manifest.id,
    approval_state: "READY_FOR_SPECIALIST_REVIEW",
    evidence,
  });
  const reviewed = await s.reports.createReportRevision({
    ...x.input("pek"),
    supersedes_id: ready.manifest.id,
    approval_state: "REVIEWED_INTERNALLY",
    evidence,
  });
  assert.equal(reviewed.manifest.version, 3);
  assert.equal(reviewed.manifest.supersedes_sha256, ready.output_sha256);
  assert.equal(reviewed.manifest.result.regulator_aligned, false);
  assert.equal(
    s.db.exec("SELECT count(*) FROM report_review_decisions")[0].values[0][0],
    2,
  );
  assert.equal(
    (await s.reports.getReportRevision(draft.manifest.id)).output_sha256,
    draft.output_sha256,
  );
  assert.deepEqual(
    reviewed.manifest.result.input_manifest.manual_entries,
    draft.manifest.result.input_manifest.manual_entries,
  );
  for (const state of ["SIGNED", "SUBMITTED"])
    await assert.rejects(
      s.reports.createReportRevision({
        ...x.input("pek"),
        supersedes_id: reviewed.manifest.id,
        approval_state: state,
        evidence,
      }),
      /unsupportedState/,
    );
  for (const table of ["report_revisions", "report_review_decisions"])
    assert.throws(() => s.db.run("DELETE FROM " + table), /append-only/);
});
test("source correction creates a new draft snapshot; old canonical/XLSX bytes and review chain remain unchanged", async (t) => {
  const s = await open(t),
    x = await reportFixture(s, "A"),
    draft = await s.reports.createReportRevision(x.input("pek")),
    before = exportRevision(draft, "xlsx");
  await s.remediateRow(
    x.importedReport.id,
    2,
    "replace",
    "7",
    "Synthetic later correction",
  );
  const old = await s.reports.getReportRevision(draft.manifest.id);
  assert.equal(old.source_state, "changed_since_snapshot");
  assert.deepEqual(exportRevision(old, "xlsx"), before);
  const stale = await s.reports.createReportRevision({
    ...x.input("pek"),
    supersedes_id: draft.manifest.id,
  });
  assert.equal(stale.manifest.result.totals[0].value_kg, null);
  const reopened = await s.reports.getReportRevision(stale.manifest.id);
  assert.equal(stale.source_state, "changed_since_snapshot");
  assert.equal(stale.source_state, reopened.source_state);
  assert.equal(stale.source_scope_state, "unchanged");
  assert.equal(stale.output_sha256, reopened.output_sha256);
  assert.deepEqual(exportRevision(stale, "json"), exportRevision(reopened, "json"));
  assert.ok(
    stale.manifest.result.validation_issues.some(
      (i) => i.code === "stale_accounting_run",
    ),
  );
  await x.bind(x.importedReport, 2, {
    period_id: x.period.id,
    start: x.period.start_original,
    end: x.period.end_original,
    supersedes_id: x.fact.id,
  });
  const run = await s.core.calculateCore(x.scope),
    next = await s.reports.createReportRevision({
      ...x.input("pek"),
      run_ids: [run.id],
      supersedes_id: stale.manifest.id,
    });
  assert.deepEqual(next.manifest.result.totals[0].value_kg, {
    numerator: "7",
    denominator: "1",
  });
  assert.equal(next.source_state, "unchanged");
  assert.notEqual(next.output_sha256, draft.output_sha256);
  assert.equal(
    (await s.reports.getReportRevision(draft.manifest.id)).output_sha256,
    draft.output_sha256,
  );
});
test("XLSX stores formula-like manual values as literal text and canonical JSON rejects non-JSON numbers", async (t) => {
  const s = await open(t),
    x = await reportFixture(s, "A"),
    input = x.input("pek");
  input.manual_entries.find((e) => e.field === "legal_name").value =
    '=HYPERLINK("https://example.invalid","literal")';
  const draft = await s.reports.createReportRevision(input),
    bytes = exportRevision(draft, "xlsx"),
    parts = require("../src/openxml.cjs").zipEntries(bytes);
  for (const entry of parts.filter((e) =>
    e.name.startsWith("xl/worksheets/"),
  )) {
    const xml = require("../src/openxml.cjs").checkedPart(entry, entry.data);
    assert.doesNotMatch(xml, /<f(?:>|\s)/);
  }
  assert.throws(() => canonical.bytes({ value: Infinity }), /invalidManifest/);
  assert.throws(() => canonical.bytes({ value: undefined }), /invalidManifest/);
});
test("cross-facility runs, malformed KATO/tax IDs, actor/path/executable overrides are refused or visibly blocked", async (t) => {
  const s = await open(t),
    x = await reportFixture(s, "A"),
    other = await reportFixture(s, "B");
  await assert.rejects(
    s.reports.createReportRevision({
      ...x.input("pek"),
      run_ids: [other.run.id],
    }),
    /facilityMismatch/,
  );
  for (const extra of [
    { actor: "administrator" },
    { path: "/etc/passwd" },
    { sql: "DROP TABLE imports" },
    { approval_state: "SIGNED" },
  ])
    await assert.rejects(
      s.reports.createReportRevision({ ...x.input("pek"), ...extra }),
      /invalidRequest|unsupportedState/,
    );
  const input = x.input("pek");
  input.manual_entries.find((e) => e.field === "kato").value = "../../x";
  input.manual_entries.find((e) => e.field === "taxpayer_id").value =
    "not-an-id";
  const draft = await s.reports.createReportRevision(input);
  assert.ok(
    draft.manifest.result.validation_issues.some(
      (i) => i.code === "invalid_kato",
    ),
  );
  assert.ok(
    draft.manifest.result.validation_issues.some(
      (i) => i.code === "invalid_taxpayer_id",
    ),
  );
  assert.equal(
    draft.manifest.result.technical_ready_for_specialist_review,
    false,
  );
});
test("review snapshot creation serializes concurrent correction; later input changes never rewrite its SHA", async (t) => {
  const s = await open(t),
    x = await reportFixture(s, "A"),
    draft = await s.reports.createReportRevision(x.input("pek"));
  const review = s.reports.createReportRevision({
    ...x.input("pek"),
    supersedes_id: draft.manifest.id,
    approval_state: "READY_FOR_SPECIALIST_REVIEW",
    evidence,
  });
  const fix = s.remediateRow(
    x.importedReport.id,
    2,
    "replace",
    "8",
    "Synthetic queued after review request",
  );
  const [ready] = await Promise.all([review, fix]);
  const replay = await s.reports.getReportRevision(ready.manifest.id);
  assert.equal(replay.output_sha256, ready.output_sha256);
  assert.equal(replay.source_state, "changed_since_snapshot");
  assert.deepEqual(replay.manifest.result.totals[0].value_kg, {
    numerator: "5",
    denominator: "1",
  });
});
test("tampered report payload fails replay; malformed Unicode and duplicate run IDs fail before saving", async (t) => {
  const s = await open(t),
    x = await reportFixture(s, "A"),
    input = x.input("pek");
  input.manual_entries[0].value = "bad\ud800text";
  await assert.rejects(s.reports.createReportRevision(input), /invalidRequest/);
  await assert.rejects(
    s.reports.createReportRevision({
      ...x.input("pek"),
      run_ids: [x.run.id, x.run.id],
    }),
    /invalidRequest/,
  );
  const draft = await s.reports.createReportRevision(x.input("pek"));
  s.db.run("DROP TRIGGER report_revisions_no_update");
  const changed = structuredClone(draft.manifest);
  changed.reason = "Tampered";
  s.db.run("UPDATE report_revisions SET manifest_json=? WHERE id=?", [
    JSON.stringify(changed),
    draft.manifest.id,
  ]);
  await assert.rejects(
    s.reports.getReportRevision(draft.manifest.id),
    /integrityMismatch/,
  );
});
test("the FNO candidate year uses pinned local civil time at a UTC year boundary",async t=>{
 const s=await open(t),x=await reportFixture(s,"A");
 const period=await s.accounting.createReportingPeriod({facility_id:x.facility.id,name:"Almaty Q1",start:"2026-01-01T00:00:00+05:00",end:"2026-04-01T00:00:00+05:00",time_zone:"Asia/Almaty"});
 const meta=await x.revision("period",period.id,{period_id:period.id,period_type:"quarter",calendar:"gregorian",regulatory_version:"synthetic-2026",evidence});await x.review(meta);
 const draft=await s.reports.createReportRevision({...x.input("fno870",false),period_id:period.id,run_ids:[]});
 assert.equal(draft.manifest.result.input_manifest.period.start_utc,"2025-12-31T19:00:00.000Z");
 assert.ok(!draft.manifest.result.validation_issues.some(i=>i.code==="candidate_year_mismatch"));
});
test("adding a previously absent pollutant marks an old report stale even when all its selected runs are unchanged",async t=>{
 const s=await open(t),x=await reportFixture(s,"A"),draft=await s.reports.createReportRevision(x.input("pek")),bytes=exportRevision(draft,"xlsx");
 const catalog=await x.revision("catalog","NO2",{name:"Synthetic NO2",aliases:["NO2"],units:["kg"],reference:"Synthetic scope evidence"});
 const other=await x.imported([{id:"new-stream",value:"1",indicator:"NO2",time:"2026-08-02T00:00:00Z"}]);
 await x.bind(other,2,{period_id:x.period.id,start:x.period.start_original,end:x.period.end_original,catalog_revision_id:catalog.id});
 // The original SO2 run itself has not changed. Only the full-period membership did.
 assert.equal(require("../src/accounting.cjs").recordHash(s.core.snapshot(x.scope)),x.run.input_sha256);
 const previous=await s.reports.getReportRevision(draft.manifest.id);assert.equal(previous.current_sources[0].source_state,"unchanged");assert.equal(previous.source_state,"changed_since_snapshot");assert.equal(previous.source_scope_state,"changed_since_snapshot");assert.deepEqual(exportRevision(previous,"xlsx"),bytes);
 const next=await s.reports.createReportRevision({...x.input("pek"),supersedes_id:draft.manifest.id});assert.ok(next.manifest.result.validation_issues.some(i=>i.code==="missing_streams"));assert.equal(next.manifest.result.totals[0].value_kg,null);assert.equal((await s.reports.getReportRevision(next.manifest.id)).source_state,"unchanged");
});
test("legacy scope-less report manifests retain canonical bytes and require explicit scope review",async t=>{
 const s=await open(t),x=await reportFixture(s,"A"),draft=await s.reports.createReportRevision(x.input("pek"));
 const legacy=structuredClone(draft.manifest);delete legacy.result.input_manifest.active_streams;delete legacy.result.input_manifest.provenance_version;
 legacy.result=require("../src/report-package-v1.cjs").build(legacy.result.input_manifest);
 const sha=canonical.sha(legacy),before=canonical.bytes(legacy);
 s.db.run("DROP TRIGGER report_revisions_no_update");s.db.run("UPDATE report_revisions SET manifest_json=?,output_sha256=? WHERE id=?",[JSON.stringify(legacy),sha,legacy.id]);
 const replay=await s.reports.getReportRevision(legacy.id);assert.equal(replay.source_state,"requires_scope_review");assert.equal(replay.output_sha256,sha);assert.deepEqual(exportRevision(replay,"json"),before);
});
