"use strict";
// Synthetic registers only. Exercise the actual SQLite store, replay, and export paths.
const test = require("node:test");
const assert = require("node:assert/strict");
const { rulesFixture, read, RUN_DATE } = require("./helpers/rules-fixture.cjs");

async function successor(f) {
  const pack = structuredClone(f.rules.getPack(f.pack.hash));
  pack.version += "-next";
  return f.rules.installPack(pack);
}

function upload(f, hash = f.pack.hash, mapping = null) {
  return f.rules.addDataset(f.site.id, hash, "employees", "employees.csv", read("example-employees.csv"), mapping);
}

function correct(f, id, value, reason, runId = null) {
  return f.rules.addCorrections(id, [{ row: 2, column: "name", newRaw: value, reason }], runId);
}

test("carry: the same filename and CSV do not make a different mapping equivalent", async t => {
  const f = await rulesFixture(t), next = await successor(f);
  const alternate = { ...f.employees.mapping, name: "role", role: "name" };
  const other = await upload(f, next.hash, alternate);
  const carried = await f.rules.carryDataset(f.employees.id, next.hash);
  assert.notEqual(carried.id, other.id);
  assert.equal(f.rules.getDatasetRows(carried.id).rows[0].cells.name, "Aidar");
  assert.equal(f.rules.getDatasetRows(other.id).rows[0].cells.name, "driver");
  assert.equal((await f.rules.carryDataset(f.employees.id, next.hash)).id, carried.id);
});

test("carry: two sheets in the same workbook are not interchangeable", async t => {
  const { writeWorkbook } = require("../src/openxml.cjs");
  const f = await rulesFixture(t), next = await successor(f);
  const sheet = name => [["emp_id", "name"], ["E001", name]];
  const file = writeWorkbook([["First", sheet("Alpha")], ["Second", sheet("Beta")]]);
  const add = (hash, sheet) => f.rules.addDataset(f.site.id, hash, "employees", "both.xlsx", file, null, { sheet });
  const source = await add(f.pack.hash, 1), other = await add(next.hash, 0);
  const carried = await f.rules.carryDataset(source.id, next.hash);
  assert.notEqual(carried.id, other.id);
  assert.equal(f.rules.getDatasetRows(carried.id).rows[0].cells.name, "Beta");
});

test("carry: equal ledger counts cannot substitute a different correction or reason", async t => {
  const f = await rulesFixture(t), next = await successor(f);
  const second = await upload(f), third = await upload(f);
  await correct(f, f.employees.id, "Aidar A.", "first review");
  await correct(f, second.id, "Aidar B.", "second review");
  await correct(f, third.id, "Aidar B.", "third review");
  const copies = [];
  for (const source of [f.employees, second, third]) {
    const result = await f.rules.carryDataset(source.id, next.hash);
    const sourceEntry = f.rules.getDataset(source.id).corrections[0];
    const copy = f.rules.getDataset(result.id).corrections[0];
    assert.equal(copy.new_raw, sourceEntry.new_raw);
    assert.ok(copy.reason.startsWith(sourceEntry.reason + " ["));
    copies.push(result.id);
  }
  assert.equal(new Set(copies).size, 3);
  assert.equal((await f.rules.carryDataset(second.id, next.hash)).id, copies[1]);
});

test("carry: a matching row with damaged stored bytes is not reported as an existing copy", async t => {
  const f = await rulesFixture(t), next = await successor(f);
  const copy = await f.rules.carryDataset(f.employees.id, next.hash);
  const db = f.store.db.native;
  db.exec("DROP TRIGGER rule_datasets_no_update");
  db.prepare("UPDATE rule_datasets SET source_bytes=? WHERE id=?").run(Buffer.from("damaged"), copy.id);
  await assert.rejects(f.rules.carryDataset(f.employees.id, next.hash), /rules\.datasetTampered/);
});

test("latest register and latest check follow committed order even if the workstation clock rolls back", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-03-01T00:00:00Z") });
  const f = await rulesFixture(t);
  const first = await f.rules.run(f.pack.hash, f.inputs, RUN_DATE);
  t.mock.timers.setTime(Date.parse("2026-02-28T12:00:00Z"));
  const fresh = await upload(f);
  const second = await f.rules.run(f.pack.hash, { ...f.inputs, employees: fresh.id }, RUN_DATE);
  assert.ok(first.created_at > second.created_at);
  assert.deepEqual({
    register: f.rules.listDatasets(f.site.id).filter(d => d.dataset_id === "employees").at(-1).id,
    check: f.rules.listRuns(f.site.id)[0].id,
  }, { register: fresh.id, check: second.id });
  assert.equal(f.rules.replayRun(first.id).ok, true);
});

test("a correction cannot cite a check on another copy of the same register", async t => {
  const f = await rulesFixture(t);
  const run = await f.rules.run(f.pack.hash, f.inputs, RUN_DATE);
  const other = await upload(f);
  await assert.rejects(correct(f, other.id, "Alternate", "Wrong register", run.id), /rules\.datasetNotInRun/);
  assert.equal(f.rules.getDataset(other.id).version, 0);
  assert.throws(() => f.rules.getDatasetRows(other.id, { runId: run.id }), /rules\.datasetNotInRun/);
});

test("a historical roster is the exact ledger prefix reviewed, never the current names", async t => {
  const f = await rulesFixture(t);
  const first = await f.rules.run(f.pack.hash, f.inputs, RUN_DATE);
  await correct(f, f.employees.id, "Aidar A.", "Name updated", first.id);
  const second = await f.rules.run(f.pack.hash, f.inputs, RUN_DATE);
  await correct(f, f.employees.id, "Aidar B.", "Second update", second.id);
  const roster = request => {
    const result = f.rules.getDatasetRows(f.employees.id, request);
    return [result.version, result.rows[0].cells.name];
  };
  assert.deepEqual(roster({ runId: second.id }), [1, "Aidar A."]);
  assert.deepEqual(roster({ runId: first.id }), [0, "Aidar"]);
  assert.deepEqual(roster(null), [2, "Aidar B."]);
  for (const run of [first, second]) assert.ok(f.rules.replayRun(run.id).ok);
});

for (const [label, mutate, status] of [
  ["negative ledger count without anchor", inputs => {
    inputs.employees.corrections = -1;
    delete inputs.employees.corrections_head;
    return inputs;
  }, "corrections_tampered"],
  ["extra input attributed to the check", inputs => ({ ...inputs, unexpected: inputs.employees }), "run_unreadable"],
  ["missing input map", () => null, "run_unreadable"],
  ["invalid dataset identifier type", inputs => {
    inputs.employees.dataset_record_id = {};
    return inputs;
  }, "run_unreadable"],
]) {
  test("damaged check: " + label + " cannot verify, export, or authorize a correction", async t => {
    const f = await rulesFixture(t);
    const run = await f.rules.run(f.pack.hash, f.inputs, RUN_DATE);
    const db = f.store.db.native;
    const changed = mutate(f.rules.getRun(run.id).inputs);
    db.exec("DROP TRIGGER rule_runs_no_update");
    db.prepare("UPDATE rule_runs SET inputs_json=? WHERE id=?").run(JSON.stringify(changed), run.id);
    const result = f.rules.replayRun(run.id);
    assert.deepEqual([result.ok, result.status], [false, status]);
    assert.throws(() => f.rules.exportRunXlsx(run.id), /rules\.integrity/);
    await assert.rejects(correct(f, f.employees.id, "No", "Unavailable check", run.id), /rules\.(integrity|datasetNotInRun)/);
    assert.equal(f.rules.getDataset(f.employees.id).version, 0);
  });
}
