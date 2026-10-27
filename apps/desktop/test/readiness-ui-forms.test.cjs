"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  vm = require("node:vm");

// Exercise the real action and render lifecycle with a deterministic stand-in
// for the DOM. State is exposed only in this test's in-memory source copy.
function fixture() {
  const handlers = {}, inputs = [], notices = [];
  const context = {
    window: {}, state: { view: "readiness", facilityId: "A", scopeLoading: false },
    document: {
      addEventListener: (name, fn) => { handlers[name] = fn; },
      querySelectorAll: (selector) => selector === "#content input[id],#content select[id]" ? inputs : [],
    },
    $: () => ({ setAttribute() {}, focus() {} }), t: (key) => key, html: (v) => String(v),
    date: (v) => String(v), errorText: (e) => e.message,
    notify: (...args) => notices.push(args), contextGuard: () => () => true,
    queueMicrotask: () => {},
    api: {
      readinessOptions: async () => ({ periods: [], sources: [], catalogs: [] }),
      readinessList: async () => ({ page: 0 }),
      readinessDetail: async () => ({ page: 0 }),
    },
  };
  context.render = () => {
    context.window.Readiness.beforeRender();
    // Actual renderer replaces #content after beforeRender.
    inputs.length = 0;
  };
  const source = fs.readFileSync(path.join(__dirname, "../ui/readiness.js"), "utf8"),
    anchor = "  window.Readiness = Object.freeze({";
  assert.equal(source.split(anchor).length, 2, "test export anchor changed");
  vm.runInNewContext(source.replace(anchor, "  window.readinessTestForms = () => ({...forms});\n" + anchor), context);
  context.window.Readiness.beforeRender();
  return { context, inputs, notices, handlers };
}
async function clickAndWait(x, target) {
  x.handlers.click({ target: { closest: () => target } });
  for (let i = 0; i < 30 && x.context.window.Readiness.isBusy(); i++)
    await new Promise((resolve) => setImmediate(resolve));
  assert.equal(x.context.window.Readiness.isBusy(), false);
}
test("opening a different readiness assessment discards prior action fields", async () => {
  const x = fixture();
  x.inputs.push({ id: "readiness-binding-reason", value: "Previous investigation" },
    { id: "readiness-reference", value: "Previous evidence" },
    { id: "readiness-confirm", type: "checkbox", checked: true });
  await clickAndWait(x, { dataset: { readinessOpen: "next" }, hasAttribute: () => false });
  const saved = x.context.window.readinessTestForms();
  assert.equal(saved["readiness-binding-reason"], undefined);
  assert.equal(saved["readiness-reference"], undefined);
  assert.equal(saved["readiness-confirm"], undefined);
});
test("failed actions preserve the operator's unsaved text", async () => {
  const x = fixture();
  x.inputs.push({ id: "readiness-binding-reason", value: "Keep this text" });
  x.context.api.readinessOptions = async () => { throw Error("temporary read error"); };
  await clickAndWait(x, { id: "readiness-refresh", dataset: {}, hasAttribute: () => false });
  assert.equal(x.context.window.readinessTestForms()["readiness-binding-reason"], "Keep this text");
});

test("switching readiness sections clears prior decision and confirmation inputs", async () => {
  const x = fixture();
  x.inputs.push({ id: "readiness-binding-reason", value: "Prior decision" },
    { id: "readiness-confirm", type: "checkbox", checked: true });
  await clickAndWait(x, { dataset: { readinessSection: "bindings" }, hasAttribute: () => false });
  const saved = x.context.window.readinessTestForms();
  assert.equal(saved["readiness-binding-reason"], undefined);
  assert.equal(saved["readiness-confirm"], undefined);
});
