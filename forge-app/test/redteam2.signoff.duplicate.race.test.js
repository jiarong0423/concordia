/**
 * Two holders of one role press at the same time, the second one with the version the first one's lock created
 * (a board poll between the first press taking the lock and storing its approval). Before the fix both approvals were
 * stored: 6 approvals for 5 roles, the duplicate counted nowhere and checked nowhere. Now the one stored second is taken back.
 * Runs on both stores.
 */
import assert from 'node:assert/strict';
import { buildPreview } from '../scripts/preview-server.mjs';

for (const level of ['log', 'info', 'warn', 'error']) console[level] = () => {};
const say = (m) => process.stdout.write(`${m}\n`);
const CHAIN = ['peer_fa', 'pm_review', 'pm_final', 'director', 'manager_two'];
const SIGNER = { peer_fa: 'robin_acct', pm_review: 'pat_acct', pm_final: 'pat_acct', director: 'dana_acct', manager_two: 'morgan_acct' };
const HOLDS = { robin_acct: ['peer_fa'], robin2_acct: ['peer_fa'], pat_acct: ['pm_review', 'pm_final'], dana_acct: ['director'], morgan_acct: ['manager_two'] };

for (const likeSite of [false, true]) {
  const pv = buildPreview({ seed: false, courseTeam: true, likeSite, clock: () => Date.parse('2026-12-17T02:00:00Z') });
  for (const k of Object.keys(pv.users)) delete pv.users[k];
  pv.users.boss_acct = { groups: [], siteAdmin: true, label: 'boss' };
  for (const id of Object.keys(HOLDS)) pv.users[id] = { groups: [], label: id };
  const ui = async (name, payload, as) => { const x = await pv.ui(name, payload, as, 'DEMO-1'); return x; };
  for (const [who, depts] of Object.entries(HOLDS)) for (const dept of depts) assert.equal((await ui('addMember', { accountId: who, dept }, 'boss_acct')).error, undefined);
  const id = (await ui('createProposal', { title: 'T', summary: 'One course video.', requiredDepts: CHAIN.join(',') }, 'pat_acct')).proposalId;
  for (const [fn, extra, dept] of [['submitRequiredChecks', { checks: 'content_review' }, 'peer_fa'], ['submitReleaseWindow', { urgency: 'normal' }, 'pm_review'], ['submitRequiredChecks', { checks: 'final_cut_review' }, 'pm_final'], ['submitReviewRequirement', { minReviewHours: 2, preferredReviewHours: 4 }, 'director'], ['submitReviewRequirement', { minReviewHours: 2, preferredReviewHours: 4 }, 'manager_two']]) {
    const p = await pv.repo.getProposal(id);
    const r = await ui(fn, { proposalId: id, expectedVersion: p.version, dept, ...extra }, SIGNER[dept]);
    assert.equal(r.error, undefined, `${fn}: ${JSON.stringify(r.error)}`);
  }
  assert.equal((await ui('setDeliverableVersion', { proposalId: id, label: 'v1' }, 'pat_acct')).error, undefined, 'the file to review is named first');
  const arb = await pv.repo.getLatestArbitration(id); const sol = arb.result.chosen.id;
  const sign = async (dept, as, version) => ui('signOff', { proposalId: id, solutionId: sol, dept, decision: 'ack', expectedVersion: version }, as);
  const finalsOf = async () => (await pv.repo.listSignoffs(arb.id)).filter((s) => s.status === 'final' && s.decision === 'ack');

  // A is held right before its approval is stored.
  const real = pv.repo.addSignoff.bind(pv.repo); let release; const gate = new Promise((r) => { release = r; }); let held = false; let reached;
  const arrived = new Promise((r) => { reached = r; });
  pv.repo.addSignoff = async (rec) => { if (!held && rec.status === 'final') { held = true; reached(); await gate; } return real(rec); };
  const v0 = (await pv.repo.getProposal(id)).version;
  const A = sign('peer_fa', 'robin_acct', v0);
  await arrived;
  const mid = await pv.repo.getProposal(id);
  assert.ok(mid.version > v0, 'the first press has taken the lock');
  const B = await sign('peer_fa', 'robin2_acct', mid.version);
  release(); const a = await A;
  pv.repo.addSignoff = real;
  const tag = likeSite ? 'sql' : 'memory';
  const got = await finalsOf();
  assert.equal(got.filter((s) => s.dept === 'peer_fa').length, 1, `[${tag}] one approval for peer_fa, got ${got.map((s) => `${s.dept}:${s.accountId}`)} (A ${a.error?.code ?? 'ok'}, B ${B.error?.code ?? 'ok'})`);
  assert.equal([a, B].filter((x) => !x.error).length, 1, `[${tag}] exactly one of the two presses is answered ok`);
  assert.equal([a, B].find((x) => x.error)?.error.code, 'E_VERSION_CONFLICT', `[${tag}] the loser is told to refresh`);

  // The chain still finishes, with exactly one approval per role.
  for (const dept of CHAIN.slice(1)) { const p = await pv.repo.getProposal(id); const r = await sign(dept, SIGNER[dept], p.version); assert.equal(r.error, undefined, `[${tag}] ${dept}: ${JSON.stringify(r.error)}`); }
  assert.equal((await pv.repo.getProposal(id)).state, 'COMMITTED');
  assert.deepEqual((await finalsOf()).map((s) => s.dept).sort(), [...CHAIN].sort(), `[${tag}] five approvals, one per role`);
  say(`  ok [${tag}] a second approval for one role is taken back`);
}
say('PASS redteam2.signoff.duplicate.race.test.js');
