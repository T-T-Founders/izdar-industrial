"use strict";
// CI-only, outside packaged source. Uses installed ASAR through same-version QA
// Electron; installed app startup itself is separately exercised by native activation.
const fs = require("node:fs"), path = require("node:path"), assert = require("node:assert/strict"), { createHash } = require("node:crypto");
const { LocalStore, SCHEMA_VERSION } = require(path.join(process.resourcesPath, "app.asar", "src/storage.cjs"));
const { DatabaseSync } = require("node:sqlite");
const [mode, profile, receiptFile] = process.argv.slice(2);
assert.equal(process.env.GITHUB_ACTIONS, "true");
assert.ok(["capture", "verify"].includes(mode));
const snapshot = store => {
  const rows = {};
  for (const { name } of store.db.native.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()) {
    assert.match(name, /^[a-z_0-9]+$/i);
    rows[name] = store.db.native.prepare('SELECT * FROM "' + name + '" ORDER BY rowid').all();
  }
  return createHash("sha256").update(JSON.stringify(rows)).digest("hex");
};
async function evidence(store) {
  let imports = 0, runs = 0, reports = 0;
  for (const facility of store.facilities()) {
    for (const item of store.imports(facility.id)) {
      imports++; assert.equal(store.verifyImport(item.id).status, "verified");
      assert.equal(store.exportPek(item.id, "xlsx").subarray(0, 2).toString(), "PK");
      assert.ok(store.exportPek(item.id, "csv").length);
    }
    for (const p of store.accounting.listReportingPeriods(facility.id)) {
      for (const run of await store.core.listCoreRuns(p.id)) { runs++; await store.core.getCoreRun(run.id); }
      for (const report of await store.reports.listReportRevisions(p.id)) {
        reports++; const result = await store.reports.buildReportExport(report.id, "json");
        assert.equal(createHash("sha256").update(result.bytes).digest("hex"), report.output_sha256);
        assert.equal(Buffer.from((await store.reports.buildReportExport(report.id, "xlsx")).bytes).subarray(0, 2).toString(), "PK");
      }
    }
  }
  assert.ok(imports >= 4 && runs >= 2 && reports >= 1, "Actual installed demo must complete CSV/accounting/Core/report seed");
}
(async () => {
  const store = await LocalStore.open(profile);
  try {
    assert.equal(Number(store.db.native.prepare("PRAGMA user_version").get().user_version), SCHEMA_VERSION);
    if (mode === "capture") {
      const appModule = name => require(path.join(process.resourcesPath, "app.asar", "src", name));
      const files = appModule("demo-seed.cjs").demoFiles();
      const site = store.facilities().find(f => f.code === "DEMO-01");
      for (const [filename, bytes] of Object.entries(files).filter(([name]) => name.startsWith("1 ") || name.endsWith(".xlsx"))) {
        const file = path.join(path.dirname(receiptFile), filename); fs.writeFileSync(file, bytes);
        const read = await appModule("intake-boundary.cjs").readLocalTable(file);
        const preview = store.previewIntake(site.id, filename, read);
        const imported = await store.importMapped(site.id, filename, read, { ...preview.mapping, utc_offset_minutes: 300 });
        assert.equal(store.verifyImport(imported.id).status, "verified");
      }
    }
    await evidence(store);
    let digest;
    // Open a separate writer while backing up: committed WAL pages must survive.
    store.db.run("PRAGMA wal_autocheckpoint=0");
    const writer = new DatabaseSync(store.path);
    try {
      writer.prepare("INSERT INTO organizations VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name")
        .run("store-wal-witness", "Synthetic Store WAL transition", new Date().toISOString());
      // Two actual commits also on verify: SQLite can optimize an unchanged
      // UPSERT away. Return the witness to its pinned value before hashing.
      writer.prepare("UPDATE organizations SET name=? WHERE id=?")
        .run("Synthetic Store committed WAL witness", "store-wal-witness");
      digest = snapshot(store);
      if (mode === "capture") fs.writeFileSync(receiptFile, JSON.stringify({ digest, schema: SCHEMA_VERSION }));
      else assert.equal(digest, JSON.parse(fs.readFileSync(receiptFile)).digest, "Restart/package update must preserve all source, audit and calculation rows");
      assert.ok(fs.statSync(store.path + "-wal").size > 0);
      assert.ok(fs.existsSync(store.path + "-shm"));
      const backup = path.join(path.dirname(receiptFile), "store-external-backup.sqlite");
      await store.backupTo(backup);
      const recovered = fs.mkdtempSync(path.join(path.dirname(receiptFile), "restore-"));
      fs.copyFileSync(backup, path.join(recovered, "izdar-data.sqlite"));
      const restored = await LocalStore.open(recovered);
      try { assert.equal(snapshot(restored), digest); await evidence(restored); } finally { await restored.close(); }
      // Newer schemas are refused, without rewriting the original data bytes.
      const future = fs.mkdtempSync(path.join(path.dirname(receiptFile), "future-"));
      const file = path.join(future, "izdar-data.sqlite"); fs.copyFileSync(backup, file);
      const db = new DatabaseSync(file); db.exec("PRAGMA user_version=999"); db.close();
      const before = fs.readFileSync(file); await assert.rejects(LocalStore.open(future)); assert.deepEqual(fs.readFileSync(file), before);
    } finally { writer.close(); }
    console.log("Installed Store SQLite evidence " + mode + ": all-row SHA-256=" + digest + "; committed WAL/SHM, external backup/restore, CSV/XLSX exports and newer-schema refusal passed.");
  } finally { await store.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
