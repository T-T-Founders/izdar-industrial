"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  vm = require("node:vm");

// Execute the actual action handler without booting the renderer. Electron smoke
// separately exercises its real DOM/IPC callers; this harness schedules races exactly.
function fixture() {
  const source = fs.readFileSync(path.join(__dirname, "../ui/app.js"), "utf8");
  const start = source.indexOf("const inFlight = new Set();"),
    end = source.indexOf("\n/**", start);
  assert.ok(start >= 0 && end > start);
  const notices = [],
    context = {
      state: { scopeLoading: false, orgId: "org", facilityId: "A" },
      reloadSequence: 1,
      navigationSequence: 1,
      t: (key) => key,
      errorText: (error) => error.message,
      notify: (...args) => notices.push(args),
      clearFormError() {},
      formError() {},
    };
  let reloads = 0;
  context.reload = async () => {
    reloads++;
    context.reloadSequence++;
  };
  vm.createContext(context);
  vm.runInContext(
    source.slice(start, end) + "\nglobalThis.action = run;",
    context,
  );
  const attrs = new Map(),
    button = {
      disabled: false,
      isConnected: true,
      setAttribute: (key, value) => attrs.set(key, value),
      removeAttribute: (key) => attrs.delete(key),
    };
  return {
    context,
    button,
    attrs,
    notices,
    reloads: () => reloads,
    save: (action) =>
      context.action(action, "saved", null, { refresh: false, button }),
  };
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
test("read-only saves stay pending, suppress duplicate work and do not reload facility data", async () => {
  const x = fixture(),
    pending = deferred();
  let calls = 0;
  const first = x.save(() => {
    calls++;
    return pending.promise;
  });
  assert.equal(x.button.disabled, true);
  assert.equal(x.attrs.get("aria-busy"), "true");
  assert.equal(
    await x.save(() => {
      calls++;
    }),
    null,
  );
  assert.equal(calls, 1);
  pending.resolve({ success: true });
  await first;
  assert.equal(x.reloads(), 0);
  assert.deepEqual(x.notices, [["saved"]]);
  assert.equal(x.button.disabled, false);
  assert.equal(x.attrs.has("aria-busy"), false);
});
test("cancelled and current failed saves report no false success and leave controls usable", async () => {
  const x = fixture();
  await x.save(async () => null);
  assert.deepEqual(x.notices, []);
  await x.save(async () => {
    throw Error("save refused");
  });
  assert.deepEqual(x.notices, [["save refused", true]]);
  assert.equal(x.reloads(), 0);
  assert.equal(x.button.disabled, false);
  assert.equal(x.attrs.size, 0);
});
test("read-only save errors from an obsolete reload generation cannot overwrite the refreshed page", async () => {
  const x = fixture(),
    pending = deferred(),
    saving = x.save(() => pending.promise);
  x.context.reloadSequence++;
  pending.reject(Error("obsolete failure"));
  await saving;
  assert.deepEqual(x.notices, []);
});
test("finishing an obsolete save cannot enable a control while facility loading still owns it", async () => {
  const x = fixture(),
    pending = deferred(),
    saving = x.save(() => pending.promise);
  x.context.reloadSequence++;
  x.context.state.scopeLoading = true;
  pending.resolve({ success: true });
  await saving;
  assert.equal(x.button.disabled, true);
  assert.equal(x.attrs.size, 0);
  assert.deepEqual(x.notices, []);
});
test("facility and navigation changes suppress late success and failure", async () => {
  for (const change of [
    (x) => {
      x.context.state.facilityId = "B";
    },
    (x) => {
      x.context.navigationSequence++;
    },
  ]) {
    for (const failed of [false, true]) {
      const x = fixture(),
        pending = deferred(),
        saving = x.save(() => pending.promise);
      change(x);
      failed
        ? pending.reject(Error("late failure"))
        : pending.resolve({ success: true });
      await saving;
      assert.deepEqual(x.notices, []);
    }
  }
});
test("default mutation refresh and reload failures retain their existing behavior", async () => {
  const x = fixture();
  await x.context.action(async () => ({ success: true }), "changed");
  assert.equal(x.reloads(), 1);
  assert.deepEqual(x.notices, [["changed"]]);
  x.context.reload = async () => {
    x.context.reloadSequence++;
    throw Error("reload failed");
  };
  await x.context.action(async () => ({ success: true }), "changed");
  assert.deepEqual(x.notices.at(-1), ["reload failed", true]);
});
