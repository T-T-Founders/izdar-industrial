"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs/promises"),
  os = require("node:os"),
  path = require("node:path");
const { LocalStore } = require("../src/storage.cjs"),
  { financeFixture } = require("./helpers/finance-fixture.cjs"),
  canonical = require("../src/report-canonical-v1.cjs"),
  engine = require("../src/finance-scenario-v1.cjs"),
  q = require("../src/quantity-v1.cjs");
async function open(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-finance-")),
    s = await LocalStore.open(dir);
  t.after(async () => {
    await s.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  return s;
}
test("synthetic MRP/t scenario: 5 kg × 1/1000 × 2.5 × 4000 × 1.2 = exact 60 KZT; no payment/fine claim", async (t) => {
  const s = await open(t),
    x = await financeFixture(s),
    r = await s.finance.createFinanceScenario(x.scenarioInput);
  assert.deepEqual(r.manifest.result.scenario_kzt, {
    numerator: "60",
    denominator: "1",
  });
  assert.equal(r.manifest.result.rounded_scenario_kzt, "60.00");
  assert.equal(r.manifest.result.payment_kzt, null);
  assert.equal(r.manifest.result.fines_kzt, null);
  assert.equal(r.manifest.result.regulator_aligned, false);
  assert.equal(r.manifest.result.status, "ILLUSTRATIVE_SCENARIO");
  assert.equal(x.rule.manifest.status, "EXAMPLE_ONLY");
  const replay = await s.finance.getFinanceScenario(r.manifest.id);
  assert.equal(replay.output_sha256, r.output_sha256);
  assert.equal(replay.source_state, "unchanged");
  for (const format of ["json", "xlsx"]) {
    const a = await s.finance.buildFinanceExport(r.manifest.id, format),
      b = await s.finance.buildFinanceExport(r.manifest.id, format);
    assert.deepEqual(a.bytes, b.bytes);
    if (format === "json")
      assert.equal(
        require("node:crypto")
          .createHash("sha256")
          .update(a.bytes)
          .digest("hex"),
        r.output_sha256,
      );
    else {
      assert.equal(Buffer.from(a.bytes).subarray(0, 2).toString(), "PK");
      for (const entry of require("../src/openxml.cjs").zipEntries(
        Buffer.from(a.bytes),
      ))
        require("../src/openxml.cjs").checkedPart(entry, entry.data);
    }
  }
});
test("money rounds exact cumulative rational once, including tie, zero, sub-cent and huge values", () => {
  for (const [value, places, mode, expected] of [
    ["1.005", 2, "HALF_UP", "1.01"],
    ["1.005", 2, "DOWN", "1.00"],
    ["0.0000001", 2, "HALF_UP", "0.00"],
    ["0", 0, "HALF_UP", "0"],
    [
      "999999999999999999999999999.995",
      2,
      "HALF_UP",
      "1000000000000000000000000000.00",
    ],
  ])
    assert.equal(engine.round(q.decimal(value), { places, mode }), expected);
  const thirds = q.rational(1n, 3n);
  assert.equal(
    engine.round(q.add(thirds, thirds), { places: 2, mode: "HALF_UP" }),
    "0.67",
  );
});
test("two distinct pollutant streams sum exact sub-cent costs before rounding once", async (t) => {
  const s = await open(t),
    x = await financeFixture(s);
  const first = await s.finance.createFinanceRule({
    ...x.ruleInput,
    basis: "KZT_per_t",
    rate: "1",
    mrp_kzt: null,
    multiplier: "1",
    supersedes_id: x.rule.manifest.id,
  });
  const catalog = await x.revision("catalog", "NO2", {
    name: "Synthetic NO2",
    aliases: ["NO2"],
    units: ["kg"],
    reference: "Synthetic",
  });
  const imported = await x.imported([
    { value: "5", indicator: "NO2", time: "2026-08-01T00:00:00Z" },
  ]);
  await x.bind(imported, 2, {
    catalog_revision_id: catalog.id,
    period_id: x.period.id,
    start: x.period.start_original,
    end: x.period.end_original,
  });
  const run = await s.core.calculateCore({
      ...x.scope,
      catalog_revision_id: catalog.id,
    }),
    second = await s.finance.createFinanceRule({
      ...x.ruleInput,
      code: "NO2-EXAMPLE",
      catalog_revision_id: catalog.id,
      basis: "KZT_per_t",
      rate: "1",
      mrp_kzt: null,
      multiplier: "1",
    });
  const r = await s.finance.createFinanceScenario({
    ...x.scenarioInput,
    bindings: [
      { run_id: x.run.id, rule_revision_id: first.manifest.id },
      { run_id: run.id, rule_revision_id: second.manifest.id },
    ],
  });
  assert.equal(r.manifest.result.status, "ILLUSTRATIVE_SCENARIO");
  assert.deepEqual(r.manifest.result.scenario_kzt, {
    numerator: "1",
    denominator: "100",
  });
  assert.equal(r.manifest.result.rounded_scenario_kzt, "0.01");
  assert.ok(
    r.manifest.result.lines.every(
      (l) =>
        l.scenario_kzt.numerator === "1" &&
        l.scenario_kzt.denominator === "200",
    ),
  );
});
test("KZT/t zero is a known scenario value, missing runs remain null and a spanning effective-date boundary blocks", async (t) => {
  const s = await open(t),
    x = await financeFixture(s),
    zero = await s.finance.createFinanceRule({
      ...x.ruleInput,
      basis: "KZT_per_t",
      mrp_kzt: null,
      rate: "0",
      supersedes_id: x.rule.manifest.id,
    });
  const r = await s.finance.createFinanceScenario({
    ...x.scenarioInput,
    bindings: [{ run_id: x.run.id, rule_revision_id: zero.manifest.id }],
  });
  assert.deepEqual(r.manifest.result.scenario_kzt, {
    numerator: "0",
    denominator: "1",
  });
  const missing = await s.finance.createFinanceScenario({
    ...x.scenarioInput,
    bindings: [],
    supersedes_id: r.manifest.id,
  });
  assert.equal(missing.manifest.result.scenario_kzt, null);
  assert.ok(
    missing.manifest.result.issues.some((i) => i.code === "missingStreams"),
  );
  const short = await s.finance.createFinanceRule({
    ...x.ruleInput,
    effective_from: "2026-08-01T00:00:00Z",
    supersedes_id: zero.manifest.id,
  });
  const blocked = await s.finance.createFinanceScenario({
    ...x.scenarioInput,
    bindings: [{ run_id: x.run.id, rule_revision_id: short.manifest.id }],
    supersedes_id: missing.manifest.id,
  });
  assert.equal(blocked.manifest.result.scenario_kzt, null);
  assert.ok(
    blocked.manifest.result.issues.some((i) => i.code === "rateBoundary"),
  );
});
test("rule successors and source corrections leave old scenario bytes intact and expose both currentness states", async (t) => {
  const s = await open(t),
    x = await financeFixture(s),
    old = await s.finance.createFinanceScenario(x.scenarioInput),
    bytes = (await s.finance.buildFinanceExport(old.manifest.id, "xlsx")).bytes;
  const rule = await s.finance.createFinanceRule({
    ...x.ruleInput,
    rate: "3",
    supersedes_id: x.rule.manifest.id,
  });
  assert.equal(
    (await s.finance.getFinanceScenario(old.manifest.id)).rule_state,
    "changed_since_snapshot",
  );
  await s.remediateRow(
    x.importedReport.id,
    2,
    "replace",
    "6",
    "Synthetic correction after scenario",
  );
  assert.equal(
    (await s.finance.getFinanceScenario(old.manifest.id)).source_state,
    "changed_since_snapshot",
  );
  assert.deepEqual(
    (await s.finance.buildFinanceExport(old.manifest.id, "xlsx")).bytes,
    bytes,
  );
  await x.bind(x.importedReport, 2, {
    period_id: x.period.id,
    start: x.period.start_original,
    end: x.period.end_original,
    supersedes_id: x.fact.id,
  });
  const run = await s.core.calculateCore(x.scope),
    next = await s.finance.createFinanceScenario({
      ...x.scenarioInput,
      bindings: [{ run_id: run.id, rule_revision_id: rule.manifest.id }],
      supersedes_id: old.manifest.id,
    });
  assert.deepEqual(next.manifest.result.scenario_kzt, {
    numerator: "432",
    denominator: "5",
  });
  assert.equal(next.manifest.supersedes_sha256, old.output_sha256);
  await assert.rejects(
    s.finance.createFinanceScenario({
      ...x.scenarioInput,
      supersedes_id: old.manifest.id,
    }),
    /revisionRequired/,
  );
  for (const table of ["finance_scenarios", "finance_rule_revisions"])
    assert.throws(() => s.db.run("DELETE FROM " + table), /append-only/);
});
test("another active pollutant invalidates full scenario scope without changing its selected old run", async (t) => {
  const s = await open(t),
    x = await financeFixture(s),
    old = await s.finance.createFinanceScenario(x.scenarioInput),
    hash = (await s.core.getCoreRun(x.run.id)).input_sha256;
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
  assert.equal((await s.core.getCoreRun(x.run.id)).input_sha256, hash);
  assert.equal(
    (await s.finance.getFinanceScenario(old.manifest.id)).source_state,
    "changed_since_snapshot",
  );
  const next = await s.finance.createFinanceScenario({
    ...x.scenarioInput,
    supersedes_id: old.manifest.id,
  });
  assert.equal(next.manifest.result.scenario_kzt, null);
  assert.ok(
    next.manifest.result.issues.some((i) => i.code === "missingStreams"),
  );
});
test("foreign facility inputs, duplicate streams, stale rules and rule scope mismatch cannot yield a total", async (t) => {
  const s = await open(t),
    a = await financeFixture(s, "A"),
    b = await financeFixture(s, "B");
  await assert.rejects(
    s.finance.createFinanceRule({
      ...a.ruleInput,
      catalog_revision_id: b.catalog.id,
    }),
    /facilityMismatch/,
  );
  await assert.rejects(
    s.finance.createFinanceScenario({
      ...a.scenarioInput,
      bindings: [{ run_id: b.run.id, rule_revision_id: a.rule.manifest.id }],
    }),
    /facilityMismatch/,
  );
  await assert.rejects(
    s.finance.createFinanceScenario({
      ...a.scenarioInput,
      bindings: [{ run_id: a.run.id, rule_revision_id: b.rule.manifest.id }],
    }),
    /facilityMismatch/,
  );
  const other = await s.core.calculateCore(a.scope),
    dup = await s.finance.createFinanceScenario({
      ...a.scenarioInput,
      bindings: [
        ...a.scenarioInput.bindings,
        { run_id: other.id, rule_revision_id: a.rule.manifest.id },
      ],
    });
  assert.equal(dup.manifest.result.scenario_kzt, null);
  assert.ok(
    dup.manifest.result.issues.some((i) => i.code === "duplicateStream"),
  );
  await s.finance.createFinanceRule({
    ...a.ruleInput,
    rate: "9",
    supersedes_id: a.rule.manifest.id,
  });
  const stale = await s.finance.createFinanceScenario({
    ...a.scenarioInput,
    supersedes_id: dup.manifest.id,
  });
  assert.ok(stale.manifest.result.issues.some((i) => i.code === "staleRule"));
  assert.equal(stale.manifest.result.scenario_kzt, null);
});
test("scenario and rule chains reject payload tampering; concurrent same-parent writes produce one successor", async (t) => {
  const s = await open(t),
    x = await financeFixture(s);
  const results = await Promise.allSettled([
    s.finance.createFinanceScenario(x.scenarioInput),
    s.finance.createFinanceScenario(x.scenarioInput),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const r = results.find((r) => r.status === "fulfilled").value;
  const altered = structuredClone(r.manifest);
  altered.result.scenario_kzt.numerator = "999";
  s.db.run("DROP TRIGGER finance_scenarios_no_update");
  s.db.run(
    "UPDATE finance_scenarios SET manifest_json=?,output_sha256=? WHERE id=?",
    [JSON.stringify(altered), canonical.sha(altered), r.manifest.id],
  );
  await assert.rejects(
    s.finance.getFinanceScenario(r.manifest.id),
    /integrityMismatch/,
  );
});
test("strict DTO rejects activation, paths, actor injection, floats, exponents, negative and malformed money", async (t) => {
  const s = await open(t),
    x = await financeFixture(s);
  for (const extra of [
    { status: "ACTIVE" },
    { actor: "spoof" },
    { rate: 1 },
    { rate: "1e9" },
    { rate: "-1" },
    { mrp_kzt: "0" },
    { rate: "1,5" },
    { rate: "1.123456789" },
    { multiplier: "0" },
    { evidence: { reference: "\ud800", sha256: "a".repeat(64) } },
  ])
    assert.throws(
      () => s.finance.createFinanceRule({ ...x.ruleInput, ...extra }),
      /finance.invalidRequest/,
    );
  for (const extra of [
    { path: "/tmp/out" },
    { payment_kzt: "1" },
    { rounding: { places: 8, mode: "HALF_UP" } },
    { bindings: [...x.scenarioInput.bindings, ...x.scenarioInput.bindings] },
  ])
    assert.throws(
      () => s.finance.createFinanceScenario({ ...x.scenarioInput, ...extra }),
      /finance.invalidRequest/,
    );
});

test("rehashed scenario cannot substitute a different mass under a pinned Core digest", async (t) => {
  const s = await open(t),
    x = await financeFixture(s),
    saved = await s.finance.createFinanceScenario(x.scenarioInput),
    m = structuredClone(saved.manifest);
  m.result.input_manifest.items[0].run.result.accounted_mass_kg = {
    numerator: "7",
    denominator: "1",
  };
  m.result = engine.build(m.result.input_manifest);
  s.db.run("DROP TRIGGER finance_scenarios_no_update");
  s.db.run(
    "UPDATE finance_scenarios SET manifest_json=?,output_sha256=? WHERE id=?",
    [JSON.stringify(m), canonical.sha(m), m.id],
  );
  await assert.rejects(
    s.finance.getFinanceScenario(m.id),
    /finance.integrityMismatch/,
  );
});
test("scenario evidence detects a rewritten historical rule even if its own digest is recomputed", async (t) => {
  const s = await open(t),
    x = await financeFixture(s),
    saved = await s.finance.createFinanceScenario(x.scenarioInput),
    m = structuredClone(x.rule.manifest);
  m.rate = "999";
  s.db.run("DROP TRIGGER finance_rule_revisions_no_update");
  s.db.run(
    "UPDATE finance_rule_revisions SET manifest_json=?,output_sha256=? WHERE id=?",
    [JSON.stringify(m), canonical.sha(m), m.id],
  );
  await assert.rejects(
    s.finance.getFinanceScenario(saved.manifest.id),
    /finance.integrityMismatch/,
  );
});
