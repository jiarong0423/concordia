/**
 * Layout v3 (2026-12-01, owner: the page was overloaded): a ceiling on the English words a person meets before opening
 * anything. Counting rules in helpers/words.js. "Top" is what stands above the tabs (the first screen of an issue
 * panel); "page" is everything visible without opening a fold; "block" is the one open department block.
 */
import assert from 'node:assert/strict';
import { buildPreview } from '../scripts/preview-server.mjs';
import { mountLive, all } from './helpers/fakeDom.js';
import { visibleWords } from './helpers/words.js';

for (const l of ['warn']) console[l] = () => {};
const out = console.log;
console.log = (...a) => { if (!String(a[0]).startsWith('INFO')) out(...a); };
let n = 0;
const ok = (m) => console.log(`  ok ${++n} ${m}`);
const T = Date.parse('2026-12-01T08:00:00Z');
const clock = () => T;
const measure = (page) => {
  const bar = all(page.root, 'div').find((e) => e.className === 'bar');
  const hero = all(page.root, 'div').find((e) => /\bhero\b/.test(e.className));
  const block = all(page.root, 'div').find((e) => e.className === 'deptpanel' && !e.hidden);
  return { page: visibleWords(page.root).length, top: hero ? visibleWords(bar).length + visibleWords(hero).length : 0, block: block ? visibleWords(block).length : 0, text: visibleWords(page.root).join(' ') };
};
const within = (name, page, limits) => {
  const m = measure(page);
  for (const [k, max] of Object.entries(limits)) assert.ok(m[k] <= max, `${name}: ${k} has ${m[k]} words, at most ${max}: ${m.text}`);
  return `${name} ${Object.keys(limits).map((k) => `${k} ${m[k]}/${limits[k]}`).join(', ')}`;
};
const open = async (pv, user, width, view) => { const page = await mountLive({ user, pv, width }); if (view) await page.click(view); await page.refresh(); return page; };
/** Nothing on the default page speaks like the machine. */
const JARGON = /\b(proposal|arbitrat\w*|arbiter|deterministic|constraints?|sign-?off|escalat\w*|audit chain|hash|Teamwork Graph|MCP|Rovo|SQL|resolver|version|UTC)\b/i;
const plain = (name, page) => { const hit = measure(page).text.match(JARGON); assert.ok(!hit, `${name}: "${hit?.[0]}" on the default page`); };

// single release: collecting, then waiting for approval, then decided
{
  const pv = buildPreview({ seed: false, clock });
  await pv.ready;
  await pv.ui('assignMeAll', {}, 'admin');
  const p = await pv.ui('createProposal', { title: 'Sample: Enterprise GenAI & Pricing Launch', requiredDepts: 'engineering,security,legal' }, 'admin');
  await pv.ui('seedSampleSuggestions', { proposalId: p.proposalId }, 'admin');
  const lines = [];
  const wide = await open(pv, 'admin', 860), narrow = await open(pv, 'admin', 390);
  lines.push(within('collecting 860', wide, { top: 80, page: 180, block: 40 }), within('collecting 390', narrow, { top: 55, page: 180, block: 40 }));
  plain('collecting', wide);
  let v = (await pv.ui('submitReleaseWindow', { proposalId: p.proposalId, expectedVersion: p.version, dept: 'engineering', urgency: 'normal' }, 'admin')).version;
  v = (await pv.ui('submitRequiredChecks', { proposalId: p.proposalId, expectedVersion: v, dept: 'security', checks: 'key_rotation,pen_test' }, 'admin')).version;
  let r = await pv.ui('submitReviewRequirement', { proposalId: p.proposalId, expectedVersion: v, dept: 'legal', minReviewHours: 24, preferredReviewHours: 24 }, 'admin');
  const sign = await open(pv, 'admin', 860);
  lines.push(within('approval 860', sign, { top: 80, page: 180, block: 40 }), within('approval 390', await open(pv, 'admin', 390), { top: 55, page: 180, block: 40 }));
  plain('approval', sign);
  const sol = r.arbitration.chosen.id;
  v = r.version;
  for (const dept of ['engineering', 'security', 'legal']) v = (await pv.ui('signOff', { proposalId: p.proposalId, solutionId: sol, dept, decision: 'ack', expectedVersion: v }, 'admin')).version;
  const done = await open(pv, 'admin', 860);
  await done.refresh();
  lines.push(within('decided 860', done, { page: 70 }), within('decided 390', await open(pv, 'admin', 390), { page: 70 }));
  plain('decided', done);
  ok(`single release: ${lines.join('; ')}`);
}
// needs a person, closed and empty
{
  const pv = buildPreview({ clock });
  await pv.ready;
  const p = (await pv.repo.listProposalsByIssue('DEMO-1'))[0];
  await pv.ui('requestEscalation', { proposalId: p.id, reason: 'We cannot agree on the pen test.' }, 'bob');
  const boss = await open(pv, 'admin', 860);
  const card = all(boss.root, 'div').find((e) => e.className === 'card decide');
  assert.ok(visibleWords(card).length <= 40, visibleWords(card).join(' '));
  assert.match(measure(boss).text, /We cannot agree on the pen test/, 'the reason is on the default page');
  const a = within('needs a person', boss, { top: 80, page: 180 });
  plain('needs a person', boss);
  await pv.ui('withdrawProposal', { proposalId: p.id, reason: 'Opened by mistake' }, 'alice');
  const closed = within('closed', await open(pv, 'alice', 390), { page: 20 });
  const none = buildPreview({ seed: false, clock });
  await none.ready;
  await none.ui('assignMeAll', {}, 'admin');
  const empty = within('no request yet', await open(none, 'admin', 390), { page: 20 });
  const nothing = within('no releases', await open(none, 'admin', 390, 'All releases'), { page: 20 });
  ok(`${a}; ${closed}; ${empty}; ${nothing}`);
}
// all releases, eight of them
{
  const pv = buildPreview({ seed: false, clock });
  await pv.ready;
  await pv.ui('assignMeAll', {}, 'admin');
  for (let i = 1; i <= 8; i++) await pv.ui('createProposal', { title: `Release ${i}`, requiredDepts: 'engineering,security,legal,marketing' }, 'admin', `DEMO-${i}`);
  const wide = await open(pv, 'admin', 860, 'All releases');
  const a = within('all releases 860', wide, { page: 100 });
  const b = within('all releases 390', await open(pv, 'admin', 390, 'All releases'), { page: 70 });
  plain('all releases', wide);
  ok(`${a}; ${b}`);
}
console.log('PASS copy.density.test.js');
process.exit(0);
