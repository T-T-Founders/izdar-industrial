"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { LocalStore } = require("../src/storage.cjs");
const { DiskDatabase } = require("../src/sqlite.cjs");
const { selectAll, selectOne } = require("../src/db-helpers.cjs");
const { newEvent } = require("../src/remediation.cjs");

function csvDoc(siteCode, rows) {
  const header = "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status";
  return Buffer.from([header, ...rows.map(r => `${r[0]},${siteCode},S1,${r[1]},CO2,${r[2]},kg,raw`)].join("\n") + "\n", "utf8");
}

function prePatchAuditTrailOracle(store, facilityId = null) {
  const imports = store.imports(facilityId);
  return imports.flatMap(imp => {
    const sourceRow = store.db.all("SELECT source_rows_json FROM imports WHERE id = ?", [imp.id])[0]?.source_rows_json;
    let sourceRows = null;
    try {
      const parsed = sourceRow ? JSON.parse(sourceRow) : null;
      sourceRows = Array.isArray(parsed) ? parsed : null;
    } catch { sourceRows = null; }
    const history = store.remediationHistory(imp.id);
    return history.map(e => ({
      ...e,
      filename: imp.dataset.filename,
      file_row: sourceRows?.[e.row_number - 2] ?? e.row_number,
    }));
  }).sort((a, b) => b.timestamp.localeCompare(a.timestamp) || b.sequence - a.sequence);
}

function prePatchImportIndexOracle(store, facilityId) {
  const rows = store.db.all(
    "SELECT id, totals_json, source_rows_json FROM imports WHERE facility_id = ? ORDER BY created_at DESC, id DESC",
    [facilityId],
  );
  return rows.map(row => {
    let totals, sourceRows = null;
    try { totals = JSON.parse(row.totals_json); } catch { totals = undefined; }
    try {
      const p = row.source_rows_json ? JSON.parse(row.source_rows_json) : null;
      sourceRows = Array.isArray(p) ? p : null;
    } catch { sourceRows = null; }
    return {
      id: row.id,
      source_rows: sourceRows,
      indicators: Array.isArray(totals) ? totals.map(t => t.indicator) : [],
    };
  });
}

test("SQLite stress: 120+ imports, 1200+ audit events, tie-break equivalence, isolation, reopen & corrupt payload fail-closed", async () => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "izdar-sqlite-stress-"));
  const store = await LocalStore.open(dir);
  try {
    const org = await store.addOrganization("Stress Org");
    const siteA = await store.addFacility(org.id, "ST-A", "Stress Site A");
    const siteB = await store.addFacility(org.id, "ST-B", "Stress Site B");

    // Seed real imports across both sites including mapped intake with title-row offsets
    const importsA = [];
    for (let i = 0; i < 6; i++) {
      const imp = await store.importCsv(siteA.id, `real-a-${i}.csv`, csvDoc("ST-A", [
        [`o-${i}-1`, `2025-05-${String(i + 1).padStart(2, "0")}T00:00:00Z`, "bad"],
        [`o-${i}-2`, `2025-05-${String(i + 1).padStart(2, "0")}T01:00:00Z`, String(10 + i)],
      ]));
      await store.remediateRow(imp.id, 2, "replace", String(5 + i), `Fix real A ${i}`);
      importsA.push(imp);
    }

    const mappedBytes = Buffer.from([
      "Header Banner",
      "observation_id,facility_id,source_id,observed_at_utc,indicator,value,unit,status",
      "m1,ST-A,S1,2025-06-01T00:00:00Z,CO2,bad,kg,raw",
      "m2,ST-A,S1,2025-06-01T01:00:00Z,CO2,8,kg,raw",
    ].join("\n") + "\n", "utf8");
    const preview = store.previewIntake(siteA.id, "mapped-a.csv", mappedBytes);
    const mappedA = await store.importMapped(siteA.id, "mapped-a.csv", mappedBytes, preview.mapping);
    await store.remediateRow(mappedA.id, 2, "replace", "9.5", "Fix mapped row");
    importsA.push(mappedA);

    const impB = await store.importCsv(siteB.id, "real-b-0.csv", csvDoc("ST-B", [
      ["b-1", "2025-05-20T00:00:00Z", "bad"],
      ["b-2", "2025-05-20T01:00:00Z", "4"],
    ]));
    await store.remediateRow(impB.id, 2, "replace", "3.3", "Fix real B");

    // Bulk-seed 115 additional properly sealed imports and ~1,200 remediation events inside a single transaction,
    // including same-timestamp / same-sequence tie-breaks across distinct imports.
    const insertRem = store.db.native.prepare(
      "INSERT INTO row_remediations (id, import_id, sequence, payload_json) VALUES (?, ?, ?, ?)"
    );

    const summary = JSON.stringify({ rows: 2, accepted_rows: 1, invalid_rows: 1, errors: 1, warnings: 0, facilities: 1 });
    const totalsA = JSON.stringify([{ indicator: "CO2", total_kg: 12, count: 1 }]);
    const totalsB = JSON.stringify([{ indicator: "CH4", total_kg: 5, count: 1 }]);
    const raw = Buffer.from("synthetic", "utf8");

    store.db.run("BEGIN TRANSACTION");
    try {
      for (let i = 0; i < 95; i++) {
        const impId = `stress-a-${String(i).padStart(3, "0")}`;
        const createdAt = `2025-07-01T00:00:${String(i % 60).padStart(2, "0")}Z`;
        const sha = createHash("sha256").update(impId).digest("hex");
        const sourceRows = i % 3 === 0 ? JSON.stringify([4, 5]) : null;
        store._insertImport({
          id: impId, facility_id: siteA.id, filename: `bulk-a-${i}.csv`, sha256: sha,
          original_csv: raw, summary_json: summary, records_json: "[]", issues_json: "[]",
          totals_json: totalsA, timeline_json: "[]", created_at: createdAt, source_rows_json: sourceRows,
        });

        const prev = [];
        for (let seq = 1; seq <= 11; seq++) {
          // Force duplicate timestamp & sequence on pairs (i=10..15, seq=1) to test deterministic tie-break
          const ts = i >= 10 && i <= 15 && seq === 1
            ? "2025-07-02T12:00:00.000Z"
            : `2025-07-02T${String(Math.floor(i / 6)).padStart(2, "0")}:${String((i * 7 + seq) % 60).padStart(2, "0")}:00.000Z`;
          const ev = newEvent(impId, 2, "bad", String(seq), `Bulk fix A ${i}-${seq}`, "stress-bot", ts, "replace", prev, sha);
          prev.push(ev);
          insertRem.run(`${impId}-${seq}`, impId, ev.sequence, JSON.stringify(ev));
        }
      }
      for (let i = 0; i < 20; i++) {
        const impId = `stress-b-${String(i).padStart(3, "0")}`;
        const createdAt = `2025-07-01T01:00:${String(i).padStart(2, "0")}Z`;
        const sha = createHash("sha256").update(impId).digest("hex");
        store._insertImport({
          id: impId, facility_id: siteB.id, filename: `bulk-b-${i}.csv`, sha256: sha,
          original_csv: raw, summary_json: summary, records_json: "[]", issues_json: "[]",
          totals_json: totalsB, timeline_json: "[]", created_at: createdAt, source_rows_json: null,
        });
        const prev = [];
        for (let seq = 1; seq <= 8; seq++) {
          const ts = `2025-07-03T00:${String((i + seq) % 60).padStart(2, "0")}:00.000Z`;
          const ev = newEvent(impId, 2, "bad", String(seq), `Bulk fix B ${i}-${seq}`, "stress-bot", ts, "replace", prev, sha);
          prev.push(ev);
          insertRem.run(`${impId}-${seq}`, impId, ev.sequence, JSON.stringify(ev));
        }
      }
      store.db.run("COMMIT");
    } catch (e) {
      store.db.run("ROLLBACK");
      throw e;
    }

    // Verify reopened database preserves exact semantics and determinism across repeated reads
    await store.close();
    const reopened = await LocalStore.open(dir);
    try {
      const auditA1 = reopened.auditTrail(siteA.id);
      const auditA2 = reopened.auditTrail(siteA.id);
      const auditB = reopened.auditTrail(siteB.id);
      const auditAll = reopened.auditTrail(null);

      assert.equal(auditA1.length, 7 + 95 * 11, "siteA has 1,052 audit events");
      assert.equal(auditB.length, 1 + 20 * 8, "siteB has 161 audit events");
      assert.equal(auditAll.length, auditA1.length + auditB.length);
      assert.ok(auditA1.every(e => !e.filename.startsWith("bulk-b-") && e.filename !== "real-b-0.csv"), "cross-facility audit isolation");
      assert.deepEqual(auditA1, auditA2, "repeated auditTrail calls are deterministic");

      // Exact semantic + tie-break equivalence vs pre-patch oracle
      assert.deepEqual(auditA1, prePatchAuditTrailOracle(reopened, siteA.id));
      assert.deepEqual(auditB, prePatchAuditTrailOracle(reopened, siteB.id));
      assert.deepEqual(auditAll, prePatchAuditTrailOracle(reopened, null));

      const idxA = reopened.importIndex(siteA.id);
      const idxB = reopened.importIndex(siteB.id);
      assert.equal(idxA.length, 7 + 95);
      assert.equal(idxB.length, 1 + 20);
      assert.deepEqual(idxA, prePatchImportIndexOracle(reopened, siteA.id));
      assert.deepEqual(idxB, prePatchImportIndexOracle(reopened, siteB.id));
      assert.throws(() => reopened.importIndex("nonexistent-facility"), /Площадка не найдена/);

      // LRU cache eviction stress (>128 distinct SQL queries via selectAll/selectOne)
      const db = reopened.db;
      for (let q = 0; q < 170; q++) {
        const res = selectOne(db, `SELECT ${q} AS n, COUNT(*) AS c FROM imports WHERE facility_id = ?`, [siteA.id]);
        assert.equal(res.n, q);
        assert.equal(res.c, idxA.length);
      }
      assert.ok(db._stmts.size <= 128, `statement cache respects limit (${db._stmts.size} <= 128)`);

      // Warm cache reuse for trailing queries within cache capacity
      let nativePrepares = 0;
      const origPrepare = db.native.prepare.bind(db.native);
      db.native.prepare = (...args) => { nativePrepares++; return origPrepare(...args); };
      try {
        for (let q = 140; q < 170; q++) {
          const rows = selectAll(db, `SELECT ${q} AS n, COUNT(*) AS c FROM imports WHERE facility_id = ?`, [siteA.id]);
          assert.equal(rows[0].n, q);
        }
        assert.equal(nativePrepares, 0, "queries still inside LRU cache do not recompile");
      } finally {
        db.native.prepare = origPrepare;
      }

      // Corrupt source_rows_json & totals_json match pre-patch degraded behavior without throwing
      for (const tr of reopened.db.all("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='imports'")) {
        reopened.db.run(`DROP TRIGGER IF EXISTS ${tr.name}`);
      }
      reopened.db.native.prepare("UPDATE imports SET source_rows_json = '{bad', totals_json = '{bad' WHERE id = ?").run("stress-a-000");
      assert.deepEqual(reopened.importIndex(siteA.id), prePatchImportIndexOracle(reopened, siteA.id));

      // Corrupt payload_json on siteB must fail closed on auditTrail(siteB) and auditTrail(null), leaving siteA intact
      reopened.db.run("DROP TRIGGER IF EXISTS row_remediations_no_update");
      reopened.db.native.prepare("UPDATE row_remediations SET payload_json = '{corrupt' WHERE import_id = ?").run(impB.id);
      assert.throws(() => reopened.auditTrail(siteB.id));
      assert.throws(() => reopened.auditTrail(null));
      assert.equal(reopened.auditTrail(siteA.id).length, auditA1.length);

      await reopened.close();
      assert.equal(reopened.db._stmts.size, 0, "close() clears statement cache");
      assert.equal(reopened.db.native.isOpen, false, "close() shuts down native SQLite handle");
    } finally {
      await reopened.close().catch(() => {});
    }
  } finally {
    await store.close().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("DiskDatabase cache eviction stress on standalone handle cleanly releases statements on close", () => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "izdar-db-evict-"));
  const db = new DiskDatabase(path.join(dir, "evict.sqlite"));
  try {
    db.run("CREATE TABLE kv (k TEXT PRIMARY KEY, v INTEGER NOT NULL)");
    db.run("INSERT INTO kv (k, v) VALUES ('alpha', 42)");
    for (let i = 0; i < 200; i++) {
      const row = selectOne(db, `SELECT v + ${i} AS total FROM kv WHERE k = ?`, ["alpha"]);
      assert.equal(row.total, 42 + i);
    }
    assert.equal(db._stmts.size, 128);
    db.close();
    assert.equal(db._stmts.size, 0);
    assert.equal(db.native.isOpen, false);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
