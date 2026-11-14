"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { DiskDatabase } = require("../src/sqlite.cjs");
const { selectAll, selectOne } = require("../src/db-helpers.cjs");
const { LocalStore } = require("../src/storage.cjs");

test("db-helpers reuses DiskDatabase LRU prepared statements across repeated store reads", async () => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "izdar-stmt-cache-"));
  const store = await LocalStore.open(dir);
  try {
    let nativePrepareCalls = 0;
    const origPrepare = store.db.native.prepare.bind(store.db.native);
    store.db.native.prepare = (...args) => {
      nativePrepareCalls++;
      return origPrepare(...args);
    };

    const org = await store.addOrganization("Cache Org");
    const site = await store.addFacility(org.id, "CACHE-1", "Cache Site");
    nativePrepareCalls = 0;

    const readStores = () => {
      store.accounting.listEmissionSources(site.id);
      store.accounting.listReportingPeriods(site.id);
      store.core.listCoreRevisions(site.id);
      store.reports.listReportDefinitions();
      store.finance.listFinanceRules(site.id);
    };

    readStores();
    const firstPassPrepares = nativePrepareCalls;
    assert.ok(firstPassPrepares > 0, "first pass compiles SQL statements");

    for (let i = 0; i < 10; i++) readStores();
    assert.equal(
      nativePrepareCalls,
      firstPassPrepares,
      "subsequent reads reuse cached statements without calling native.prepare",
    );
  } finally {
    await store.close().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("db-helpers falls back to prepare/bind/step/free when db.all is absent", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "izdar-stmt-fallback-"));
  const db = new DiskDatabase(path.join(dir, "test.sqlite"));
  try {
    db.run("CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT NOT NULL)");
    db.run("INSERT INTO items(id, label) VALUES (1, 'alpha'), (2, 'beta')");
    const minimalHandle = { prepare: (sql) => db.prepare(sql) };

    assert.deepEqual(
      selectAll(minimalHandle, "SELECT id, label FROM items ORDER BY id"),
      [{ id: 1, label: "alpha" }, { id: 2, label: "beta" }],
    );
    assert.deepEqual(
      selectOne(minimalHandle, "SELECT id, label FROM items WHERE id = ?", [2]),
      { id: 2, label: "beta" },
    );
    assert.equal(
      selectOne(minimalHandle, "SELECT id FROM items WHERE id = ?", [999]),
      null,
    );
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
