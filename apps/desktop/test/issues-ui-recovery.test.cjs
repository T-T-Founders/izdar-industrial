"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  vm = require("node:vm");

// Exercise the renderer's real submit/refresh/view handlers against the same
// reversed-range rejection that the issue store returns, without a database.
test("an invalid issue range leaves its filters editable and permits recovery", async () => {
  const handlers = {}, inputs = {}, calls = [];
  for (const key of ["search", "status", "severity", "category", "basis", "source", "substance", "presence", "start", "end"])
    inputs["issues-" + key] = { value: "" };
  const list = { page: 0, rows: [], count: 0, total: 0, sources: [], substances: [], scan: null };
  const ctx = {
    window: {}, state: { view: "issues", facilityId: "A", scopeLoading: false },
    document: {
      addEventListener: (name, fn) => { handlers[name] = fn; },
      querySelectorAll: () => [],
    },
    $: (selector) => selector === "#content" ? { setAttribute() {} } : inputs[selector.slice(1)],
    t: (key) => key, html: (v) => String(v), date: (v) => String(v),
    empty: (v) => v, errorText: (e) => e.message, notify() {}, render() {},
    contextGuard: () => () => true,
    queueMicrotask: () => {},
    api: { issuesList: async (_scope, filter) => {
      calls.push({ ...filter });
      if (filter.start && filter.start >= filter.end) throw Error("issues.invalidRequest");
      return list;
    } },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../ui/issues.js"), "utf8"), ctx);
  ctx.window.Issues.beforeRender();
  await ctx.window.Issues.refresh();
  inputs["issues-start"].value = "2026-10-02T00:00";
  inputs["issues-end"].value = "2026-10-01T00:00";
  await handlers.submit({ target: { id: "issues-filter-form" }, preventDefault() {} });
  const failed = ctx.window.Issues.view();
  assert.match(failed, /role="alert"/);
  assert.match(failed, /issues-filter-form/, "filter must remain available to correct the invalid range");
  assert.match(failed, /2026-10-02T00:00/);
  assert.doesNotMatch(failed, /issues\.counts/, "previous results must not masquerade as results of an invalid filter");
  inputs["issues-end"].value = "2026-10-03T00:00";
  await handlers.submit({ target: { id: "issues-filter-form" }, preventDefault() {} });
  const recovered = ctx.window.Issues.view();
  assert.doesNotMatch(recovered, /role="alert"/);
  assert.match(recovered, /issues\.counts/);
  assert.equal(calls.at(-1).end, "2026-10-03T00:00:00.000Z");
});
