"use strict";
// Runs in RUN_AS_NODE mode against an installed app.asar (IZDAR_INSTALL_QA_RESOURCES, else this binary's own). Synthetic only.
const fs = require("node:fs/promises"), sync = require("node:fs"), path = require("node:path"), assert = require("node:assert/strict");
const { createHash } = require("node:crypto"), { DatabaseSync } = require("node:sqlite");
const directory = process.env.IZDAR_INSTALL_QA_DIR, mode = process.env.IZDAR_INSTALL_QA_MODE;
if (!directory || !["seed", "verify"].includes(mode)) throw Error("Isolated install QA context required");
if (!process.env.IZDAR_INSTALL_QA_SOURCE && process.env.IZDAR_INSTALL_QA_RESOURCES) require("./qa-electron.cjs");
const storage = process.env.IZDAR_INSTALL_QA_SOURCE ? path.join(process.env.IZDAR_INSTALL_QA_SOURCE, "apps/desktop/src/storage.cjs") : path.join(process.env.IZDAR_INSTALL_QA_RESOURCES || process.resourcesPath, "app.asar/src/storage.cjs");
const { LocalStore, SCHEMA_VERSION } = require(storage), appModule = name => require(path.join(path.dirname(storage), name));
const TARGET_VERSION = require("../package.json").version;
const data = process.env.IZDAR_INSTALL_QA_PROFILE || path.join(directory, "profile"), receiptFile = path.join(directory, "receipt.json");
const hash = b => createHash("sha256").update(b).digest("hex");
const fields = r => Object.fromEntries(["summary", "records", "issues", "totals", "timeline", "remediations", "remediation_head", "validation_ruleset", "contract_sha256", "created_at"].map(k => [k, r[k]]));
async function seed() {
  assert.equal(SCHEMA_VERSION, 5, "Must produce a genuine old-release database");
  assert.equal(sync.existsSync(path.join(data, "izdar-data.sqlite")), false);
  const store = await LocalStore.open(data);
  try {
    const org = await store.addOrganization("Synthetic installed upgrade"), site = await store.addFacility(org.id, "UPGRADE", "Synthetic only");
    const source = Buffer.from("observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\na,UPGRADE,S1,2026-10-01T00:00:00Z,SO2,1,kg,raw\nb,UPGRADE,S1,2026-10-01T01:00:00Z,SO2,2,kg,reviewed\nc,UPGRADE,S1,2026-10-01T02:00:00Z,SO2,3,kg,raw\n");
    const imported = await store.importCsv(site.id, "synthetic-old.csv", source);
    const corrected = await store.remediateRow(imported.id, 2, "replace", "1.5", "Synthetic correction before upgrade");
    assert.equal(store.verifyImport(imported.id).status, "verified");
    const preupdate = await store.prepareUpdateBackup(TARGET_VERSION);
    await fs.writeFile(receiptFile, JSON.stringify({ schema: 5, id: imported.id, site: site.id, legacy_preupdate: preupdate.destination, source: source.toString("base64"), source_sha256: hash(source), report: fields(corrected), pek: store.exportPek(imported.id, "xlsx").toString("base64") }));
  } finally { await store.close(); }
  console.log("Genuine installed 0.7 / SQLite 5 source, correction and audit reference produced.");
}
async function verify() {
  assert.equal(SCHEMA_VERSION, 24, "1.1.0 upgrades an installed 0.7 database to schema 24");
  const receipt = JSON.parse(await fs.readFile(receiptFile, "utf8"));
  const check = async (store, extended = true, wal = true) => {
    assert.equal(store.verifyImport(receipt.id).status, "verified");
    const report = store.getImport(receipt.id);
    assert.equal(report.dataset.sha256, receipt.source_sha256);
    assert.deepEqual(fields(report), receipt.report);
    const original = store.db.native.prepare("SELECT original_csv FROM imports WHERE id=?").get(receipt.id).original_csv;
    assert.deepEqual(Buffer.from(original), Buffer.from(receipt.source, "base64"));
    const { readWorkbook } = appModule("xlsx.cjs");
    const oldBook = readWorkbook(Buffer.from(receipt.pek, "base64"));
    // This unversioned quality workbook used to print binary-float noise.
    // 13/6 is 2.166666667 at its documented nine-decimal display precision;
    // this formatting correction is distinct from frozen Core/report evidence.
    const summary = oldBook.find(([name]) => name === "Свод ПЭК")[1];
    assert.equal(summary[3][5], "6.5"); assert.equal(summary[3][6], "2.1666666666666665");
    summary[3][6] = "2.166666667";
    assert.deepEqual(readWorkbook(store.exportPek(receipt.id, "xlsx")), oldBook, "PEK values/audit must agree apart from the documented mean presentation");
    if (wal) assert.ok(store.organizations().some(o => o.id === "stage8-wal"));
    if (extended && receipt.snapshots) {
      for (const [kind, saved] of Object.entries(receipt.snapshots)) {
        const bytes = kind === "report" ? (await store.reports.buildReportExport(saved.id, "json")).bytes : kind === "finance" ? (await store.finance.buildFinanceExport(saved.id, "json")).bytes : kind === "forecast" ? (await store.forecasts.buildForecastExport(saved.id, "json")).bytes : (await store.approvals.buildApprovalExport(saved.id)).bytes;
        assert.deepEqual(Buffer.from(bytes), Buffer.from(saved.bytes, "base64"), kind + " historical bytes changed");
      }
      assert.equal((await store.core.verifyCoreClosure(receipt.closed_period)).historical_replay, "verified");
    }
  };
  const store = await LocalStore.open(data); let writer;
  try {
    assert.equal(Number(store.db.exec("PRAGMA user_version")[0]?.values?.[0]?.[0] || 0), SCHEMA_VERSION, "SQLite user_version must advance to SCHEMA_VERSION");
    assert.equal(store.db.exec("PRAGMA foreign_key_check").length, 0, "Upgraded installed DB must have zero foreign key violations");
    await check(store, false, false);
    if (!receipt.snapshots) {
      const { reportFixture } = require("../test/helpers/report-fixture.cjs"), { forecastFixture } = require("../test/helpers/forecast-fixture.cjs");
      const x = await reportFixture(store, "INSTALLED_REPORT"), f = await forecastFixture(store, "INSTALLED_FORECAST");
      const draft = await store.reports.createReportRevision(x.input("pek"));
      const rule = await store.finance.createFinanceRule({ facility_id: x.facility.id, code: "SYNTHETIC", source_id: x.source.id, catalog_revision_id: x.catalog.id, jurisdiction: "KZ", effective_from: x.period.start_original, effective_to: x.period.end_original, basis: "KZT_per_t", rate: "1000", mrp_kzt: null, multiplier: "1", evidence: { reference: "Synthetic install QA", sha256: "a".repeat(64) }, reason: "Not a legal rate" });
      const finance = await store.finance.createFinanceScenario({ facility_id: x.facility.id, period_id: x.period.id, bindings: [{ run_id: x.run.id, rule_revision_id: rule.manifest.id }], rounding: { places: 2, mode: "HALF_UP" }, reason: "Synthetic only" });
      const forecast = await store.forecasts.createForecastRun(f.forecastInput), packet = await store.approvals.createApprovalPacket({ report_revision_id: draft.manifest.id, reason: "Synthetic install QA" });
      await store.core.closeCorePeriod({ period_id: x.period.id, run_ids: [x.run.id], reason: "Synthetic installed closure" });
      receipt.closed_period = x.period.id;
      receipt.snapshots = {};
      for (const [kind, id] of [["report", draft.manifest.id], ["finance", finance.manifest.id], ["forecast", forecast.manifest.id], ["approval", packet.root.id]]) {
        const bytes = kind === "report" ? (await store.reports.buildReportExport(id, "json")).bytes : kind === "finance" ? (await store.finance.buildFinanceExport(id, "json")).bytes : kind === "forecast" ? (await store.forecasts.buildForecastExport(id, "json")).bytes : (await store.approvals.buildApprovalExport(id)).bytes;
        receipt.snapshots[kind] = { id, bytes: Buffer.from(bytes).toString("base64") };
      }
      await fs.writeFile(receiptFile, JSON.stringify(receipt));
    }
    store.db.run("PRAGMA wal_autocheckpoint=0");
    writer = new DatabaseSync(store.path);
    writer.prepare("INSERT INTO organizations VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET created_at=excluded.created_at").run("stage8-wal", "Synthetic committed WAL witness", new Date().toISOString());
    assert.ok((await fs.stat(store.path + "-wal")).size > 0);
    await check(store);
    const manual = path.join(directory, "manual.sqlite"); await store.backupTo(manual);
    const update = await store.prepareUpdateBackup(TARGET_VERSION); assert.equal(update.persisted, true);
    for (const suffix of ["", "-wal", "-shm", "-journal"]) await assert.rejects(store.backupTo(store.path + suffix), /рабочую базу/);
    const beforeUpgrade = (await fs.readdir(store.backups)).find(n => n.startsWith("before-upgrade-v5-"));
    assert.ok(beforeUpgrade);
    const backups = [["manual", manual, true], ["preupdate", update.destination, true], ["beforeupgrade", path.join(store.backups, beforeUpgrade), false]];
    assert.equal(typeof receipt.legacy_preupdate, "string", "Old app must create its actual pre-update backup");
    backups.push(["legacy-preupdate", receipt.legacy_preupdate, false]);
    for (const [name, file, extended] of backups) {
      const recovered = path.join(directory, "recovered-" + name);
      await fs.rm(recovered, { recursive: true, force: true }); await fs.mkdir(recovered);
      await fs.copyFile(file, path.join(recovered, "izdar-data.sqlite"));
      const restored = await LocalStore.open(recovered);
      try { await check(restored, extended, extended); } finally { await restored.close(); }
    }
    for (const variant of ["corrupt", "future"]) {
      const target = path.join(directory, "refuse-" + variant); await fs.rm(target, { recursive: true, force: true }); await fs.mkdir(target);
      const file = path.join(target, "izdar-data.sqlite");
      if (variant === "corrupt") await fs.writeFile(file, "Synthetic non-database");
      else { await fs.copyFile(manual, file); const db = new DatabaseSync(file); db.exec("PRAGMA user_version=99"); db.close(); }
      const bytes = await fs.readFile(file); await assert.rejects(LocalStore.open(target)); assert.deepEqual(await fs.readFile(file), bytes);
    }
    writer.close(); writer = null;
    console.log("Installed 1.1: real schema5→24 upgrade, exact source/remediation/closure/report/finance/approval/forecast evidence, committed WAL, manual/preupdate/preupgrade restore and fail-closed corrupt/future DB passed.");
  } finally { writer?.close(); await store.close(); }
}
(mode === "seed" ? seed() : verify()).catch(e => { console.error(e); process.exitCode = 1; });
