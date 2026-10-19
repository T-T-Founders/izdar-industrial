"use strict";
// Regression tests for release-review findings on the rule-pack engine (findings 4 and 10). Synthetic data only.
const test = require("node:test");
const assert = require("node:assert/strict");
const { rulesFixture, RUN_DATE } = require("./helpers/rules-fixture.cjs");
const { dataset, table, rule, run } = require("./rules-helpers.cjs");

// ---- finding 4: stored rule records cannot be replaced -------------------------------------------------------------
// INSERT OR REPLACE resolves a key conflict by deleting the old row; with recursive_triggers off (the SQLite default) that
// delete does not fire BEFORE DELETE triggers, so it has to be refused before the insert.
test("review #4: INSERT OR REPLACE cannot swap a stored pack, dataset, run or correction, and replay/export keep their provenance", async t => {
  const f = await rulesFixture(t), { store, rules } = f;
  const done = await rules.run(f.pack.hash, f.inputs, RUN_DATE);
  const fixed = await rules.addCorrections(f.employees.id, [{ row: 4, column: "risk_class", newRaw: "3", reason: "typo" }]);
  const copyWith = (table, where, column, value) => {
    const row = store.db.native.prepare(`SELECT * FROM ${table} WHERE ${where}`).get();
    assert.ok(row, table);
    const keys = Object.keys(row);
    return () => store.db.run(`INSERT OR REPLACE INTO ${table}(${keys.join(",")}) VALUES(${keys.map(() => "?").join(",")})`, keys.map(k => (k === column ? value : row[k])));
  };
  const before = rules.getRun(done.id);
  assert.throws(copyWith("rule_runs", `id='${done.id}'`, "author", "someone else"), /immutable/);
  assert.throws(copyWith("rule_runs", `id='${done.id}'`, "created_at", "1999-01-01T00:00:00.000Z"), /immutable/);
  assert.throws(copyWith("rule_datasets", `id='${f.checkups.id}'`, "filename", "forged.csv"), /immutable/);
  assert.throws(copyWith("rule_datasets", `id='${f.checkups.id}'`, "author", "someone else"), /immutable/);
  assert.throws(copyWith("rule_packs", `hash='${f.pack.hash}'`, "installed_at", "1999-01-01T00:00:00.000Z"), /immutable/);
  assert.throws(copyWith("rule_corrections", `id='${fixed.corrections[0].id}'`, "author", "someone else"), /append-only|chain/);
  // INSERT OR IGNORE / plain INSERT of an existing key is refused too, never a silent no-op.
  const row = store.db.native.prepare("SELECT * FROM rule_runs WHERE id=?").get(done.id), keys = Object.keys(row);
  assert.throws(() => store.db.run(`INSERT OR IGNORE INTO rule_runs(${keys.join(",")}) VALUES(${keys.map(() => "?").join(",")})`, keys.map(k => row[k])), /immutable/);
  // Nothing changed: the run still reads, replays and exports with its original provenance.
  assert.deepEqual(rules.getRun(done.id), before);
  assert.equal(rules.replayRun(done.id).status, "verified");
  assert.ok(rules.exportRunXlsx(done.id, "en").length > 0);
});

test("review #4: replay refuses a run whose dataset record no longer has the site, pack, dataset or file name the run recorded", async t => {
  const f = await rulesFixture(t), { store, rules } = f;
  const done = await rules.run(f.pack.hash, f.inputs, RUN_DATE);
  // Simulate a replaced record (as an older database without the guard would allow): drop the guards, rewrite, put them back.
  const { TRIGGERS } = require("../src/rules-schema-v18.cjs");
  const forge = sql => {
    store.db.run("DROP TRIGGER rule_datasets_no_update");
    store.db.run(sql);
    store.db.run(TRIGGERS.rule_datasets_no_update);
  };
  forge(`UPDATE rule_datasets SET filename='forged.csv' WHERE id='${f.checkups.id}'`);
  const replay = rules.replayRun(done.id);
  assert.equal(replay.ok, false);
  assert.equal(replay.status, "dataset_tampered");
  assert.throws(() => rules.exportRunXlsx(done.id, "en"), /rules\.integrity/);
});

// ---- finding 10: numeric pick uses exact decimal order ---------------------------------------------------------------
const A = dataset("a", { id: "string" }, ["id"]);
const B = dataset("b", { id: "string", n: "number", res: "string" });
const pick = which => rule("K", "lookup_pick", "a", { key: ["id"], with: "b", with_key: ["id"], pick: { column: "n", which }, then: { column: "res", op: "ne", value: "bad" } });
const two = (ra, rb, r) => run([A, B], { a: table(A, ra), b: table(B, rb) }, r);

test("review #10: lookup_pick orders numeric pick values exactly, not as binary floats", () => {
  // 0.30000000000000001 > 0.3 exactly, but both are the same JS double. Row 2 is the true latest (ok), row 3 the true earliest (bad).
  const rows = [{ id: "x", n: "0.30000000000000001", res: "ok" }, { id: "x", n: "0.3", res: "bad" }];
  assert.deepEqual(two([{ id: "x" }], rows, pick("latest")).findings, [], "latest must pick 0.30000000000000001 (row 2)");
  const earliest = two([{ id: "x" }], rows, pick("earliest")).findings;
  assert.deepEqual(earliest.map(f => [f.key, f.observed.with_row]), [["x", 3]], "earliest must pick 0.3 (row 3)");
  // Integers beyond 2^53: 9007199254740993 > 9007199254740992 although both round to the same double.
  const big = [{ id: "y", n: "9007199254740993", res: "ok" }, { id: "y", n: "9007199254740992", res: "bad" }];
  assert.deepEqual(two([{ id: "y" }], big, pick("latest")).findings, []);
  assert.deepEqual(two([{ id: "y" }], big, pick("earliest")).findings.map(f => f.observed.with_row), [3]);
});
