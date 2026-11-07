"use strict";
// Heavy synthetic acceptance, opt-in only. No reduced limits or disabled SQL guards.
// Bulk fixtures use production seals/event builders plus SQL guards; API boundary writes/readers are real.
const assert = require("node:assert/strict"),
  fs = require("node:fs/promises"),
  os = require("node:os"),
  path = require("node:path"),
  { randomUUID, createHash } = require("node:crypto"),
  { performance } = require("node:perf_hooks");
const { LocalStore } = require("../src/storage.cjs"),
  { ImportWorker } = require("../src/import-worker.cjs"),
  { DiskDatabase } = require("../src/sqlite.cjs"),
  { LIMITS, digest } = require("../src/hub-store.cjs"),
  { setup } = require("../test/helpers/core-fixture.cjs");
const { canonicalJson } = require("../src/rules/canonical.cjs");
const sha = (b) => createHash("sha256").update(b).digest("hex");
const insert = (db, table, row) => {
  const keys = Object.keys(row);
  db.run(
    `INSERT INTO ${table}(${keys.join(",")}) VALUES(${keys.map(() => "?").join(",")})`,
    Object.values(row),
  );
};
const byteSize = (s) =>
  s.db.all(
    "SELECT COALESCE(sum(length(CAST(payload_json AS BLOB))+length(CAST(reason AS BLOB))),0) n FROM readiness_events",
  )[0].n;
let capacityContext;
const cases = {
  async queue_bytes(s, root) {
    const o = await s.addOrganization("Synthetic capacity"),
      f = await s.addFacility(o.id, "A", "A"),
      folder = await s.hub.addFolder(f.id, {
        path: path.join(root, "incoming"),
        device: "1",
        inode: "1",
      }),
      raw = Buffer.alloc(LIMITS.fileBytes, 65);
    const hashes = [];
    s.db.run("PRAGMA wal_autocheckpoint=0");
    const pin = new DiskDatabase(s.path);
    pin.run("BEGIN");
    pin.all("SELECT count(*) n FROM hub_jobs");
    try {
      for (let i = 0; i < 128; i++) {
        const j = await s.hub.enqueue(
          folder.id,
          "retained-" + i + ".csv",
          raw,
          "synthetic-" + i,
        );
        await s.hub.transition(f.id, j.id, "cancelled");
        hashes.push([j.id, sha(raw)]);
      }
      assert.equal(s.hub.capacity().bytes, LIMITS.bytes);
      assert.equal(s.hub.capacity().active, 0);
      await assert.rejects(
        s.hub.enqueue(folder.id, "overflow.csv", Buffer.from("x"), "overflow"),
        /hub.capacity/,
      );
      const wal = (await fs.stat(s.path + "-wal")).size,
        db = (await fs.stat(s.path)).size;
      assert.ok(wal > LIMITS.bytes);
      const checkpoint = s.db.all("PRAGMA wal_checkpoint(TRUNCATE)")[0];
      assert.equal(checkpoint.busy, 1, "pinned reader must prevent truncation");
      const backup = path.join(root, "capacity-backup.sqlite");
      await s.backupTo(backup);
      const copy = new DiskDatabase(backup);
      try {
        assert.equal(
          copy.all("SELECT sum(length(source_bytes)) n FROM hub_jobs")[0].n,
          LIMITS.bytes,
        );
        assert.equal(
          copy.all("PRAGMA integrity_check")[0].integrity_check,
          "ok",
        );
        for (const [id, hash] of hashes) {
          const r = copy.all("SELECT * FROM hub_jobs WHERE id=?", [id])[0];
          assert.equal(sha(Buffer.from(r.source_bytes)), hash);
        }
      } finally {
        copy.close();
      }
      pin.run("ROLLBACK");
      assert.equal(s.db.all("PRAGMA wal_checkpoint(TRUNCATE)")[0].busy, 0);
      const after = (await fs.stat(s.path + "-wal")).size;
      assert.equal(after, 0);
      return {
        retained_jobs: 128,
        source_bytes: LIMITS.bytes,
        wal_bytes_with_pinned_reader: wal,
        main_bytes_before_checkpoint: db,
        backup_bytes: (await fs.stat(backup)).size,
        main_bytes_after_checkpoint: (await fs.stat(s.path)).size,
        wal_after: after,
        source_hashes_verified: 128,
      };
    } finally {
      if (pin.native.isTransaction) pin.run("ROLLBACK");
      pin.close();
    }
  },
  async queue_jobs(s, root) {
    const o = await s.addOrganization("Synthetic count"),
      f = await s.addFacility(o.id, "A", "A"),
      folder = await s.hub.addFolder(f.id, {
        path: path.join(root, "incoming"),
        device: "1",
        inode: "1",
      }),
      source = Buffer.from("x");
    await s._mutate(() => {
      for (let i = 0; i < 9999; i++) {
        const body = {
          id: randomUUID(),
          folder_id: folder.id,
          facility_id: f.id,
          filename: "retained-" + i + ".csv",
          fingerprint: "synthetic-" + i,
          sha256: sha(source),
          source_bytes: source,
          kind: "new_source",
          created_at: new Date().toISOString(),
          actor: "synthetic-capacity-fixture",
        };
        insert(s.db, "hub_jobs", {
          ...body,
          input_hash: digest(
            Object.fromEntries(
              Object.entries(body).filter(([k]) => k !== "source_bytes"),
            ),
            "hub-job-v1",
          ),
        });
        s.hub._append("job", body.id, "pending", "captured");
        s.hub._append("job", body.id, "cancelled", "operator_cancelled");
      }
    });
    const j = await s.hub.enqueue(folder.id, "last.csv", source, "last");
    await s.hub.transition(f.id, j.id, "cancelled");
    await assert.rejects(
      s.hub.enqueue(folder.id, "overflow.csv", source, "overflow"),
      /hub.capacity/,
    );
    const first = s.hub.list(f.id, 0),
      last = s.hub.list(f.id, 399);
    assert.equal(first.count, 10000);
    assert.equal(last.jobs.length, 25);
    assert.equal(
      new Set([...first.jobs, ...last.jobs].map((j) => j.id)).size,
      50,
    );
    assert.equal(s.hub.capacity().active, 0);
    return {
      retained_jobs: 10000,
      first_last_pages_verified: 50,
      overflow: "refused without deletion",
    };
  },
  async issues(s) {
    const x = await setup(s, "LOAD", "interval-mass-v1", "kg");
    capacityContext = x;
    for (let batch = 0; batch < 1; batch++)
      await x.imported(
        Array.from({ length: 5000 }, (_, i) => ({
          id: "invalid-" + batch + "-" + i,
          value: "bad",
          time: new Date(
            Date.UTC(2026, 9, 1) + (batch * 5000 + i) * 200,
          ).toISOString(),
        })),
      );
    await s.issues.scan(
      x.facility.id,
      { start: x.period.start_utc, end: x.period.end_utc },
      null,
    );
    let state = s.issues.state(x.facility.id);
    assert.equal(state.issues.size, 10000);
    const issue = state.issues.values().next().value,
      sc = state.scan;
    await x.imported([
      { id: "new-after-root-cap", value: "bad", time: "2026-10-01T00:30:00Z" },
    ]);
    await assert.rejects(
      async () =>
        s.issues.scan(
          x.facility.id,
          { start: x.period.start_utc, end: x.period.end_utc },
          sc.hash,
        ),
      /issues.tooMuchData/,
    );
    assert.equal(s.db.all("SELECT count(*) n FROM issue_scans")[0].n, 1);
    let count = s.db.all("SELECT count(*) n FROM issue_events")[0].n,
      seeded = 0;
    const { LIMITS: bounds } = require("../src/issues-store.cjs");
    const bytes = () =>
      s.db.all(
        "SELECT coalesce(sum(length(CAST(evidence_json AS BLOB))+length(CAST(reason AS BLOB))),0) n FROM issue_events",
      )[0].n +
      s.db.all(
        "SELECT coalesce(sum(length(CAST(identity_json AS BLOB))),0) n FROM operational_issues",
      )[0].n +
      s.db.all(
        "SELECT coalesce(sum(length(CAST(snapshot_json AS BLOB))),0) n FROM issue_scans",
      )[0].n;
    let used = bytes(),
      cost =
        Buffer.byteLength(issue.latest.evidence_json) +
        Buffer.byteLength("Synthetic repeated investigation note");
    await s._mutate(() => {
      while (count < bounds.events && used + cost <= bounds.bytes) {
        const e = s.issues.event(
          issue,
          sc,
          "note",
          issue.latest.status,
          issue.latest.presence,
          issue.latest.evidence,
          "Synthetic repeated investigation note",
        );
        insert(s.db, "issue_events", e);
        issue.latest = { ...e, evidence: issue.latest.evidence };
        count++;
        seeded++;
        used += cost;
      }
    });
    state = null;
    const w = new ImportWorker(s),
      start = performance.now();
    try {
      await assert.rejects(
        w.run("issues.review", [
          x.facility.id,
          issue.id,
          issue.latest.hash,
          "note",
          null,
          "Another investigation note at retained capacity",
        ]),
        /issues.tooMuchData/,
      );
    } finally {
      await w.close();
    }
    const elapsed = performance.now() - start;
    const checked = s.issues.state(x.facility.id);
    assert.equal(checked.issues.size, 10000);
    assert.equal(s.db.all("SELECT count(*) n FROM issue_events")[0].n, count);
    assert.equal(checked.issues.get(issue.id).latest.hash, issue.latest.hash);
    return {
      issues: 10000,
      events: count,
      additional_notes: seeded,
      payload_bytes: bytes(),
      dominant_limit:
        count === bounds.events ? "event count" : "retained bytes",
      bounded_worker_refusal_ms: +elapsed.toFixed(1),
      all_chains_verified: true,
    };
  },
  async combined(s) {
    const issueEvidence = await cases.issues(s),
      x = capacityContext,
      w = new ImportWorker(s),
      input = {
        period_id: x.period.id,
        expectations: [
          { source_id: x.source.id, catalog_revision_id: x.catalog.id },
        ],
        reason: "Synthetic joint-capacity assessment",
      };
    let first;
    try {
      first = await w.run("readiness.assess", [x.facility.id, input, null]);
    } catch (e) {
      if (e.message === "readiness.tooMuchData") {
        assert.equal(
          s.db.all("SELECT count(*) n FROM readiness_events")[0].n,
          0,
        );
        return {
          issue_events: issueEvidence.events,
          result: "explicit snapshot-size refusal; no partial assessment",
        };
      }
      throw e;
    } finally {
      await w.close();
    }
    const row = s.db.all("SELECT * FROM readiness_events WHERE id=?", [
        first.id,
      ])[0],
      payload = JSON.parse(row.payload_json),
      { LIMITS: bounds } = require("../src/readiness-store.cjs");
    let head = first.head,
      n = 1;
    const cost =
      Buffer.byteLength(row.payload_json) + Buffer.byteLength(input.reason);
    await s._mutate(() => {
      while (byteSize(s) + cost <= bounds.bytes) {
        const next = s.readiness.append(
          x.facility.id,
          { rows: { length: n }, head },
          "assessment",
          null,
          payload,
          input.reason,
        );
        n++;
        head = next.head;
      }
    });
    const worker = new ImportWorker(s),
      start = performance.now();
    try {
      const d = await worker.run("readiness.detail", [
        x.facility.id,
        first.id,
        "reasons",
        0,
      ]);
      assert.ok(["blocked", "insufficient"].includes(d.outcome));
    } finally {
      await worker.close();
    }
    return {
      issue_events: issueEvidence.events,
      issue_payload_bytes: issueEvidence.payload_bytes,
      assessments: n,
      readiness_payload_bytes: byteSize(s),
      joint_worker_detail_ms: +(performance.now() - start).toFixed(1),
    };
  },
  async readiness_count(s) {
    const x = await setup(s, "LOAD", "interval-mass-v1", "kg"),
      input = {
        period_id: x.period.id,
        expectations: [
          { source_id: x.source.id, catalog_revision_id: x.catalog.id },
        ],
        reason: "Synthetic repeated retained assessment",
      },
      first = await s.readiness.assess(x.facility.id, input, null),
      row = s.readiness.state(x.facility.id).byId.get(first.id);
    let head = first.head;
    await s._mutate(() => {
      for (let i = 1; i < 1000; i++) {
        const next = s.readiness.append(
          x.facility.id,
          { rows: { length: i }, head },
          "assessment",
          null,
          row.payload,
          "Synthetic retained assessment",
        );
        head = next.head;
      }
    });
    const start = performance.now();
    assert.equal(s.readiness.list(x.facility.id, 49).count, 1000);
    await assert.rejects(
      s.readiness.assess(x.facility.id, input, head),
      /readiness.tooMuchData/,
    );
    assert.equal(
      s.db.all("SELECT count(*) n FROM readiness_events")[0].n,
      1000,
    );
    return {
      assessments: 1000,
      payload_bytes: byteSize(s),
      replay_and_refusal_ms: +(performance.now() - start).toFixed(1),
    };
  },
  async readiness_bytes(s) {
    const x = await setup(s, "LOAD", "interval-mass-v1", "kg");
    await x.review(x.catalog);
    await x.imported(
      Array.from({ length: 5000 }, (_, i) => ({
        id: "m" + i,
        value: String(1 + (i % 3)),
        time: new Date(Date.UTC(2026, 9, 1) + i * 600).toISOString(),
      })),
    );
    await s.monitor.save(
      x.facility.id,
      JSON.stringify(["S1", "SO2", "mass", "kg"]),
      null,
      { interval_minutes: 60, maximum: null, unit: "kg", change_percent: null },
      "Synthetic hourly collection",
    );
    await s.issues.scan(
      x.facility.id,
      { start: x.period.start_utc, end: x.period.end_utc },
      null,
    );
    const input = {
        period_id: x.period.id,
        expectations: [
          { source_id: x.source.id, catalog_revision_id: x.catalog.id },
        ],
        reason: "Synthetic large snapshot",
      },
      first = await s.readiness.assess(x.facility.id, input, null),
      row = s.readiness.state(x.facility.id).byId.get(first.id),
      { LIMITS: bounds } = require("../src/readiness-store.cjs");
    let n = 1,
      head = first.head;
    const cost =
      Buffer.byteLength(canonicalJson(row.payload)) +
      Buffer.byteLength(input.reason);
    await s._mutate(() => {
      while (byteSize(s) + cost <= bounds.bytes) {
        const next = s.readiness.append(
          x.facility.id,
          { rows: { length: n }, head },
          "assessment",
          null,
          row.payload,
          input.reason,
        );
        n++;
        head = next.head;
      }
    });
    const before = s.db.all("SELECT count(*) n FROM readiness_events")[0].n,
      start = performance.now(),
      w = new ImportWorker(s);
    try {
      const d = await w.run("readiness.detail", [
        x.facility.id,
        first.id,
        "observations",
        0,
      ]);
      assert.equal(d.count, 5000);
      await assert.rejects(
        w.run("readiness.assess", [x.facility.id, input, head]),
        /readiness.tooMuchData/,
      );
    } finally {
      await w.close();
    }
    assert.equal(
      s.db.all("SELECT count(*) n FROM readiness_events")[0].n,
      before,
    );
    assert.throws(
      () =>
        s.readiness.append(
          x.facility.id,
          { rows: { length: n }, head },
          "assessment",
          null,
          { oversize: "x".repeat(bounds.snapshot_bytes) },
          "Oversized synthetic snapshot",
        ),
      /readiness.tooMuchData/,
    );
    return {
      observations_per_snapshot: 5000,
      assessments: n,
      snapshot_bytes: cost,
      payload_bytes: byteSize(s),
      capacity_fraction: +(byteSize(s) / bounds.bytes).toFixed(3),
      worker_detail_and_refusal_ms: +(performance.now() - start).toFixed(1),
      original_replay: "verified",
    };
  },
};
async function execute(name) {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "hub-capacity-" + name + "-")),
  );
  let s;
  const start = performance.now();
  try {
    const disk = await fs.statfs(root);
    assert.ok(
      Number(disk.bavail) * Number(disk.bsize) > 2 * 1024 ** 3,
      "At least 2 GiB scratch space required",
    );
    s = await LocalStore.open(path.join(root, "data"));
    const result = await cases[name](s, root);
    assert.equal(s.db.all("PRAGMA integrity_check")[0].integrity_check, "ok");
    console.log(
      JSON.stringify({
        case: name,
        status: "PASS",
        ...result,
        database_bytes: (await fs.stat(s.path)).size,
        elapsed_ms: +(performance.now() - start).toFixed(1),
        peak_process_rss_mib: +(process.resourceUsage().maxRSS / 1024).toFixed(
          1,
        ),
        node: process.version,
        platform: process.platform,
      }),
    );
  } finally {
    await s?.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}
module.exports = { cases };
if (require.main === module) {
  if (process.argv[2] === "--case")
    execute(process.argv[3]).catch((e) => {
      console.error(e);
      process.exitCode = 1;
    });
  else {
    const results = [];
    for (const name of Object.keys(cases)) {
      const p = require("node:child_process").spawnSync(
        process.execPath,
        [__filename, "--case", name],
        { encoding: "utf8", timeout: 180000, maxBuffer: 2 * 1024 * 1024 },
      );
      let result;
      try {
        result = JSON.parse(p.stdout.trim().split("\n").at(-1));
      } catch {
        result = {
          case: name,
          status: "FAIL",
          error: p.error?.message || p.stderr.slice(-1200) || "No result",
        };
      }
      if (p.status !== 0) {
        result.status = "FAIL";
        result.exit_code = p.status;
        result.signal = p.signal;
      }
      results.push(result);
      console.log(JSON.stringify(result));
    }
    if (results.some((r) => r.status !== "PASS")) process.exitCode = 1;
  }
}
