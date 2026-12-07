/**
 * At a glance (2026-11-16): the decision, one sentence of why, and who it waits for, from the board's own facts.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { glanceFacts } from '../static/ui/src/panel.js';

let ok = 0;
const t = (name, fn) => { fn(); ok += 1; console.log(`ok ${ok} - ${name}`); };
const arb = { chosen: { release_at: 29000000, review_hours: 4, checks: [] }, explanation: 'Release Friday 10:00 meets every hard condition. Legal gets 24h. Marketing after Thursday.' };

t('collecting: no plan yet, waits for those who have not answered', () => {
  const g = glanceFacts({ state: 'COLLECTING', arbitration: null, depts: { eng: 'SUBMITTED', legal: 'WAITING', sec: 'WAITING' } });
  assert.deepEqual(g, { decision: 'open', releaseAt: null, why: '', waitingFor: ['legal', 'sec'] });
});

t('plan proposed: first sentence of why, waits for everyone not yet approved', () => {
  const g = glanceFacts({ state: 'PENDING_SIGNOFF', arbitration: arb, depts: { eng: 'ACK', legal: 'DRAFT', sec: 'SUBMITTED' } });
  assert.equal(g.decision, 'proposed');
  assert.equal(g.why, 'Release Friday 10:00 meets every hard condition.');
  assert.deepEqual(g.waitingFor, ['legal', 'sec'], 'a draft from an agent still needs a person');
  assert.equal(g.releaseAt, 29000000);
});

t('decided: nobody is waited for', () => {
  const g = glanceFacts({ state: 'COMMITTED', arbitration: arb, depts: { eng: 'ACK', legal: 'ACK' } });
  assert.deepEqual([g.decision, g.waitingFor], ['decided', []]);
});

t('closed and escalated never invent a reason', () => {
  assert.deepEqual(glanceFacts({ state: 'REJECTED', arbitration: arb, depts: { eng: 'WAITING' } }), { decision: 'closed', releaseAt: 29000000, why: '', waitingFor: [] });
  assert.equal(glanceFacts({ state: 'ESCALATED', arbitration: arb, depts: {} }).why, '');
});

t('bad input does not throw', () => {
  assert.deepEqual(glanceFacts(), { decision: 'open', releaseAt: null, why: '', waitingFor: [] });
  assert.equal(glanceFacts({ state: 'PENDING_SIGNOFF', arbitration: { chosen: {}, explanation: 42 } }).why, '');
});

t('the main card reads: head (at a glance), then the five steps, then the graph with the release time; the reason sits with the plan', () => {
  const src = readFileSync(new URL('../static/ui/src/panel.js', import.meta.url), 'utf8');
  assert.match(src.slice(src.indexOf('function caseHead('), src.indexOf('function dueBox(')), /'aria-label': 'At a glance'/);
  const card = src.slice(src.indexOf('function proposalView('), src.indexOf('function closedView('));
  // The course team's relay takes the steps' place in the same order (design 2026-12-04).
  const hero = card.slice(card.indexOf("const hero = h('div', { class: `card hero${relay ? ' has-relay' : ''}` },"));
  assert.match(hero, /relay \?\? steps,/);
  assert.match(card, /const steps = stepsView\(p,/);
  const i = hero.indexOf('caseHead(p, action.el)'), j = hero.indexOf('steps,'), k = hero.indexOf('graph,');
  assert.ok(i > 0 && j > i && k > j, 'head, then the steps, then the graph');
  assert.match(src.slice(src.indexOf('function ledger('), src.indexOf('function relationMap(')), /glanceFacts\(p\)[\s\S]*said\(g\.why\)/);
});

console.log(`glance: ${ok} passed`);
