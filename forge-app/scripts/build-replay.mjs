/**
 * Builds the replay page: one self-contained HTML file that plays one video's way through five sign-offs.
 *   node scripts/build-replay.mjs [outFile]      default: ../docs/replay/index.html
 *
 * The middle of the page is the real panel (static/ui/src/panel.js) showing boards recorded by record-replay.mjs.
 * Drawn for this page, and labelled so on it: the two lanes at the top, the issue header and Jira's answer box.
 * The page loads nothing from the network and sends nothing.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { recordReplay } from './record-replay.mjs';
import { previewPage } from './preview-page.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
/** JSON that is safe inside a script element (JSON may carry any line separator since ES2019; only "<" can end the element). */
const inScript = (v) => JSON.stringify(v).replace(/</g, '\\u003c');

/** Before the panel runs: its clock stands at the recorded moment, its times read in UTC for every
 *  viewer (the steps beside it do too), and it finds no board kept from another scene. */
const SHIM = `<script>(() => {
  const T = __REPLAY_NOW__, R = Date, t0 = R.now();
  const now = () => T + (R.now() - t0);
  const inUtc = (o) => ({ timeZone: 'UTC', ...o });
  window.Date = class extends R {
    constructor(...a) { if (a.length) super(...a); else super(now()); }
    static now() { return now(); }
    toLocaleString(l, o) { return super.toLocaleString(l, inUtc(o)); }
    toLocaleDateString(l, o) { return super.toLocaleDateString(l, inUtc(o)); }
    toLocaleTimeString(l, o) { return super.toLocaleTimeString(l, inUtc(o)); }
    getFullYear() { return this.getUTCFullYear(); } getMonth() { return this.getUTCMonth(); } getDate() { return this.getUTCDate(); }
    setHours(...a) { return this.setUTCHours(...a); } setMinutes(...a) { return this.setUTCMinutes(...a); }
  };
  for (const k of ['localStorage', 'sessionStorage']) { const m = new Map(); Object.defineProperty(window, k, { value: { getItem: (x) => m.get(x) ?? null, setItem: (x, v) => { m.set(x, String(v)); }, removeItem: (x) => { m.delete(x); }, clear: () => m.clear(), key: () => null, length: 0 } }); }
})();</script>`;

export async function replayPage() {
  const rec = await recordReplay();
  const marker = '__REPLAY_SNAPSHOT__';
  let panel = await previewPage({ snapshot: marker });
  if (panel.split(JSON.stringify(marker)).length !== 2) throw new Error('replay: the panel page has no single place for the recorded boards');
  panel = panel.replace('<script>', () => `${SHIM}\n<script>`);
  // The same answers are used by several scenes: each different one is stored once.
  const pool = []; const seen = new Map();
  const keep = (v) => { const s = JSON.stringify(v); if (!seen.has(s)) { seen.set(s, pool.length); pool.push(v); } return seen.get(s); };
  const scenes = rec.scenes.map(({ responses, ...s }) => ({ ...s, reads: Object.fromEntries(Object.entries(responses).filter(([, v]) => !v?.error).map(([k, v]) => [k, keep(v)])) }));
  const html = await readFile(path.join(here, 'replay-page.html'), 'utf8');
  const put = (text, name, value) => { if (text.split(name).length !== 2) throw new Error(`replay: ${name} must stand once in replay-page.html`); return text.replace(name, () => value); };
  return put(put(html, '/*REPLAY_DATA*/null', inScript({ ...rec, scenes, pool })), '/*REPLAY_PANEL*/null', inScript(panel));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = path.resolve(process.argv[2] ?? path.join(here, '../../docs/replay/index.html'));
  const page = await replayPage();
  await mkdir(path.dirname(out), { recursive: true });
  await writeFile(out, page);
  console.log(`replay written: ${out} (${Math.round(page.length / 1024)} KB)`);
}
