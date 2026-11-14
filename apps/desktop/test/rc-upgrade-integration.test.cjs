"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const sync = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { LocalStore, SCHEMA_VERSION } = require("../src/storage.cjs");
const { reportFixture } = require("./helpers/report-fixture.cjs");
const { forecastFixture } = require("./helpers/forecast-fixture.cjs");

async function tempDir(t, prefix) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test("installed upgrade fixture and historical corpus track live SCHEMA_VERSION", async () => {
  const fixtureScript = await fs.readFile(path.join(__dirname, "../scripts/installed-fixture.cjs"), "utf8");
  assert.match(fixtureScript, /assert\.equal\(SCHEMA_VERSION,\s*24,/);
  assert.doesNotMatch(fixtureScript, /SCHEMA_VERSION,\s*20\b/);
  assert.match(fixtureScript, /PRAGMA user_version/);
  assert.match(fixtureScript, /PRAGMA foreign_key_check/);

  for (let v = 1; v < SCHEMA_VERSION; v++) {
    const sqlPath = path.join(__dirname, "fixtures/historical", `desktop-v${v}.sql`);
    assert.equal(sync.existsSync(sqlPath), true, `Missing historical fixture desktop-v${v}.sql`);
  }
});

test("schema 5 (0.7.0) upgrade preserves integrity, cached read queries, and post-upgrade Core/Report/Finance/Forecast/Approval workflows", async t => {
  const dir = await tempDir(t, "izdar-rc-v5-upgrade-");
  const dbPath = path.join(dir, "izdar-data.sqlite");
  const sql = await fs.readFile(path.join(__dirname, "fixtures/historical/desktop-v5.sql"), "utf8");

  let beforeImports;
  let beforeEvents;
  const raw = new DatabaseSync(dbPath);
  try {
    raw.exec(sql);
    assert.equal(raw.prepare("PRAGMA user_version").get().user_version, 5);
    beforeImports = raw.prepare("SELECT id, facility_id, sha256, length(original_csv) AS csv_len, remediation_head FROM imports ORDER BY created_at DESC, id DESC").all();
    beforeEvents = raw.prepare("SELECT import_id, sequence, payload_json FROM row_remediations ORDER BY import_id, sequence").all();
    assert.ok(beforeImports.length > 0, "Historical v5 fixture must contain imports");
  } finally {
    raw.close();
  }

  let store = await LocalStore.open(dir);
  try {
    assert.equal(Number(store.db.exec("PRAGMA user_version")[0]?.values?.[0]?.[0] || 0), SCHEMA_VERSION);
    assert.equal(store.db.exec("PRAGMA foreign_key_check").length, 0);

    const backups = await fs.readdir(store.backups);
    assert.ok(backups.some(name => name.startsWith("before-upgrade-v5-")), "Pre-upgrade snapshot for schema 5 must exist");

    // Verify historical imports, PEK exports, cached importIndex() and cached auditTrail().
    const seenFacilities = new Set();
    for (const imp of beforeImports) {
      assert.equal(store.verifyImport(imp.id).status, "verified");
      const fetched = store.getImport(imp.id);
      assert.equal(fetched.dataset.sha256, imp.sha256);
      assert.equal(fetched.remediation_head, imp.remediation_head || "0".repeat(64));
      assert.ok(store.exportPek(imp.id, "xlsx").length > 0);
      seenFacilities.add(imp.facility_id);
    }
    for (const facId of seenFacilities) {
      const idx = store.importIndex(facId);
      const expectedCount = beforeImports.filter(i => i.facility_id === facId).length;
      assert.equal(idx.length, expectedCount);
      const facAudit = store.auditTrail(facId);
      assert.equal(
        facAudit.length,
        beforeEvents.filter(e => beforeImports.some(i => i.id === e.import_id && i.facility_id === facId)).length
      );
    }

    const globalAudit = store.auditTrail();
    assert.equal(globalAudit.length, beforeEvents.length);
    for (let i = 1; i < globalAudit.length; i++) {
      const prev = globalAudit[i - 1];
      const curr = globalAudit[i];
      const cmp = prev.timestamp.localeCompare(curr.timestamp);
      assert.ok(cmp > 0 || (cmp === 0 && prev.sequence >= curr.sequence));
    }

    // Exercise post-upgrade workflows (Report, Finance, Forecast, Approval, Core Closure) matching installed-fixture.cjs.
    const x = await reportFixture(store, "RC_UPGRADE_REPORT");
    const f = await forecastFixture(store, "RC_UPGRADE_FORECAST");
    const draft = await store.reports.createReportRevision(x.input("pek"));
    const rule = await store.finance.createFinanceRule({
      facility_id: x.facility.id,
      code: "SYNTHETIC",
      source_id: x.source.id,
      catalog_revision_id: x.catalog.id,
      jurisdiction: "KZ",
      effective_from: x.period.start_original,
      effective_to: x.period.end_original,
      basis: "KZT_per_t",
      rate: "1000",
      mrp_kzt: null,
      multiplier: "1",
      evidence: { reference: "Synthetic RC upgrade QA", sha256: "a".repeat(64) },
      reason: "Not a legal rate"
    });
    const finance = await store.finance.createFinanceScenario({
      facility_id: x.facility.id,
      period_id: x.period.id,
      bindings: [{ run_id: x.run.id, rule_revision_id: rule.manifest.id }],
      rounding: { places: 2, mode: "HALF_UP" },
      reason: "Synthetic only"
    });
    const forecast = await store.forecasts.createForecastRun(f.forecastInput);
    const packet = await store.approvals.createApprovalPacket({
      report_revision_id: draft.manifest.id,
      reason: "Synthetic RC upgrade QA"
    });
    await store.core.closeCorePeriod({ period_id: x.period.id, run_ids: [x.run.id], reason: "Synthetic RC upgrade closure" });

    assert.ok((await store.reports.buildReportExport(draft.manifest.id, "json")).bytes.length > 0);
    assert.ok((await store.finance.buildFinanceExport(finance.manifest.id, "json")).bytes.length > 0);
    assert.ok((await store.forecasts.buildForecastExport(forecast.manifest.id, "json")).bytes.length > 0);
    assert.ok((await store.approvals.buildApprovalExport(packet.root.id)).bytes.length > 0);

    await store.close();
    store = null;

    // Reopen cleanly with prepared-statement cache intact.
    store = await LocalStore.open(dir);
    for (const imp of beforeImports) {
      assert.equal(store.verifyImport(imp.id).status, "verified");
    }
    assert.equal(store.db.exec("PRAGMA foreign_key_check").length, 0);
  } finally {
    await store?.close();
  }
});
