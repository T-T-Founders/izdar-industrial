"use strict";
// Write operations and the base database of test/write-failures.test.cjs, shared with the child process
// that is killed in the middle of an operation (run this file directly: node fault-ops.cjs <folder> <op> <n>).
// Synthetic data only.
const fs = require("node:fs/promises");
const path = require("node:path");
const { LocalStore } = require("../../src/storage.cjs");

const HEAD = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n";
const day = d => Buffer.from(HEAD + Array.from({ length: 24 }, (_, h) =>
  ["d" + d + "-" + h, "PLANTA", "S1", "2026-10-0" + d + "T" + String(h).padStart(2, "0") + ":00:00Z", "CO2", (5 + 0.3 * Math.sin(h + d)).toFixed(3), "kg", "raw"].join(",")).join("\n") + "\n");
const journal = Buffer.from("Источник;Дата;Вещество;Значение;Ед. изм.\r\n" + Array.from({ length: 6 }, (_, h) =>
  "S1;03.10.2026 0" + h + ":00;CO2;5," + (10 + h) + ";кг").join("\r\n") + "\r\n");
const GATEWAY = path.resolve(__dirname, "../fixtures/gateway/simulator.json");
const CONTEXT = "fault-context.json";
const LIMITS = [{ indicator: "CO2", max_kg_per_observation: 50 }];

/** Base database: site PLANTA with one corrected import, an empty gateway site in another company. */
async function buildBase(folder) {
  const store = await LocalStore.open(folder);
  try {
    const org = await store.addOrganization("Synthetic fault company"), site = await store.addFacility(org.id, "PLANTA", "Synthetic site");
    const first = await store.importCsv(site.id, "day1.csv", day(1));
    await store.remediateRow(first.id, 3, "replace", "5.5", "Synthetic correction");
    const orgB = await store.addOrganization("Synthetic gateway company"), gatewaySite = await store.addFacility(orgB.id, "PLANT_A", "Synthetic gateway site");
    const ctx = { org: org.id, site: site.id, first: first.id, gatewaySite: gatewaySite.id };
    await fs.writeFile(path.join(folder, CONTEXT), JSON.stringify(ctx));
    return ctx;
  } finally { await store.close(); }
}
const context = async folder => JSON.parse(await fs.readFile(path.join(folder, CONTEXT), "utf8"));

/** Each operation and what "fully persisted" means for it, checked on a freshly opened store. */
const OPS = {
  importCsv: {
    run: (s, c) => s.importCsv(c.site, "day2.csv", day(2)),
    full: (s, c, before) => s.imports().length === before.imports + 1 && s.imports(c.site).some(i => i.dataset.filename === "day2.csv"),
  },
  importMapped: {
    run: (s, c) => s.importMapped(c.site, "journal.csv", journal, { ...s.previewIntake(c.site, "journal.csv", journal).mapping, utc_offset_minutes: 300 }),
    // The import and the remembered layout of the site belong to one write.
    full: (s, c, before) => s.imports().length === before.imports + 1 &&
      JSON.parse(s.db.native.prepare("SELECT intake_mapping_json m FROM facilities WHERE id=?").get(c.site).m || "[]").some(l => l.headers?.includes("Источник")),
  },
  importGateway: {
    run: async (s, c) => s.importGateway(c.gatewaySite, "gateway.json", await fs.readFile(GATEWAY), true),
    full: (s, c, before) => s.imports().length === before.imports + 1 && s.imports(c.gatewaySite).length === 1,
  },
  remediateRow: {
    run: (s, c) => s.remediateRow(c.first, 4, "replace", "5.75", "Synthetic second correction"),
    full: (s, c, before) => s.remediationHistory(c.first).length === before.ledger + 1 &&
      s.getImport(c.first).records.find(r => r.row === 4).value === "5.75",
  },
  setFacilityLimits: {
    run: (s, c) => s.setFacilityLimits(c.site, LIMITS),
    full: (s, c) => JSON.stringify(s.facilityLimits(c.site).limits) === JSON.stringify(LIMITS),
  },
  setReportingOffset: {
    run: (s, c) => s.setReportingOffset(c.site, 360),
    full: (s, c) => s.facilityLimits(c.site).reporting_utc_offset_minutes === 360,
  },
  addFacility: {
    run: (s, c) => s.addFacility(c.org, "PLANTC", "Third synthetic site"),
    full: s => s.facilities().some(f => f.code === "PLANTC"),
  },
  addOrganization: {
    run: s => s.addOrganization("Another synthetic company"),
    full: s => s.organizations().some(o => o.name === "Another synthetic company"),
  },
};

module.exports = { HEAD, day, journal, buildBase, context, OPS, CONTEXT };

// Child mode: open the store, count every statement and file step, and die (SIGKILL: no handler, no
// unwinding, no ROLLBACK) at step n. Prints "completed" when the operation finished before step n.
if (require.main === module) (async () => {
  const [folder, op, at] = process.argv.slice(2), n = Number(at);
  const fsp = require("node:fs/promises"), { DiskDatabase } = require("../../src/sqlite.cjs");
  let count = 0;
  const step = () => { if (++count === n) process.kill(process.pid, "SIGKILL"); };
  const hook = target => {
    for (const name of ["run", "exec", "prepare", "snapshot"]) {
      const original = target[name];
      target[name] = function(...args) { step(); return original.apply(this, args); };
    }
  };
  const hookFiles = () => {
    for (const name of ["open", "rename", "rm"]) {
      const original = fsp[name];
      fsp[name] = (...args) => { step(); return original(...args); };
    }
  };
  if (op === "open") {
    // The upgrade on open: every statement of every migration, and the upgrade snapshot.
    hook(DiskDatabase.prototype); hookFiles();
    await LocalStore.open(folder);
  } else {
    const store = await LocalStore.open(folder), c = await context(folder);
    hook(store.db); hookFiles();
    try { await OPS[op].run(store, c); } catch { /* a refusal is an outcome too */ }
  }
  process.stdout.write("completed " + count + "\n");
  process.exit(0);
})();
