/**
 * Minimal fake DOM so the panel's real script can run under Node, plus helpers to read what it drew.
 * Used by the render tests and the Gantt geometry tests. It does not do layout.
 */
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { previewPage } from '../../scripts/preview-page.mjs';
import { DEMO_USERS } from '../../scripts/preview-server.mjs';

export class N {
  constructor(tag) { this.nodeType = 1; this.style = {}; this.tag = tag; this.attrs = {}; this.kids = []; this.className = ''; this.listeners = {}; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  removeAttribute(k) { delete this.attrs[k]; }
  append(...xs) { for (const x of xs) this.kids.push(typeof x === 'string' ? { nodeType: 3, text: x } : x); }
  replaceChildren(...xs) { this.kids = []; this.append(...xs); }
  addEventListener(t, f) { (this.listeners[t] ??= []).push(f); }
  get textContent() { return this.kids.map((k) => (k.text !== undefined ? k.text : k.textContent)).join(' '); }
  set textContent(v) { this.kids = [{ nodeType: 3, text: String(v) }]; }
  getAttribute(k) { return this.attrs[k] ?? null; }
  get firstChild() { return this.kids[0] ?? null; }
  get checked() { return this._checked ?? this.attrs.checked !== undefined; }
  set checked(v) { this._checked = Boolean(v); }
  get selected() { return this._selected ?? this.attrs.selected !== undefined; }
  set selected(v) { this._selected = Boolean(v); }
  get options() { return this.kids.filter((k) => k.tag === 'option'); }
  get selectedOptions() { return this.kids.filter((k) => k.tag === 'option' && k.selected); }
  get value() {
    if (this._value !== undefined && this.tag !== 'option') return this._value;
    if (this.tag === 'option') return this._value ?? this.textContent;
    if (this.tag === 'select') { const o = this.kids.find((k) => k.tag === 'option' && k.selected) ?? this.kids.find((k) => k.tag === 'option'); return o?.value ?? ''; }
    return this._value ?? '';
  }
  set value(v) { this._value = v; }
  focus() { N.active = this; }
  click() { if (this.tag === 'a' && this.attrs.download) N.downloads.push([this.attrs.download, N.blob]); }
  remove() {}
  contains(x) { return x === this || this.kids.some((k) => k.contains?.(x)); }
  get tagName() { return this.tag.toUpperCase(); }
}
N.active = null;
N.downloads = [];
const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const ser = (n) => (n.text !== undefined ? esc(n.text) : `<${n.tag}${n.className ? ` class="${n.className}"` : ''}>${n.kids.map(ser).join('')}</${n.tag}>`);
const findById = (n, id) => { if (n.attrs?.id === id) return n; for (const k of n.kids ?? []) { const f = findById(k, id); if (f) return f; } return null; };
export const all = (n, tag, out = []) => { if (n.tag === tag) out.push(n); for (const k of n.kids ?? []) all(k, tag, out); return out; };

export async function mount({ user, tab, theme, width, snapshot }) {
  N.active = null;
  const html = await previewPage({ snapshot: { ...snapshot, defaultUser: user, defaultTab: tab, defaultTheme: theme } });
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.equal(scripts.length, 1, 'the preview page has exactly one inline script');
  const root = new N('div');
  const body = new N('body');
  if (width) root.clientWidth = width;
  const doc = {
    createElement: (t) => new N(t), createElementNS: (_n, t) => new N(t), createTextNode: (t) => ({ nodeType: 3, text: String(t) }),
    documentElement: new N('html'), body,
    getElementById: (id) => (id === 'app' ? root : findById(root, id) ?? findById(body, id)), hidden: false, get activeElement() { return N.active; },
  };
  const win = { scrollY: 0, scrollTo() {} };
  const ctx = vm.createContext({ document: doc, window: win, location: { search: `?preview=1&as=${user}${tab ? `&tab=${tab}` : ''}` }, URLSearchParams, setTimeout: (f, ms) => { const t = setTimeout(f, ms); t.unref?.(); return t; }, clearTimeout, setInterval: () => 0, console, confirm: () => true, Date, JSON, Math, Object, Array, Set, Promise, fetch: () => { throw new Error('fetch must not be used in a snapshot'); } });
  vm.runInContext(scripts[0], ctx);
  await new Promise((r) => setTimeout(r, 30));
  root.mode = doc.documentElement.attrs['data-color-mode'];
  return root;
}


/**
 * A page wired to a live in-process backend, for click-through tests. Every backend call is logged in `calls`.
 * `invoke` here is what @forge/bridge's invoke is in Jira.
 */
export async function mountLive({ user, pv, width = 1000, ctxExtra = {}, startExtra = '' }) {
  N.active = null;
  const { panelSource } = await import('../../scripts/preview-page.mjs');
  const code = await panelSource();
  const root = new N('div');
  const body = new N('body');
  root.clientWidth = width;
  const calls = [];
  const invoke = async (name, payload = {}) => {
    const res = await pv.ui(name, payload, user);
    calls.push({ name, payload, ok: res?.ok !== false, res });
    return res;
  };
  const doc = {
    createElement: (t) => new N(t), createElementNS: (_n, t) => new N(t), createTextNode: (t) => ({ nodeType: 3, text: String(t) }),
    documentElement: new N('html'), body, hidden: false, get activeElement() { return N.active; },
    getElementById: (id) => (id === 'app' ? root : findById(root, id) ?? findById(body, id)),
    listeners: {}, addEventListener(t, f) { (this.listeners[t] ??= []).push(f); },
  };
  const ctx = vm.createContext({
    ...ctxExtra,
    document: doc, window: { scrollY: 0, scrollTo() {} }, location: { search: '' }, URLSearchParams,
    setTimeout: (f, ms) => { const t = setTimeout(f, ms); t.unref?.(); return t; }, clearTimeout, setInterval: () => 0,
    console, confirm: () => true, Date, JSON, Math, Object, Array, Set, Promise,
    // A download is kept here instead of saved: N.downloads holds [file name, text] (the meeting minutes).
    Blob: class { constructor(parts) { this.text = parts.join(''); } },
    URL: { createObjectURL: (b) => { N.blob = b.text; return 'blob:test'; }, revokeObjectURL() {} },
    __invoke: invoke, __users: Object.fromEntries(Object.entries(DEMO_USERS).map(([k, v]) => [k, v.label])),
  });
  vm.runInContext(`${code}\nstart({ invoke: __invoke, preview: { users: __users, get: () => 'x', set() {}, frozen: true }${startExtra} });`, ctx);
  await settle();
  const page = {
    root, body, calls, user, doc,
    /** Fire a document event (visibilitychange, keydown, ...) and wait for the panel to settle. */
    async fire(type) { await Promise.all((doc.listeners[type] ?? []).map((f) => f({ type }))); await settle(); },
    async refresh() { await settle(); },
    buttons: () => all(root, 'button'),
    toast: () => { const t = findById(body, 'toast'); return t && !t.hidden ? t.textContent : null; },
    /** Press a button by its visible text. Waits for the backend and the re-render. */
    async click(label, { nth = 0, where = root } = {}) {
      // Older tests walk the manual flow: the two flow-optimisation boxes ("Approve automatically", "Also send … timing")
      // are unticked unless the page asks to keep the panel's defaults (page.keepFlow, test/panel.flow.test.js).
      if (!page.keepFlow) for (const l of all(root, 'label')) if (/Approve automatically|Also send/.test(l.textContent) && l.firstChild?.tag === 'input') l.firstChild.checked = false;
      const matches = all(where, 'button').filter((b) => b.textContent.trim() === label);
      assert.ok(matches.length > nth, `no button "${label}" (found: ${all(root, 'button').map((b) => b.textContent.trim()).join(' | ')})`);
      const before = calls.length;
      await Promise.all((matches[nth].listeners.click ?? []).map((f) => f({ preventDefault() {} })));
      await settle();
      return calls.slice(before);
    },
    async change(el, value) {
      el.value = value;
      await Promise.all((el.listeners.change ?? []).map((f) => f({ target: el })));
      await settle();
    },
  };
  return page;
}

const settle = () => new Promise((r) => setTimeout(r, 25));
