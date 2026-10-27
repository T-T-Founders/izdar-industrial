"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");

class Element {
  constructor(tag) { this.tag = tag; this.children = []; this.dataset = {}; this.attributes = {}; this.hidden = false; this.listeners = {}; }
  append(...nodes) { this.children.push(...nodes); }
  setAttribute(key, value) { this.attributes[key] = value; }
  addEventListener(event, listener) { this.listeners[event] = listener; }
  focus() { this.focused = true; }
  contains(target) { return this.children.includes(target); }
  closest(selector) { return selector === "[data-guide-action]" && this.dataset.guideAction ? this : null; }
  click(target = this) { this.listeners.click?.({ target }); }
}
const sandbox = { window: {}, document: { createElement: tag => new Element(tag) } };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../ui/demo-guide.js"), "utf8"), sandbox);
const { create, STEPS } = sandbox.window.DemoGuide;
function fixture(demo = true) {
  let current = demo;
  const calls = [], container = new Element("div"), trigger = new Element("button");
  const guide = create({ container, trigger, t: (key, args) => key + (args ? ` ${args.n}/${args.total}` : ""), isDemo: () => current, navigate: view => calls.push(view) });
  const panel = container.children[0], [progress, heading, body, actions] = panel.children;
  const [back, next, go, close] = actions.children;
  return { guide, container, trigger, panel, progress, heading, body, back, next, go, close, actions, calls, setDemo: value => { current = value; } };
}

test("the guide exists only in a confirmed demo profile and never navigates on open", () => {
  const f = fixture(false);
  assert.equal(f.trigger.hidden, true); assert.equal(f.guide.show(), false); assert.equal(f.panel.hidden, true);
  f.setDemo(true); f.guide.sync(); f.trigger.click();
  assert.equal(f.panel.hidden, false); assert.equal(f.heading.focused, true); assert.deepEqual(f.calls, []);
  assert.equal(f.progress.textContent, `guide.progress 1/${STEPS.length}`);
  f.setDemo(false); f.guide.sync(); assert.equal(f.panel.hidden, true);
  f.actions.click(f.go); assert.deepEqual(f.calls, []);
});

test("skip, back, close and restart are presentation-only; explicit navigation targets existing screens", () => {
  const f = fixture(); f.trigger.click();
  assert.equal(f.back.disabled, true);
  f.actions.click(f.next); assert.equal(f.heading.textContent, "guide.files.title");
  f.actions.click(f.back); assert.equal(f.heading.textContent, "guide.overview.title");
  for (const step of STEPS) {
    assert.equal(f.heading.textContent, `guide.${step.key}.title`);
    f.actions.click(f.go); f.actions.click(f.next);
  }
  assert.deepEqual(f.calls, Array.from(STEPS, step => step.view));
  assert.equal(f.panel.hidden, true); assert.equal(f.trigger.focused, true);
  f.trigger.click(); assert.equal(f.heading.textContent, "guide.overview.title");
  f.actions.click(f.close); assert.equal(f.panel.hidden, true);
});

test("each step is rendered as text and language changes update the open guide", () => {
  let lang = "ru";
  const container = new Element("div"), trigger = new Element("button"), navigated = [];
  const guide = create({ container, trigger, t: key => `${lang}:${key}<text>`, isDemo: () => true, navigate: view => navigated.push(view) });
  guide.show(); const panel = container.children[0];
  assert.equal(panel.children[1].textContent, "ru:guide.overview.title<text>");
  for (lang of ["kk", "en"]) { guide.sync(); assert.equal(panel.children[1].textContent, `${lang}:guide.overview.title<text>`); }
  assert.deepEqual(navigated, []);
  assert.equal(panel.attributes["aria-labelledby"], "demo-guide-title");
  assert.equal(panel.children[2].attributes["aria-live"], "polite");
});
