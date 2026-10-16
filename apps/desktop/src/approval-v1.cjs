"use strict";
// Frozen internal approval protocol. OS attribution is not an employee identity or EDS.
const { createHash } = require("node:crypto");
const canonical = require("./report-canonical-v1.cjs");
const VERSION = "internal-approval-v1",
  MAX_DECISIONS = 50;
const fail = (code = "invalidRequest") => {
  throw Error("approval." + code);
};
const hashBytes = (bytes) => createHash("sha256").update(bytes).digest("hex");
const NEXT = Object.freeze({
  PREPARED: Object.freeze(["REQUESTED"]),
  REQUESTED: Object.freeze(["RETURNED", "REVIEWED_INTERNALLY"]),
  RETURNED: Object.freeze(["REQUESTED"]),
  REVIEWED_INTERNALLY: Object.freeze([]),
});
function fields(value, keys) {
  if (
    !value ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    Object.keys(value).length !== keys.length ||
    keys.some((k) => !Object.hasOwn(value, k))
  )
    fail("integrityMismatch");
  return value;
}
function id(value) {
  if (
    typeof value !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
      value,
    )
  )
    fail("integrityMismatch");
}
function text(value, max) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > max ||
    /[\x00-\x1f\x7f]/.test(value)
  )
    fail("integrityMismatch");
}
function attribution(value) {
  id(value.id);
  text(value.actor, 256);
  text(value.reason, 1000);
  if (
    typeof value.created_at !== "string" ||
    !Number.isFinite(Date.parse(value.created_at)) ||
    new Date(value.created_at).toISOString() !== value.created_at
  )
    fail("integrityMismatch");
}
function validateRoot(root) {
  fields(root, [
    "id",
    "facility_id",
    "period_id",
    "report_revision_id",
    "report_sha256",
    "report_json_sha256",
    "report_xlsx_sha256",
    "report_manifest",
    "version",
    "actor",
    "created_at",
    "reason",
    "actor_kind",
    "internal_only",
    "signed",
    "submitted",
  ]);
  if (canonical.bytes(root).length > 8 * 1024 * 1024) fail("tooMuchData");
  attribution(root);
  id(root.facility_id);
  id(root.period_id);
  id(root.report_revision_id);
  if (
    root.version !== VERSION ||
    root.actor_kind !== "OS_ACCOUNT" ||
    root.internal_only !== true ||
    root.signed !== false ||
    root.submitted !== false
  )
    fail("integrityMismatch");
  const m = root.report_manifest;
  if (
    m.id !== root.report_revision_id ||
    m.facility_id !== root.facility_id ||
    m.period_id !== root.period_id ||
    !m.result.technical_ready_for_specialist_review ||
    canonical.sha(m) !== root.report_sha256 ||
    root.report_json_sha256 !== root.report_sha256
  )
    fail("integrityMismatch");
  const reportEngine = require("./report-package-v1.cjs");
  if (
    m.result.engine_version !== reportEngine.VERSION ||
    canonical.sha(reportEngine.build(m.result.input_manifest)) !==
      canonical.sha(m.result)
  )
    fail("integrityMismatch");
  const bytes = require("./report-export-v1.cjs").exportRevision(
    { manifest: m, output_sha256: root.report_sha256 },
    "xlsx",
  );
  if (hashBytes(bytes) !== root.report_xlsx_sha256) fail("integrityMismatch");
  return root;
}
function replay(root, rootHash, decisions) {
  validateRoot(root);
  if (
    canonical.sha(root) !== rootHash ||
    !Array.isArray(decisions) ||
    decisions.length > MAX_DECISIONS
  )
    fail("integrityMismatch");
  let head = rootHash,
    state = "PREPARED",
    sequence = 0;
  const ids = new Set([root.id]);
  for (const item of decisions) {
    fields(item, ["payload", "output_sha256"]);
    const p = fields(item.payload, [
      "id",
      "packet_id",
      "sequence",
      "previous_sha256",
      "decision",
      "reason",
      "actor",
      "created_at",
      "version",
    ]);
    attribution(p);
    if (
      p.version !== VERSION ||
      p.packet_id !== root.id ||
      p.sequence !== ++sequence ||
      p.previous_sha256 !== head ||
      !NEXT[state].includes(p.decision) ||
      ids.has(p.id) ||
      canonical.sha(p) !== item.output_sha256
    )
      fail("integrityMismatch");
    ids.add(p.id);
    head = item.output_sha256;
    state = p.decision;
  }
  return { state, head_sha256: head, sequence };
}
function decision(root, rootHash, decisions, input, actor) {
  const current = replay(root, rootHash, decisions);
  if (decisions.length >= MAX_DECISIONS) fail("tooMuchData");
  if (input.expected_head_sha256 !== current.head_sha256)
    fail("revisionRequired");
  if (!NEXT[current.state].includes(input.decision)) fail("invalidTransition");
  const payload = {
    ...actor,
    packet_id: root.id,
    sequence: current.sequence + 1,
    previous_sha256: current.head_sha256,
    decision: input.decision,
    reason: input.reason,
    version: VERSION,
  };
  attribution(payload);
  return { payload, output_sha256: canonical.sha(payload) };
}
function exportPacket(root, rootHash, decisions) {
  const current = replay(root, rootHash, decisions);
  return canonical.bytes({
    package_version: VERSION,
    disclaimer:
      "Internal review evidence only. OS attribution is not an authenticated employee approval, electronic signature or government submission.",
    root,
    root_sha256: rootHash,
    decisions,
    ...current,
  });
}
module.exports = {
  VERSION,
  MAX_DECISIONS,
  NEXT,
  fail,
  hashBytes,
  replay,
  decision,
  exportPacket,
};
