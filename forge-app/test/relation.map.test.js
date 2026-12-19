/**
 * Relationship map (2026-11-16): goal from Teamwork Graph, the launch, every team and how far it has got, and teams a
 * comment mentioned but nobody added. relationLayout is pure, so it is tested without a browser.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { relationLayout } from '../static/ui/src/panel.js';

let ok = 0;
const t = (name, fn) => { fn(); ok += 1; console.log(`ok ${ok} - ${name}`); };

const team = [
  { dept: 'engineering', name: 'Engineering', conditions: 'done', signoff: 'done' },
  { dept: 'legal', name: 'Legal', conditions: 'done', signoff: 'draft' },
  { dept: 'security', name: 'Security', conditions: 'done', signoff: 'todo' },
  { dept: 'marketing', name: 'Marketing', conditions: 'todo', signoff: 'todo' },
];

t('each team gets the colour of how far it has got', () => {
  // One set of state colours (2026-12-01 review): green = done or in, amber = owed (an answer, or an approval), red = no.
  const m = relationLayout({ team, state: 'PENDING_SIGNOFF' });
  assert.deepEqual(m.teams.map((x) => [x.key, x.label, x.color]), [
    ['engineering', 'agreed', 'green'],
    ['legal', 'requirements in', 'amber'],
    ['security', 'requirements in', 'amber'],
    ['marketing', 'waiting', 'amber'],
  ]);
  assert.equal(relationLayout({ team, state: 'COLLECTING' }).teams[2].color, 'green', 'while collecting, requirements in is done');
  assert.deepEqual(m.waitingFor, ['Legal', 'Security', 'Marketing']);
  assert.equal(m.allAgreed, false);
});

t('a team that said no is red, not waiting', () => {
  const m = relationLayout({ team: [{ dept: 'legal', name: 'Legal', conditions: 'done', signoff: 'rejected' }] });
  assert.deepEqual([m.teams[0].label, m.teams[0].color], ['said no', 'red']);
});

t('every team agreed', () => {
  const m = relationLayout({ team: team.map((x) => ({ ...x, conditions: 'done', signoff: 'done' })) });
  assert.equal(m.allAgreed, true);
  assert.deepEqual(m.waitingFor, []);
});

t('no teams is never "every team agreed"', () => {
  assert.equal(relationLayout({ team: [] }).allAgreed, false);
  assert.equal(relationLayout().allAgreed, false);
});

t('teams mentioned in comments but not in the decision are added once, dashed gray', () => {
  const m = relationLayout({ team, hints: [{ dept: 'legal', name: 'Legal' }, { dept: 'support', name: 'Support' }, { dept: 'support', name: 'Support' }] });
  const extra = m.teams.filter((x) => x.kind === 'mentioned');
  assert.deepEqual(extra.map((x) => [x.key, x.color, x.label]), [['support', 'gray', 'mentioned in a comment']]);
  assert.ok(!m.waitingFor.includes('Support'), 'a mentioned team is not something the decision waits for');
});

t('goals: at most two, state in plain words, only valid dates, via parent kept', () => {
  const m = relationLayout({ goals: [
    { name: 'Increase Global Revenue by 20%', state: 'AT_RISK', dueDate: '2026-12-31', via: 'parent' },
    { name: 'Second', state: 'WEIRD', dueDate: 'soon' },
    { name: 'Third' },
    { state: 'ON_TRACK' },
  ] });
  assert.deepEqual(m.goals, [
    { name: 'Increase Global Revenue by 20%', state: 'at risk', due: '2026-12-31', viaParent: true },
    { name: 'Second', state: null, due: null, viaParent: false },
  ]);
});

t('bad input does not throw', () => {
  const m = relationLayout({ goals: null, team: [null, {}], hints: 'x' });
  assert.deepEqual(m, { goals: [], teams: [], waitingFor: [], allAgreed: false, closed: false });
});

t('panel draws the map in the map card and labels the goal and comments as linked to the issue', () => {
  const src = readFileSync(new URL('../static/ui/src/panel.js', import.meta.url), 'utf8');
  assert.match(src, /relationMap\(m, relationLayout\(\{ goals: ctx\?\.goals \?\? \[\], team: m\.team, hints, state: m\.state \}\)\)/);
  assert.match(src, /'Relationship map'/);
  assert.match(src, /Goal and comments linked to this work item/);
});

t('a withdrawn or rejected proposal waits for nobody (seen live on MC-1, 2026-11-16)', () => {
  const m = relationLayout({ team, state: 'REJECTED' });
  assert.equal(m.closed, true);
  assert.deepEqual(m.waitingFor, []);
  assert.deepEqual(m.teams.map((x) => [x.key, x.color]), [['engineering', 'green'], ['legal', 'gray'], ['security', 'gray'], ['marketing', 'gray']]);
  assert.equal(relationLayout({ team, state: 'COLLECTING' }).closed, false);
});

t('folds open only when a person opens them: "Try it with sample data" leaves the relationship map closed', () => {
  const src = readFileSync(new URL('../static/ui/src/panel.js', import.meta.url), 'utf8');
  const body = src.slice(src.indexOf('const openSample = async'), src.indexOf("toast('Sample ready"));
  assert.ok(body.includes('seedSampleSuggestions'), 'the sample body was found');
  assert.doesNotMatch(body, /openMaps|S\.open\b/);
});

console.log(`relation map: ${ok} passed`);
