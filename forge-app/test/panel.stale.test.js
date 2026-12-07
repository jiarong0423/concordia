/**
 * What a re-created panel may reuse (2026-12-03, second review round):
 *   - an answer still on its way is never kept (it used to be stored as the old answer under the new key);
 *   - a draft saved by an assistant shows again, because the remembered board is kept for two minutes only.
 */
import assert from 'node:assert/strict';
import { buildPreview } from '../scripts/preview-server.mjs';
import { mountLive } from './helpers/fakeDom.js';

const realNow = Date.now.bind(Date);
let ahead = 0;
Date.now = () => realNow() + ahead;
const storage = () => { const m = new Map(); return { map: m, api: { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) } }; };
const options = (pv, store, issue) => ({ user: 'alice', pv, ctxExtra: { sessionStorage: store.api, __issue: issue }, startExtra: ', currentIssue: async () => __issue, currentAccount: async () => "alice"' });
const count = (panel, name) => panel.calls.filter((c) => c.name === name).length;

// 1. an answer still on its way is not kept
{
  const pv = buildPreview({ seed: true });
  const seeded = await pv.ready;
  const store = storage();
  let hang = false;
  const slow = { ...pv, ui: (c, p, u) => (hang && c === 'getBlockers' ? new Promise(() => {}) : pv.ui(c, p, u)) };
  const opts = options(pv, store, seeded.issueKey ?? 'DEMO-1');
  const kept = () => JSON.parse(store.map.get([...store.map.keys()].find((k) => k.startsWith('concordia:reads:'))) || 'null');
  const a = await mountLive({ ...opts, pv: slow });
  const first = kept();
  const [pid, , , answer] = first.blockers[0];
  const owing = answer.blockers[0].dept;
  ahead += 6 * 60_000;
  const who = { engineering: 'alice', security: 'bob', legal: 'carol', product: 'dana', qa: 'quinn', marketing: 'mia', support: 'sam' }[owing];
  const p = await pv.repo.getProposal(pid);
  let wrote = false;
  for (const [tool, extra] of [['submit_required_checks', { checks: 'key_rotation' }], ['submit_review_requirement', { minReviewHours: 2, preferredReviewHours: 4 }], ['submit_release_window', { urgency: 'normal' }]]) {
    try { await pv.app.service.submitTyped(tool, { accountId: who, via: 'seed', channel: 'ui' }, { proposalId: pid, expectedVersion: p.version, dept: owing, ...extra }); wrote = true; break; } catch { /* that kind is already in */ }
  }
  assert.ok(wrote, 'another person changed what is owed');
  hang = true;
  await a.fire('visibilitychange');
  assert.equal((kept()?.blockers ?? []).find((x) => x[0] === pid), undefined, 'no entry while the answer is on its way');
  hang = false;
  const b = await mountLive(opts);
  assert.equal(count(b, 'getBlockers'), 1, 'the re-created panel asks who owes again');
  console.log('  ok 1 an answer still on its way is never kept for the next panel');
}

// 2. a draft saved elsewhere is seen again after two minutes
{
  ahead = 0;
  const pv = buildPreview({ seed: false });
  await pv.ready;
  const store = storage();
  const made = await pv.app.service.createProposal({ accountId: 'alice', via: 'seed', channel: 'ui' }, { issueKey: 'DEMO-1', title: 'Draft case', summary: 'x', requiredDepts: 'engineering,security' });
  const opts = options(pv, store, 'DEMO-1');
  await mountLive(opts);
  await pv.app.service.saveDraft({ accountId: 'alice', via: 'rovo', channel: 'action' }, { proposalId: made.proposalId, dept: 'engineering', kind: 'release_window', urgency: 'hotfix', rationale: 'KEPT-BY-ASSISTANT' });
  ahead = 3 * 60_000;
  const later = await mountLive(opts);
  assert.equal(count(later, 'getBoard'), 1, 'after two minutes the whole board is read, not only its version');
  console.log('  ok 2 a re-created panel reads the whole board again after two minutes, so a saved draft shows');
}

// 3. when the board brings who owes, the panel does not ask for it again
{
  ahead = 0;
  const pv = buildPreview({ seed: true });
  const seeded = await pv.ready;
  const asked = [];
  const brings = {
    ...pv,
    ui: async (call, payload, user) => {
      const res = await pv.ui(call, payload, user);
      if (call !== 'getBoard') return res;
      asked.push(payload.owes);
      const p = res.proposals[0];
      const data = await pv.ui('getBlockers', { proposalId: p.proposalId }, user);
      return { ...res, owes: { proposalId: p.proposalId, data: data.data ?? data } };
    },
  };
  const panel = await mountLive(options(brings, storage(), seeded.issueKey ?? 'DEMO-1'));
  assert.ok(asked[0], 'the panel asks the board to bring who owes');
  assert.equal(count(panel, 'getBlockers'), 0, panel.calls.map((c) => c.name).join(','));
  console.log('  ok 3 who owes arrives with the board and is not asked a second time');
}

console.log('PASS panel.stale.test.js');
process.exit(0);
