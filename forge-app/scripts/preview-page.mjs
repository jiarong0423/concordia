/**
 * Self-contained page for offline preview, snapshots and tests: the shell, the real panel.js inlined,
 * and a stand-in for the backend call. The Forge build (build-ui.mjs) does NOT use this file.
 */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../static/ui/src');

export async function panelSource() {
  const code = await readFile(path.join(src, 'panel.js'), 'utf8');
  return code.replace(/^export (function|const) /gm, '$1 ');
}

/**
 * @param {object} [opts]
 * @param {{users: object, responses: object, defaultUser?: string, defaultTab?: string}} [opts.snapshot] frozen backend responses
 *   (otherwise the page calls /api/invoke on the preview server)
 * @param {number} [opts.delaySeconds] wait this long before each answer (?delay= overrides)
 * @param {boolean} [opts.flags] show stand-ins for Jira's flags instead of the panel's own message box (?flags=0|1)
 */
export async function previewPage({ snapshot, delaySeconds = 0, flags = false } = {}) {
  const css = await readFile(path.join(src, 'styles.css'), 'utf8');
  const shell = (await readFile(path.join(src, 'index.html'), 'utf8')).replace('<link rel="stylesheet" href="./styles.css">', `<style>${css}</style>`);
  const code = await panelSource();
  const boot = `
  const params = new URLSearchParams(location.search);
  const SNAP = ${snapshot ? JSON.stringify(snapshot).replace(/</g, '\\u003c') : 'null'};
  let as = params.get('as') || SNAP?.defaultUser || 'visitor';
  const asked = Number(params.get('delay') ?? ${Number(delaySeconds) || 0});
  const waitMs = 1000 * Math.min(60, Math.max(0, Number.isFinite(asked) ? asked : 0));
  // Stand-in for Jira's flags (static/ui/src/main.js): bottom left, stacked; a success one leaves after about 8 s (assumed,
  // Jira's own timing), a failure stays until closed, a "still working" one stays until the panel closes it.
  const standInFlag = (message, error, info) => {
    let stack = document.getElementById('preview-flags');
    if (!stack) { stack = document.createElement('div'); stack.id = 'preview-flags'; stack.setAttribute('style', 'position:fixed;left:16px;bottom:16px;z-index:50;display:flex;flex-direction:column;gap:8px;width:min(360px,calc(100vw - 32px))'); document.body.append(stack); }
    const flag = document.createElement('div');
    flag.setAttribute('role', error ? 'alert' : 'status');
    flag.setAttribute('style', 'display:flex;gap:12px;align-items:flex-start;padding:12px 16px;border-radius:4px;box-shadow:0 8px 16px rgba(9,30,66,.25);font:14px/1.4 system-ui;color:#fff;background:' + (error ? '#ae2a19' : info ? '#0c66e4' : '#216e4e'));
    const text = document.createElement('span'); text.textContent = message; text.setAttribute('style', 'flex:1');
    const shut = document.createElement('button'); shut.textContent = '✕'; shut.setAttribute('aria-label', 'Close'); shut.setAttribute('style', 'background:none;border:0;color:inherit;cursor:pointer;min-height:0;padding:0');
    shut.addEventListener('click', () => flag.remove());
    flag.append(text, shut); stack.append(flag);
    if (!error && !info) setTimeout(() => flag.remove(), 8000);
    return { close: async () => flag.remove() };
  };
  const notify = (params.get('flags') ?? '${flags ? '1' : '0'}') === '1' ? standInFlag : null;
  const invoke = async (name, payload) => {
    if (waitMs && !SNAP) await new Promise((r) => setTimeout(r, name === 'getBoardVersion' ? Math.min(waitMs, 500) : waitMs));
    if (SNAP) return SNAP.responses[as]?.[name] ?? { ok: true, message: 'Snapshot only: this action was not executed.' };
    const issue = params.get('issue');
    const r = await fetch('/api/invoke?as=' + encodeURIComponent(as) + (issue ? '&issue=' + encodeURIComponent(issue) : ''), { method: 'POST', body: JSON.stringify({ call: name, payload }) });
    return r.json();
  };
  (async () => {
    const users = SNAP ? SNAP.users : await (await fetch('/api/users')).json();
    // Another issue's release opens the preview on that issue, as Jira would.
    const openIssue = SNAP ? null : (key) => { const q = new URLSearchParams(location.search); q.set('preview', '1'); q.set('as', as); q.set('issue', key); q.delete('tab'); location.search = q.toString(); };
    start({ invoke, openIssue, notify, appRef: () => Promise.resolve('ari:cloud:ecosystem::extension/00000000-0000-0000-0000-000000000000/preview/static/concordia-issue-panel'), preview: { users, get: () => as, set: (u) => { as = u; }, frozen: Boolean(SNAP), defaultTab: SNAP?.defaultTab, theme: SNAP?.defaultTheme } });
  })();`;
  return shell.replace('<script src="./main.js"></script>', `<script>\n${code}\n${boot}\n</script>`);
}
