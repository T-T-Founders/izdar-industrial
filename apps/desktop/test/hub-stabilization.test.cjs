"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs/promises"),
  path = require("node:path"),
  os = require("node:os");
const { LocalStore } = require("../src/storage.cjs"),
  { IntakeHub } = require("../src/intake-hub.cjs"),
  { ImportWorker } = require("../src/import-worker.cjs"),
  paths = require("../src/hub-paths.cjs");
async function fixture(t) {
  const root = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), "hub-stabilize-")),
    ),
    incoming = path.join(root, "incoming");
  await fs.mkdir(incoming);
  const s = await LocalStore.open(path.join(root, "data")),
    o = await s.addOrganization("Synthetic stabilization"),
    f = await s.addFacility(o.id, "PLANT_A", "Synthetic A"),
    w = new ImportWorker(s);
  t.after(async () => {
    await w.close();
    await s.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  return { root, incoming, s, f, w };
}
test("queue refuses a Gateway reservation without enough audit space for recovery and cancellation", async (t) => {
  const x = await fixture(t),
    folder = await x.s.hub.addFolder(
      x.f.id,
      await paths.approveDirectory(x.incoming),
      "gateway-evidence-v1",
    ),
    raw = await fs.readFile(
      path.join(__dirname, "fixtures/gateway/simulator.json"),
    ),
    j = await x.s.hub.enqueue(folder.id, "evidence.json", raw, "synthetic");
  await x.s._mutate(() => {
    for (let i = 0; i < 499; i++) {
      x.s.hub._append(
        "job",
        j.id,
        "processing",
        "synthetic historical attempt",
      );
      x.s.hub._append(
        "job",
        j.id,
        "needs_review",
        "synthetic reviewed failure",
      );
    }
  });
  const p = x.s.hub.gatewayPreview(x.f.id, j.id);
  assert.equal(x.s.hub.history(x.f.id, j.id).length, 999);
  await assert.rejects(
    x.s.hub.commitGateway(x.f.id, j.id, p.queue_head, true, false),
    /hub.capacity/,
  );
  assert.equal(
    x.s.hub.job(j.id).state,
    "needs_review",
    "no stranded processing job",
  );
  assert.equal(x.s.imports(x.f.id).length, 0);
  await x.s.hub.transition(x.f.id, j.id, "cancelled");
  assert.equal(x.s.hub.job(j.id).state, "cancelled");
  const legacy = await x.s.hub.enqueue(folder.id, "legacy.json", raw, "legacy");
  await x.s._mutate(() => {
    for (let i = 0; i < 499; i++) {
      x.s.hub._append("job", legacy.id, "processing", "historical");
      x.s.hub._append("job", legacy.id, "needs_review", "historical");
    }
    x.s.hub._append("job", legacy.id, "processing", "old-version-reservation");
  });
  const prefix = x.s.hub.history(x.f.id, legacy.id).map((e) => e.hash),
    reopened = await LocalStore.open(path.join(x.root, "data"));
  try {
    await reopened.hub.recover();
    assert.equal(reopened.hub.job(legacy.id).state, "failed");
    assert.deepEqual(
      reopened.hub
        .history(x.f.id, legacy.id)
        .slice(0, 1000)
        .map((e) => e.hash),
      prefix,
    );
    assert.equal(reopened.hub.history(x.f.id, legacy.id).length, 1001);
    await assert.rejects(
      reopened.hub.transition(x.f.id, legacy.id, "pending"),
      /hub.capacity/,
    );
    assert.equal(reopened.hub.capacity().active, 0);
  } finally {
    await reopened.close();
  }
});
test("deleting unsettled files releases the discovery window without deleting captured evidence", async (t) => {
  const x = await fixture(t),
    folder = await x.s.hub.addFolder(
      x.f.id,
      await paths.approveDirectory(x.incoming),
    );
  await Promise.all(
    Array.from({ length: 512 }, (_, i) =>
      fs.writeFile(
        path.join(x.incoming, "gone-" + i + ".csv"),
        "synthetic unsettled",
      ),
    ),
  );
  let clock = Date.now() + 10000;
  const h = new IntakeHub(x.s, x.w, { clock: () => clock, stableMs: 5000 });
  t.after(() => h.stop());
  for (let i = 0; i < 9; i++) await h.tick();
  assert.equal(h.observed.get(folder.id).size, 512);
  await Promise.all(
    Array.from({ length: 512 }, (_, i) =>
      fs.unlink(path.join(x.incoming, "gone-" + i + ".csv")),
    ),
  );
  const csv =
    "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\nx,PLANT_A,S1,2026-10-01T00:00:00Z,SO2,2,kg,raw\n";
  await fs.writeFile(path.join(x.incoming, "replacement.csv"), csv);
  for (let i = 0; i < 4; i++) {
    clock += 6000;
    await h.tick();
  }
  assert.equal(
    x.s.hub.list(x.f.id).count,
    1,
    "new source must not be starved by deleted candidates",
  );
  assert.equal(x.s.hub.list(x.f.id).jobs[0].state, "completed");
});

test("real SQLITE_FULL during capture rolls back allocation, leaving prior sources and future writes intact", async (t) => {
  const x = await fixture(t),
    folder = await x.s.hub.addFolder(
      x.f.id,
      await paths.approveDirectory(x.incoming),
    ),
    raw = Buffer.from("synthetic original source"),
    j = await x.s.hub.enqueue(folder.id, "original.csv", raw, "stable");
  await x.s.hub.transition(x.f.id, j.id, "cancelled");
  const before = x.s.hub.history(x.f.id, j.id),
    count = x.s.db.all("PRAGMA page_count")[0].page_count;
  x.s.db.run("PRAGMA max_page_count=" + (count + 8));
  await assert.rejects(
    x.s.hub.enqueue(folder.id, "large.csv", Buffer.alloc(2097152, 65), "large"),
    (e) => /full/i.test(e.message) && e.errcode === 13,
  );
  assert.equal(x.s.db.native.isTransaction, false);
  assert.equal(x.s.hub.list(x.f.id).count, 1);
  assert.deepEqual(x.s.hub.job(j.id, x.f.id, true).source_bytes, raw);
  assert.deepEqual(x.s.hub.history(x.f.id, j.id), before);
  x.s.db.run("PRAGMA max_page_count=1073741823");
  await x.s.hub.enqueue(
    folder.id,
    "after.csv",
    Buffer.from("synthetic recovery"),
    "after",
  );
  assert.equal(x.s.hub.list(x.f.id).count, 2);
});
test("SIGKILL after Gateway receipt insertion rolls back import and completion; recovery preserves bytes and explicit review", async (t) => {
  const { spawn } = require("node:child_process"),
    { once } = require("node:events"),
    x = await fixture(t),
    folder = await x.s.hub.addFolder(
      x.f.id,
      await paths.approveDirectory(x.incoming),
      "gateway-evidence-v1",
    ),
    raw = await fs.readFile(
      path.join(__dirname, "fixtures/gateway/simulator.json"),
    ),
    j = await x.s.hub.enqueue(folder.id, "crash.json", raw, "stable");
  const child = spawn(
    process.execPath,
    [
      path.join(__dirname, "helpers/hub-stabilization-crash.cjs"),
      path.join(x.root, "data"),
      x.f.id,
      j.id,
    ],
    { stdio: ["ignore", "ignore", "pipe", "ipc"] },
  );
  let stderr = "";
  child.stderr.on("data", (v) => (stderr += v));
  const timeout = setTimeout(() => child.kill("SIGKILL"), 15000);
  try {
    const exit = once(child, "exit");
    const message = await Promise.race([
      once(child, "message"),
      exit.then(([code]) => {
        throw Error("Crash child exited early " + code + ": " + stderr);
      }),
    ]);
    assert.equal(message[0], "uncommitted");
    child.kill("SIGKILL");
    const [code, signal] = await exit;
    assert.ok(
      signal === "SIGKILL" || (process.platform === "win32" && code !== 0),
    );
  } finally {
    clearTimeout(timeout);
    if (child.exitCode === null && child.signalCode === null)
      child.kill("SIGKILL");
  }
  assert.equal(x.s.imports(x.f.id).length, 0);
  assert.equal(x.s.db.all("SELECT * FROM hub_gateway_receipts").length, 0);
  assert.equal(x.s.hub.job(j.id).state, "processing");
  await x.s.hub.recover();
  await x.w.run("hub.process", [j.id]);
  assert.equal(x.s.hub.job(j.id).state, "needs_review");
  assert.deepEqual(x.s.hub.job(j.id, x.f.id, true).source_bytes, raw);
  const p = await x.w.run("hub.gatewayPreview", [x.f.id, j.id]);
  const r = await x.w.run("hub.commitGateway", [
    x.f.id,
    j.id,
    p.queue_head,
    true,
    false,
  ]);
  assert.equal(r.integrity.status, "verified");
  assert.equal(x.s.hub.job(j.id).state, "completed");
});

test("deterministically rejected Gateway fingerprints cannot starve a later valid package", async (t) => {
  const x = await fixture(t),
    folder = await x.s.hub.addFolder(
      x.f.id,
      await paths.approveDirectory(x.incoming),
      "gateway-evidence-v1",
    );
  await Promise.all(
    Array.from({ length: 512 }, (_, i) =>
      fs.writeFile(path.join(x.incoming, "invalid-" + i + ".json"), "{}"),
    ),
  );
  let clock = Date.now() + 10000;
  const h = new IntakeHub(x.s, x.w, { clock: () => clock, stableMs: 5000 });
  t.after(() => h.stop());
  for (let i = 0; i < 9; i++) await h.tick();
  assert.equal(h.observed.get(folder.id).size, 512);
  const valid = await fs.readFile(
    path.join(__dirname, "fixtures/gateway/simulator.json"),
  );
  await fs.writeFile(path.join(x.incoming, "valid-later.json"), valid);
  for (let round = 0; round < 4; round++) {
    clock += 6000;
    for (let i = 0; i < 9; i++) await h.tick();
  }
  assert.equal(x.s.hub.list(x.f.id).count, 1);
  assert.equal(x.s.hub.list(x.f.id).jobs[0].state, "needs_review");
  assert.equal(x.s.imports(x.f.id).length, 0);
  // Replacing rejected bytes must not permanently blacklist that filename.
  await fs.writeFile(path.join(x.incoming, "invalid-511.json"), valid);
  for (let round = 0; round < 3; round++) {
    clock += 6000;
    for (let i = 0; i < 9; i++) await h.tick();
  }
  assert.equal(x.s.hub.list(x.f.id).count, 2);
  assert.ok(
    x.s.hub.list(x.f.id).jobs.every((job) => job.state === "needs_review"),
  );
  assert.equal(x.s.imports(x.f.id).length, 0);
});
