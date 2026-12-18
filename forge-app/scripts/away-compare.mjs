/**
 * What one absence costs, on the real back end in memory: the same five-step request, the same people and the same
 * speed, once with a PM deputy named and once without. Every signer presses two hours after their turn starts; the PM
 * is away from the first day and does not sign while away. The board is read every hour, which settles a
 * request whose time ran out just as the hourly job does on Forge.
 *   node --no-warnings scripts/away-compare.mjs        (npm run away)
 * The speed and the days away are assumptions of this script, not measurements of a team.
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPreview } from './preview-server.mjs';


const CHAIN = ['peer_fa', 'pm_review', 'pm_final', 'director', 'manager_two'];
const HOLDER = { peer_fa: 'robin', pm_review: 'pat', pm_final: 'pat', director: 'alex', manager_two: 'lee' };
const HOUR = 3_600_000;
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const must = (x, what) => { if (x?.error || x?.ok === false) throw new Error(`${what}: ${x.error?.code} ${x.error?.message}`); return x; };

export async function walk({ deputy, daysAway, pace = 2, sql = false }) {
  const start = Date.parse('2026-12-17T02:00:00Z');
  let now = start;
  const pv = buildPreview({ seed: false, courseTeam: true, likeSite: sql, clock: () => now });
  for (const k of Object.keys(pv.users)) delete pv.users[k];
  for (const id of ['boss', 'ivy', 'robin', 'pat', 'alex', 'lee', 'sam']) pv.users[id] = { groups: [], siteAdmin: id === 'boss', label: id };
  for (const d of CHAIN) must(await pv.ui('addMember', { accountId: HOLDER[d], dept: d }, 'boss'), `assign ${d}`);
  if (deputy) must(await pv.ui('setPmDeputy', { accountId: 'sam' }, 'boss'), 'deputy');
  const id = must(await pv.ui('createProposal', { title: 'Weekly Market Video', summary: 'One course video.', requiredDepts: CHAIN.join(',') }, 'pat'), 'open').proposalId;
  for (const [fn, dept, extra] of [['submitRequiredChecks', 'peer_fa', { checks: 'content_review' }], ['submitReleaseWindow', 'pm_review', { urgency: 'normal' }], ['submitRequiredChecks', 'pm_final', { checks: 'final_cut_review,subtitle_proofread' }], ['submitReviewRequirement', 'director', { minReviewHours: 4 }], ['submitReviewRequirement', 'manager_two', { minReviewHours: 4 }]]) {
    const p = await pv.repo.getProposal(id);
    must(await pv.ui(fn, { proposalId: id, expectedVersion: p.version, dept, ...extra }, HOLDER[dept]), `${dept} requirement`);
  }
  // Every approval needs a file to review: the PM names one first.
  must(await pv.ui('setDeliverableVersion', { proposalId: id, label: 'cut-v1' }, 'pat'), 'file to review');
  // One note covers both PM steps, as "PM (steps 2 and 3)" does on the panel.
  if (daysAway) must(await pv.ui('setRoleDuty', { role: 'pm_review', from: day(now), to: day(now + (daysAway - 1) * 24 * HOUR) }, 'pat'), 'leave');
  const back = daysAway ? Date.parse(`${day(now + daysAway * 24 * HOUR)}T02:00:00Z`) : now;
  const signed = [];
  let readySince = now;
  for (let h = 0; h < 24 * 10; h += 1) {
    const p = await pv.repo.getProposal(id);
    if (p.state === 'COMMITTED') return { state: p.state, hours: (now - start) / HOUR, signed };
    if (p.state !== 'PENDING_SIGNOFF') return { state: p.state, hours: (now - start) / HOUR, signed };
    const arb = await pv.repo.getLatestArbitration(id);
    const done = new Set((await pv.repo.listSignoffs(arb.id)).filter((s) => s.decision === 'ack' && s.status === 'final').map((s) => s.dept));
    const next = CHAIN.find((d) => !done.has(d));
    const pm = HOLDER[next] === 'pat';
    const who = pm && now < back ? (deputy ? 'sam' : null) : HOLDER[next];
    if (who && now - readySince >= pace * HOUR) {
      must(await pv.ui('signOff', { proposalId: id, solutionId: arb.result.chosen.id, dept: next, decision: 'ack', expectedVersion: p.version }, who), `${who} signs ${next}`);
      signed.push({ dept: next, who, hour: (now - start) / HOUR });
      readySince = now;
      continue;
    }
    now += HOUR;
    await pv.ui('getBoard', {}, 'boss'); // settles a request whose time ran out, as the hourly job would
  }
  return { state: 'STILL WAITING', hours: (now - start) / HOUR, signed };
}

// Compared as paths: the URL form encodes a space in the folder name, so `file://${argv[1]}` never matched there.
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const sql = process.argv.includes('--sql');
  const say = (s) => process.stdout.write(`${s}\n`);
  for (const level of ['log', 'info', 'warn']) console[level] = () => {}; // the app's own log lines
  say(`Every signer presses 2 hours after their turn starts; store: ${sql ? 'local SQL stand-in' : 'memory'}\n`);
  for (const daysAway of [0, 1, 2, 3, 4]) for (const deputy of daysAway ? [false, true] : [false]) {
    const r = await walk({ deputy, daysAway, sql });
    say(`PM away ${daysAway} day(s), ${deputy ? 'deputy named' : 'no deputy   '}: ${r.state === 'COMMITTED' ? `all 5 signed after ${r.hours} h` : `${r.state} after ${r.hours} h with ${r.signed.length} of 5 signed`}  [${r.signed.map((s) => `${s.who}@${s.hour}`).join(' ')}]`);
  }
}
