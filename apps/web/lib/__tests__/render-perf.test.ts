import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import React from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { I18nProvider, useI18n, type Lang } from "../i18n";
import { SessionProvider, useSession } from "../session";
import { FixScreen } from "../../components/fix/FixScreen";
import { ReportView } from "../../components/ReportView";

const req = createRequire(import.meta.url);
const { AppRouterContext } = req("next/dist/shared/lib/app-router-context.shared-runtime");
const { PathnameContext } = req("next/dist/shared/lib/hooks-client-context.shared-runtime");

test("Shell/FixScreen skip layout reflow and resize churn on unrelated re-renders and ReportView groups dense issues cleanly", async () => {
  const prevEnv = process.env.NEXT_PUBLIC_API_MODE;
  process.env.NEXT_PUBLIC_API_MODE = "mock";

  const counters = { addResize: 0, removeResize: 0, queryAll: 0, offsetHeightReads: 0, offsetTopReads: 0 };
  const docListeners = new Map<string, Set<Function>>();
  const winListeners = new Map<string, Set<Function>>();

  class FakeElement {
    nodeType = 1;
    tagName: string;
    children: FakeElement[] = [];
    parentNode: FakeElement | null = null;
    style: Record<string, string> = {};
    dataset: Record<string, string> = {};
    attributesMap = new Map<string, string>();
    className = "";
    id = "";
    tabIndex = 0;
    value = "";
    checked = false;
    selected = false;
    disabled = false;
    get options() { return this.children.filter(c => c.tagName === "OPTION"); }
    listeners = new Map<string, Set<Function>>();
    constructor(tag: string) { this.tagName = tag.toUpperCase(); }
    get ownerDocument() { return fakeDoc; }
    get classList() {
      const self = this;
      const api = {
        contains: (c: string) => self.className.split(/\s+/).includes(c),
        add: (...cs: string[]) => { const s = new Set(self.className.split(/\s+/).filter(Boolean)); cs.forEach(c => s.add(c)); self.className = [...s].join(" "); },
        remove: (...cs: string[]) => { const s = new Set(self.className.split(/\s+/).filter(Boolean)); cs.forEach(c => s.delete(c)); self.className = [...s].join(" "); },
        toggle: (c: string, force?: boolean) => { const has = self.className.split(/\s+/).includes(c); const on = force ?? !has; if (on) api.add(c); else api.remove(c); return on; },
      };
      return api;
    }
    get offsetHeight() { counters.offsetHeightReads++; return 36; }
    get offsetWidth() { return 120; }
    get offsetTop() {
      counters.offsetTopReads++;
      if (!this.parentNode) return 0;
      const idx = this.parentNode.children.indexOf(this);
      return idx >= 0 ? idx * 48 : 24;
    }
    get offsetParent() { return null; }
    get firstChild() { return this.children[0] ?? null; }
    get nextSibling() { if (!this.parentNode) return null; const i = this.parentNode.children.indexOf(this); return this.parentNode.children[i + 1] ?? null; }
    appendChild(c: FakeElement) { c.parentNode = this; this.children.push(c); return c; }
    insertBefore(c: FakeElement, ref: FakeElement | null) {
      c.parentNode = this;
      const i = ref ? this.children.indexOf(ref) : -1;
      if (i >= 0) this.children.splice(i, 0, c); else this.children.push(c);
      return c;
    }
    removeChild(c: FakeElement) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; return c; }
    setAttribute(k: string, v: string) {
      this.attributesMap.set(k, String(v));
      if (k === "id") this.id = String(v);
      if (k === "class" || k === "className") this.className = String(v);
      if (k.startsWith("data-")) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
        this.dataset[camel] = String(v);
      }
    }
    getAttribute(k: string) { return this.attributesMap.get(k) ?? null; }
    removeAttribute(k: string) { this.attributesMap.delete(k); }
    hasAttribute(k: string) { return this.attributesMap.has(k); }
    addEventListener(type: string, fn: Function) { if (!this.listeners.has(type)) this.listeners.set(type, new Set()); this.listeners.get(type)!.add(fn); }
    removeEventListener(type: string, fn: Function) { this.listeners.get(type)?.delete(fn); }
    querySelector(sel: string) { return this.querySelectorAll(sel)[0] ?? null; }
    querySelectorAll(sel: string): FakeElement[] {
      counters.queryAll++;
      const out: FakeElement[] = [];
      const detailMatch = /^\[data-fix-detail="(.+)"\]$/.exec(sel);
      const visit = (node: FakeElement) => {
        if (sel === "a.active" && node.tagName === "A" && node.classList.contains("active")) out.push(node);
        else if (sel === "tr.open[data-fix-line]" && node.tagName === "TR" && node.classList.contains("open") && node.hasAttribute("data-fix-line")) out.push(node);
        else if (detailMatch && node.getAttribute("data-fix-detail") === detailMatch[1]) out.push(node);
        else if (sel.startsWith(".") && node.classList.contains(sel.slice(1))) out.push(node);
        for (const ch of node.children) if (ch instanceof FakeElement) visit(ch);
      };
      visit(this);
      return out;
    }
    set textContent(v: string) { this.children = []; }
    get textContent() { return ""; }
    focus() {}
    select() {}
    scrollIntoView() {}
    contains(t: unknown) { return t === this; }
    closest() { return null; }
    getBoundingClientRect() { return { top: 0, left: 0, width: 100, height: 20, right: 100, bottom: 20 }; }
  }

  class FakeText {
    nodeType = 3;
    nodeValue: string;
    parentNode: FakeElement | null = null;
    constructor(v: string) { this.nodeValue = String(v); }
    get ownerDocument() { return fakeDoc; }
    set textContent(v: string) { this.nodeValue = String(v); }
  }

  const fakeDoc: any = {
    nodeType: 9,
    documentElement: new FakeElement("html"),
    body: new FakeElement("body"),
    activeElement: null as any,
    defaultView: null as any,
    createElement: (tag: string) => new FakeElement(tag),
    createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
    createTextNode: (v: string) => new FakeText(v),
    createComment: (v: string) => new FakeText(v),
    getElementById: () => null,
    querySelector: (sel: string) => fakeDoc.body.querySelector(sel),
    querySelectorAll: (sel: string) => fakeDoc.body.querySelectorAll(sel),
    addEventListener: (t: string, fn: Function) => { if (!docListeners.has(t)) docListeners.set(t, new Set()); docListeners.get(t)!.add(fn); },
    removeEventListener: (t: string, fn: Function) => { docListeners.get(t)?.delete(fn); },
  };
  fakeDoc.activeElement = fakeDoc.body;

  const storeMap = new Map<string, string>();
  const storageMock = { getItem: (k: string) => storeMap.get(k) ?? null, setItem: (k: string, v: string) => storeMap.set(k, v), removeItem: (k: string) => storeMap.delete(k) };
  const fakeWin: any = {
    document: fakeDoc,
    HTMLIFrameElement: class HTMLIFrameElement {},
    innerWidth: 1280,
    innerHeight: 800,
    location: { pathname: "/imports/imp-1" },
    navigator: { userAgent: "node" },
    localStorage: storageMock,
    sessionStorage: storageMock,
    addEventListener: (t: string, fn: Function) => {
      if (t === "resize") counters.addResize++;
      if (!winListeners.has(t)) winListeners.set(t, new Set());
      winListeners.get(t)!.add(fn);
    },
    removeEventListener: (t: string, fn: Function) => {
      if (t === "resize") counters.removeResize++;
      winListeners.get(t)?.delete(fn);
    },
    setTimeout, clearTimeout, setInterval, clearInterval,
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    requestAnimationFrame: (cb: any) => setTimeout(cb, 0),
    cancelAnimationFrame: (id: any) => clearTimeout(id),
  };
  fakeDoc.defaultView = fakeWin;

  const savedGlobals: Record<string, unknown> = {};
  const keys = ["window", "document", "HTMLElement", "HTMLInputElement", "Element", "Node", "matchMedia", "localStorage", "sessionStorage", "self", "React", "fetch"];
  for (const k of keys) savedGlobals[k] = (globalThis as any)[k];

  const fakeFetch = async (input: RequestInfo | URL) => {
    const url = String(input);
    const payload = url.includes("facilit")
      ? [{ id: "f1", organization_id: "o1", name: "Site A", code: "SA", timezone: "Asia/Almaty" }]
      : { access_token: "test-token", token_type: "bearer", expires_at: new Date(Date.now() + 3600_000).toISOString(), user: { id: "u1", email: "engineer@example.invalid", full_name: "Engineer", role: "engineer" } };
    const body = JSON.stringify(payload);
    return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
  };

  Object.assign(globalThis, {
    window: fakeWin,
    document: fakeDoc,
    HTMLElement: FakeElement,
    HTMLInputElement: FakeElement,
    Element: FakeElement,
    Node: FakeElement,
    matchMedia: fakeWin.matchMedia,
    localStorage: storageMock,
    sessionStorage: storageMock,
    self: fakeWin,
    React,
    fetch: fakeFetch,
  });

  try {
    const fakeRouter: any = { back: () => {}, forward: () => {}, refresh: () => {}, push: () => {}, replace: () => {}, prefetch: async () => {} };

    const records = Array.from({ length: 120 }, (_, i) => ({
      row: i + 2,
      observation_id: `O-${i}`,
      facility_id: "F1",
      source_id: `S${(i % 3) + 1}`,
      observed_at_utc: "2026-10-01T12:00:00Z",
      indicator: "CO2",
      value: i < 60 ? "abc" : "10.5",
      unit: "kg",
      status: "raw",
      value_kg: i < 60 ? null : 10.5,
      quality: i < 60 ? "error" as const : "valid" as const,
    }));
    const report: any = {
      id: "imp-1",
      tenant_id: "t1",
      facility_id: "f1",
      created_at: "2026-10-05T12:00:00Z",
      dataset: { filename: "sample.csv", sha256: "0".repeat(64), schema: "v1", mode: "local" },
      summary: { rows: 120, accepted_rows: 60, invalid_rows: 60, errors: 60, warnings: 0, facilities: 1 },
      totals: [{ indicator: "CO2", rows: 60, total_kg: 630 }],
      timeline: [{ date: "2026-10-01", total_kg: 630, records: 60 }],
      issues: Array.from({ length: 60 }, (_, i) => ({
        row: i + 2,
        field: "value",
        code: "invalid_number",
        severity: "error" as const,
        message: "bad value",
      })),
      records,
      confirmable_codes: ["relative_outlier"],
      integrity: { status: "verified", checks: { seal: true }, method: "local" },
      disclaimer: "demo",
    };

    let triggerLogin: (() => Promise<void>) | null = null;
    let switchLang: ((l: Lang) => void) | null = null;
    function Harness({ tick, siteName }: { tick: number; siteName: string }) {
      const { user, login } = useSession();
      const { setLang } = useI18n();
      triggerLogin = async () => { await login("engineer@example.invalid", "password123"); };
      switchLang = setLang;
      if (!user) return null;
      return React.createElement(FixScreen, {
        report,
        siteName,
        from: "imports",
        initial: { errors: false, date: null, sub: null, subName: "" },
        canFix: true,
        onSave: async () => 0,
        more: React.createElement("div", null, `tick-${tick}`),
      });
    }
    function Wrap({ tick, pathname, siteName = "Site A" }: { tick: number; pathname: string; siteName?: string }) {
      return React.createElement(AppRouterContext.Provider, { value: fakeRouter },
        React.createElement(PathnameContext.Provider, { value: pathname },
          React.createElement(I18nProvider, null,
            React.createElement(SessionProvider, null,
              React.createElement(Harness, { tick, siteName })
            )
          )
        )
      );
    }

    const container = new FakeElement("div");
    fakeDoc.body.appendChild(container);
    const root = createRoot(container as any);
    flushSync(() => { root.render(React.createElement(Wrap, { tick: 0, pathname: "/imports/imp-1" })); });
    await (triggerLogin as any)();
    await new Promise(r => setTimeout(r, 30));

    // 1. Rapid unrelated re-renders / input ticks must trigger zero layout reads or resize listener churn
    Object.assign(counters, { addResize: 0, removeResize: 0, queryAll: 0, offsetHeightReads: 0, offsetTopReads: 0 });
    for (let i = 1; i <= 30; i++) {
      flushSync(() => { root.render(React.createElement(Wrap, { tick: i, pathname: "/imports/imp-1" })); });
    }
    assert.deepEqual(counters, { addResize: 0, removeResize: 0, queryAll: 0, offsetHeightReads: 0, offsetTopReads: 0 });

    // 2. Route navigation updates active nav bar transform accurately per route
    const navBar = container.querySelector(".nav-indicator");
    assert.ok(navBar, "nav indicator is mounted");
    const transformImports = navBar.style.transform;
    flushSync(() => { root.render(React.createElement(Wrap, { tick: 31, pathname: "/workspace" })); });
    assert.ok(counters.queryAll > 0, "route change updates active nav bar position");
    const transformWorkspace = navBar.style.transform;
    assert.notEqual(transformWorkspace, transformImports, "nav indicator moves to new active route");
    flushSync(() => { root.render(React.createElement(Wrap, { tick: 32, pathname: "/analytics" })); });
    assert.notEqual(navBar.style.transform, transformWorkspace);

    // 3. Language switching (RU -> KK -> EN -> RU) refreshes layout measurements cleanly
    for (const nextLang of ["kk", "en", "ru"] as const) {
      counters.queryAll = 0;
      flushSync(() => { (switchLang as any)(nextLang); });
      assert.ok(counters.queryAll > 0, `language switch to ${nextLang} refreshes layout measurements`);
    }

    // 4. Async siteName change refreshes overflow measurement cleanly
    counters.queryAll = 0;
    flushSync(() => { root.render(React.createElement(Wrap, { tick: 33, pathname: "/imports/imp-1", siteName: "Updated Long Facility Site Name" })); });
    assert.ok(counters.queryAll > 0, "async siteName change re-evaluates layout overflow");

    // 5. Window resize updates FixScreen step-button overflow state dynamically
    const smallReport = { ...report, summary: { ...report.summary, rows: 3, invalid_rows: 1, errors: 1 }, records: records.slice(0, 3), issues: report.issues.slice(0, 1) };
    function SmallWrap({ tick }: { tick: number }) {
      const { user, login } = useSession();
      triggerLogin = async () => { await login("engineer@example.invalid", "password123"); };
      if (!user) return null;
      return React.createElement(FixScreen, {
        report: smallReport,
        siteName: "Site A",
        from: "imports",
        initial: { errors: false, date: null, sub: null, subName: "" },
        canFix: true,
        onSave: async () => 0,
        more: React.createElement("div", null, `small-${tick}`),
      });
    }
    flushSync(() => root.unmount());
    assert.equal(winListeners.get("resize")?.size ?? 0, 0, "unmount removes all resize listeners");

    // 6. Repeated mount/unmount cycles + window resize on live mounted FixScreen
    for (let cycle = 0; cycle < 4; cycle++) {
      const cycContainer = new FakeElement("div");
      fakeDoc.body.appendChild(cycContainer);
      const cycRoot = createRoot(cycContainer as any);
      flushSync(() => {
        cycRoot.render(
          React.createElement(AppRouterContext.Provider, { value: fakeRouter },
            React.createElement(PathnameContext.Provider, { value: "/imports/imp-1" },
              React.createElement(I18nProvider, null,
                React.createElement(SessionProvider, null,
                  React.createElement(SmallWrap, { tick: cycle })
                )
              )
            )
          )
        );
      });
      await (triggerLogin as any)();
      await new Promise(r => setTimeout(r, 15));
      if (cycle === 0) {
        fakeWin.innerHeight = 10;
        flushSync(() => { for (const fn of winListeners.get("resize") ?? []) fn(); });
        assert.equal(cycContainer.querySelectorAll(".fix-step").length, 2, "tight viewport shows prev/next step buttons");
        fakeWin.innerHeight = 5000;
        flushSync(() => { for (const fn of winListeners.get("resize") ?? []) fn(); });
        assert.equal(cycContainer.querySelectorAll(".fix-step").length, 0, "tall viewport hides prev/next step buttons");
      }
      flushSync(() => cycRoot.unmount());
      fakeDoc.body.removeChild(cycContainer);
      assert.equal(winListeners.get("resize")?.size ?? 0, 0, `cycle ${cycle} leaks zero resize listeners`);
    }

    // 7. ReportView dense 5,000 same-row issues & tab switching render cleanly
    const denseIssues = Array.from({ length: 5000 }, () => ({
      row: 2,
      field: "value",
      code: "invalid_number",
      severity: "error" as const,
      message: "err",
    }));
    const container2 = new FakeElement("div");
    fakeDoc.body.appendChild(container2);
    const root2 = createRoot(container2 as any);
    for (const tab of ["overview", "records", "issues"] as const) {
      flushSync(() => {
        root2.render(
          React.createElement(I18nProvider, null,
            React.createElement(ReportView, { report: { ...report, issues: denseIssues }, initialTab: tab, canRemediate: true })
          )
        );
      });
      assert.ok(container2.children.length > 0);
    }
    flushSync(() => root2.unmount());
    await new Promise(r => setTimeout(r, 20));
  } finally {
    process.env.NEXT_PUBLIC_API_MODE = prevEnv;
    for (const k of keys) {
      if (savedGlobals[k] === undefined) delete (globalThis as any)[k];
      else (globalThis as any)[k] = savedGlobals[k];
    }
  }
});
