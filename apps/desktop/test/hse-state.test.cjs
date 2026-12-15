"use strict";
// Real renderer controller with only the surrounding app shell and IPC replies stubbed.
// Use deferred promises (no sleeps) to choose the order of each worker response.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const code = fs.readFileSync(path.join(__dirname, "../ui/hse.js"), "utf8");
const settle = () => new Promise(resolve => setImmediate(resolve));

async function view({ coverage = "complete", verdict = {} } = {}) {
  const window = { I18N: { language: "en" } };
  const state = { module: "hse", view: "hseHome", facilityId: "A" };
  const handlers = {}, messages = [], cancelled = [];
  const document = {
    documentElement: { dataset: {} }, querySelectorAll: () => [],
    addEventListener: (type, callback) => { handlers[type] = callback; },
  };
  const pack = { parameters: {}, datasets: [{ id: "employees", title: { en: "Employees" } }], rules: [] };
  const run = id => ({
    id, facility_id: "A", pack_hash: "pack", run_date: window.HSE.state.runDate, created_at: "2026-01-10T00:00:00Z",
    parameters: {}, inputs: { employees: { dataset_record_id: "table", corrections: 0 } }, findings: [],
    summary: { bySeverity: {}, total: 0, coverage: { status: coverage } },
    engine_version: "rules-engine-1.3.0", result_digest: "a".repeat(64),
  });
  let newest = "current";
  const api = {
    rulesEnsureBuiltinPack: () => ({ hash: "pack" }), rulesGetPack: () => pack,
    rulesListPacks: () => [{ hash: "pack", id: "hse-kz-v4" }],
    rulesListDatasets: site => site === "A" ? [{ id: "table", dataset_id: "employees", pack_hash: "pack", corrections: 0 }] : [],
    rulesListRuns: site => site === "A" ? [run(newest), run("history")] : [],
    rulesGetRun: run, rulesRun: () => { newest = "again"; return run(newest); },
    rulesGetDatasetRows: () => ({ rows: [] }), rulesCancelDataset: async token => { cancelled.push(token); },
    rulesReplayRun: async id => {
      if (verdict === "offline") throw Error("Worker unavailable");
      const r = run(id);
      return { run_id: id, engine_version: r.engine_version, stored_digest: r.result_digest,
        recomputed_digest: r.result_digest, status: "verified", ok: true, ...verdict };
    },
  };
  const contextGuard = () => {
    const { view, facilityId } = state;
    return () => state.view === view && state.facilityId === facilityId;
  };
  const none = () => "";
  vm.runInNewContext(code, {
    window, document, state, api, contextGuard, $: () => ({}),
    t: key => key, tn: key => key, fmt: String, html: String, icon: none, empty: message => message,
    statusPill: (kind, name, text) => kind + ":" + text, techDetails: none, trustBanner: none, moreDetails: none,
    clearNotice: none, render: none, setPage: name => { state.view = name; }, wizards: new Map(),
    notify: message => messages.push(message), errorText: error => error.message,
  });
  const hse = window.HSE;
  const click = (selector, dataset = {}) => handlers.click({ target: { closest: s => s === selector ? { dataset } : null } });
  hse.beforeRender();
  await settle();
  assert.equal(hse.state.run.id, "current");
  return { hse, api, state, messages, cancelled, click };
}

for (const [label, options, expected] of [
  ["complete", {}, "hse.ok.title"],
  ["empty tables", { coverage: "no_data" }, "hse.noData"],
  ["a rule could not run", { coverage: "incomplete" }, "hse.partialCheck.title"],
  ["failed replay", { verdict: { status: "result_mismatch", ok: false } }, "hse.replay.failed"],
  ["worker unavailable", { verdict: "offline" }, "hse.replay.unavailable"],
  ["another run", { verdict: { run_id: "elsewhere" } }, "hse.replay.unavailable"],
  ["another digest", { verdict: { recomputed_digest: "b".repeat(64) } }, "hse.replay.unavailable"],
]) {
  test("HSE zero findings: " + label, async () => {
    const { hse, messages, click } = await view(options);
    const clean = expected === "hse.ok.title";
    for (const content of [hse.views.hseHome(), hse.views.hseCheck()]) {
      assert.ok(content.includes(expected), expected);
      assert.equal(content.includes("hse.ok.title"), clean);
    }
    click("[data-hse-run]");
    await settle();
    assert.equal(hse.state.run.id, "again");
    assert.equal(messages.includes("hse.checkedClean"), clean);
  });
}

test("retry verifies the same HSE check without inserting a replacement", async () => {
  const { hse, api, click } = await view({ verdict: "offline" });
  const selected = hse.state.run;
  assert.match(hse.views.hseHome(), /data-hse-reload/);
  assert.match(hse.views.hseReport(), /data-hse-export="current" disabled/);
  api.rulesReplayRun = async id => ({
    run_id: id, engine_version: selected.engine_version, stored_digest: selected.result_digest,
    recomputed_digest: selected.result_digest, status: "verified", ok: true,
  });
  click("[data-hse-reload]");
  await settle();
  assert.equal(hse.state.run.id, selected.id);
  assert.match(hse.views.hseHome(), /hse\.ok\.title/);
  assert.doesNotMatch(hse.views.hseReport(), /data-hse-export="current" disabled/);
});

test("HSE a delayed check does not displace a newer selection or a different facility", async () => {
  for (const siteChange of [false, true]) {
    const { api, state, hse, click } = await view();
    const { promise, resolve } = Promise.withResolvers();
    const lookup = api.rulesGetRun;
    api.rulesGetRun = id => id === "history" ? promise : lookup(id);
    click("[data-hse-open-run]", { hseOpenRun: "history" });
    if (siteChange) { state.facilityId = "B"; hse.beforeRender(); }
    else click("[data-hse-open-run]", { hseOpenRun: "current" });
    await settle();
    resolve(lookup("history"));
    await settle();
    assert.equal(state.view, siteChange ? "hseHome" : "hseCheck");
    assert.equal(hse.state.run?.id, siteChange ? undefined : "current");
  }
});

test("HSE an obsolete upload review is cancelled, never shown under another site", async () => {
  const { api, state, hse, click, cancelled } = await view();
  const { promise, resolve } = Promise.withResolvers();
  api.rulesPickDataset = () => promise;
  state.view = "hseRegisters";
  click("[data-hse-pick]", { hsePick: "employees" });
  state.facilityId = "B";
  hse.beforeRender();
  resolve({ token: "site-A-only", preview: { suggestedMapping: {} } });
  await settle();
  assert.equal(hse.state.review, null);
  assert.deepEqual(cancelled, ["site-A-only"]);
});
