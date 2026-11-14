"use strict";
// auditTrail() must read the plant-file row map of an import once, however many corrections the import has.
// Joining source_rows_json into the event query returned the whole map (about 24 KB for a 5000-row file)
// with every correction: 20 imports with 1000 corrections each cost about 490 MB and a second per call.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { LocalStore } = require("../src/storage.cjs");
const { newEvent } = require("../src/remediation.cjs");

const ROWS = 5000, EVENTS = 40;
const summary = JSON.stringify({ rows: ROWS, accepted_rows: ROWS, invalid_rows: 0, errors: 0, warnings: 0, facilities: 1 });
const totals = JSON.stringify([{ indicator: "CO2", total_kg: 1, count: 1 }]);
// A plant file with three title rows: canonical row n is file row n + 3.
const rowMap = JSON.stringify(Array.from({ length: ROWS }, (_, i) => i + 5));

function seed(store, facilityId, id, createdAt, sourceRows, events) {
  const sha = createHash("sha256").update(id).digest("hex");
  store._insertImport({ id, facility_id: facilityId, filename: id + ".xlsx", sha256: sha, original_csv: Buffer.from("synthetic"), summary_json: summary,
    records_json: "[]", issues_json: "[]", totals_json: totals, timeline_json: "[]", created_at: createdAt, source_rows_json: sourceRows });
  const insert = store.db.native.prepare("INSERT INTO row_remediations (id, import_id, sequence, payload_json) VALUES (?, ?, ?, ?)"), ledger = [];
  for (let n = 1; n <= events; n++) {
    const event = newEvent(id, 1 + n, "bad", String(n), "Synthetic correction " + n, "qa", `2025-03-01T00:${String(n).padStart(2, "0")}:00.000Z`, "replace", ledger, sha);
    ledger.push(event);
    insert.run(id + "-" + n, id, event.sequence, JSON.stringify(event));
  }
}

test("auditTrail reads each import's row map once, not once per correction", async () => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "izdar-audit-rowmap-"));
  const store = await LocalStore.open(dir);
  try {
    const org = await store.addOrganization("Row Map Org");
    const siteA = await store.addFacility(org.id, "RM-A", "Row Map Site A"), siteB = await store.addFacility(org.id, "RM-B", "Row Map Site B");
    store.db.run("BEGIN TRANSACTION");
    seed(store, siteA.id, "mapped-1", "2025-02-01T00:00:01.000Z", rowMap, EVENTS);
    seed(store, siteA.id, "mapped-2", "2025-02-01T00:00:02.000Z", rowMap, EVENTS);
    seed(store, siteA.id, "plain", "2025-02-01T00:00:03.000Z", null, 3);              // rows numbered as the file numbers them
    seed(store, siteA.id, "untouched", "2025-02-01T00:00:04.000Z", rowMap, 0);        // no corrections: its map is not needed
    seed(store, siteB.id, "other-site", "2025-02-01T00:00:05.000Z", rowMap, EVENTS);
    store.db.run("COMMIT");

    let queries = 0, mapBytes = 0;
    const all = store.db.all.bind(store.db);
    store.db.all = (...args) => {
      const rows = all(...args);
      queries++;
      for (const row of rows) if (typeof row.source_rows_json === "string") mapBytes += row.source_rows_json.length;
      return rows;
    };
    const measured = facilityId => { queries = 0; mapBytes = 0; const events = store.auditTrail(facilityId); return { events, queries, mapBytes }; };

    const a = measured(siteA.id);
    assert.equal(a.events.length, 2 * EVENTS + 3);
    assert.equal(a.mapBytes, 2 * rowMap.length, "one row map per corrected import of the site (an uncorrected import's map is not read)");
    assert.equal(a.queries, 2, "a constant number of queries, whatever the number of imports and corrections");
    // The file row comes from the map; an import without a map shows its own row number.
    for (const event of a.events) {
      assert.equal(event.file_row, event.import_id === "plain" ? event.row_number : event.row_number + 3);
      assert.equal(event.filename, event.import_id + ".xlsx");
    }
    assert.ok(a.events.every(event => event.import_id !== "other-site"), "another site's corrections are not listed");

    const everything = measured(null);
    assert.equal(everything.events.length, 3 * EVENTS + 3);
    assert.equal(everything.mapBytes, 3 * rowMap.length);
    assert.equal(everything.queries, 2);
    assert.ok(everything.events.filter(event => event.import_id === "other-site").every(event => event.file_row === event.row_number + 3));

    const b = measured(siteB.id);
    assert.equal(b.mapBytes, rowMap.length);
    assert.equal(b.events.length, EVENTS);
  } finally {
    await store.close().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("auditTrail keeps the row number of an import whose row map is unreadable", async () => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "izdar-audit-rowmap-bad-"));
  const store = await LocalStore.open(dir);
  try {
    const org = await store.addOrganization("Row Map Org"), site = await store.addFacility(org.id, "RM-C", "Row Map Site C");
    store.db.run("BEGIN TRANSACTION");
    seed(store, site.id, "damaged", "2025-02-01T00:00:01.000Z", "{not json", 2);
    seed(store, site.id, "not-a-list", "2025-02-01T00:00:02.000Z", JSON.stringify({ 0: 9 }), 2);
    seed(store, site.id, "short", "2025-02-01T00:00:03.000Z", JSON.stringify([7]), 2);
    store.db.run("COMMIT");
    const byImport = id => store.auditTrail(site.id).filter(event => event.import_id === id).sort((x, y) => x.sequence - y.sequence).map(event => event.file_row);
    assert.deepEqual(byImport("damaged"), [2, 3]);
    assert.deepEqual(byImport("not-a-list"), [2, 3]);
    assert.deepEqual(byImport("short"), [7, 3], "a row past the end of the map keeps its own number");
  } finally {
    await store.close().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
