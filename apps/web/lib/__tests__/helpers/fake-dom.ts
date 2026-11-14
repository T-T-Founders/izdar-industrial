// A minimal DOM for rendering the web components with react-dom/client under node:test (no browser dependency).
// It keeps text, answers the selectors the components use (counting each), and lays siblings out 48 px apart,
// so a test can read what a screen shows, call the handlers React attached, and follow the layout effects.
import { createRequire } from "node:module";
import React, { type ReactElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { I18nProvider, useI18n, type Lang } from "../../i18n";
import { SessionProvider, useSession } from "../../session";

const req = createRequire(import.meta.url);
const { AppRouterContext } = req("next/dist/shared/lib/app-router-context.shared-runtime");
const { PathnameContext } = req("next/dist/shared/lib/hooks-client-context.shared-runtime");

type Listener = (...args: unknown[]) => void;
interface Simple { tag?: string; classes: string[]; attrs: [string, string | null][] }

// "tag", ".class", "[attr]", "[attr=\"value\"]" and comma lists: every selector the components pass. Anything else
// throws, so a selector this DOM cannot answer fails the test instead of silently matching nothing.
function parse(selector: string): Simple[] {
  return selector.split(",").map(part => {
    const text = part.trim(), simple: Simple = { classes: [], attrs: [] }, token = /^([a-z][a-z0-9]*)|\.([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]/gi;
    let match: RegExpExecArray | null, at = 0;
    while ((match = token.exec(text))) {
      if (match.index !== at) break;
      at = token.lastIndex;
      if (match[1]) simple.tag = match[1].toUpperCase(); else if (match[2]) simple.classes.push(match[2]); else simple.attrs.push([match[3], match[4] ?? null]);
    }
    if (!text || at !== text.length) throw new Error("fake-dom: unsupported selector " + selector);
    return simple;
  });
}

export class FakeText {
  nodeType = 3;
  parentNode: FakeElement | null = null;
  constructor(public nodeValue: string) {}
  get ownerDocument() { return current().document; }
  get textContent() { return this.nodeValue; }
  set textContent(value: string) { this.nodeValue = String(value); }
}

export class FakeElement {
  nodeType = 1;
  tagName: string;
  childNodes: (FakeElement | FakeText)[] = [];
  parentNode: FakeElement | null = null;
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  attributes = new Map<string, string>();
  className = "";
  id = "";
  tabIndex = 0;
  value = "";
  checked = false;
  selected = false;
  disabled = false;
  constructor(tag: string) { this.tagName = tag.toUpperCase(); }
  get ownerDocument() { return current().document; }
  get children() { return this.childNodes.filter((node): node is FakeElement => node instanceof FakeElement); }
  get options() { return this.children.filter(node => node.tagName === "OPTION"); }
  get firstChild() { return this.childNodes[0] ?? null; }
  get lastChild() { return this.childNodes[this.childNodes.length - 1] ?? null; }
  get nextSibling() { const list = this.parentNode?.childNodes ?? []; return list[list.indexOf(this) + 1] ?? null; }
  get previousElementSibling() { const list = this.parentNode?.children ?? []; return list[list.indexOf(this) - 1] ?? null; }
  get classList() {
    const names = () => this.className.split(/\s+/).filter(Boolean), write = (list: string[]) => { this.className = list.join(" "); };
    const api = {
      contains: (name: string) => names().includes(name),
      add: (...add: string[]) => write([...new Set([...names(), ...add])]),
      remove: (...drop: string[]) => write(names().filter(name => !drop.includes(name))),
      toggle: (name: string, force?: boolean) => { const on = force ?? !names().includes(name); if (on) api.add(name); else api.remove(name); return on; },
    };
    return api;
  }
  // Layout: every element is 36 px high and sits 48 px below its previous element sibling.
  get offsetHeight() { return 36; }
  get offsetWidth() { return 120; }
  get offsetTop() { return this.parentNode ? this.parentNode.children.indexOf(this) * 48 : 0; }
  get offsetParent() { return null; }
  get textContent(): string { return this.childNodes.map(node => node.textContent).join(""); }
  set textContent(value: string) { for (const node of this.childNodes) node.parentNode = null; this.childNodes = []; if (value !== "") this.appendChild(new FakeText(String(value))); }
  appendChild<T extends FakeElement | FakeText>(node: T) { return this.insertBefore(node, null); }
  insertBefore<T extends FakeElement | FakeText>(node: T, before: FakeElement | FakeText | null) {
    node.parentNode?.removeChild(node);
    node.parentNode = this;
    const at = before ? this.childNodes.indexOf(before) : -1;
    if (at >= 0) this.childNodes.splice(at, 0, node); else this.childNodes.push(node);
    return node;
  }
  removeChild<T extends FakeElement | FakeText>(node: T) {
    const at = this.childNodes.indexOf(node);
    if (at >= 0) this.childNodes.splice(at, 1);
    node.parentNode = null;
    return node;
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, String(value));
    if (name === "id") this.id = String(value);
    if (name === "class") this.className = String(value);
    if (name.startsWith("data-")) this.dataset[name.slice(5).replace(/-([a-z])/g, (_all, letter: string) => letter.toUpperCase())] = String(value);
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
    if (name === "id") this.id = "";
    if (name === "class") this.className = "";
    if (name.startsWith("data-")) delete this.dataset[name.slice(5).replace(/-([a-z])/g, (_all, letter: string) => letter.toUpperCase())];
  }
  getAttribute(name: string) { return name === "class" ? this.className || null : this.attributes.get(name) ?? null; }
  hasAttribute(name: string) { return this.attributes.has(name); }
  matches(selector: string) {
    return parse(selector).some(simple => (!simple.tag || simple.tag === this.tagName) && simple.classes.every(name => this.classList.contains(name)) &&
      simple.attrs.every(([name, value]) => this.attributes.has(name) && (value === null || this.attributes.get(name) === value)));
  }
  /** Descendants matching the selector, in document order (not counted: for the test's own reading). */
  find(selector: string): FakeElement[] {
    parse(selector);
    const found: FakeElement[] = [], visit = (node: FakeElement) => { for (const child of node.children) { if (child.matches(selector)) found.push(child); visit(child); } };
    visit(this);
    return found;
  }
  querySelectorAll(selector: string): FakeElement[] {
    const dom = current();
    dom.queries.set(selector, (dom.queries.get(selector) ?? 0) + 1);
    return this.find(selector);
  }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null; }
  contains(node: unknown): boolean { return node === this || this.children.some(child => child.contains(node)); }
  closest() { return null; }
  addEventListener() {}
  removeEventListener() {}
  focus() { current().document.activeElement = this; }
  select() {}
  scrollIntoView() {}
  getBoundingClientRect() { return { top: 0, left: 0, width: 100, height: 20, right: 100, bottom: 20 }; }
}

interface Dom {
  document: { nodeType: number; documentElement: FakeElement; body: FakeElement; activeElement: FakeElement; defaultView: unknown } & Record<string, unknown>;
  window: Record<string, unknown> & { innerHeight: number };
  queries: Map<string, number>;
  listeners: Map<string, Set<Listener>>;
}
let installed: Dom | null = null;
function current(): Dom { if (!installed) throw new Error("fake-dom: not installed"); return installed; }

const GLOBALS = ["window", "document", "HTMLElement", "HTMLInputElement", "Element", "Node", "matchMedia", "localStorage", "sessionStorage", "self", "React", "fetch"];

/** Number of querySelector/querySelectorAll calls the components made with exactly this selector since resetQueries(). */
export const queried = (selector: string) => current().queries.get(selector) ?? 0;
export const resetQueries = () => current().queries.clear();
export const setInnerHeight = (height: number) => { current().window.innerHeight = height; };
export const listenerCount = (type: string) => current().listeners.get(type)?.size ?? 0;
export const fire = (type: string) => flushSync(() => { for (const listener of [...(current().listeners.get(type) ?? [])]) listener(); });
/** The props React keeps on a host node: its handlers can be called as the browser would call them. */
export function reactProps(node: FakeElement): Record<string, (...args: unknown[]) => unknown> {
  const key = Object.keys(node).find(name => name.startsWith("__reactProps$"));
  if (!key) throw new Error("fake-dom: not a node React rendered");
  return (node as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>)[key];
}
export const click = (node: FakeElement) => flushSync(() => { reactProps(node).onClick({ currentTarget: node, target: node, preventDefault() {} }); });
export const setChecked = (node: FakeElement, checked: boolean) => flushSync(() => { reactProps(node).onChange({ currentTarget: node, target: { checked } }); });

/** Runs `body` with the fake DOM in place of the globals React and the components read, then restores them. */
export async function withDom(body: () => Promise<void>): Promise<void> {
  const saved = new Map(GLOBALS.map(name => [name, (globalThis as Record<string, unknown>)[name]] as const));
  const mode = process.env.NEXT_PUBLIC_API_MODE;
  process.env.NEXT_PUBLIC_API_MODE = "mock";
  const storage = new Map<string, string>(), listeners = new Map<string, Set<Listener>>(), documentListeners = new Map<string, Set<Listener>>();
  const storageApi = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value); }, removeItem: (key: string) => { storage.delete(key); } };
  const listen = (map: Map<string, Set<Listener>>) => ({
    addEventListener: (type: string, listener: Listener) => { if (!map.has(type)) map.set(type, new Set()); map.get(type)!.add(listener); },
    removeEventListener: (type: string, listener: Listener) => { map.get(type)?.delete(listener); },
  });
  const dom = { queries: new Map<string, number>(), listeners } as Dom;
  installed = dom;
  const body_ = new FakeElement("body");
  dom.document = {
    nodeType: 9, documentElement: new FakeElement("html"), body: body_, activeElement: body_, defaultView: null,
    createElement: (tag: string) => new FakeElement(tag), createElementNS: (_namespace: string, tag: string) => new FakeElement(tag),
    createTextNode: (text: string) => new FakeText(String(text)), createComment: (text: string) => new FakeText(String(text)),
    getElementById: (id: string) => { let hit: FakeElement | null = null; const visit = (node: FakeElement) => { for (const child of node.children) { if (!hit && child.id === id) hit = child; visit(child); } }; visit(body_); return hit; },
    querySelector: (selector: string) => body_.querySelector(selector), querySelectorAll: (selector: string) => body_.querySelectorAll(selector),
    ...listen(documentListeners),
  };
  const matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  dom.window = {
    document: dom.document, HTMLIFrameElement: class HTMLIFrameElement {}, innerWidth: 1280, innerHeight: 800, location: { pathname: "/" }, navigator: { userAgent: "node" },
    localStorage: storageApi, sessionStorage: storageApi, ...listen(listeners), setTimeout, clearTimeout, setInterval, clearInterval, matchMedia,
    requestAnimationFrame: (callback: () => void) => setTimeout(callback, 0), cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
  };
  dom.document.defaultView = dom.window;
  const user = { id: "u1", email: "engineer@example.invalid", full_name: "Engineer", role: "engineer" };
  const fetch = async (input: unknown) => new Response(JSON.stringify(String(input).includes("facilit")
    ? [{ id: "f1", organization_id: "o1", name: "Site A", code: "SA", timezone: "Asia/Almaty" }]
    : { access_token: "test-token", token_type: "bearer", expires_at: new Date(Date.now() + 3600_000).toISOString(), user }), { status: 200, headers: { "content-type": "application/json" } });
  Object.assign(globalThis, { window: dom.window, document: dom.document, HTMLElement: FakeElement, HTMLInputElement: FakeElement, Element: FakeElement, Node: FakeElement,
    matchMedia, localStorage: storageApi, sessionStorage: storageApi, self: dom.window, React, fetch });
  try { await body(); }
  finally {
    // React flushes passive effects and Next starts its link prefetch after the last render: both read `window`,
    // so they are left to finish against this DOM before the globals go back.
    for (let turn = 0; turn < 3; turn++) { await new Promise(resolve => setTimeout(resolve, 5)); await new Promise(resolve => setImmediate(resolve)); }
    installed = null;
    if (mode === undefined) delete process.env.NEXT_PUBLIC_API_MODE; else process.env.NEXT_PUBLIC_API_MODE = mode;
    for (const [name, value] of saved) { if (value === undefined) delete (globalThis as Record<string, unknown>)[name]; else (globalThis as Record<string, unknown>)[name] = value; }
  }
}

export interface Screen {
  container: FakeElement;
  /** Renders (or re-renders) the screen at a route, as a parent page would after its own state changed. */
  render(node: ReactElement, pathname?: string): void;
  /** Signs the synthetic engineer in (the session provider has no user until then). */
  login(): Promise<void>;
  setLang(lang: Lang): void;
  all(selector: string): FakeElement[];
  unmount(): void;
}

/** A root under the session, language and router providers the pages give their screens. */
export function mount(): Screen {
  const dom = current(), container = dom.document.body.appendChild(new FakeElement("div")), root = createRoot(container as unknown as Element);
  const router = { back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch: async () => {} };
  let login: (() => Promise<unknown>) | null = null, setLang: ((lang: Lang) => void) | null = null;
  function Probe() {
    const session = useSession(), i18n = useI18n();
    login = () => session.login("engineer@example.invalid", "password123");
    setLang = i18n.setLang;
    return null;
  }
  return {
    container,
    render(node, pathname = "/imports/imp-1") {
      flushSync(() => root.render(React.createElement(AppRouterContext.Provider, { value: router },
        React.createElement(PathnameContext.Provider, { value: pathname },
          React.createElement(I18nProvider, null, React.createElement(SessionProvider, null, React.createElement(Probe), node))))));
    },
    async login() { await login!(); await new Promise(resolve => setTimeout(resolve, 30)); flushSync(() => {}); },
    setLang(lang) { flushSync(() => setLang!(lang)); },
    all: selector => container.find(selector),
    unmount() { flushSync(() => root.unmount()); dom.document.body.removeChild(container); },
  };
}
