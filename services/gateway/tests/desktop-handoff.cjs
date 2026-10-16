"use strict";
/** Actual packaged gateway -> current Desktop -> correction/reopen/export. */
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { LocalStore } = require("../../../apps/desktop/src/storage.cjs");
const { readWorkbook } = require("../../../apps/desktop/src/xlsx.cjs");
const root = path.resolve(__dirname, "../../..");

async function main() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-gateway-handoff-"));
  let store = null;
  try {
    const archive = path.join(directory, "gateway.pyz"), spool = path.join(directory, "gateway.sqlite");
    function python(args) {
      const run = spawnSync("python", args, { cwd: root, encoding: "utf8", timeout: 30000 });
      assert.equal(run.status, 0, run.stderr || String(run.error || run.signal));
    }
    python([path.join(root, "services/gateway/build.py"), "--output", archive]);
    const prefix = [archive, "--spool", spool];
    const profile = JSON.parse(await fs.readFile(path.join(root, "services/gateway/examples/simulator.json"), "utf8"));
    profile.channels[0].amplitude = "0"; // Integer reference: preserve historical CSV rounding rules.
    const configPath = path.join(directory, "synthetic-profile.json");
    await fs.writeFile(configPath, JSON.stringify(profile));
    python([...prefix, "collect", "--config", configPath, "--run", "synthetic-handoff", "--count", "3"]);
    const csvPath = path.join(directory, "synthetic.csv"), evidencePath = path.join(directory, "evidence.json");
    python([...prefix, "export", "--run", "synthetic-handoff", "--format", "csv", "--allow-synthetic-export", "--output", csvPath]);
    python([...prefix, "export", "--run", "synthetic-handoff", "--output", evidencePath]);
    const original = await fs.readFile(csvPath), sourceHash = createHash("sha256").update(original).digest("hex");
    const sourceEvidence = await fs.readFile(evidencePath);
    const desktopFolder = path.join(directory, "desktop");
    store = await LocalStore.open(desktopFolder);
    const organization = await store.addOrganization("Synthetic gateway handoff");
    const site = await store.addFacility(organization.id, "DEMO_GATEWAY", "Synthetic only");
    const imported = await store.importCsv(site.id, "synthetic-gateway.csv", original);
    assert.equal(imported.summary.accepted_rows, 3);
    assert.equal(store.verifyImport(imported.id).status, "verified");
    const oldTotal = imported.totals[0].total_kg, oldValue = Number(imported.records[0].value);
    const updated = await store.remediateRow(imported.id, 2, "replace", "12", "Synthetic reference correction; no plant data");
    assert.equal(oldTotal, 30);
    assert.equal(updated.totals[0].total_kg, oldTotal - oldValue + 12);
    assert.equal(updated.totals[0].total_kg, 32);
    await store.close(); store = await LocalStore.open(desktopFolder);
    assert.equal(store.verifyImport(imported.id).status, "verified");
    assert.equal(store.getImport(imported.id).records[0].value, "12");
    const book = new Map(readWorkbook(store.exportPek(imported.id, "xlsx")));
    assert.equal(book.get("Журнал аудита (Audit Trail)")[4][1], sourceHash);
    assert.equal(Number(book.get("Свод ПЭК")[3][5]), updated.totals[0].total_kg);
    assert.equal(book.get("Свод ПЭК")[3][8], "1");
    assert.deepEqual(await fs.readFile(csvPath), original);
    assert.deepEqual(await fs.readFile(evidencePath), sourceEvidence);
    python([...prefix, "verify"]);
    await store.close();
    const jsonFolder = path.join(directory, "desktop-json");
    store = await LocalStore.open(jsonFolder);
    const jsonOrg = await store.addOrganization("Synthetic JSON handoff");
    const jsonSite = await store.addFacility(jsonOrg.id, "DEMO_GATEWAY", "Synthetic only");
    const jsonImport = await store.importGateway(jsonSite.id, "evidence.json", sourceEvidence, true);
    assert.equal(jsonImport.dataset.sha256, createHash("sha256").update(sourceEvidence).digest("hex"));
    assert.equal(jsonImport.summary.accepted_rows, 3);
    assert.deepEqual(Buffer.from(store.db.native.prepare("SELECT canonical_csv FROM imports WHERE id=?").get(jsonImport.id).canonical_csv), original);
    await store.remediateRow(jsonImport.id, 2, "replace", "12", "Synthetic JSON correction");
    await store.close(); store = await LocalStore.open(jsonFolder);
    assert.equal(store.verifyImport(jsonImport.id).status, "verified");
    assert.equal(store.getImport(jsonImport.id).totals[0].total_kg, 32);
    const jsonBook = new Map(readWorkbook(store.exportPek(jsonImport.id, "xlsx")));
    assert.equal(jsonBook.get("Журнал аудита (Audit Trail)")[4][1], jsonImport.dataset.sha256);
    assert.equal(Number(jsonBook.get("Свод ПЭК")[3][5]), 32);
    console.log("Packaged gateway -> Desktop CSV and native JSON import/remediation/reopen/PEK: passed; original evidence and converter parity preserved.");
  } finally {
    if (store) await store.close();
    await fs.rm(directory, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
