"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs/promises"),
  os = require("node:os"),
  path = require("node:path");
const { spawnSync } = require("node:child_process");
const { LocalStore } = require("../src/storage.cjs"),
  { ImportWorker } = require("../src/import-worker.cjs"),
  { IntakeHub } = require("../src/intake-hub.cjs"),
  paths = require("../src/hub-paths.cjs");
const { rawRun } = require("./helpers/import-guards.cjs");
const bytes = (name) =>
  fs.readFile(path.join(__dirname, "fixtures/gateway", name + ".json"));
async function fixture(t) {
  const root = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), "gateway-hub-")),
    ),
    incoming = path.join(root, "incoming"),
    data = path.join(root, "data");
  await fs.mkdir(incoming);
  let s = await LocalStore.open(data),
    worker = new ImportWorker(s);
  const org = await s.addOrganization("Synthetic Gateway queue"),
    a = await s.addFacility(org.id, "PLANT_A", "Synthetic A"),
    b = await s.addFacility(org.id, "B", "Synthetic B");
  const folder = await s.hub.addFolder(
    a.id,
    await paths.approveDirectory(incoming),
    "gateway-evidence-v1",
  );
  t.after(async () => {
    await worker.close();
    await s.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  const x = {
    root,
    incoming,
    data,
    a,
    b,
    folder,
    get s() {
      return s;
    },
    get worker() {
      return worker;
    },
    async reopen() {
      await worker.close();
      await s.close();
      s = await LocalStore.open(data);
      worker = new ImportWorker(s);
    },
    async enqueue(name = "simulator", filename = name + ".json") {
      return s.hub.enqueue(
        folder.id,
        filename,
        await bytes(name),
        "fingerprint:" + filename,
      );
    },
    async review(id) {
      return worker.run("hub.gatewayPreview", [a.id, id]);
    },
    async commit(id, allow = true, links = false) {
      const p = await x.review(id);
      return worker.run("hub.commitGateway", [
        a.id,
        id,
        p.queue_head,
        allow,
        links,
      ]);
    },
  };
  return x;
}
const filter = {
  source: "",
  substance: "",
  parameter: "",
  start: "2026-10-01T00:00:00Z",
  end: "2026-10-02T00:00:00Z",
  quality: "all",
  page: 0,
  gap_page: 0,
};
test("only approved Gateway folders admit canonical verified packages; arbitrary/corrupt JSON never enters queue", async (t) => {
  const x = await fixture(t),
    ordinary = path.join(x.root, "ordinary");
  await fs.mkdir(ordinary);
  const regular = await x.s.hub.addFolder(
    x.a.id,
    await paths.approveDirectory(ordinary),
  );
  await assert.rejects(
    x.s.hub.enqueue(regular.id, "evidence.json", await bytes("simulator"), "x"),
    /invalidRequest/,
  );
  for (const raw of [
    Buffer.from("{}"),
    Buffer.from('{"version":"readonly-acquisition-v1"}'),
    Buffer.concat([await bytes("simulator"), Buffer.from("\n")]),
  ])
    await assert.rejects(
      x.s.hub.enqueue(x.folder.id, "evidence.json", raw, "x"),
      /invalidEvidence/,
    );
  await assert.rejects(
    x.s.hub.enqueue(
      x.folder.id,
      "arbitrary.csv",
      await bytes("simulator"),
      "x",
    ),
    /invalidRequest/,
  );
  assert.equal(x.s.hub.list(x.a.id).count, 0);
  await fs.writeFile(
    path.join(x.incoming, "evidence.json"),
    await bytes("simulator"),
  );
  await fs.writeFile(path.join(x.incoming, "ignored.csv"), "not gateway");
  let now = Date.now() + 10000;
  const hub = new IntakeHub(x.s, x.worker, { clock: () => now, stableMs: 1 });
  await hub.tick();
  now += 10;
  await hub.tick();
  await hub.stop();
  assert.equal(x.s.hub.list(x.a.id).count, 1);
  assert.equal(x.s.hub.list(x.a.id).jobs[0].state, "needs_review");
  assert.equal(x.s.imports(x.a.id).length, 0);
});
test("restart, explicit synthetic review, exact byte preservation and duplicate receipts do not duplicate observations", async (t) => {
  const x = await fixture(t),
    job = await x.enqueue();
  await x.reopen();
  const decorated = await x.worker.run("profiles.decorateJobs", [
    x.a.id,
    [job.id],
  ]);
  assert.equal(decorated[0].gateway_summary.synthetic, true);
  const p = await x.review(job.id);
  assert.equal(p.synthetic, true);
  assert.equal(p.source_sha256, x.s.hub.job(job.id).sha256);
  await assert.rejects(x.commit(job.id, false), /syntheticAcknowledgement/);
  assert.equal(x.s.hub.job(job.id).state, "needs_review");
  const r = await x.commit(job.id);
  assert.equal(r.integrity.status, "verified");
  assert.equal(r.summary.accepted_rows, 3);
  assert.deepEqual(
    Buffer.from(
      x.s.db.all("SELECT original_csv FROM imports WHERE id=?", [r.id])[0]
        .original_csv,
    ),
    await bytes("simulator"),
  );
  assert.equal(x.s.hub.job(job.id).import_id, r.id);
  const duplicate = await x.enqueue("simulator", "renamed.json");
  const linked = await x.commit(duplicate.id);
  assert.equal(linked.id, r.id);
  assert.equal(x.s.hub.job(duplicate.id).reason, "hub.exactDuplicate");
  assert.equal(x.s.monitor.query(x.a.id, filter).count, 3);
  assert.equal(x.s.imports(x.a.id).length, 1);
  await x.s.remediateRow(
    r.id,
    2,
    "replace",
    "12",
    "Synthetic Gateway queue correction",
  );
  await x.reopen();
  assert.equal(x.s.getImport(r.id).totals[0].total_kg, 32);
  assert.equal(x.s.verifyImport(r.id).status, "verified");
  assert.equal(x.s.remediationHistory(r.id).length, 1);
  assert.equal(x.s.hub.job(job.id).sha256, r.dataset.sha256);
  assert.deepEqual(
    x.s.hub.job(job.id, x.a.id, true).source_bytes,
    await bytes("simulator"),
  );
  assert.equal(x.s.db.all("SELECT * FROM core_facts").length, 0);
});
test("quality failures, unsupported quantities and foreign facilities remain visible evidence and cannot import", async (t) => {
  const x = await fixture(t);
  for (const [name, code] of [
    ["missing", "qualityBlocked"],
    ["counter", "quantityBlocked"],
  ]) {
    const job = await x.enqueue(name),
      p = await x.review(job.id);
    assert.ok(p.blockers.includes("gateway." + code));
    assert.ok(p.samples.length);
    await assert.rejects(x.commit(job.id), new RegExp(code));
    assert.equal(x.s.hub.job(job.id).state, "needs_review");
  }
  const job = await x.enqueue();
  assert.throws(() => x.s.hub.gatewayPreview(x.b.id, job.id), /notFound/);
  const p = x.s.previewGateway(x.b.id, await bytes("simulator"));
  assert.ok(p.blockers.includes("gateway.foreignFacility"));
  const otherPath = path.join(x.root, "foreign-folder");
  await fs.mkdir(otherPath);
  const foreignFolder = await x.s.hub.addFolder(
    x.b.id,
    await paths.approveDirectory(otherPath),
    "gateway-evidence-v1",
  );
  const foreign = await x.s.hub.enqueue(
    foreignFolder.id,
    "foreign.json",
    await bytes("simulator"),
    "foreign",
  );
  const preview = await x.worker.run("hub.gatewayPreview", [
    x.b.id,
    foreign.id,
  ]);
  assert.ok(preview.blockers.includes("gateway.foreignFacility"));
  await assert.rejects(
    x.worker.run("hub.commitGateway", [
      x.b.id,
      foreign.id,
      preview.queue_head,
      true,
      false,
    ]),
    /foreignFacility/,
  );
  assert.equal(x.s.imports(x.b.id).length, 0);
  assert.equal(x.s.imports(x.a.id).length, 0);
});
test("page sequence, overlap, changed packages and history integrity fail closed without duplicate observations", async (t) => {
  const x = await fixture(t),
    second = await x.enqueue("page-two");
  await assert.rejects(x.commit(second.id), /missingPreviousPage/);
  const first = await x.enqueue("page-one");
  await x.commit(first.id);
  await x.commit(second.id);
  const n = x.s.imports(x.a.id).length,
    overlap = await x.enqueue("overlap", "page-one.json");
  assert.equal(x.s.hub.job(overlap.id).kind, "changed_source");
  await assert.rejects(x.commit(overlap.id), /duplicate|chainConflict/);
  assert.equal(x.s.imports(x.a.id).length, n);
  const fresh = await x.enqueue("simulator");
  const prior = x.s.imports(x.a.id)[0];
  rawRun(x.s, "UPDATE imports SET filename='externally changed' WHERE id=?", [
    prior.id,
  ]);
  await assert.rejects(x.review(fresh.id), /integrityMismatch/);
  await assert.rejects(x.commit(fresh.id), /integrityMismatch/);
});
test("stale queue review and paused approval cannot commit; queued JSON never falls through the CSV mapping path", async (t) => {
  const x = await fixture(t),
    job = await x.enqueue(),
    p = await x.review(job.id);
  await assert.rejects(
    x.worker.run("hub.commitGateway", [
      x.a.id,
      job.id,
      p.queue_head,
      false,
      false,
    ]),
    /syntheticAcknowledgement/,
  );
  await assert.rejects(
    x.worker.run("hub.commitGateway", [
      x.a.id,
      job.id,
      p.queue_head,
      true,
      false,
    ]),
    /gatewayStale/,
  );
  const result = await x.worker.run("hub.commit", [job.id, {}]);
  assert.equal(result.state, "needs_review");
  assert.equal(x.s.imports(x.a.id).length, 0);
  await x.s.hub.setFolder(x.a.id, x.folder.id, "paused");
  await assert.rejects(x.commit(job.id), /folderPaused/);
  await x.s.hub.setFolder(x.a.id, x.folder.id, "active");
  await x.commit(job.id);
});
test("late failure rolls back source, import and completion together; explicit durable retry succeeds", async (t) => {
  const x = await fixture(t),
    job = await x.enqueue();
  x.s.onStage = (stage) => {
    if (stage === "verifying") throw Error("Synthetic late failure");
  };
  const p = x.s.hub.gatewayPreview(x.a.id, job.id);
  await assert.rejects(
    x.s.hub.commitGateway(x.a.id, job.id, p.queue_head, true, false),
    /Synthetic late failure/,
  );
  assert.equal(x.s.imports(x.a.id).length, 0);
  assert.equal(x.s.hub.job(job.id).state, "needs_review");
  assert.ok(
    !x.s.hub.history(x.a.id, job.id).some((e) => e.state === "completed"),
  );
  x.s.onStage = null;
  await x.reopen();
  await x.commit(job.id);
  assert.equal(x.s.imports(x.a.id).length, 1);
});
test("crash inside Gateway import transaction leaves no partial receipt; recovery requires explicit review again", async (t) => {
  const x = await fixture(t),
    job = await x.enqueue();
  await x.worker.close();
  await x.s.close();
  const code = `const {LocalStore}=require(${JSON.stringify(path.resolve(__dirname, "../src/storage.cjs"))});(async()=>{const s=await LocalStore.open(process.argv[1]);const p=s.hub.gatewayPreview(process.argv[3],process.argv[2]);s.onStage=x=>{if(x==='verifying')process.exit(31)};await s.hub.commitGateway(process.argv[3],process.argv[2],p.queue_head,true,false);})().catch(e=>{console.error(e);process.exit(1)});`;
  const crash = spawnSync(
    process.execPath,
    ["-e", code, x.data, job.id, x.a.id],
    { encoding: "utf8", timeout: 20000 },
  );
  assert.equal(crash.status, 31, crash.stderr);
  await x.reopen();
  assert.equal(x.s.hub.job(job.id).state, "processing");
  assert.equal(x.s.imports(x.a.id).length, 0);
  await x.s.hub.recover();
  await x.worker.run("hub.process", [job.id]);
  assert.equal(x.s.hub.job(job.id).state, "needs_review");
  assert.equal(x.s.imports(x.a.id).length, 0);
  await x.commit(job.id);
  await x.reopen();
  assert.equal(x.s.hub.job(job.id).state, "completed");
  assert.equal(x.s.imports(x.a.id).length, 1);
});

test("unwitnessed chain links require acknowledgement even for exact-duplicate queue receipts; snapshots retain the uncertainty", async (t) => {
  const x = await fixture(t),
    g = require("../src/gateway-evidence-v1.cjs"),
    p = JSON.parse(await bytes("simulator"));
  p.entries = p.entries.slice(0, 2);
  p.entries[1].position = 3;
  p.entries[1].previous_sha256 = "f".repeat(64);
  p.chain_snapshot = {
    result_count: 3,
    chain_head_sha256: g.digest(p.entries[1]),
  };
  delete p.sha256;
  p.sha256 = g.digest(p);
  const raw = Buffer.from(g.canonical(p));
  g.readSource(raw);
  const first = await x.s.hub.enqueue(
    x.folder.id,
    "unwitnessed.json",
    raw,
    "synthetic",
  );
  const preview = await x.review(first.id);
  assert.equal(preview.chain.links.unverified, 1);
  await assert.rejects(x.commit(first.id), /unverifiedLinksAcknowledgement/);
  await x.commit(first.id, true, true);
  let receipt = x.s.hub.job(first.id).gateway_receipt;
  assert.equal(receipt.accept_unverified_links, true);
  assert.equal(receipt.chain.links.unverified, 1);
  const second = await x.s.hub.enqueue(
    x.folder.id,
    "same-unwitnessed.json",
    raw,
    "synthetic2",
  );
  assert.equal(
    (await x.review(second.id)).chain.links.unverified,
    1,
    "A package cannot witness itself",
  );
  await assert.rejects(
    x.commit(second.id, true, false),
    /unverifiedLinksAcknowledgement/,
  );
  await x.commit(second.id, true, true);
  assert.equal(x.s.imports(x.a.id).length, 1);
  assert.throws(
    () => x.s.db.run("DELETE FROM hub_gateway_receipts"),
    /immutable/,
  );
});
