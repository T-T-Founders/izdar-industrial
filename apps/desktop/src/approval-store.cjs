"use strict";
const { randomUUID } = require("node:crypto"),
  os = require("node:os");
const core = require("./core-domain.cjs"),
  canonical = require("./report-canonical-v1.cjs"),
  protocol = require("./approval.cjs");
const fail = (code) => {
  throw Error("approval." + code);
};
function all(db, sql, args = []) {
  const s = db.prepare(sql);
  try {
    s.bind(args);
    const result = [];
    while (s.step()) result.push(s.getAsObject());
    return result;
  } finally {
    s.free();
  }
}
const one = (db, sql, args) => all(db, sql, args)[0] || null;
function insert(db, table, value) {
  const keys = Object.keys(value);
  db.run(
    `INSERT INTO ${table}(${keys.join(",")}) VALUES(${keys.map(() => "?").join(",")})`,
    Object.values(value),
  );
}
const attribution = () => ({
  id: randomUUID(),
  actor: os.userInfo().username,
  created_at: new Date().toISOString(),
});
function createInput(v) {
  core.object(v, ["report_revision_id", "reason"]);
  return {
    report_revision_id: core.id(v.report_revision_id),
    reason: core.text(v.reason, 1000),
  };
}
function decisionInput(v) {
  core.object(v, ["packet_id", "expected_head_sha256", "decision", "reason"]);
  if (!["REQUESTED", "RETURNED", "REVIEWED_INTERNALLY"].includes(v.decision))
    fail("invalidTransition");
  return {
    packet_id: core.id(v.packet_id),
    expected_head_sha256: core.hash(v.expected_head_sha256),
    decision: v.decision,
    reason: core.text(v.reason, 1000),
  };
}
class ApprovalStore {
  constructor(store) {
    this.store = store;
    this.db = store.db;
  }
  listApprovalPackets(periodId) {
    core.id(periodId);
    this.store.accounting.period(periodId);
    return all(
      this.db,
      `SELECT p.id,p.report_revision_id,p.output_sha256,p.actor,p.created_at,
      COALESCE((SELECT d.decision FROM approval_decisions d WHERE d.packet_id=p.id ORDER BY d.sequence DESC LIMIT 1),'PREPARED') AS state
      FROM approval_packets p WHERE p.period_id=? ORDER BY p.created_at DESC,p.id LIMIT 100`,
      [periodId],
    );
  }
  signingStatus() {
    return protocol.signingStatus();
  }
  requireCurrent(id) {
    const report = this.store.reports.inspectReport(id);
    const m = report.manifest;
    if (
      report.source_state !== "unchanged" ||
      one(this.db, "SELECT id FROM report_revisions WHERE supersedes_id=?", [
        id,
      ])
    )
      fail("staleReport");
    if (!m.result.technical_ready_for_specialist_review) fail("blockingIssues");
    return report;
  }
  makePacket(envelope) {
    const v = createInput(envelope.input),
      report = this.requireCurrent(v.report_revision_id),
      m = report.manifest;
    if (
      one(
        this.db,
        "SELECT id FROM approval_packets WHERE report_revision_id=?",
        [m.id],
      )
    )
      fail("alreadyExists");
    if (
      one(
        this.db,
        "SELECT count(*) AS n FROM approval_packets WHERE period_id=?",
        [m.period_id],
      ).n >= 100
    )
      fail("tooMuchData");
    const engine = protocol.resolve(protocol.VERSION);
    const root = {
      ...envelope.attribution,
      facility_id: m.facility_id,
      period_id: m.period_id,
      report_revision_id: m.id,
      report_sha256: report.output_sha256,
      report_json_sha256: report.output_sha256,
      report_xlsx_sha256: engine.hashBytes(
        require("./report-export-v1.cjs").exportRevision(report, "xlsx"),
      ),
      report_manifest: m,
      version: protocol.VERSION,
      reason: v.reason,
      actor_kind: "OS_ACCOUNT",
      internal_only: true,
      signed: false,
      submitted: false,
    };
    const rootHash = canonical.sha(root);
    engine.replay(root, rootHash, []);
    return {
      root,
      root_sha256: rootHash,
      decisions: [],
      state: "PREPARED",
      sequence: 0,
      head_sha256: rootHash,
      source_state: "unchanged",
      signing: this.signingStatus(),
    };
  }
  readPacket(id) {
    const row = one(this.db, "SELECT * FROM approval_packets WHERE id=?", [
      core.id(id),
    ]);
    if (!row) fail("notFound");
    const root = JSON.parse(row.payload_json),
      engine = protocol.resolve(row.version);
    if (
      [
        "id",
        "facility_id",
        "period_id",
        "report_revision_id",
        "report_sha256",
        "version",
        "actor",
        "created_at",
      ].some((k) => row[k] !== root[k])
    )
      fail("integrityMismatch");
    const rows = all(
      this.db,
      "SELECT * FROM approval_decisions WHERE packet_id=? ORDER BY sequence LIMIT 51",
      [id],
    );
    const decisions = rows.map((row) => {
      const payload = JSON.parse(row.payload_json);
      if (
        row.facility_id !== root.facility_id ||
        [
          "id",
          "packet_id",
          "sequence",
          "previous_sha256",
          "decision",
          "version",
          "actor",
          "created_at",
        ].some((k) => row[k] !== payload[k])
      )
        fail("integrityMismatch");
      return { payload, output_sha256: row.output_sha256 };
    });
    const current = engine.replay(root, row.output_sha256, decisions);
    const report = this.store.reports.readRevision(root.report_revision_id);
    if (
      report.output_sha256 !== root.report_sha256 ||
      canonical.sha(report.manifest) !== canonical.sha(root.report_manifest)
    )
      fail("integrityMismatch");
    return { root, root_sha256: row.output_sha256, decisions, ...current };
  }
  inspectPacket(id) {
    const packet = this.readPacket(id),
      report = this.store.reports.inspectReport(packet.root.report_revision_id);
    const newer = one(
      this.db,
      "SELECT id FROM report_revisions WHERE supersedes_id=?",
      [packet.root.report_revision_id],
    );
    return {
      ...packet,
      source_state: newer ? "superseded_report" : report.source_state,
      signing: this.signingStatus(),
    };
  }
  makeDecision(envelope) {
    const v = decisionInput(envelope.input),
      packet = this.readPacket(v.packet_id);
    this.requireCurrent(packet.root.report_revision_id);
    const engine = protocol.resolve(packet.root.version),
      item = engine.decision(
        packet.root,
        packet.root_sha256,
        packet.decisions,
        v,
        envelope.attribution,
      );
    const decisions = [...packet.decisions, item];
    return {
      ...packet,
      decisions,
      ...engine.replay(packet.root, packet.root_sha256, decisions),
      source_state: "unchanged",
      signing: this.signingStatus(),
    };
  }
  async write(operation, input, persist) {
    const commit = async () => {
      await this.store._dailyBackup();
      this.db.run("BEGIN IMMEDIATE");
      try {
        const built = await require("./core-worker.cjs").runCore(
          this.store.path,
          { input, attribution: attribution() },
          operation,
        );
        persist(built);
        this.db.run("COMMIT");
        return built;
      } catch (error) {
        this.db.run("ROLLBACK");
        throw error;
      }
    };
    const pending = this.store.tail.then(commit);
    this.store.tail = pending.catch(() => {});
    return pending;
  }
  async createApprovalPacket(input) {
    const v = createInput(input);
    return this.write("approvalCreate", v, (built) => {
      const r = built.root;
      insert(this.db, "approval_packets", {
        id: r.id,
        facility_id: r.facility_id,
        period_id: r.period_id,
        report_revision_id: r.report_revision_id,
        report_sha256: r.report_sha256,
        version: r.version,
        actor: r.actor,
        created_at: r.created_at,
        payload_json: JSON.stringify(r),
        output_sha256: built.root_sha256,
      });
      return r.id;
    });
  }
  async appendApprovalDecision(input) {
    const v = decisionInput(input);
    return this.write("approvalDecide", v, (built) => {
      const item = built.decisions.at(-1),
        p = item.payload;
      const { reason, ...fields } = p;
      void reason;
      insert(this.db, "approval_decisions", {
        ...fields,
        facility_id: built.root.facility_id,
        payload_json: JSON.stringify(p),
        output_sha256: item.output_sha256,
      });
    });
  }
  exportSnapshot(id) {
    const packet = this.inspectPacket(id);
    return {
      bytes: protocol
        .resolve(packet.root.version)
        .exportPacket(packet.root, packet.root_sha256, packet.decisions),
      id: packet.root.id,
      head_sha256: packet.head_sha256,
      source_state: packet.source_state,
    };
  }
  getApprovalPacket(id) {
    return require("./core-worker.cjs").runCore(
      this.store.path,
      core.id(id),
      "approvalReplay",
    );
  }
  buildApprovalExport(id) {
    return require("./core-worker.cjs").runCore(
      this.store.path,
      core.id(id),
      "approvalExport",
    );
  }
}
module.exports = { ApprovalStore };
