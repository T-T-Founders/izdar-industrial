"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict");
const { DiskDatabase } = require("../src/sqlite.cjs");

function fixture(t) {
  const db = new DiskDatabase(":memory:");
  t.after(() => db.close());
  db.run("CREATE TABLE sample(id INTEGER PRIMARY KEY, scope TEXT)");
  for (let id = 1; id <= 5; id++)
    db.run("INSERT INTO sample VALUES(?,?)", [id, id % 2 ? "A" : "B"]);
  return db;
}
test("bounded cursors preserve scoped order and remain independent of nested/cached reads", (t) => {
  const db = fixture(t),
    sql = "SELECT * FROM sample WHERE scope=? ORDER BY id";
  const a = db.iterate(sql, ["A"]),
    b = db.iterate(sql, ["B"]);
  assert.deepEqual(a.next().value, { id: 1, scope: "A" });
  assert.deepEqual(b.next().value, { id: 2, scope: "B" });
  assert.deepEqual(
    db.all(sql, ["A"]).map((r) => r.id),
    [1, 3, 5],
  );
  assert.deepEqual(
    [...a].map((r) => r.id),
    [3, 5],
  );
  assert.deepEqual(
    [...b].map((r) => r.id),
    [4],
  );
  assert.deepEqual([...db.iterate(sql, ["missing"])], []);
});
test("bounded cursors release statements after early return, consumer failure and invalid binding", (t) => {
  const db = fixture(t),
    original = db.prepare.bind(db);
  let closed = 0;
  db.prepare = (sql) => {
    const cursor = original(sql),
      free = cursor.free.bind(cursor);
    cursor.free = () => {
      closed++;
      free();
    };
    return cursor;
  };
  for (const row of db.iterate("SELECT * FROM sample")) {
    assert.ok(row.id);
    break;
  }
  assert.equal(closed, 1);
  assert.throws(() => {
    for (const row of db.iterate("SELECT * FROM sample")) {
      assert.ok(row.id);
      throw Error("consumer failure");
    }
  }, /consumer failure/);
  assert.equal(closed, 2);
  assert.throws(() => [
    ...db.iterate("SELECT * FROM sample WHERE id=?", [Symbol("invalid")]),
  ]);
  assert.equal(closed, 3);
  db.run("DROP TABLE sample"); // No unfinished cursor pins this table.
});
