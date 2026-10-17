"use strict";
const FIXED_AT = "2026-10-01T00:00:00.000Z"; // frozen: fixtures must not depend on the clock
const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs/promises"),
  os = require("node:os"),
  path = require("node:path");
const { LocalStore } = require("../src/storage.cjs"),
  { reportFixture } = require("./helpers/report-fixture.cjs"),
  engine = require("../src/approval-v1.cjs"),
  canonical = require("../src/report-canonical-v1.cjs");
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-approval-")),
    s = await LocalStore.open(dir);
  t.after(async () => {
    await s.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const x = await reportFixture(s, "A"),
    report = await s.reports.createReportRevision(x.input("pek"));
  const packet = await s.approvals.createApprovalPacket({
    report_revision_id: report.manifest.id,
    reason: "Synthetic internal packet",
  });
  const append = (p, decision) =>
    s.approvals.appendApprovalDecision({
      packet_id: p.root.id,
      expected_head_sha256: p.head_sha256,
      decision,
      reason: "Synthetic " + decision,
    });
  return { s, x, report, packet, append, dir };
}
test("immutable exact-report packet, complete internal lifecycle, portable chain and report export digests", async (t) => {
  const { s, report, packet, append } = await fixture(t);
  assert.equal(packet.root.report_sha256, report.output_sha256);
  for (const format of ["json", "xlsx"])
    assert.equal(
      engine.hashBytes(
        (await s.reports.buildReportExport(report.manifest.id, format)).bytes,
      ),
      packet.root["report_" + format + "_sha256"],
    );
  let p = packet;
  for (const decision of [
    "REQUESTED",
    "RETURNED",
    "REQUESTED",
    "REVIEWED_INTERNALLY",
  ])
    p = await append(p, decision);
  assert.equal(p.state, "REVIEWED_INTERNALLY");
  assert.equal(p.sequence, 4);
  const current = await s.approvals.getApprovalPacket(p.root.id);
  assert.equal(current.head_sha256, p.head_sha256);
  assert.equal(current.signing.available, false);
  assert.equal(current.root.actor, os.userInfo().username);
  assert.equal(current.root.actor_kind, "OS_ACCOUNT");
  const a = await s.approvals.buildApprovalExport(p.root.id),
    b = await s.approvals.buildApprovalExport(p.root.id);
  assert.deepEqual(a.bytes, b.bytes);
  const portable = JSON.parse(Buffer.from(a.bytes).toString());
  assert.equal(portable.root.signed, false);
  assert.equal(portable.root.submitted, false);
  assert.deepEqual(
    engine.replay(portable.root, portable.root_sha256, portable.decisions),
    { state: p.state, sequence: 4, head_sha256: p.head_sha256 },
  );
  await assert.rejects(append(p, "REQUESTED"), /invalidTransition/);
  for (const table of ["approval_packets", "approval_decisions"]) {
    assert.throws(() => s.db.run("DELETE FROM " + table), /append-only/);
    assert.throws(
      () => s.db.run("UPDATE " + table + " SET actor='other'"),
      /append-only/,
    );
  }
  assert.equal(s.db.exec("PRAGMA foreign_key_check").length, 0);
});
test("concurrent decisions use expected head: exactly one succeeds, stale/fabricated/signature input is refused", async (t) => {
  const { s, packet, report, append } = await fixture(t);
  const result = await Promise.allSettled([
    append(packet, "REQUESTED"),
    append(packet, "REQUESTED"),
  ]);
  assert.equal(result.filter((r) => r.status === "fulfilled").length, 1);
  assert.match(
    result.find((r) => r.status === "rejected").reason.message,
    /revisionRequired/,
  );
  assert.equal(
    (await s.approvals.getApprovalPacket(packet.root.id)).sequence,
    1,
  );
  await assert.rejects(
    s.approvals.createApprovalPacket({
      report_revision_id: report.manifest.id,
      reason: "Duplicate",
    }),
    /alreadyExists/,
  );
  await assert.rejects(append(packet, "SIGNED"), /invalidTransition/);
  await assert.rejects(
    s.approvals.createApprovalPacket({
      report_revision_id: report.manifest.id,
      reason: "Synthetic",
      actor: "Director",
    }),
    /invalidRequest/,
  );
});
for (const change of ["correction", "report", "stream"])
  test(`${change}: stale approvals blocked, historical package remains byte-identical`, async (t) => {
    const { s, x, report, packet, append } = await fixture(t),
      before = (await s.approvals.buildApprovalExport(packet.root.id)).bytes;
    if (change === "correction")
      await s.remediateRow(
        x.importedReport.id,
        2,
        "replace",
        "6",
        "Synthetic post-packet correction",
      );
    if (change === "report")
      await s.reports.createReportRevision({
        ...x.input("pek"),
        supersedes_id: report.manifest.id,
        reason: "Synthetic new report revision",
      });
    if (change === "stream") {
      const catalog = await x.revision("catalog", "NO2", {
        name: "Synthetic NO2",
        aliases: ["NO2"],
        units: ["kg"],
        reference: "Synthetic",
      });
      const imported = await x.imported([
        { value: "2", indicator: "NO2", time: "2026-08-01T00:00:00Z" },
      ]);
      await x.bind(imported, 2, {
        catalog_revision_id: catalog.id,
        period_id: x.period.id,
        start: x.period.start_original,
        end: x.period.end_original,
      });
    }
    const p = await s.approvals.getApprovalPacket(packet.root.id);
    assert.equal(
      p.source_state,
      change === "report" ? "superseded_report" : "changed_since_snapshot",
    );
    await assert.rejects(append(p, "REQUESTED"), /staleReport/);
    assert.deepEqual(
      (await s.approvals.buildApprovalExport(p.root.id)).bytes,
      before,
    );
    assert.equal(s.verifyImport(x.importedReport.id).status, "verified");
  });
test("latest report gets a separate packet without inherited approval; periods/sites are isolated", async (t) => {
  const { s, x, report, packet, append } = await fixture(t);
  let old = await append(packet, "REQUESTED");
  old = await append(old, "REVIEWED_INTERNALLY");
  const next = await s.reports.createReportRevision({
    ...x.input("pek"),
    supersedes_id: report.manifest.id,
  });
  const fresh = await s.approvals.createApprovalPacket({
    report_revision_id: next.manifest.id,
    reason: "Synthetic successor",
  });
  assert.equal(fresh.state, "PREPARED");
  assert.equal(fresh.sequence, 0);
  assert.notEqual(fresh.root_sha256, old.root_sha256);
  assert.equal(
    (await s.approvals.getApprovalPacket(old.root.id)).head_sha256,
    old.head_sha256,
  );
  const other = await reportFixture(s, "B");
  assert.deepEqual(s.approvals.listApprovalPackets(other.period.id), []);
  assert.equal(s.approvals.listApprovalPackets(x.period.id).length, 2);
});
test("blocking draft cannot become an approval packet and failed write rolls back cleanly", async (t) => {
  const { s, x, report } = await fixture(t);
  const blocked = await s.reports.createReportRevision({
    ...x.input("pek", false),
    supersedes_id: report.manifest.id,
  });
  await assert.rejects(
    s.approvals.createApprovalPacket({
      report_revision_id: blocked.manifest.id,
      reason: "Missing data",
    }),
    /blockingIssues/,
  );
  assert.equal(s.approvals.listApprovalPackets(x.period.id).length, 1);
  await s.addOrganization("Writer works after rollback");
});
test("corrupt decision sequence, payload and artifact are rejected even with a recomputed local payload hash", async (t) => {
  const { s, packet, append } = await fixture(t),
    p = await append(packet, "REQUESTED");
  const bad = structuredClone(p.decisions);
  bad[0].payload.sequence = 2;
  bad[0].output_sha256 = canonical.sha(bad[0].payload);
  assert.throws(
    () => engine.replay(p.root, p.root_sha256, bad),
    /integrityMismatch/,
  );
  const root = structuredClone(p.root);
  root.report_xlsx_sha256 = "0".repeat(64);
  assert.throws(
    () => engine.replay(root, canonical.sha(root), []),
    /integrityMismatch/,
  );
  s.db.run("DROP TRIGGER approval_decisions_no_update");
  s.db.run(
    "UPDATE approval_decisions SET actor='tampered',payload_json=json_set(payload_json,'$.actor','tampered') WHERE packet_id=?",
    [p.root.id],
  );
  await assert.rejects(
    s.approvals.getApprovalPacket(p.root.id),
    /integrityMismatch/,
  );
});
test("versioned approval protocol bounds decisions and refuses fabricated signing/report-engine claims", async (t) => {
  const { packet } = await fixture(t),
    root = packet.root;
  const decisions = [];
  for (let n = 0; n < 50; n++)
    decisions.push(
      engine.decision(
        root,
        packet.root_sha256,
        decisions,
        {
          expected_head_sha256:
            decisions.at(-1)?.output_sha256 || packet.root_sha256,
          decision: n % 2 === 0 ? "REQUESTED" : "RETURNED",
          reason: "Synthetic bounded review",
        },
        {
          id: require("node:crypto").randomUUID(),
          actor: "synthetic",
          created_at: FIXED_AT,
        },
      ),
    );
  assert.equal(engine.replay(root, packet.root_sha256, decisions).sequence, 50);
  assert.throws(
    () => engine.decision(root, packet.root_sha256, decisions, {}, {}),
    /tooMuchData/,
  );
  const signed = structuredClone(root);
  signed.signed = true;
  assert.throws(
    () => engine.replay(signed, canonical.sha(signed), []),
    /integrityMismatch/,
  );
  const fake = structuredClone(root);
  fake.report_manifest.result.engine_version = "unverified-legal-engine";
  fake.report_sha256 = canonical.sha(fake.report_manifest);
  fake.report_json_sha256 = fake.report_sha256;
  assert.throws(
    () => engine.replay(fake, canonical.sha(fake), []),
    /integrityMismatch/,
  );
  assert.throws(
    () => require("../src/approval.cjs").resolve("future"),
    /unsupportedVersion/,
  );
  const oversized = structuredClone(root);
  oversized.report_manifest.extra = "x".repeat(8 * 1024 * 1024);
  assert.throws(
    () => engine.replay(oversized, packet.root_sha256, []),
    /tooMuchData/,
  );
});
test("SQLite independently refuses a skipped decision or cross-facility decision binding", async (t) => {
  const { s, packet, append } = await fixture(t),
    p = await append(packet, "REQUESTED");
  const valid = engine.decision(
    p.root,
    p.root_sha256,
    p.decisions,
    {
      expected_head_sha256: p.head_sha256,
      decision: "RETURNED",
      reason: "Synthetic SQL guard",
    },
    {
      id: require("node:crypto").randomUUID(),
      actor: "synthetic",
      created_at: FIXED_AT,
    },
  );
  function attempt(payload, facility) {
    s.db.run(
      "INSERT INTO approval_decisions(id,packet_id,facility_id,sequence,previous_sha256,decision,version,actor,created_at,payload_json,output_sha256) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
      [
        payload.id,
        payload.packet_id,
        facility,
        payload.sequence,
        payload.previous_sha256,
        payload.decision,
        payload.version,
        payload.actor,
        payload.created_at,
        JSON.stringify(payload),
        canonical.sha(payload),
      ],
    );
  }
  assert.throws(
    () => attempt({ ...valid.payload, sequence: 3 }, p.root.facility_id),
    /invalid approval decision chain/,
  );
  assert.throws(
    () => attempt(valid.payload, require("node:crypto").randomUUID()),
    /FOREIGN KEY/,
  );
  assert.equal((await s.approvals.getApprovalPacket(p.root.id)).sequence, 1);
});
