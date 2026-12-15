"use strict";
// Run the actual renderer handlers with a controlled IPC result, independent
// failure of the following read and a small DOM boundary. No generated data is
// treated as a real receipt or a completed regulatory verification.
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const app = fs.readFileSync(path.join(__dirname, "../ui/app.js"), "utf8");
const kinds = ["core", "finance", "report", "approval", "forecast"];
function renderer({ failReload = false } = {}) {
  const state = { orgId: "O", facilityId: "A", periodId: "P", sourceId: "S" };
  const notices = [], errors = [], reloads = [];
  const env = {
    state, reloadSequence: 0, navigationSequence: 1, api: {},
    inFlight: new Set(), setupWrites: ["source-form", "period-form", "measurement-form"],
    $: () => ({ querySelectorAll: () => [] }),
    setContentBusy() {}, render() {}, keepInputs: () => "typed", restoreInputs() {},
    t: key => key, errorText: error => error.message,
    notify: (message, error) => notices.push([message, error]),
    showFailure: (...args) => errors.push(args),
    async reload() {
      reloads.push(++env.reloadSequence);
      if (failReload) throw Error("read failed");
    },
  };
  const functions = ["contextGuard", "submissionKey", "setupPending", "periodAction",
    "reportSourceLabel", "manualReportEntries", ...kinds.map(k => k + "Action")];
  for (const kind of kinds) env[kind + "Label"] = key => kind + "." + key;
  for (const name of functions) {
    const match = app.match(new RegExp("^(?:async )?function " + name + "\\([^]*?\\n\\}", "m"));
    if (match) vm.runInNewContext(match[0], env);
  }
  return { env, notices, errors, reloads };
}
for (const kind of kinds) {
  const method = kind + "Action";
  test(kind + ": the refreshed result is visible and opening history stays quiet", async () => {
    const { env, notices, errors, reloads } = renderer();
    const packet = { id: "A", root: { id: "A" }, manifest: { result: {}, core_run_id: "R" }, result: {} };
    const slot = kind === "core" ? "coreResult" : kind + "Draft";
    await env[method](async () => packet);
    assert.equal(env.state[slot], packet);
    assert.deepEqual(notices, [[kind + ".saved", undefined]]);
    const history = { ...packet, id: "B" };
    await env[method](async () => history, true);
    assert.equal(env.state[slot], history);
    assert.equal(notices.length, 1);
    assert.equal(reloads.length, 2);
    assert.deepEqual(errors, []);
  });
  test(kind + ": a confirmed save followed by an unreadable list is not a rejected form", async () => {
    const { env, notices, errors, reloads } = renderer({ failReload: true });
    let writes = 0;
    await env[method](async () => { writes++; return { id: "committed" }; }, false, "form");
    assert.equal(writes, 1);
    assert.equal(reloads.length, 1);
    assert.equal(env.state[kind + "Busy"], false);
    assert.deepEqual(notices, [["msg.savedRefreshFailed", true]]);
    assert.deepEqual(errors, [], "do not put the submitted values back for an accidental second save");
  });
  test(kind + ": rejected writes retain inputs; reads and canceled exports never report a save", async () => {
    const { env, notices, errors, reloads } = renderer({ failReload: true });
    await env[method](async () => { throw Error("invalid input"); }, false, "form");
    assert.deepEqual(errors, [["invalid input", "form", "typed"]]);
    await env[method](async () => null);
    assert.equal(reloads.length, 0);
    await env[method](async () => ({ id: "history" }), true);
    assert.deepEqual(notices, []);
    assert.equal(errors.at(-1)[0], "read failed");
  });
  test(kind + ": navigation before a response never restores values or status into the new screen", async () => {
    const { env, notices, errors, reloads } = renderer();
    await env[method](async () => { env.navigationSequence++; return { id: "other" }; });
    assert.deepEqual([notices, errors, reloads], [[], [], []]);
  });
}
for (const kind of ["report", "finance", "approval", "forecast"]) {
  test(kind + ": canceling or completing an export retains the next draft, not in another period", async () => {
    const { env, notices, errors, reloads } = renderer();
    const restored = [];
    env.restoreInputs = inputs => restored.push(inputs);
    const prior = { root: { id: "packet" }, manifest: { id: "old", core_run_id: "old run" } };
    env.state[kind + "Draft"] = prior;
    env.state.forecastCoreId = "next run";
    env.state.financeEdit = "next rule";
    env.api.getFinanceScenario = env.api.getApprovalPacket = env.api.getForecastRun = async () => prior;
    const act = env[kind + "Action"], receipt = { success: true, sha256: "0".repeat(64) };
    await act(async () => null);
    assert.deepEqual(restored, ["typed"]);
    assert.deepEqual(notices, []);
    await act(async () => receipt);
    assert.deepEqual(restored, ["typed", "typed"]);
    assert.deepEqual(notices, [[kind + ".saved", undefined]]);
    assert.equal(env.state.financeEdit, "next rule");
    assert.equal(env.state.forecastCoreId, "next run");
    await act(async () => { env.state.periodId = "next period"; return receipt; });
    assert.equal(restored.length, 2);
    assert.equal(notices.length, 1);
    assert.deepEqual([errors, reloads], [[], []]);
  });
}
test("late finance detail cannot replace a newer period refresh in the same site", async () => {
  const { env, notices, errors } = renderer();
  env.state.financeDraft = { manifest: { id: "old" } };
  env.api.getFinanceScenario = async () => {
    env.reloadSequence++;
    env.state.financeDraft = { manifest: { id: "latest" } };
    return { manifest: { id: "old" } };
  };
  await env.financeAction(async () => ({ id: "rule" }));
  assert.equal(env.state.financeDraft.manifest.id, "latest");
  assert.deepEqual([notices, errors], [[], []]);
});
test("failure while restoring the previous scenario does not ask to resubmit a saved rule", async () => {
  const { env, notices, errors } = renderer();
  env.state.financeDraft = { manifest: { id: "old" } };
  env.api.getFinanceScenario = async () => { throw Error("restore failed"); };
  await env.financeAction(async () => ({ id: "rule" }));
  assert.deepEqual(notices, [["msg.savedRefreshFailed", true]]);
  assert.deepEqual(errors, []);
});

test("starting an operation while its Setup context is being saved cannot drop that receipt", async () => {
  const { env, notices, errors, reloads } = renderer();
  env.state.view = "accounting";
  env.inFlight.add(env.submissionKey({ id: "source-form" }));
  let calls = 0;
  await env.coreAction(async () => { calls++; return { id: "unreachable" }; });
  assert.equal(calls, 0);
  assert.deepEqual([notices, errors, reloads], [[], [], []]);
});

test("a report using a stale run reports the required recalculation immediately, not a later change", async () => {
  const { env, notices } = renderer();
  const stale = {
    source_state: "changed_since_snapshot",
    manifest: { result: { validation_issues: [{ code: "stale_accounting_run" }] } },
  };
  await env.reportAction(async () => stale);
  await env.reportAction(async () => stale, true);
  assert.deepEqual(notices, [
    ["report.saved. report.stale_accounting_run", undefined],
    ["report.stale_accounting_run", undefined],
  ]);
});

test("a revision assigns evidence only to the intended manual fields", () => {
  const { env } = renderer();
  const wizard = { step: 4 }, errors = [];
  const old = ["kato", "location"].map(field => ({
    field, value: "old " + field, reason: "reason " + field,
    evidence: { reference: field, sha256: (field === "kato" ? "a" : "b").repeat(64) },
  }));
  const definition = { manual_fields: { kato: "text", location: "text", name: "text" } };
  const values = { kato: "old kato", location: "old location" };
  env.$ = id => ({ id, value: values[id.replace("#report-manual-", "")] || "" });
  env.wizards = new Map([["report", wizard]]);
  env.renderKeepingInputs = () => {};
  env.formError = (_, key, field) => errors.push([key, field.id]);
  const prepare = () => JSON.parse(JSON.stringify(env.manualReportEntries(definition, old)));
  assert.deepEqual(prepare(), old);
  values.name = "new name";
  assert.equal(prepare(), null);
  assert.equal(wizard.step, 3);
  assert.deepEqual(errors.pop(), ["report.evidenceRequired", "#report-manual-reason"]);
  Object.assign(values, { reason: "reason for name", reference: "new register", hash: "short" });
  assert.equal(prepare(), null);
  assert.deepEqual(errors.pop(), ["report.evidenceRequired", "#report-manual-hash"]);
  values.hash = "c".repeat(64);
  const added = prepare();
  assert.deepEqual(added.slice(0, 2), old);
  assert.equal(added[2].evidence.sha256, values.hash);
  // A removal cannot apply the deleted field's document to another one.
  values.name = values.kato = "";
  assert.equal(prepare(), null);
  assert.equal(errors.pop()[0], "report.noEvidenceTarget");
  values.kato = "old kato";
  assert.deepEqual(prepare().map(e => e.evidence.reference), ["new register", "new register"]);
});
