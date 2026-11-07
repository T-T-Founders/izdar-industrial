"use strict";
// Synthetic, opt-in CPU/SQL probe. Never opens a production profile or raises limits.
const fs = require("node:fs/promises"),
  path = require("node:path"),
  os = require("node:os"),
  assert = require("node:assert/strict"),
  { createHash } = require("node:crypto"),
  { performance } = require("node:perf_hooks"),
  inspector = require("node:inspector");
const { LocalStore } = require("../src/storage.cjs");
const digest = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const EVENTS =
  "SELECT e.* FROM issue_events e WHERE e.issue_id IN (SELECT id FROM operational_issues WHERE facility_id=?) ORDER BY e.issue_id,e.sequence LIMIT 100001";
const SNAPSHOTS =
  "SELECT * FROM readiness_events WHERE facility_id=? ORDER BY sequence LIMIT 10001";
async function open(root) {
  root = await fs.realpath(root);
  assert.ok(path.basename(root).startsWith("izdar-history-profile-"));
  assert.equal(
    JSON.parse(await fs.readFile(path.join(root, "marker.json"), "utf8")).kind,
    "synthetic-hub-history-v1",
  );
  return { root, store: await LocalStore.open(path.join(root, "data")) };
}
function evidence(s) {
  return digest({
    imports: s.db.all(
      "SELECT id,sha256,remediation_head FROM imports ORDER BY id",
    ),
    issues: s.db.all(
      "SELECT issue_id,sequence,hash FROM issue_heads ORDER BY issue_id",
    ),
    scans: s.db.all(
      "SELECT facility_id,sequence,hash FROM issue_scan_heads ORDER BY facility_id",
    ),
    readiness: s.db.all(
      "SELECT facility_id,sequence,hash FROM readiness_heads ORDER BY facility_id",
    ),
    counts: ["issue_events", "readiness_events", "row_remediations"].map(
      (table) => s.db.all("SELECT count(*) n FROM " + table)[0].n,
    ),
  });
}
(async () => {
  if (process.argv[2] === "--create") {
    const root = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), "izdar-history-profile-")),
    );
    await fs.writeFile(
      path.join(root, "marker.json"),
      JSON.stringify({ kind: "synthetic-hub-history-v1" }),
      { flag: "wx" },
    );
    const { store: s } = await open(root);
    try {
      const result =
        await require("./acceptance-hub-capacity.cjs").cases.combined(s);
      assert.ok(result.assessments >= 1, "Actual retained snapshots required");
      const context = s.db.all(
        "SELECT id,facility_id FROM readiness_events WHERE kind='assessment' ORDER BY sequence LIMIT 1",
      )[0];
      context.issue_id = s.db.all(
        "SELECT issue_id FROM issue_events GROUP BY issue_id ORDER BY count(*) DESC LIMIT 1",
      )[0].issue_id;
      context.evidence = evidence(s);
      await fs.writeFile(
        path.join(root, "context.json"),
        JSON.stringify(context),
      );
      console.log(
        JSON.stringify({ root, seed: result, evidence: context.evidence }),
      );
    } finally {
      await s.close();
    }
    return;
  }
  assert.equal(process.argv[2], "--read");
  const { root, store: s } = await open(process.argv[3]);
  const operation = process.argv[4] || "readiness_detail",
    label = process.argv[5] || "probe";
  assert.ok(
    ["issues_detail", "readiness_detail", "readiness_list"].includes(operation),
  );
  assert.match(label, /^[a-z0-9-]{1,40}$/);
  const c = JSON.parse(
    await fs.readFile(path.join(root, "context.json"), "utf8"),
  );
  const sql = new Map(),
    original = s.db.all.bind(s.db);
  s.db.all = (query, args) => {
    const start = performance.now(),
      rows = original(query, args),
      stat = sql.get(query) || { calls: 0, ms: 0, rows: 0 };
    stat.calls++;
    stat.ms += performance.now() - start;
    stat.rows += rows.length;
    sql.set(query, stat);
    return rows;
  };
  const iterate = s.db.iterate?.bind(s.db);
  if (iterate)
    s.db.iterate = function* (query, args) {
      const cursor = iterate(query, args),
        stat = sql.get(query) || { calls: 0, ms: 0, rows: 0 };
      stat.calls++;
      sql.set(query, stat);
      try {
        for (;;) {
          const start = performance.now(),
            next = cursor.next();
          stat.ms += performance.now() - start;
          if (next.done) break;
          stat.rows++;
          yield next.value;
        }
      } finally {
        cursor.return();
      }
    };
  const session = new inspector.Session();
  session.connect();
  const post = (method) =>
    new Promise((resolve, reject) =>
      session.post(method, (error, result) =>
        error ? reject(error) : resolve(result),
      ),
    );
  try {
    assert.equal(evidence(s), c.evidence);
    sql.clear();
    global.gc?.();
    await post("Profiler.enable");
    await post("Profiler.start");
    const start = performance.now();
    const result =
      operation === "issues_detail"
        ? s.issues.detail(c.facility_id, c.issue_id, 0)
        : operation === "readiness_list"
          ? s.readiness.list(c.facility_id, 0)
          : s.readiness.detail(c.facility_id, c.id, "reasons", 0);
    const elapsed_ms = performance.now() - start,
      memory = process.memoryUsage();
    const { profile } = await post("Profiler.stop");
    await fs.writeFile(
      path.join(root, label + ".cpuprofile"),
      JSON.stringify(profile),
    );
    const samples = new Map();
    for (const id of profile.samples || [])
      samples.set(id, (samples.get(id) || 0) + 1);
    const cpu = profile.nodes
      .map((n) => ({
        function: n.callFrame.functionName,
        file: n.callFrame.url.split("/").at(-1),
        samples: samples.get(n.id) || 0,
      }))
      .sort((a, b) => b.samples - a.samples)
      .slice(0, 15);
    const sqlStats = [...sql]
      .map(([query, stat]) => ({ query, ...stat }))
      .sort((a, b) => b.ms - a.ms)
      .slice(0, 12);
    const plans = [...sql.keys()]
      .filter(query => query === EVENTS || query === SNAPSHOTS || query.includes("FROM issue_events e JOIN"))
      .map(query => ({ sql: query, plan: original("EXPLAIN QUERY PLAN " + query, [c.facility_id]) }));
    assert.equal(evidence(s), c.evidence);
    console.log(
      JSON.stringify({
        operation,
        label,
        elapsed_ms: +elapsed_ms.toFixed(1),
        memory,
        peak_rss_mib: +(process.resourceUsage().maxRSS / 1024).toFixed(1),
        result: {
          count: result.count ?? result.history_count,
          head: result.head,
          outcome: result.outcome,
        },
        result_sha256: digest(result),
        evidence: c.evidence,
        sql: sqlStats,
        plans,
        cpu,
        node: process.version,
        platform: process.platform,
      }),
    );
  } finally {
    session.disconnect();
    await s.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
