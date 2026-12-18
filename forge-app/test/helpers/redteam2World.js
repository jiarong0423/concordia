import { buildPreview } from '../../scripts/preview-server.mjs';
export const say = (...a) => process.stdout.write(`${a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')}\n`);
for (const level of ['log', 'info', 'warn', 'error']) console[level] = () => {};
export const CHAIN = ['peer_fa', 'pm_review', 'pm_final', 'director', 'manager_two'];
export const HOLDS = { boss_acct: [], robin_acct: ['peer_fa'], robin2_acct: ['peer_fa'], pat_acct: ['pm_review', 'pm_final'], sam_acct: [], dana_acct: ['director'], morgan_acct: ['manager_two'], vic_acct: [], out_acct: [] };
export const PEOPLE = Object.keys(HOLDS);
export const who = { peer_fa: 'robin_acct', pm_review: 'pat_acct', pm_final: 'pat_acct', director: 'dana_acct', manager_two: 'morgan_acct' };
export async function world({ sql = false, extraUsers = {}, start = '2026-12-17T02:00:00Z' } = {}) {
  let now = Date.parse(start);
  const pv = buildPreview({ seed: false, courseTeam: true, likeSite: sql, clock: () => now });
  for (const k of Object.keys(pv.users)) delete pv.users[k];
  for (const id of [...PEOPLE, ...Object.keys(extraUsers)]) pv.users[id] = { groups: extraUsers[id]?.groups ?? [], siteAdmin: id === 'boss_acct', label: id.split('_')[0] };
  const must = async (name, payload, who, issue = 'DEMO-1') => { const x = await pv.ui(name, payload, who, issue); if (x?.error) throw new Error(`setup ${name}: ${x.error.code} ${x.error.message}`); return x; };
  for (const [wh, depts] of Object.entries(HOLDS)) for (const dept of depts) await must('addMember', { accountId: wh, dept }, 'boss_acct');
  await must('setPmDeputy', { accountId: 'sam_acct' }, 'boss_acct');
  const w = { pv, repo: pv.repo, must, ui: (n, p, wh, issue = 'DEMO-1') => pv.ui(n, p, wh, issue), now: () => now, pass: (ms) => { now += ms; }, ids: {} };
  w.mk = async (issue = 'DEMO-1', stopAfter = 5, { bind = true } = {}) => {
    const id = (await must('createProposal', { title: `T ${issue}`, summary: 'One course video.', requiredDepts: CHAIN.join(',') }, 'pat_acct', issue)).proposalId;
    const steps = [['submitRequiredChecks', { checks: 'content_review' }, 'peer_fa', 'robin_acct'], ['submitReleaseWindow', { urgency: 'normal' }, 'pm_review', 'pat_acct'], ['submitRequiredChecks', { checks: 'final_cut_review' }, 'pm_final', 'pat_acct'], ['submitReviewRequirement', { minReviewHours: 2, preferredReviewHours: 4 }, 'director', 'dana_acct'], ['submitReviewRequirement', { minReviewHours: 2, preferredReviewHours: 4 }, 'manager_two', 'morgan_acct']];
    for (const [fn, extra, dept, wh] of steps.slice(0, stopAfter)) { const p = await w.repo.getProposal(id); await must(fn, { proposalId: id, expectedVersion: p.version, dept, ...extra }, wh, issue); }
    // Every approval needs a file to review: the opener names one before anyone signs.
    if (bind) await must('setDeliverableVersion', { proposalId: id, label: 'v1' }, 'pat_acct', issue);
    w.ids[issue] = id; return id;
  };
  w.state = async (id) => { const p = await w.repo.getProposal(id); const arb = await w.repo.getLatestArbitration(id); const sg = arb ? await w.repo.listSignoffs(arb.id) : []; return { p, arb, sg }; };
  return w;
}
