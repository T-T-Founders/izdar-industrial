"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict"),
  old = require("../src/monitoring.cjs"),
  m = require("../src/monitoring-v2.cjs");
const key = m.streamOf("S", "CO2", "mass", "kg"),
  settings = (percent) =>
    new Map([
      [
        key,
        {
          payload: {
            interval_minutes: null,
            maximum: null,
            unit: "kg",
            change_percent: percent,
          },
        },
      ],
    ]);
function screen(values, percent) {
  const rows = values.map((v, i) => ({
    import_id: "source",
    row: i + 2,
    stream: key,
    at: i * 60000,
    observed_at_utc: new Date(i * 60000).toISOString(),
    value: v,
    unit: "kg",
    accepted: true,
    normalized: m.normalized(v, "kg"),
    flags: [],
  }));
  m.screen(rows, settings(percent), 0, rows.length * 60000);
  return rows;
}
test("v3 missing-interval buckets sit on the fixed UTC grid whatever the range start; v2 stays anchored at the range start", () => {
  const v3 = require("../src/monitoring-v3.cjs"), hour = 3600000;
  const config = () => new Map([[key, { payload: { interval_minutes: 60, maximum: null, unit: "kg", change_percent: null } }]]);
  const rows = () => [{ import_id: "i", row: 2, stream: key, at: 2 * hour, accepted: true, flags: [], value: "1", unit: "kg", normalized: m.normalized("1", "kg") }];
  const starts = offset => v3.screen(rows(), config(), offset, 5 * hour + offset).gaps.map(g => [g.start_utc, g.end_utc, g.count]);
  // A range starting 17.5 s past the hour holds the complete grid buckets 1h–5h; its partial edge buckets are not counted.
  const iso = n => new Date(n * hour).toISOString();
  assert.deepEqual(starts(17500), [[iso(1), iso(2), 1], [iso(3), iso(5), 2]]);
  assert.deepEqual(starts(0), [[iso(0), iso(2), 2], [iso(3), iso(5), 2]]);
  assert.deepEqual(starts(-hour + 1), [[iso(0), iso(2), 2], [iso(3), iso(4), 1]]);
  assert.equal(v3.VERSION, "measurement-monitoring-v3");
  const anchored = m.screen(rows(), config(), 17500, 5 * hour + 17500).gaps[0];
  assert.equal(anchored.start_utc, new Date(17500).toISOString());
});

test("negative nonzero values never enter percentage baselines; signed zero is normalized without changing its source text", () => {
  assert.equal(old.normalized("-0", "kg"), null, "v1 remains unchanged");
  assert.equal(m.normalized("-0.00", "kg").value.n, 0n);
  assert.equal(m.normalized("-0,00", "kg").value.n, 0n);
  assert.equal(m.normalized("-0e2", "kg").value.n, 0n);
  assert.equal(m.normalized("-1", "kg"), null);
  assert.equal(m.normalized("-0.000001", "kg"), null);
  const rows = screen(["-1", "-0", "1"], "100");
  assert.equal(rows[0].eligible, false);
  assert.ok(rows[2].flags.includes("zero_baseline"));
  assert.equal(rows[2].previous.value, "-0");
  assert.equal(rows[1].value, "-0");
});
test("zero-to-zero, zero-to-positive, positive-to-zero and exact percentage boundaries have finite deterministic outcomes", () => {
  assert.ok(!screen(["0", "-0"], "1")[1].flags.includes("zero_baseline"));
  assert.ok(screen(["0", "1"], "1000000")[1].flags.includes("zero_baseline"));
  assert.ok(!screen(["1", "0"], "100")[1].flags.includes("change"));
  assert.ok(screen(["1", "0"], "99")[1].flags.includes("change"));
  assert.ok(!screen(["2", "3"], "50")[1].flags.includes("change"));
  assert.ok(screen(["2", "3"], "49")[1].flags.includes("change"));
});

test("stored accepted signed zero remains chartable and source/audit hashes are preserved", async (t) => {
  const fs = require("node:fs/promises"),
    os = require("node:os"),
    path = require("node:path"),
    { LocalStore } = require("../src/storage.cjs");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "signed-zero-")),
    s = await LocalStore.open(dir);
  t.after(async () => {
    await s.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const o = await s.addOrganization("Synthetic zero"),
    f = await s.addFacility(o.id, "A", "A");
  const r = await s.importCsv(
    f.id,
    "zero.csv",
    Buffer.from(
      "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\na,A,S1,2026-10-01T00:00:00Z,CO2,-0,kg,raw\nb,A,S1,2026-10-01T01:00:00Z,CO2,1,kg,raw\n",
    ),
  );
  await s.monitor.save(
    f.id,
    m.streamOf("S1", "CO2", "mass", "kg"),
    null,
    {
      interval_minutes: null,
      maximum: null,
      unit: "kg",
      change_percent: "100",
    },
    "Synthetic signed zero check",
  );
  const result = s.monitor.query(f.id, {
    source: "",
    substance: "",
    parameter: "",
    start: "2026-10-01T00:00:00Z",
    end: "2026-10-02T00:00:00Z",
    quality: "all",
    page: 0,
    gap_page: 0,
  });
  assert.equal(result.version, require("../src/monitoring-v3.cjs").VERSION);
  assert.equal(result.rows[0].eligible, true);
  assert.equal(result.rows[0].value, "-0");
  assert.equal(result.rows[0].normalized.value, "0");
  assert.ok(result.rows[1].flags.includes("zero_baseline"));
  assert.equal(result.rows[1].previous.value, "-0");
  const after = s.getImport(r.id);
  assert.equal(after.dataset.sha256, r.dataset.sha256);
  assert.equal(after.remediation_head, r.remediation_head);
  assert.equal(after.remediations.length, 0);
  assert.equal(s.verifyImport(r.id).status, "verified");
});
