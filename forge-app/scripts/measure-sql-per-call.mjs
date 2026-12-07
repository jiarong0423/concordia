/**
 * How many Forge SQL statements each panel press and MCP call costs, measured on the "like the site" preview
 * (ForgeSqlRepo over SQLite, the same repository code as production). Walks the shoot flow: Try sample, every role's
 * draft, MCP seat + strict check + evidence + verified draft, Confirm approval, Got it + approve at step 2, send back
 * at step 3. For each call it prints the statement count and the statements read more than once with the same
 * parameters (the waste a per-call read cache removes).
 *
 *   node --no-warnings scripts/measure-sql-per-call.mjs [--latency 300] [--json out.json] [--label before]
 *
 * Recipe for a number you may quote (the figures in the commit messages):
 * always with --latency 300. Without it the statements of concurrent reads interleave a little differently on every run
 * (totals of 794 to 798 were seen on one tree, and equal totals can hide different per-call counts), so a run without
 * latency, or with a small --latency (806 to 808 at 1 ms on one tree), is only a quick look. With --latency 300 the same tree gives the same statement counts every time: 807
 * statements / 51 repeated reads on commit e6a8245 and later, 803 / 51 with the cache but without the read-ahead
 * (fc2649f), 913 / 161 on production 2.3.0 (f2ecf9a). This script does not exist at f2ecf9a, so the "before" figure needs
 * that source tree with THIS file and measure-label.mjs copied into it:
 *   git archive f2ecf9a | tar -x -C <dir>; cp forge-app/scripts/measure-sql-per-call.mjs forge-app/scripts/measure-label.mjs <dir>/forge-app/scripts/
 *   cd <dir>/forge-app && ln -s <repo>/forge-app/node_modules node_modules && node --no-warnings scripts/measure-sql-per-call.mjs --latency 300
 * The first output line names the source that was measured and whether the run is reproducible (only from --latency 300 up, see measure-label.mjs).
 *
 * Exit 1 when the flow breaks (a press is missing or a call returns an error), so a broken run is never read as a result.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { execFileSync } from 'node:child_process';
import { realpathSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildPreview } from './preview-server.mjs';
import { reproducibleNote } from './measure-label.mjs';
import { mountLive, all } from '../test/helpers/fakeDom.js';

const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const out = console.log.bind(console);
console.log = () => {}; console.warn = () => {}; console.info = () => {};

// --latency N: wait N ms before each statement, like a Forge SQL round trip (Forge's own logs of 2026-12-05: about 230-370 ms each, signOff 227, getBoard 370).
const LATENCY = Number(arg('--latency') ?? 0);
/** The commit this run measured, or a plain statement that it is not a checkout of its own (an archive copy has no history of its own). */
const gitHead = () => {
  try {
    const root = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
    const git = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (realpathSync(git('rev-parse', '--show-toplevel')) !== root) return 'not a checkout of its own (archive copy)';
    return `${git('rev-parse', '--short', 'HEAD')}${git('status', '--porcelain', '--', 'forge-app/src') ? ' + uncommitted changes in forge-app/src' : ''}`;
  } catch { return 'unknown'; }
};
const pv = buildPreview({ seed: false, courseTeam: true, likeSite: true });
const als = new AsyncLocalStorage();
const rows = [];
const db = pv.repo._db;
for (const kind of ['query', 'exec']) {
  const real = db[kind];
  db[kind] = async (sql, params = []) => {
    const rec = als.getStore();
    if (rec) rec.stmts.push({ kind, sql: String(sql).replace(/\s+/g, ' ').trim(), params: JSON.stringify(params) });
    if (LATENCY) await new Promise((r) => setTimeout(r, LATENCY));
    return real(sql, params);
  };
}
// SQL_METHODS=<label>: also list the repository methods that call made (to choose what to read ahead).
const methodLog = process.env.SQL_METHODS ? [] : null;
if (methodLog) for (const name of Object.getOwnPropertyNames(Object.getPrototypeOf(pv.repo))) {
  if (name === 'constructor' || name.startsWith('_') || typeof pv.repo[name] !== 'function') continue;
  const real = pv.repo[name].bind(pv.repo);
  pv.repo[name] = (...a) => { const rec = als.getStore(); if (rec?.label === process.env.SQL_METHODS) (rec.methods ??= []).push(`${name} ${JSON.stringify(a).slice(0, 110)}`); return real(...a); };
}
const record = async (label, fn) => {
  const rec = { label, stmts: [], ms: 0 };
  rows.push(rec);
  const t0 = Date.now();
  try { return await als.run(rec, fn); } finally { rec.ms = Date.now() - t0; }
};
const ui = pv.ui;
pv.ui = (call, payload, as, issueKey) => record(`ui:${call}`, () => ui(call, payload, as, issueKey));
const mcp = (action, inputs, accountId = 'admin') => record(`mcp:${action}`, () => pv.app.handleAction({ action, inputs, context: { accountId } }));

const fail = (msg) => { out(`ERROR measure-sql: ${msg}`); process.exit(1); };
const step = async (name, fn) => { const from = rows.length; try { await fn(); } catch (e) { fail(`${name}: ${e?.message ?? e}`); } return { name, from, to: rows.length }; };
const okRes = (r, what) => { if (r?.ok === false || r?.error) fail(`${what}: ${JSON.stringify(r?.error ?? r).slice(0, 200)}`); return r; };

const page = await mountLive({ user: 'admin', pv });
// With --latency the panel's own loads take seconds: wait for a button before pressing it.
const waitFor = async (label, ms = 120000, soft = false) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) if (page.buttons().some((b) => b.textContent.trim() === label)) return true;
  if (!soft) fail(`no button "${label}" after ${ms / 1000}s`);
  return false;
};
const press = async (label, opts) => { await waitFor(label); return page.click(label, opts); };
const board = async () => (await ui('getBoard', {}, 'admin')).proposals.at(-1);
const labels = (block) => all(block, 'button').map((b) => b.textContent.trim());
const panels = () => all(page.root, 'div').filter((d) => d.className === 'deptpanel');

const steps = [];
steps.push(await step('open panel (first load)', async () => {}));
steps[0].from = 0;
steps.push(await step('Try sample', () => press('Try sample')));
steps.push(await step('Use draft + Submit for every role', async () => {
  for (let left = (await board()).requiredDepts.length; left > 0; left -= 1) {
    await waitFor('Use draft', LATENCY ? 60000 : 500, true);
    const block = panels().find((d) => labels(d).includes('Use draft'));
    if (!block) break;
    const dept = block.attrs['data-dept'];
    await page.click('Use draft', { where: block });
    const ready = panels().find((d) => d.attrs['data-dept'] === dept);
    await page.click(labels(ready).find((x) => /^Submit /.test(x)), { where: ready });
  }
}));
let p = await board();
if (p.state !== 'PENDING_SIGNOFF') fail(`expected PENDING_SIGNOFF, got ${p.state}`);
const dept = p.requiredDepts[0];
steps.push(await step('Add the deliverable (version)', async () => okRes(await pv.ui('setDeliverableVersion', { proposalId: p.proposalId, label: 'cut-v1', expectedVersion: p.version }, 'admin'), 'setDeliverableVersion')));
steps.push(await step('MCP take-seat', async () => okRes(await mcp('take-seat-action', { proposalId: p.proposalId, dept, agentLabel: 'review-helper' }), 'take-seat')));
p = await board();
let missing = [];
steps.push(await step('MCP strict check (fails, private)', async () => {
  const r = okRes(await mcp('draft-signoff-action', { proposalId: p.proposalId, solutionId: p.arbitration.chosen.id, dept, requireVerified: 'true', expectedVersion: p.version }), 'draft-signoff strict');
  if (r.drafted !== false) fail('strict check should not draft yet');
  missing = r.verification?.requiredChecks?.missing ?? [];
}));
steps.push(await step('MCP attach-evidence', async () => {
  for (const check of missing) okRes(await mcp('attach-evidence-action', { proposalId: p.proposalId, dept, check, url: `https://example.com/evidence/${check}`, note: 'checked' }), 'attach-evidence');
}));
p = await board();
steps.push(await step('MCP strict check (passes, drafts)', async () => {
  const r = okRes(await mcp('draft-signoff-action', { proposalId: p.proposalId, solutionId: p.arbitration.chosen.id, dept, requireVerified: 'true', expectedVersion: p.version }), 'draft-signoff verified');
  if (r.verified !== true) fail(`not verified: ${JSON.stringify(r.verification?.missing)}`);
}));
steps.push(await step('panel reload (Board)', () => press('Board')));
steps.push(await step('Confirm approval (step 1)', () => press('Confirm approval')));
steps.push(await step('Got it (step 2)', () => press('Got it')));
steps.push(await step('Approve (step 2)', async () => {
  const has = (l) => page.buttons().some((b) => b.textContent.trim() === l);
  await page.click(has('Approve plan') ? 'Approve plan' : 'Confirm approval');
}));
p = await board();
const third = p.signoffChain.steps.find((s) => s.active)?.dept;
if (!third) fail('no active third step');
steps.push(await step('Send back (step 3)', async () => okRes(await pv.ui('signOff', { proposalId: p.proposalId, solutionId: p.arbitration.chosen.id, dept: third, decision: 'reject', reason: 'Audio drops at 02:10', expectedVersion: p.version, newConstraintsJson: JSON.stringify([{ kind: 'soft', type: 'release_asap', horizon_hours: 96, weight: 0.1 }]) }, 'admin'), 'send back')));
steps.push(await step('panel reload after send back', () => press('Board')));

const dupCount = (stmts) => {
  const seen = new Map();
  for (const s of stmts) if (s.kind === 'query') seen.set(s.sql + s.params, (seen.get(s.sql + s.params) ?? 0) + 1);
  return [...seen.values()].reduce((n, c) => n + c - 1, 0);
};
const perCall = new Map();
for (const r of rows) {
  const e = perCall.get(r.label) ?? { calls: 0, stmts: 0, reads: 0, writes: 0, dupReads: 0, max: 0 };
  e.calls += 1; e.stmts += r.stmts.length; e.reads += r.stmts.filter((s) => s.kind === 'query').length; e.writes += r.stmts.filter((s) => s.kind === 'exec').length;
  e.dupReads += dupCount(r.stmts); e.max = Math.max(e.max, r.stmts.length);
  perCall.set(r.label, e);
}
const topDups = new Map();
for (const r of rows) {
  const seen = new Map();
  for (const s of r.stmts) if (s.kind === 'query') { const k = s.sql + s.params; seen.set(k, (seen.get(k) ?? 0) + 1); }
  for (const [k, c] of seen) if (c > 1) { const sql = k.slice(0, k.lastIndexOf('[')).slice(0, 90); topDups.set(sql, (topDups.get(sql) ?? 0) + c - 1); }
}

// Reads a cache could still skip if a write emptied only the tables it touches (an estimate, not what the code does).
const tablesOf = (sql) => [...sql.matchAll(/\b(?:FROM|JOIN|INTO|UPDATE)\s+(\w+)/gi)].map((m) => m[1].toLowerCase());
const tableScoped = rows.reduce((n, r) => {
  const held = new Map();
  for (const st of r.stmts) {
    const ts = tablesOf(st.sql);
    if (st.kind === 'exec') { for (const [k, t] of held) if (t.some((x) => ts.includes(x))) held.delete(k); continue; }
    const k = st.sql + st.params;
    if (held.has(k)) n += 1; else held.set(k, ts);
  }
  return n;
}, 0);
const label = arg('--label') ?? 'run';
const stepRows = steps.map((s) => { const rs = rows.slice(s.from, s.to); return { step: s.name, calls: rs.length, stmts: rs.reduce((n, r) => n + r.stmts.length, 0), dupReads: rs.reduce((n, r) => n + dupCount(r.stmts), 0), ms: rs.reduce((n, r) => n + r.ms, 0), detail: rs.map((r) => `${r.label}=${r.stmts.length}${LATENCY ? `/${(r.ms / 1000).toFixed(1)}s` : ''}`).join(' ') }; });
const total = { calls: rows.length, stmts: rows.reduce((n, r) => n + r.stmts.length, 0), dupReads: rows.reduce((n, r) => n + dupCount(r.stmts), 0) };

out(`# SQL per call (${label})`);
out(`# source: ${gitHead()}; ${reproducibleNote(LATENCY)}`);
out(`step | calls | statements | repeated reads | per call${LATENCY ? ` (statements/seconds at ${LATENCY} ms per statement)` : ''}`);
for (const s of stepRows) out(`${s.step} | ${s.calls} | ${s.stmts} | ${s.dupReads} | ${s.detail}`);
out(`TOTAL | ${total.calls} | ${total.stmts} | ${total.dupReads} |`);
out(`still skippable with table-scoped invalidation: ${tableScoped}`);
out('\ncall | n | avg statements | max | reads | writes | repeated reads');
for (const [k, e] of [...perCall].sort((a, b) => b[1].stmts / b[1].calls - a[1].stmts / a[1].calls)) out(`${k} | ${e.calls} | ${(e.stmts / e.calls).toFixed(1)} | ${e.max} | ${e.reads} | ${e.writes} | ${e.dupReads}`);
out('\nmost repeated reads (extra copies across the run)');
for (const [sql, c] of [...topDups].sort((a, b) => b[1] - a[1]).slice(0, 12)) out(`${c} × ${sql}`);
const seqOf = process.env.SQL_SEQ;
if (seqOf) for (const r of rows.filter((x) => x.label === seqOf).slice(-1)) for (const st of r.stmts) out(`${st.kind === 'exec' ? 'W' : 'R'} ${st.sql.slice(0, 80)} ${st.params.slice(0, 60)}`);
if (methodLog) for (const r of rows.filter((x) => x.label === process.env.SQL_METHODS).slice(-1)) for (const m of r.methods ?? []) out(`M ${m}`);
const json = arg('--json');
if (json) writeFileSync(json, JSON.stringify({ label, total, steps: stepRows, perCall: Object.fromEntries(perCall), topDups: Object.fromEntries(topDups) }, null, 2));
out(`PASS measure-sql (${label}): ${total.calls} calls, ${total.stmts} statements, ${total.dupReads} repeated reads`);
