"use strict";
// A store with one site, the example pack of test/fixtures/rules and its two synthetic datasets stored. Synthetic data only.
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { LocalStore } = require("../../src/storage.cjs");

const DIR = path.resolve(__dirname, "../fixtures/rules");
const read = name => fs.readFileSync(path.join(DIR, name));
const pack = () => JSON.parse(read("example-pack.json").toString("utf8"));
const RUN_DATE = "2026-02-15";

/** Opens a fresh store; `stored` also installs the pack and stores both datasets. Returns { folder, store, site, ...ids }. */
async function rulesFixture(t, { stored = true } = {}) {
  const folder = await fsp.mkdtemp(path.join(os.tmpdir(), "izdar-rules-"));
  const store = await LocalStore.open(folder);
  // Anything the test opened on the folder (an import worker) closes first; Windows keeps a file busy until every handle is gone.
  t?.after(async () => { try { await out.beforeCleanup?.(); } catch { /* already closed */ } try { await store.close(); } catch { /* closed by the test */ } await fsp.rm(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });
  const org = await store.addOrganization("Synthetic rules company"), site = await store.addFacility(org.id, "RULES_A", "Synthetic rules site");
  const out = { folder, store, site, rules: store.rules, beforeCleanup: null };
  if (stored) {
    out.pack = await store.rules.installPack(pack());
    out.employees = await store.rules.addDataset(site.id, out.pack.hash, "employees", "employees.csv", read("example-employees.csv"));
    out.checkups = await store.rules.addDataset(site.id, out.pack.hash, "checkups", "checkups.csv", read("example-checkups.csv"));
    out.inputs = { employees: out.employees.id, checkups: out.checkups.id };
  }
  return out;
}
module.exports = { rulesFixture, pack, read, RUN_DATE };
