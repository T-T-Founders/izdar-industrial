"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs/promises"),
  os = require("node:os"),
  path = require("node:path");
const { LocalStore } = require("../src/storage.cjs"),
  domain = require("../src/issues.cjs"),
  { ImportWorker } = require("../src/import-worker.cjs"),
  m = require("../src/monitoring-v2.cjs");
const { rawRun } = require("./helpers/import-guards.cjs");
const HEADER =
  "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n";
const range = { start: "2026-10-01T00:00:00Z", end: "2026-10-01T04:00:00Z" };
const filter = (extra = {}) => ({
  search: "",
  status: "",
  severity: "",
  category: "",
  basis: "",
  source: "",
  substance: "",
  presence: "",
  start: null,
  end: null,
  page: 0,
  ...extra,
});
let serial = 0;
const csv = (code, rows) =>
  Buffer.from(
    HEADER +
      rows
        .map(([time, value, unit = "kg", source = "S1"]) =>
          ["n" + ++serial, code, source, time, "CO2", value, unit, "raw"].join(
            ",",
          ),
        )
        .join("\n") +
      "\n",
  );
const at = (i) => `2026-10-01T${String(i).padStart(2, "0")}:00:00Z`;
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "issues-")),
    s = await LocalStore.open(dir);
  t.after(async () => {
    await s.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const o = await s.addOrganization("Synthetic"),
    a = await s.addFacility(o.id, "A", "A"),
    b = await s.addFacility(o.id, "B", "B");
  return { s, a, b, dir };
}
const scan = (s, f, r = range) =>
  s.issues.scan(f, r, s.issues.list(f, filter()).scan?.hash ?? null);
const detail = (s, f, id) => s.issues.detail(f, id, 0);
const decide = (s, f, i, status, note = "Synthetic reviewed evidence") =>
  s.issues.review(f, i.id, i.head, "status", status, note);

test("facility findings have stable identities, categories, evidence and no writes while browsing", async (t) => {
  const { s, a, b } = await fixture(t),
    r = await s.importCsv(
      a.id,
      "Plant <img>.csv",
      csv("A", [
        [at(0), "bad"],
        [at(1), "1"],
      ]),
    );
  await s.importCsv(b.id, "other.csv", csv("B", [[at(0), "bad"]]));
  assert.equal(
    s.issues.list(a.id, filter()).total,
    0,
    "Read must not auto-register",
  );
  const first = await scan(s, a.id),
    one = s.issues.list(a.id, filter()),
    ids = one.rows.map((i) => i.id);
  assert.ok(one.count >= 1);
  const bad = one.rows.find((i) => i.evidence.code === "invalid_number");
  assert.equal(bad.status, "new");
  assert.equal(bad.evidence.basis, "validation_rule");
  assert.equal(bad.evidence.records[0].source_sha256, r.dataset.sha256);
  const second = await scan(s, a.id);
  assert.equal(second.created, 0);
  assert.deepEqual(
    s.issues
      .list(a.id, filter())
      .rows.map((i) => i.id)
      .sort(),
    ids.sort(),
  );
  assert.equal(s.issues.list(b.id, filter()).count, 0);
  assert.throws(() => detail(s, b.id, bad.id), /notFound/);
  const changes = s.db.all("SELECT total_changes() AS n")[0].n;
  detail(s, a.id, bad.id);
  s.issues.list(a.id, filter({ search: "<img>" }));
  assert.equal(s.db.all("SELECT total_changes() AS n")[0].n, changes);
  const evidence = s.issues.scanEvidence(a.id, first.id, 0);
  assert.equal(evidence.manifest[0].sha256, r.dataset.sha256);
  assert.throws(() => s.issues.scanEvidence(b.id, first.id, 0), /notFound/);
});

test("every decision/note appends, stale writes and missing reasons fail, closed decisions require explicit reopen", async (t) => {
  const { s, a } = await fixture(t);
  await s.importCsv(a.id, "bad.csv", csv("A", [[at(0), "bad"]]));
  await scan(s, a.id);
  let issue = s.issues
    .list(a.id, filter())
    .rows.find((i) => i.evidence.code === "invalid_number");
  assert.throws(
    () =>
      s.issues.review(a.id, issue.id, issue.head, "status", "resolved", " "),
    /invalidRequest/,
  );
  await decide(s, a.id, issue, "under_review");
  await assert.rejects(decide(s, a.id, issue, "dismissed"), /staleWrite/);
  issue = detail(s, a.id, issue.id);
  await s.issues.review(
    a.id,
    issue.id,
    issue.head,
    "note",
    null,
    "Synthetic investigation note",
  );
  issue = detail(s, a.id, issue.id);
  await decide(s, a.id, issue, "awaiting_confirmation");
  issue = detail(s, a.id, issue.id);
  await assert.rejects(decide(s, a.id, issue, "resolved"), /stillDetected/);
  await decide(
    s,
    a.id,
    issue,
    "dismissed",
    "Synthetic false-positive investigation",
  );
  issue = detail(s, a.id, issue.id);
  assert.equal(issue.history_count, 5);
  assert.equal(issue.presence, "present");
  assert.equal(issue.status, "dismissed");
  await assert.rejects(decide(s, a.id, issue, "resolved"), /invalidTransition/);
  await decide(s, a.id, issue, "under_review");
  assert.equal(detail(s, a.id, issue.id).status, "under_review");
  for (const table of ["operational_issues", "issue_events", "issue_scans"])
    assert.throws(() => s.db.run("DELETE FROM " + table), /append-only/);
});
test("streamed issue histories match indexed scope/order and do not reuse evidence across independent reads", async (t) => {
  const { s, a, b } = await fixture(t);
  const imported = await s.importCsv(a.id, "history.csv", csv("A", [[at(0), "bad"], [at(1), "bad"]]));
  await s.importCsv(b.id, "foreign.csv", csv("B", [[at(0), "bad"]]));
  await scan(s, a.id); await scan(s, b.id);
  const issue = s.issues.list(a.id, filter()).rows.find(i => i.evidence.code === "invalid_number" && i.evidence.records[0].row === 3);
  for (let i = 0; i < 30; i++) {
    const d = detail(s, a.id, issue.id);
    await s.issues.review(a.id, issue.id, d.head, "note", null, "Synthetic note " + i);
  }
  const originalSql = "SELECT e.* FROM issue_events e JOIN operational_issues i ON i.id=e.issue_id WHERE i.facility_id=? ORDER BY e.issue_id,e.sequence LIMIT 100001";
  const indexedSql = "SELECT e.* FROM issue_events e WHERE e.issue_id IN (SELECT id FROM operational_issues WHERE facility_id=?) ORDER BY e.issue_id,e.sequence LIMIT 100001";
  assert.deepEqual([...s.db.iterate(indexedSql, [a.id])], s.db.all(originalSql, [a.id]));
  assert.ok(s.db.all("EXPLAIN QUERY PLAN " + indexedSql, [a.id]).every(r => !r.detail.includes("TEMP B-TREE")));
  const before = s.db.all("SELECT total_changes() n")[0].n;
  const state = s.issues.state(a.id), history = state.issues.get(issue.id).history;
  assert.equal(history.length, 31);
  for (const e of history) assert.deepEqual(e.evidence, history[0].evidence);
  history.at(-1).evidence.records[0].value = "caller mutation";
  assert.equal(detail(s, a.id, issue.id).evidence.records[0].value, "bad");
  assert.equal(s.db.all("SELECT total_changes() n")[0].n, before);
  await s.remediateRow(imported.id, 2, "replace", "2", "Synthetic corrected evidence");
  const current = detail(s, a.id, issue.id);
  await s.issues.reevaluate(a.id, issue.id, current.head, current.scan_head);
  const updated = s.issues.state(a.id).issues.get(issue.id).history;
  assert.equal(updated[0].evidence.records[0].value, "bad");
  assert.notDeepEqual(updated.at(-1).evidence, updated[0].evidence);
  assert.equal(s.verifyImport(imported.id).status, "verified");
  s.db.run("DROP TRIGGER issue_events_no_update");
  try {
    s.db.run("UPDATE issue_events SET reason='forged old note' WHERE issue_id=? AND sequence=2", [issue.id]);
  } finally { s.db.run(require("../src/issues-schema-v22.cjs").TRIGGERS.issue_events_no_update); }
  assert.throws(() => detail(s, a.id, issue.id), /issues.integrity/,
    "History outside the returned page must still be verified");
});

test("audited correction never erases an issue or closes it; explicit reevaluation retains old source and decisions", async (t) => {
  const { s, a } = await fixture(t),
    r = await s.importCsv(a.id, "source.csv", csv("A", [[at(0), "bad"]]));
  await scan(s, a.id);
  const issue = s.issues
    .list(a.id, filter())
    .rows.find((i) => i.evidence.code === "invalid_number");
  await decide(s, a.id, issue, "under_review");
  let current = detail(s, a.id, issue.id);
  await s.remediateRow(
    r.id,
    2,
    "replace",
    "2",
    "Synthetic source verification",
  );
  const stale = detail(s, a.id, issue.id);
  assert.equal(stale.status, "under_review");
  assert.equal(stale.presence, "present");
  assert.equal(stale.needs_reevaluation, true);
  await assert.rejects(decide(s, a.id, stale, "resolved"), /reevaluateFirst/);
  await s.issues.reevaluate(a.id, stale.id, stale.head, stale.scan_head);
  current = detail(s, a.id, issue.id);
  assert.equal(current.presence, "absent");
  assert.equal(current.status, "under_review");
  assert.equal(
    current.history.find((e) => e.sequence === 1).evidence.records[0].value,
    "bad",
  );
  assert.equal(current.evidence.records[0].source_sha256, r.dataset.sha256);
  const lastManifest = s.issues.scanEvidence(
    a.id,
    current.history[0].scan_id,
    0,
  ).manifest[0];
  assert.notEqual(lastManifest.remediation_head, r.remediation_head);
  await decide(s, a.id, current, "resolved");
  assert.equal(s.remediationHistory(r.id).length, 1);
  assert.equal(s.verifyImport(r.id).status, "verified");
});

test("rescanning a window shifted by seconds or cut to the minute re-detects the same gap issues instead of new ones", async (t) => {
  const { s, a } = await fixture(t);
  await s.importCsv(a.id, "sparse.csv", csv("A", [[at(0), "1"]]));
  await s.monitor.save(
    a.id,
    m.streamOf("S1", "CO2", "mass", "kg"),
    null,
    { interval_minutes: 60, maximum: null, unit: "kg", change_percent: null },
    "Synthetic schedule",
  );
  // A blank window ends at "now" to the millisecond; the scan form refills it cut to the minute.
  const shifted = (seconds) => ({
    start: new Date(Date.parse(range.start) + seconds * 1000).toISOString(),
    end: new Date(Date.parse(range.end) + 3600000 + seconds * 1000).toISOString(),
  });
  const first = await scan(s, a.id, shifted(46.123));
  const gaps = () =>
    s.issues
      .list(a.id, filter({ category: "coverage" }))
      .rows.map((i) => i.identity.start)
      .sort();
  assert.deepEqual(gaps(), [at(1), at(2), at(3), at(4)].map((t) => new Date(t).toISOString()));
  for (const window of [shifted(-13), shifted(0), shifted(47.9)]) {
    const next = await scan(s, a.id, window);
    assert.equal(next.created, 0);
    assert.equal(next.total, first.total);
  }
  const coverage = s.issues.list(a.id, filter({ category: "coverage" }));
  assert.equal(coverage.count, 4);
  assert.ok(coverage.rows.every((i) => i.presence === "present"));
});

test("gap identities survive split ranges, new readings and duplicate-linked imports without automatic resolution", async (t) => {
  const { s, a } = await fixture(t);
  const source = csv("A", [
    [at(0), "1"],
    [at(3), "1"],
  ]);
  await s.importCsv(a.id, "base.csv", source);
  const key = m.streamOf("S1", "CO2", "mass", "kg");
  await s.monitor.save(
    a.id,
    key,
    null,
    { interval_minutes: 60, maximum: null, unit: "kg", change_percent: null },
    "Synthetic schedule",
  );
  await scan(s, a.id);
  const gaps = s.issues.list(a.id, filter({ category: "coverage" })).rows;
  assert.equal(gaps.length, 2);
  const filled = gaps.find(
    (i) => i.identity.start === new Date(at(1)).toISOString(),
  );
  await s.importCsv(a.id, "fill.csv", csv("A", [[at(1), "1"]]));
  await scan(s, a.id);
  const updated = detail(s, a.id, filled.id);
  assert.equal(updated.presence, "absent");
  assert.equal(updated.status, "new");
  assert.ok(
    s.issues
      .list(a.id, filter({ category: "coverage" }))
      .rows.some((i) => i.id === gaps.find((g) => g.id !== filled.id).id),
  );
  const dir = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "issues-links-")),
  );
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const { approveDirectory } = require("../src/hub-paths.cjs"),
    folder = await s.hub.addFolder(a.id, await approveDirectory(dir));
  const job = await s.hub.enqueue(folder.id, "same.csv", source, "same");
  await s.hub.process(job.id);
  const before = s.issues.list(a.id, filter()).total;
  await scan(s, a.id);
  assert.equal(s.issues.list(a.id, filter()).total, before);
});

test("unrelated scan windows/settings and untrusted imports cannot masquerade as absence", async (t) => {
  const { s, a } = await fixture(t),
    r = await s.importCsv(a.id, "value.csv", csv("A", [[at(0), "3"]])),
    key = m.streamOf("S1", "CO2", "mass", "kg");
  const cfg = {
    interval_minutes: 60,
    maximum: "2",
    unit: "kg",
    change_percent: null,
  };
  await s.monitor.save(a.id, key, null, cfg, "Synthetic monitor settings");
  await scan(s, a.id);
  const threshold = s.issues
    .list(a.id, filter({ category: "threshold" }))
    .rows.find((i) => i.identity.kind === "monitor");
  await scan(s, a.id, { start: at(5), end: at(6) });
  assert.equal(detail(s, a.id, threshold.id).presence, "outside_scope");
  const issue = detail(s, a.id, threshold.id);
  await assert.rejects(decide(s, a.id, issue, "dismissed"), /reevaluateFirst/);
  await s.issues.reevaluate(a.id, issue.id, issue.head, issue.scan_head);
  assert.equal(detail(s, a.id, issue.id).presence, "present");
  rawRun(s, "UPDATE imports SET filename='tampered.csv' WHERE id=?", [r.id]);
  await scan(s, a.id);
  const unknown = detail(s, a.id, threshold.id);
  assert.equal(unknown.presence, "unknown");
  assert.ok(s.issues.list(a.id, filter({ category: "integrity" })).rows.length);
});

test("pagination, literal search, history paging and known/unknown detection basis stay distinct", async (t) => {
  const { s, a } = await fixture(t);
  await s.importCsv(
    a.id,
    "many.csv",
    csv(
      "A",
      Array.from({ length: 160 }, (_, i) => [
        new Date(Date.parse(at(0)) + i * 60000).toISOString(),
        "bad",
      ]),
    ),
  );
  await scan(s, a.id);
  const total = s.issues.list(a.id, filter()).total,
    ids = [];
  assert.ok(total > 150);
  for (let page = 0; page < Math.ceil(total / 25); page++)
    ids.push(...s.issues.list(a.id, filter({ page })).rows.map((i) => i.id));
  assert.equal(new Set(ids).size, total);
  assert.equal(s.issues.list(a.id, filter({ search: "[.*]" })).count, 0);
  const first = s.issues.list(a.id, filter()).rows[0];
  for (let n = 0; n < 26; n++) {
    const current = detail(s, a.id, first.id);
    await s.issues.review(
      a.id,
      first.id,
      current.head,
      "note",
      null,
      "Synthetic note " + n,
    );
  }
  assert.equal(s.issues.detail(a.id, first.id, 1).history.length, 2);
  assert.equal(detail(s, a.id, first.id).history.length, 25);
  assert.deepEqual(domain.metadata("scale_suspect", "unified-2026-10-14-v5"), {
    category: "heuristic",
    basis: "heuristic",
  });
  assert.equal(
    domain.metadata("new_unknown_code", "unified-2026-10-14-v5").basis,
    "unknown",
  );
  assert.equal(
    domain.metadata("negative_value", "future-rules").basis,
    "unknown",
  );
});

test("scan insertion failure rolls back roots, scans and events atomically; chain tampering fails closed", async (t) => {
  const { s, a } = await fixture(t);
  await s.importCsv(a.id, "bad.csv", csv("A", [[at(0), "bad"]]));
  const run = s.db.run.bind(s.db);
  s.db.run = (sql, ...args) => {
    const result = run(sql, ...args);
    if (sql.startsWith("INSERT INTO issue_events("))
      throw Error("Synthetic write failure");
    return result;
  };
  try {
    await assert.rejects(scan(s, a.id), /Synthetic write failure/);
  } finally {
    s.db.run = run;
  }
  for (const table of ["issue_scans", "operational_issues", "issue_events"])
    assert.equal(s.db.all("SELECT count(*) AS n FROM " + table)[0].n, 0);
  await scan(s, a.id);
  const issue = s.issues.list(a.id, filter()).rows[0];
  s.db.run("DROP TRIGGER issue_events_no_update");
  s.db.run("UPDATE issue_events SET reason='forged'");
  s.db.run(
    require("../src/issues-schema-v22.cjs").TRIGGERS.issue_events_no_update,
  );
  assert.throws(() => detail(s, a.id, issue.id), /issues.integrity/);
});

test("scan preconditions reject concurrent data/settings changes and concurrent scans, worker dispatch preserves scope", async (t) => {
  const { s, a, dir } = await fixture(t);
  await s.importCsv(a.id, "one.csv", csv("A", [[at(0), "1"]]));
  const other = await LocalStore.open(dir);
  let release;
  const gate = new Promise((resolve) => {
      release = resolve;
    }),
    backup = s._dailyBackup.bind(s);
  s._dailyBackup = () => gate;
  const pending = s.issues.scan(a.id, range, null);
  await other.monitor.save(
    a.id,
    m.streamOf("S1", "CO2", "mass", "kg"),
    null,
    { interval_minutes: null, maximum: "2", unit: "kg", change_percent: null },
    "Synthetic concurrent settings",
  );
  release();
  await assert.rejects(pending, /staleWrite/);
  s._dailyBackup = backup;
  await other.close();
  const worker = new ImportWorker(s);
  t.after(() => worker.close());
  await worker.run("issues.scan", [a.id, range, null]);
  const list = await worker.run("issues.list", [a.id, filter()]);
  assert.ok(list.scan);
  await assert.rejects(
    worker.run("issues.scan", [a.id, range, null]),
    /staleWrite/,
  );
});

test("a reappearing configured finding keeps its resolved decision and identity until explicitly reopened", async (t) => {
  const { s, a } = await fixture(t);
  await s.importCsv(a.id, "one.csv", csv("A", [[at(0), "3"]]));
  const key = m.streamOf("S1", "CO2", "mass", "kg"),
    payload = {
      interval_minutes: null,
      maximum: "2",
      unit: "kg",
      change_percent: null,
    };
  let config = await s.monitor.save(
    a.id,
    key,
    null,
    payload,
    "Synthetic first threshold",
  );
  await scan(s, a.id);
  const issue = s.issues.list(a.id, filter({ category: "threshold" })).rows[0];
  config = await s.monitor.save(
    a.id,
    key,
    config.hash,
    { ...payload, maximum: "4" },
    "Synthetic revised policy",
  );
  await scan(s, a.id);
  let updated = detail(s, a.id, issue.id);
  assert.equal(updated.presence, "absent");
  await decide(
    s,
    a.id,
    updated,
    "resolved",
    "Synthetic no longer reproduced under revised policy",
  );
  await s.monitor.save(
    a.id,
    key,
    config.hash,
    payload,
    "Synthetic policy restored",
  );
  await scan(s, a.id);
  updated = detail(s, a.id, issue.id);
  assert.equal(updated.presence, "present");
  assert.equal(updated.status, "resolved");
  assert.equal(updated.id, issue.id);
  await decide(
    s,
    a.id,
    updated,
    "under_review",
    "Synthetic explicit reopening",
  );
  assert.equal(detail(s, a.id, issue.id).status, "under_review");
});

test("tail truncation and head rewinds fail closed even if append-only delete guards are restored", async (t) => {
  const { s, a } = await fixture(t);
  await s.importCsv(a.id, "bad.csv", csv("A", [[at(0), "bad"]]));
  await scan(s, a.id);
  const issue = s.issues.list(a.id, filter()).rows[0];
  await decide(s, a.id, issue, "under_review");
  assert.throws(
    () => s.db.run("UPDATE issue_heads SET sequence=sequence-1"),
    /forward/,
  );
  assert.throws(() => s.db.run("DELETE FROM issue_heads"), /deleted/);
  assert.throws(
    () =>
      s.db.run("INSERT OR REPLACE INTO issue_heads SELECT * FROM issue_heads"),
    /replaced/,
  );
  s.db.run("DROP TRIGGER issue_events_no_delete");
  s.db.run("DELETE FROM issue_events WHERE issue_id=? AND sequence=2", [
    issue.id,
  ]);
  s.db.run(
    require("../src/issues-schema-v22.cjs").TRIGGERS.issue_events_no_delete,
  );
  assert.throws(() => detail(s, a.id, issue.id), /issues.integrity/);
});

test("XLSX title mappings, unavailable mappings and file findings preserve supported navigation boundaries", async (t) => {
  const { s, a } = await fixture(t),
    { writeWorkbook } = require("../src/openxml.cjs");
  const book = (source) =>
    Buffer.from(
      writeWorkbook([
        [
          "Journal",
          [
            ["Synthetic title"],
            HEADER.trim().split(","),
            ["bad", "A", source, at(0), "CO2", "bad", "kg", "raw"],
          ],
        ],
      ]),
    );
  const bytes = book("S1");
  const mapped = await s.importMapped(
    a.id,
    "mapped.xlsx",
    bytes,
    s.previewIntake(a.id, "mapped.xlsx", bytes).mapping,
  );
  const legacy = await s.importCsv(a.id, "legacy.xlsx", book("S2"));
  const broken = await s.importCsv(
    a.id,
    "columns.csv",
    Buffer.from(HEADER + "x,A,S4,2026-10-01T00:00:00Z,CO2,1,kg,raw,extra\n"),
  );
  await scan(s, a.id);
  const all = s.issues.state(a.id).issues;
  const find = (id, code) =>
    [...all.values()].find(
      (i) => i.identity.import_id === id && i.identity.code === code,
    ).latest.evidence.records[0];
  assert.equal(find(mapped.id, "invalid_number").file_row, 3);
  assert.equal(find(mapped.id, "invalid_number").row, 2);
  assert.equal(find(legacy.id, "invalid_number").file_row, null);
  assert.equal(find(broken.id, "column_count").row, null);
  assert.equal(find(broken.id, "column_count").file_row, 2);
});

test("capacity failure is atomic, an empty register detects new data as stale, and multiline decisions remain verbatim", async (t) => {
  const { s, a } = await fixture(t);
  await s.importCsv(a.id, "good.csv", csv("A", [[at(0), "1"]]));
  await scan(s, a.id);
  assert.equal(s.issues.list(a.id, filter()).total, 0);
  await s.importCsv(a.id, "bad.csv", csv("A", [[at(1), "bad"]]));
  assert.equal(s.issues.list(a.id, filter()).needs_reevaluation, true);
  await scan(s, a.id);
  const issue = s.issues.list(a.id, filter({ severity: "error" })).rows[0],
    text =
      "Synthetic source investigation\nNext line with <script>literal</script>";
  await s.issues.review(a.id, issue.id, issue.head, "note", null, text);
  assert.equal(detail(s, a.id, issue.id).history[0].reason, text);
  const before = s.issues.list(a.id, filter()),
    key = m.streamOf("S1", "CO2", "mass", "kg");
  await s.monitor.save(
    a.id,
    key,
    null,
    { interval_minutes: 1, maximum: null, unit: "kg", change_percent: null },
    "Synthetic one-minute schedule",
  );
  assert.throws(
    () => scan(s, a.id, { start: at(0), end: "2026-10-20T00:00:00Z" }),
    /tooMuchData/,
  );
  const after = s.issues.list(a.id, filter());
  assert.equal(after.total, before.total);
  assert.equal(after.scan.hash, before.scan.hash);
});

test("WAL snapshot cache stamps cannot trust a later external edit after the snapshot closes", async (t) => {
  const { s, a, dir } = await fixture(t);
  const report = await s.importCsv(
    a.id,
    "snapshot.csv",
    csv("A", [[at(0), "1"]]),
  );
  const other = await LocalStore.open(dir);
  try {
    const before = s.issues.fingerprint(a.id);
    s.issues.read(a.id, () => {
      assert.equal(s.issues.fingerprint(a.id), before); // establish a read snapshot
      rawRun(
        other,
        "UPDATE imports SET filename='external-edit.csv' WHERE id=?",
        [report.id],
      );
      s._syncedEpoch = null;
      assert.equal(
        s.getImport(report.id).integrity.status,
        "verified",
        "old snapshot remains internally valid",
      );
    });
    assert.notEqual(s.issues.fingerprint(a.id), before);
    assert.equal(
      s.getImport(report.id).integrity.status,
      "mismatch",
      "the next transaction must not reuse a snapshot epoch",
    );
  } finally {
    await other.close();
  }
});
