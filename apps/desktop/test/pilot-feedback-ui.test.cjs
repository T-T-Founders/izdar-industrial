"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");

class Element {
  constructor(tag) { this.tag = tag; this.children = []; this.listeners = {}; this.attributes = {}; this.value = ""; this.checked = false; this.hidden = false; }
  append(...nodes) { this.children.push(...nodes); }
  setAttribute(key, value) { this.attributes[key] = value; }
  addEventListener(type, callback) { this.listeners[type] = callback; }
  focus() { this.focused = true; }
  dispatch(type) { return this.listeners[type]?.({ preventDefault() {} }); }
}
const sandbox = { window: {}, document: { createElement: tag => new Element(tag) } };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../ui/pilot-feedback.js"), "utf8"), sandbox);
function fixture(api) {
  const container = new Element("div"), trigger = new Element("button");
  const instance = sandbox.window.PilotFeedback.create({ container, trigger, api, t: key => key });
  const panel = container.children[0], [title, help, form, status, review] = panel.children;
  const [category, description, steps, expected, approval, controls] = form.children;
  const [preview, close] = controls.children;
  const [reviewTitle, reviewHelp, payload, actions] = review.children;
  const [confirm, edit] = actions.children;
  category.children[1].value = "import"; description.children[1].value = "Import screen";
  return { instance, trigger, panel, title, help, form, status, review, category: category.children[1], description: description.children[1], steps: steps.children[1], expected: expected.children[1], approval: approval.children[1], preview, close, reviewTitle, reviewHelp, payload, confirm, edit };
}
function deferred() { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; }

test("review displays the exact escaped-safe payload; only explicit confirmation opens save", async () => {
  const calls = [], json = '{"description":"<script>"}\n';
  const f = fixture({ previewFeedback: async input => { calls.push(["preview", input]); return { token: "token", preview: json }; }, saveFeedback: async (...args) => { calls.push(["save", ...args]); return { success: true }; } });
  f.trigger.dispatch("click"); assert.equal(f.panel.hidden, false); assert.equal(f.title.focused, true);
  f.category.value = "import"; f.description.value = "screen"; f.steps.value = "one"; f.expected.value = "two";
  await f.form.dispatch("submit");
  assert.equal(f.payload.textContent, json); assert.equal(f.review.hidden, false); assert.equal(f.reviewTitle.focused, true);
  assert.equal(calls.length, 1); assert.equal(calls[0][1].category, "import"); assert.equal(calls[0][1].diagnosticsApproved, false);
  await f.confirm.dispatch("click"); assert.deepEqual(calls[1], ["save", "token", true]);
  assert.equal(f.status.textContent, "pilotFeedback.saved"); assert.equal(f.review.hidden, true);
  await f.confirm.dispatch("click"); assert.equal(calls.length, 2);
  f.close.dispatch("click"); assert.equal(f.panel.hidden, true); assert.equal(f.trigger.focused, true);
});

test("edits, dismissal and asynchronous races invalidate the reviewed payload", async () => {
  let calls = 0; const pending = deferred();
  const f = fixture({ previewFeedback: () => pending.promise, saveFeedback: async () => { calls++; } });
  f.trigger.dispatch("click"); const request = f.form.dispatch("submit");
  f.form.dispatch("input"); pending.resolve({ token: "old", preview: "old" }); await request;
  assert.equal(f.review.hidden, true); await f.confirm.dispatch("click"); assert.equal(calls, 0);
  f.close.dispatch("click"); f.trigger.dispatch("click"); assert.equal(f.review.hidden, true);
});

test("cancelled or failed saves require a fresh preview and do not expose untrusted errors", async () => {
  let saveCount = 0;
  const f = fixture({ previewFeedback: async () => ({ token: "x", preview: "{}\n" }), saveFeedback: async () => { saveCount++; if (saveCount === 2) throw Error("/private/path"); return null; } });
  f.trigger.dispatch("click"); await f.form.dispatch("submit"); await f.confirm.dispatch("click");
  assert.equal(f.status.textContent, "pilotFeedback.cancelled"); await f.confirm.dispatch("click"); assert.equal(saveCount, 1);
  await f.form.dispatch("submit"); await f.confirm.dispatch("click");
  assert.equal(f.status.textContent, "pilotFeedback.error.generic"); assert.equal(f.review.hidden, true);
});

test("invalid preview cannot become an approval and accessibility labels refresh", async () => {
  const f = fixture({ previewFeedback: async () => ({ token: 42, preview: "{}" }), saveFeedback: async () => { throw Error("must not save"); } });
  f.trigger.dispatch("click"); await f.form.dispatch("submit");
  assert.equal(f.status.textContent, "pilotFeedback.error.invalidRequest"); assert.equal(f.review.hidden, true);
  assert.equal(f.description.required, true); assert.equal(f.description.maxLength, 500);
  assert.equal(f.steps.maxLength, 2000); assert.equal(f.expected.maxLength, 2000);
  assert.equal(f.panel.attributes["aria-labelledby"], "pilot-feedback-title");
  assert.equal(f.status.attributes["aria-live"], "polite");
  f.instance.sync(); assert.equal(f.reviewHelp.textContent, "pilotFeedback.reviewHelp");
});

test("Electron-wrapped known failures show localized guidance, never paths", async () => {
  const f = fixture({ previewFeedback: async () => { throw Error("Error invoking remote method 'izdar:previewFeedback': Error: feedback.sensitiveText"); }, saveFeedback: async () => null });
  f.trigger.dispatch("click"); await f.form.dispatch("submit");
  assert.equal(f.status.textContent, "pilotFeedback.error.sensitiveText");
});
