/**
 * Click stress: random people press random buttons, type random (often hostile) text and pick random options in the
 * panel, against the live in-process backend, for thousands of presses. Seeded, so a failure replays exactly.
 *
 * After every press: nothing threw, no backend call ended in an internal error, the panel still shows content, and
 * no broken value ("undefined", "NaN", "[object Object]", a raw stack) reached the screen.
 *
 *   STRESS_PRESSES=3000 STRESS_SEED=7 node test/panel.click.stress.test.js
 */
import assert from 'node:assert/strict';
import { buildPreview, DEMO_USERS } from '../scripts/preview-server.mjs';
import { mountLive, all } from './helpers/fakeDom.js';

const PRESSES = Number(process.env.STRESS_PRESSES ?? 400);
const SEED = Number(process.env.STRESS_SEED ?? 20261109);
const PER_PAGE = 25; // presses before the person reloads the panel (or another person opens it)

function rng(seed) { // mulberry32
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const rand = rng(SEED);
const pick = (xs) => xs[Math.floor(rand() * xs.length)];

const TEXTS = [
  '', ' ', 'ok', 'Yes, covered in section 4.', 'Need the pen test first', 'acct-demo-000001', '712020:abc-def',
  '<img src=x onerror=alert(1)>', '"><script>alert(1)</script>', 'javascript:alert(1)', 'https://example.com/report',
  '‮evil‬', 'zero​width', '😀🚀 release', '中文的理由', 'a'.repeat(5000), '{"decision":"approve"}',
  '-1', '0', '99999999999', '1e309', '2026-13-45', '../../etc/passwd', '%2e%2e/%2e%2e', '@[admin] please',
];
const BROKEN = /\bundefined\b|\bNaN\b|\[object Object\]|at file:\/\/|TypeError|ReferenceError/;

const pv = buildPreview();
await pv.ready;
const users = Object.keys(DEMO_USERS);

let unhandled = null;
process.on('unhandledRejection', (e) => { unhandled ??= e; });
process.on('uncaughtException', (e) => { unhandled ??= e; });

// The backend logs expected refusals and preview-only lookups loudly; keep the run readable and only count them.
const origErr = console.error; const origWarn = console.warn; const origLog = console.log;
let quiet = 0;
console.error = () => { quiet += 1; }; console.warn = () => { quiet += 1; };
console.log = (...a) => { if (String(a[0] ?? '').startsWith('INFO')) return; origLog(...a); };

const stats = { presses: 0, calls: 0, refused: 0, pages: 0, labels: new Set(), codes: {}, by: {} };
let page = null;
let pressesOnPage = 0;
try {
  while (stats.presses < PRESSES) {
    if (!page || pressesOnPage >= PER_PAGE) {
      page = await mountLive({ user: pick(users), pv, width: pick([360, 700, 1000, 1400]) });
      pressesOnPage = 0;
      stats.pages += 1;
    }
    // fill some fields and choices first, the way a hurried person would
    for (const el of all(page.root, 'input').concat(all(page.root, 'textarea'))) {
      if (rand() < 0.35) {
        if (el.attrs?.type === 'checkbox') el.checked = rand() < 0.5;
        else el.value = pick(TEXTS);
      }
    }
    for (const sel of all(page.root, 'select')) {
      if (rand() < 0.3 && sel.kids.length) { const v = pick(sel.kids).value; for (const o of sel.kids) o.selected = o.value === v; if (sel.listeners?.change) await page.change(sel, v); }
    }
    const buttons = page.buttons().filter((b) => b.textContent.trim());
    if (!buttons.length) { page = null; continue; }
    const b = pick(buttons);
    const label = b.textContent.trim();
    const nth = buttons.filter((x) => x.textContent.trim() === label).indexOf(b);
    const where = `press ${stats.presses + 1} (seed ${SEED}) as ${page.user}: "${label}"`;
    let calls;
    try {
      calls = await page.click(label, { nth: Math.max(0, nth) });
    } catch (e) {
      throw new Error(`${where} threw: ${e?.stack ?? e}`);
    }
    stats.presses += 1; pressesOnPage += 1; stats.labels.add(label);
    for (const c of calls) {
      stats.calls += 1;
      const code = c.res?.error?.code;
      if (code) { stats.refused += 1; stats.codes[code] = (stats.codes[code] ?? 0) + 1; const k = `${code} ${page.user} "${label}"`; stats.by[k] = (stats.by[k] ?? 0) + 1; }
      assert.notEqual(code, 'E_INTERNAL', `${where}: ${c.name} ended in an internal error: ${JSON.stringify(c.res).slice(0, 300)}`);
    }
    const text = page.root.textContent;
    assert.ok(text.trim().length > 0, `${where}: the panel went blank`);
    const bad = text.match(BROKEN);
    assert.ok(!bad, `${where}: broken value on screen "${bad?.[0]}" near: ${text.slice(Math.max(0, (bad?.index ?? 0) - 80), (bad?.index ?? 0) + 80)}`);
    const toast = page.toast();
    if (toast) assert.ok(!BROKEN.test(toast), `${where}: broken toast: ${toast.slice(0, 200)}`);
    if (unhandled) throw new Error(`${where}: unhandled error: ${unhandled?.stack ?? unhandled}`);
  }
} finally {
  console.error = origErr; console.warn = origWarn; console.log = origLog;
}

console.log(`  ok 1 ${stats.presses} presses on ${stats.pages} panel loads (${stats.labels.size} different buttons, ${stats.calls} backend calls, ${stats.refused} refused cleanly): nothing threw, no internal error, nothing broken on screen`);
console.log(`     refusals by code: ${Object.entries(stats.codes).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}; backend log lines muted: ${quiet}`);
if (process.env.STRESS_DETAIL) for (const [k, v] of Object.entries(stats.by).sort((a, b) => b[1] - a[1])) console.log(`     ${v}× ${k}`);
console.log('PASS panel.click.stress.test.js');
process.exit(0);
