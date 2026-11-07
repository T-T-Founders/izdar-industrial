"use strict";
// Admission policy only. Frozen verifier/converter remain the sole evidence reader.
const gateway = require("./gateway-evidence-v1.cjs");
const schema = require("./gateway-handoff-schema-v24.cjs");
const { createHash } = require("node:crypto");
const { canonicalJson } = require("./rules/canonical.cjs");
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const PROTOCOL = gateway.VERSION;
function protocol(hub, folder) {
  schema.verify(hub.db);
  const row = hub.db.all(
    "SELECT * FROM hub_gateway_folders WHERE folder_id=?",
    [folder.id],
  )[0];
  if (!row) {
    if (
      hub.db.all(
        "SELECT id FROM hub_jobs WHERE folder_id=? AND lower(filename) LIKE '%.json' LIMIT 1",
        [folder.id],
      ).length
    )
      throw Error("hub.integrityMismatch");
    return "tabular";
  }
  if (
    row.protocol !== PROTOCOL ||
    row.approval_hash !== sha(Buffer.from(folder.config_hash + ":" + PROTOCOL))
  )
    throw Error("hub.integrityMismatch");
  return PROTOCOL;
}
function approve(hub, folder) {
  hub.db.run("INSERT INTO hub_gateway_folders VALUES(?,?,?)", [
    folder.id,
    PROTOCOL,
    sha(Buffer.from(folder.config_hash + ":" + PROTOCOL)),
  ]);
}
function verifyHistory(store, facility) {
  // No partial history: refuse over-capacity rather than miss an overlap or damaged anchor.
  store._forgetEpoch();
  store._gatewayCache?.clear();
  store._facilityForIntake(facility);
  const org = store.db.all(
    "SELECT organization_id FROM facilities WHERE id=?",
    [facility],
  )[0].organization_id;
  const rows = store.db.all(
    "SELECT i.id FROM imports i JOIN facilities f ON f.id=i.facility_id WHERE i.facility_id=? OR (i.source_format='gateway-json' AND f.organization_id=?) LIMIT 2001",
    [facility, org],
  );
  if (rows.length > 2000) throw Error("hub.gatewayHistoryCapacity");
  for (const row of rows)
    if (store.verifyImport(row.id).status !== "verified")
      throw Error("hub.integrityMismatch");
}
function sourceMapping(store, facility, channels) {
  const known = store.accounting.listEmissionSources(facility);
  return channels.map((c) => ({
    gateway_source_id: c.source_id,
    canonical_source_id: c.source_id,
    accounting_source_id: known.find((s) => s.code === c.source_id)?.id || null,
  }));
}
function receipt(hub, id, importId, source, allowSynthetic, acceptLinks) {
  const job = hub.db.all("SELECT * FROM hub_jobs WHERE id=?", [id])[0],
    event = hub._verifyEvents("job", id);
  const payload = {
    version: "gateway-handoff-v1",
    verifier: PROTOCOL,
    run_id: source.run_id,
    profile_sha256: source.profile_sha256,
    package_sha256: source.sha256,
    chain_snapshot: source.chain_snapshot,
    after: source.after,
    next_after: source.next_after,
    chain: hub.store._gatewayAssess(job.facility_id, source, importId),
    source_mapping: sourceMapping(
      hub.store,
      job.facility_id,
      source.profile.channels,
    ),
    allow_synthetic: allowSynthetic,
    accept_unverified_links: acceptLinks,
    review_head: hub._events("job", id).at(-2).hash,
    actor: event.actor,
    created_at: event.created_at,
  };
  const body = {
    job_id: id,
    import_id: importId,
    source_sha256: job.sha256,
    completion_hash: event.hash,
    payload_json: canonicalJson(payload),
  };
  hub.db.run("INSERT INTO hub_gateway_receipts VALUES(?,?,?,?,?,?)", [
    ...Object.values(body),
    sha(Buffer.from(canonicalJson(body))),
  ]);
}
function verifyReceipt(hub, job) {
  const row = hub.db.all("SELECT * FROM hub_gateway_receipts WHERE job_id=?", [
    job.id,
  ])[0];
  if (!row) throw Error("hub.integrityMismatch");
  const { hash, ...body } = row;
  const imported = hub.db.all(
    "SELECT facility_id,sha256,source_format FROM imports WHERE id=?",
    [row.import_id],
  )[0];
  if (
    hash !== sha(Buffer.from(canonicalJson(body))) ||
    row.source_sha256 !== job.sha256 ||
    row.import_id !== job.import_id ||
    row.completion_hash !== hub._verifyEvents("job", job.id).hash ||
    !imported ||
    imported.facility_id !== job.facility_id ||
    imported.sha256 !== job.sha256 ||
    imported.source_format !== "gateway-json"
  )
    throw Error("hub.integrityMismatch");
  return JSON.parse(row.payload_json);
}
function preview(hub, facility, id) {
  const job = hub.job(id, facility, true);
  if (job.protocol !== PROTOCOL || job.state !== "needs_review")
    throw Error("hub.busy");
  if (hub.folder(job.folder_id).state !== "active")
    throw Error("hub.folderPaused");
  verifyHistory(hub.store, facility);
  const exact = hub.db.all(
    "SELECT id FROM imports WHERE facility_id=? AND sha256=?",
    [facility, job.sha256],
  )[0];
  const review = hub.store._gatewayReview(
    facility,
    job.source_bytes,
    exact?.id || null,
  );
  // inspect() reports canonical digest; admission separately pins the actual source bytes.
  return {
    ...review,
    source_mapping: sourceMapping(hub.store, facility, review.channels),
    source_sha256: job.sha256,
    queue_job_id: id,
    queue_head: hub._verifyEvents("job", id).hash,
    filename: job.filename,
  };
}
async function commit(hub, facility, id, head, allowSynthetic, acceptLinks) {
  if (
    typeof head !== "string" ||
    typeof allowSynthetic !== "boolean" ||
    typeof acceptLinks !== "boolean"
  )
    throw Error("hub.invalidRequest");
  let job;
  await hub.store._mutate(() => {
    job = hub.job(id, facility, true);
    if (
      job.protocol !== PROTOCOL ||
      job.state !== "needs_review" ||
      hub._verifyEvents("job", id).hash !== head
    )
      throw Error("hub.gatewayStale");
    if (hub.folder(job.folder_id).state !== "active")
      throw Error("hub.folderPaused");
    hub.reserveProcessing(id);
    hub._append("job", id, "processing", "hub.gatewayOperatorReview");
  });
  try {
    return await hub.store.importGateway(
      facility,
      job.filename,
      job.source_bytes,
      allowSynthetic,
      acceptLinks,
      { queueJobId: id },
    );
  } catch (error) {
    const reason = require("./security.cjs").userFacing(String(error.message))
      ? String(error.message)
      : "hub.processingFailed";
    await hub.store._mutate(() => {
      if (hub.job(id).state === "processing")
        hub._append("job", id, "needs_review", reason);
    });
    throw error;
  }
}
module.exports = {
  PROTOCOL,
  protocol,
  approve,
  verifyHistory,
  preview,
  commit,
  receipt,
  verifyReceipt,
};
