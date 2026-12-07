/**
 * Layout v3 (2026-12-01): the confluence graph and the five steps, as pure models. The picture says only what the board
 * and the blocker list say; lines mean: full = arrived, stopped at an open circle = owed, short = nobody to ask.
 */
import assert from 'node:assert/strict';
import { confluenceModel, confluenceLayout, splitCurve, stepsModel, stepsCompactModel, plainText, localizeUtc, firstSentence, TWO_SIDED_FROM } from '../static/ui/src/panel.js';

let ok = 0;
const t = (name, fn) => { fn(); ok += 1; console.log(`ok ${ok} - ${name}`); };
const NOW = Date.parse('2026-12-01T08:00:00Z');
const at = (h) => new Date(NOW + h * 3_600_000).toISOString();
const names = { engineering: 'Engineering', security: 'Security', legal: 'Legal', marketing: 'Marketing', support: 'Support & Ops' };
const base = { state: 'COLLECTING', requiredDepts: ['engineering', 'security', 'legal', 'marketing'], depts: { engineering: 'SUBMITTED', security: 'WAITING', legal: 'DRAFT', marketing: 'WAITING' } };
const stuck = {
  hold: { releaseAt: at(40), actBy: at(10), provisional: true, conflict: false },
  blockers: [
    { dept: 'marketing', kind: 'conditions', noOne: true, waited: '2 h', people: [], peopleCount: 0 },
    { dept: 'security', kind: 'conditions', noOne: false, waited: '2 h', people: [{ name: 'Bob', you: false }], peopleCount: 3 },
    { dept: 'legal', kind: 'confirm', noOne: false, waited: '1 h', people: [{ name: 'Carol', you: true }], peopleCount: 1 },
  ],
};

t('each department: arrived, owed (how long, who can act), a draft for a person, or nobody to ask', () => {
  const m = confluenceModel(base, stuck, NOW, { names, hot: 'security', letters: { security: ['A'] } });
  assert.deepEqual(m.nodes.map((n) => [n.dept, n.kind, n.mark, n.status]), [
    ['engineering', 'in', '✓', 'sent'], ['security', 'owed', '…', 'owes'], ['legal', 'draft', '✎', 'confirm draft'], ['marketing', 'nobody', '!', 'nobody listed'],
  ]);
  const sec = m.nodes[1];
  assert.deepEqual([sec.waited, sec.actor, sec.hot, sec.letters], ['2 h', { name: 'Bob', you: false, more: 2 }, true, ['A']]);
  assert.deepEqual([m.done, m.total, m.waiting], [1, 4, ['Security', 'Legal', 'Marketing']]);
  assert.deepEqual(m.center, { tone: 'blue', label: 'Earliest', at: at(40) });
  assert.match(m.summary, /^1 of 4 departments in\. Engineering: sent; Security: owes; .*Release: earliest\.$/);
});

t('the release at the centre: proposed, decided, no time fits (no time shown), a person must decide, nothing yet', () => {
  const sign = { ...base, state: 'PENDING_SIGNOFF', depts: { engineering: 'ACK', security: 'SUBMITTED', legal: 'REJECT', marketing: 'DRAFT' } };
  const p = confluenceModel({ ...sign, releaseAt: at(30) }, { hold: { releaseAt: at(30), actBy: at(5) }, blockers: [] }, NOW, { names });
  assert.deepEqual([p.center.label, p.center.at], ['Proposed', at(30)]);
  assert.deepEqual(p.nodes.map((n) => n.status), ['approved', 'owes approval', 'said no', 'confirm draft']);
  const d = confluenceModel({ ...base, state: 'COMMITTED' }, stuck, NOW, { names, releaseAt: at(30) });
  assert.deepEqual([d.center.label, d.done, d.waiting], ['Decided', 4, []]);
  const c = confluenceModel(base, { hold: { conflict: true }, blockers: [] }, NOW, { names });
  assert.deepEqual([c.center.label, c.center.at, c.center.tone], ['No time fits', null, 'red']);
  const e = confluenceModel({ ...base, state: 'ESCALATED' }, stuck, NOW, { names });
  assert.deepEqual([e.center.label, e.center.at], ['Needs a person', null]);
  assert.equal(confluenceModel(base, null, NOW, { names }).center.label, 'No time yet');
  assert.equal(confluenceModel({ ...base, state: 'REJECTED' }, null, NOW), null);
});

t('lines: arrived reaches the release; owed stops half way then goes on faint; nobody stops short; refused ends in a cross', () => {
  const m = confluenceModel({ ...base, state: 'PENDING_SIGNOFF', depts: { engineering: 'ACK', security: 'SUBMITTED', legal: 'REJECT', marketing: 'WAITING' } }, { hold: null, blockers: [{ dept: 'marketing', kind: 'signoff', noOne: true, waited: '1 h' }] }, NOW, { names, releaseAt: at(9) });
  const l = confluenceLayout(m, 826);
  assert.equal(l.mode, 'two');
  const by = Object.fromEntries(l.nodes.map((n) => [n.dept, n]));
  assert.deepEqual([by.engineering.segments.map((s) => s.style), by.engineering.stop], [['in'], null]);
  assert.deepEqual(by.security.segments.map((s) => s.style), ['owed', 'rest']);
  assert.equal(by.security.stop.mark, '');
  assert.deepEqual([by.legal.segments.map((s) => s.style), by.legal.stop.mark], [['rejected'], '×']);
  assert.deepEqual([by.marketing.segments.map((s) => s.style), by.marketing.stop.mark], [['nobody'], '!']);
  const [head, tail] = splitCurve([[0, 0], [10, 0], [10, 20], [20, 20]], 0.5);
  assert.deepEqual([head[0], head[3], tail[0], tail[3]], [[0, 0], [10, 10], [10, 10], [20, 20]]);
});

t('layout: two sides from 700 px, split in half in order; every card inside the width; narrow panels stack short lines', () => {
  assert.equal(TWO_SIDED_FROM, 700);
  const seven = confluenceModel({ state: 'COLLECTING', requiredDepts: ['product', 'engineering', 'qa', 'security', 'legal', 'marketing', 'support'], depts: {} }, null, NOW);
  for (const width of [700, 826, 1046]) {
    const l = confluenceLayout(seven, width);
    assert.deepEqual(l.nodes.map((n) => n.side), ['left', 'left', 'left', 'left', 'right', 'right', 'right']);
    for (const n of l.nodes) assert.ok(n.x >= 0 && n.x + l.cardWidth <= l.width && n.y > 20 && n.y < l.height - 20, `${width}: ${n.dept}`);
    assert.ok(l.core.x > l.cardWidth && l.core.x + l.core.width < l.width - l.cardWidth, `${width}: the release sits between the two sides`);
    for (const side of ['left', 'right']) { const ys = l.nodes.filter((n) => n.side === side).map((n) => n.y); assert.ok(ys.every((y, i) => !i || y - ys[i - 1] >= 56), 'cards do not overlap'); }
  }
  const narrow = confluenceLayout(seven, 358);
  assert.deepEqual([narrow.mode, narrow.width, narrow.nodes.length], ['one', 44, 7]);
});

t('five steps: one current while it moves, states in words, nobody ticked for a step that was passed over', () => {
  const s = stepsModel({ ...base, createdAt: at(-2) }, { names, opener: 'Maya', humanDepts: ['legal'] });
  assert.deepEqual(s.map((x) => x.name), ['Opened', 'Requirements', 'Plan', 'Approval', 'Release']);
  assert.deepEqual(s.map((x) => x.state), ['done', 'now', 'next', 'next', 'next']);
  assert.deepEqual(s[0].note, ['Maya', ' · ', { at: at(-2), day: true }]);
  assert.deepEqual(s[1].note, ['2 of 4 in', ' · waiting: Security, Marketing']);
  assert.deepEqual(s[3].note, ['Legal in person']);
  const e = stepsModel({ ...base, state: 'ESCALATED' }, { names });
  assert.deepEqual(e.map((x) => x.state), ['done', 'next', 'now', 'next', 'next']);
  const done = { ...base, state: 'COMMITTED', depts: { engineering: 'ACK', security: 'ACK', legal: 'ACK', marketing: 'ACK' }, outcome: { plan: { tasks: [{ id: 'p:security:check:pen_test', kind: 'check' }] } }, evidence: [] };
  assert.deepEqual(stepsModel(done, { names, releaseAt: at(5) }).map((x) => x.state), ['done', 'done', 'done', 'done', 'now']);
  assert.deepEqual(stepsModel(done, { names, releaseAt: at(5) })[4].note, [{ at: at(5) }, ' · 0 of 1 checks have a link']);
  assert.deepEqual(stepsModel(done, { names, result: 'Released late' }).map((x) => x.state), Array(5).fill('done'));
  assert.deepEqual(stepsModel({ ...base, state: 'REJECTED' }), []);
});

t('stepsCompactModel: narrow summary shows active step number, name, done count, and full screen-reader text', () => {
  const collecting = stepsModel({ ...base, createdAt: at(-2) }, { names, opener: 'Maya', humanDepts: ['legal'] });
  const c1 = stepsCompactModel(collecting);
  assert.equal(c1.summary, 'Stage 2 of 5: Requirements · 1 done');
  assert.equal(c1.active.name, 'Requirements');
  assert.match(c1.srFull, /1\. Opened \(done\), 2\. Requirements \(current step\)/);

  const pending = stepsModel({ ...base, state: 'PENDING_SIGNOFF', depts: { engineering: 'SUBMITTED', security: 'SUBMITTED', legal: 'SUBMITTED', marketing: 'SUBMITTED' } }, { names });
  const c2 = stepsCompactModel(pending);
  assert.equal(c2.summary, 'Stage 4 of 5: Approval · 3 done');

  const finished = stepsModel({ ...base, state: 'COMMITTED', depts: { engineering: 'ACK', security: 'ACK', legal: 'ACK', marketing: 'ACK' } }, { names, result: 'Released as planned' });
  const c3 = stepsCompactModel(finished);
  assert.equal(c3.summary, 'Stage 5 of 5: Released · 5 done');

  assert.equal(stepsCompactModel([]).summary, '');
});

t('plain words for backend sentences; what a person wrote in quotation marks is never changed; ids are not shown', () => {
  assert.equal(plainText('The proposal was escalated: hard conditions of "the proposal sign-off" cannot be met (prp_abc12345).'),
    'The request was sent to a person: must-have requirements of "the proposal sign-off" cannot be met (this item).');
  assert.equal(plainText('caller is not a member of engineering', { engineering: 'Engineering' }), 'caller is not a member of Engineering');
  assert.equal(plainText('Arbitration and sign off'), 'Rules and approval');
  assert.equal(localizeUtc('Release 2026-12-02 11:00 UTC, answer by 2026-12-01T08:00:00Z.', (iso) => `[${iso}]`), 'Release [2026-12-02T11:00:00Z], answer by [2026-12-01T08:00:00Z].');
  assert.equal(firstSentence('One two. Three four.'), 'One two.');
  assert.equal(firstSentence('a b c d e f', 3), 'a b c…');
});
console.log(`confluence: ${ok} passed`);
