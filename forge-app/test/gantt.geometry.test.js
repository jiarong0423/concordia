/**
 * The drawn Gantt must not have labels over labels, over bars or markers, lines through letters, or anything
 * outside the frame — at narrow, medium and wide panel widths, in light and dense situations.
 */
import assert from 'node:assert/strict';
import { buildPreview, DEMO_USERS } from '../scripts/preview-server.mjs';
import { mount, all } from './helpers/fakeDom.js';
import { readGantt, findProblems } from './helpers/geometry.js';

const as = (id) => ({ accountId: id, via: 'seed', channel: 'ui' });
async function snapshotFor(pv) {
  const responses = {};
  for (const u of Object.keys(DEMO_USERS)) responses[u] = { getBoard: await pv.ui('getBoard', {}, u) };
  return { users: Object.fromEntries(Object.entries(DEMO_USERS).map(([k, v]) => [k, v.label])), responses };
}
const timeScale = (page) => { for (const f of all(page, 'button').find((b) => b.textContent.trim() === 'Time scale').listeners.click) f({ preventDefault() {} }); };
const ganttOf = (page) => all(page, 'svg').find((s) => s.attrs['aria-label']?.startsWith('Gantt'));

// scenarios are built with a controlled clock so events are hours apart (the Gantt view)
function spread() {
  let t = Date.now() - 6 * 3600_000;
  const clock = () => t;
  clock.advance = (m) => { t += m * 60_000; };
  clock.now = () => { t = Date.now(); };
  return clock;
}

async function light() {
  const clock = spread();
  const pv = buildPreview({ clock });
  const seeded = await pv.ready;
  clock.advance(45);
  await pv.app.service.submitTyped('submit_required_checks', as('bob'), { proposalId: seeded.proposalId, expectedVersion: seeded.version, checks: 'key_rotation' });
  clock.now();
  for (const u of ['alice', 'bob', 'carol']) await pv.ui('getBoard', {}, u);
  return pv;
}

async function dense() {
  const clock = spread();
  const pv = buildPreview({ clock });
  const seeded = await pv.ready;
  let v = seeded.version;
  const svc = pv.app.service;
  // several questions between departments, a scope change, all submissions, a reject, approvals: as busy as it gets
  for (const [from, to, who] of [['security', 'legal', 'bob'], ['legal', 'engineering', 'carol'], ['engineering', 'security', 'alice'], ['support', 'legal', 'sam'], ['legal', 'support', 'carol']]) {
    clock.advance(7);
    await svc.askDepartment(as(who), { proposalId: seeded.proposalId, fromDept: from, toDept: to, question: `Question from ${from}` });
  }
  clock.advance(20);
  const s = await svc.submitTyped('submit_required_checks', as('bob'), { proposalId: seeded.proposalId, expectedVersion: v, checks: 'key_rotation' });
  clock.advance(18);
  const l = await svc.submitTyped('submit_review_requirement', as('carol'), { proposalId: seeded.proposalId, expectedVersion: s.version, minReviewHours: 4, gdprImpact: true });
  clock.advance(12);
  const q = await svc.submitTyped('submit_release_window', as('sam'), { proposalId: seeded.proposalId, expectedVersion: l.version, urgency: 'normal' });
  const sol = q.arbitration.chosen.id;
  clock.advance(25);
  const rej = await svc.signOff(as('bob'), { proposalId: seeded.proposalId, solutionId: sol, dept: 'security', decision: 'reject', reason: 'slow', expectedVersion: q.version, newConstraintsJson: JSON.stringify([{ kind: 'soft', type: 'release_asap', horizon_hours: 96, weight: 0.5 }]) });
  clock.advance(15);
  const sol2 = rej.arbitration.chosen.id;
  let ver = rej.version;
  for (const [who, dept] of [['alice', 'engineering'], ['sam', 'support']]) { clock.advance(9); const r = await svc.signOff(as(who), { proposalId: seeded.proposalId, solutionId: sol2, dept, decision: 'ack', expectedVersion: ver }); ver = r.version; }
  clock.now();
  for (const u of ['alice', 'bob', 'carol', 'sam', 'pam', 'quinn', 'maya']) await pv.ui('getBoard', {}, u);
  return pv;
}

let n = 0;
const ok = (name) => console.log(`  ok ${++n} ${name}`);
const widths = [420, 560, 900, 1300];

// Times and dates are written in the viewer's own language (e.g. 下午02:00 in zh-TW). Run every drawing under several locales.
const realTime = Date.prototype.toLocaleTimeString, realDate = Date.prototype.toLocaleDateString;
const inLocale = (loc) => { Date.prototype.toLocaleTimeString = function (_l, o) { return realTime.call(this, loc, o); }; Date.prototype.toLocaleDateString = function (_l, o) { return realDate.call(this, loc, o); }; };
const LOCALES = ['en-US', 'zh-TW', 'ja-JP', 'de-DE'];

for (const [name, build] of [['quiet', light], ['busy', dense]]) {
  const pv = await build();
  const snap = await snapshotFor(pv);
  for (const loc of LOCALES) {
    inLocale(loc);
    try {
      for (const user of ['alice', 'carol']) {
        for (const width of widths) {
          const page = await mount({ user, width, snapshot: snap });
          // A narrow panel opens on the sequence (2026-12-01 review); the time scale is one press away.
          if (width < 560) timeScale(page);
          const svg = ganttOf(page);
          assert.ok(svg, `no Gantt drawn for ${user} at ${width}px (${name}, ${loc})`);
          const g = readGantt(svg);
          assert.ok(g.texts.length > 8 && g.bars.length >= 2, `${name}/${user}/${width}/${loc}: the drawing is not empty (${g.texts.length} texts, ${g.bars.length} bars)`);
          const problems = findProblems(g);
          assert.deepEqual(problems, [], `${name} · ${user} · ${width}px · ${loc}:\n  - ${problems.join('\n  - ')}`);
        }
      }
    } finally {
      Date.prototype.toLocaleTimeString = realTime;
      Date.prototype.toLocaleDateString = realDate;
    }
  }
  ok(`${name} board: no overlaps, no lines through letters, nothing outside the frame at 420, 560, 900 and 1300 px, in ${LOCALES.join(', ')} (alice and carol)`);
}

// the checker itself must catch what it claims to catch
{
  const base = { W: 200, H: 100, bars: [{ box: { x0: 50, x1: 120, y0: 40, y1: 56 }, rx: 8 }], dots: [{ box: { x0: 10, x1: 24, y0: 10, y1: 24 } }], lines: [{ kind: 'line', a: [90, 0], b: [90, 100] }] };
  const t = (text, x0, y0, extra = {}) => ({ text, box: { x0, x1: x0 + 40, y0, y1: y0 + 10 }, halo: false, inside: false, glyph: false, ...extra });
  assert.ok(findProblems({ ...base, texts: [t('aaa', 100, 5), t('bbb', 120, 5)] }).some((p) => /overlaps/.test(p)), 'text over text is caught');
  assert.ok(findProblems({ ...base, texts: [t('crossing', 100, 45)] }).some((p) => /edge of a bar/.test(p)), 'text crossing a bar edge is caught');
  assert.ok(findProblems({ ...base, texts: [t('marker', 5, 12)] }).some((p) => /marker/.test(p)), 'text over a marker is caught');
  assert.ok(findProblems({ ...base, texts: [t('letters', 80, 70)] }).some((p) => /cuts through/.test(p)), 'a line through letters is caught');
  assert.equal(findProblems({ ...base, texts: [t('letters', 80, 70, { halo: true })] }).length, 0, 'a halo makes a crossing acceptable');
  assert.ok(findProblems({ ...base, texts: [t('far', 180, 5)] }).some((p) => /leaves the frame/.test(p)), 'leaving the frame is caught');
  ok('the geometry checker catches text over text, over a bar edge, over a marker, lines through letters and overflow');
}

console.log(`\nPASS gantt.geometry.test.js (${n} checks)`);
