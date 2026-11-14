"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { LocalStore } = require("../src/storage.cjs");

function csv(site, n, rows) {
  const lines = ["observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status"];
  const base = Date.UTC(2025, 0, 1) + n * rows * 3600000;
  for (let i = 0; i < rows; i++) {
    const at = new Date(base + i * 3600000).toISOString().replace(".000Z", "Z");
    lines.push([`r-${n}-${i}`, site, "S1", at, "CO2", i < 2 ? "bad" : "10", "kg", "raw"].join(","));
  }
  return Buffer.from(lines.join("\n") + "\n", "utf8");
}

function refAuditTrail(store, facilityId = null) {
  return store.imports(facilityId).flatMap(r => {
    const rows = store._sourceRows(r.id);
    return store.remediationHistory(r.id).map(e => ({
      ...e,
      filename: r.dataset.filename,
      file_row: rows?.[e.row_number - 2] ?? e.row_number,
    }));
  }).sort((a, b) => b.timestamp.localeCompare(a.timestamp) || b.sequence - a.sequence);
}

test("auditTrail and importIndex match reference output and execute O(1) SQL queries", async () => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "izdar-read-perf-"));
  const store = await LocalStore.open(dir);
  try {
    const org = await store.addOrganization("Org");
    const siteA = await store.addFacility(org.id, "SITE-A", "Site A");
    const siteB = await store.addFacility(org.id, "SITE-B", "Site B");

    const idsA = [];
    for (let i = 0; i < 12; i++) {
      const imp = await store.importCsv(siteA.id, `a-${i}.csv`, csv("SITE-A", i, 6));
      idsA.push(imp.id);
    }
    // Mapped import with title rows so source_rows_json differs from canonical row numbers
    const xlsxRows = Buffer.from([
      "Title",
      "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status",
      "m1,SITE-A,S1,2025-05-01T00:00:00Z,CO2,bad,kg,raw",
      "m2,SITE-A,S1,2025-05-01T01:00:00Z,CO2,5,kg,raw",
    ].join("\n") + "\n", "utf8");
    const preview = store.previewIntake(siteA.id, "mapped.csv", xlsxRows);
    const mapped = await store.importMapped(siteA.id, "mapped.csv", xlsxRows, preview.mapping);
    idsA.push(mapped.id);

    const impB = await store.importCsv(siteB.id, "b-0.csv", csv("SITE-B", 50, 6));

    // Remediate multiple rows on same import and across facilities
    await store.remediateRow(idsA[0], 2, "replace", "1.1", "Fix A0 row 2");
    await store.remediateRow(idsA[0], 3, "replace", "2.2", "Fix A0 row 3");
    await store.remediateRow(mapped.id, 2, "replace", "3.3", "Fix mapped row");
    await store.remediateRow(impB.id, 2, "replace", "4.4", "Fix B row");

    // Reopen fresh connection so caches start cold
    await store.close();
    const cold = await LocalStore.open(dir);
    try {
      let queryCount = 0;
      const origAll = cold.db.all.bind(cold.db);
      cold.db.all = (...args) => { queryCount++; return origAll(...args); };

      const auditA = cold.auditTrail(siteA.id);
      assert.equal(queryCount, 2, "auditTrail(facilityId) should issue exactly 2 SQL queries (events, then one query for the row maps of all corrected imports)");
      queryCount = 0;

      const auditAll = cold.auditTrail(null);
      assert.equal(queryCount, 2, "auditTrail(null) should issue exactly 2 SQL queries (events, then one query for the row maps of all corrected imports)");
      queryCount = 0;

      const idxA = cold.importIndex(siteA.id);
      assert.equal(queryCount, 2, "importIndex(facilityId) should issue O(1) SQL queries");

      cold.db.all = origAll;

      assert.deepEqual(auditA, refAuditTrail(cold, siteA.id));
      assert.deepEqual(auditAll, refAuditTrail(cold, null));
      assert.equal(auditA.length, 3);
      assert.equal(auditAll.length, 4);
      assert.equal(auditA.find(e => e.import_id === mapped.id).file_row, 3);
      assert.equal(idxA.length, 13);
      assert.deepEqual(idxA.find(x => x.id === mapped.id).source_rows, [3, 4]);
      assert.equal(idxA.find(x => x.id === idsA[0]).source_rows, null);

      // Corrupt payload_json must fail closed rather than silently dropping audit entries
      cold.db.native.prepare("DROP TRIGGER IF EXISTS row_remediations_no_update").run();
      cold.db.native.prepare("UPDATE row_remediations SET payload_json = '{bad' WHERE import_id = ?").run(impB.id);
      assert.throws(() => cold.auditTrail(siteB.id));
    } finally {
      await cold.close();
    }
  } finally {
    await store.close().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
