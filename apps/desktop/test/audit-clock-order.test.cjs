"use strict";
// A backward clock step must not turn an intact import into a history mismatch.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { LocalStore } = require("../src/storage.cjs");

const CSV_HEAD = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status\n";
const csv = (code, obs, value) => Buffer.from(
  CSV_HEAD + obs + "," + code + ",S1,2026-10-01T10:00:00Z,CO2," + value + ",kg,reviewed\n"
);

async function atOffset(offsetMs, fn) {
  const Real = Date;
  class Shifted extends Real {
    constructor(...args) {
      if (args.length === 0) super(Real.now() + offsetMs);
      else super(...args);
    }
    static now() { return Real.now() + offsetMs; }
  }
  global.Date = Shifted;
  try { return await fn(); }
  finally { global.Date = Real; }
}

test("an import made after the clock steps back does not mark the earlier file tampered", async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "izdar-clock-order-"));
  const store = await LocalStore.open(folder);
  try {
    const org = await store.addOrganization("Synthetic clock company");
    const site = await store.addFacility(org.id, "PLANTA", "Synthetic site");
    const day = 24 * 60 * 60 * 1000;
    const first = await atOffset(2 * day, () => store.importCsv(site.id, "day1.csv", csv("PLANTA", "obs-a", "2")));
    const second = await atOffset(0, () => store.importCsv(site.id, "day2.csv", csv("PLANTA", "obs-b", "3")));
    const stamp = id => store.db.native.prepare("SELECT created_at FROM imports WHERE id=?").get(id).created_at;
    assert.ok(stamp(second.id) < stamp(first.id), "the second import's wall clock is earlier");
    assert.equal(store.verifyImport(first.id).status, "verified");
    assert.equal(store.verifyImport(second.id).status, "verified");
    const third = await store.importCsv(site.id, "day3.csv", csv("PLANTA", "obs-c", "4"));
    assert.equal(store.verifyImport(third.id).status, "verified");
  } finally {
    await store.close();
    await fs.rm(folder, { recursive: true, force: true });
  }
});
