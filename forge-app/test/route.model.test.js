/**
 * The overview of all releases (2026-12-01) as a pure model: the counts that filter, one lane per release on a shared
 * axis, the worst first, and what waits for this person.
 */
import assert from 'node:assert/strict';
import { routeModel, ROUTE_LIMIT } from '../static/ui/src/panel.js';

let ok = 0;
const t = (name, fn) => { fn(); ok += 1; console.log(`ok ${ok} - ${name}`); };
const NOW = Date.parse('2026-12-01T08:00:00Z');
const day = (d) => new Date(NOW + d * 86_400_000).toISOString();
const row = (id, over = {}) => ({ proposalId: id, issueKey: `K-${id}`, title: `T ${id}`, state: 'COLLECTING', releaseAt: null, deadline: null, dueAt: null, decided: false, stuck: false, stuckWhy: null, infeasible: false, waitingOnYou: false, yourTurn: [], oldestOwed: null, deptStates: [{ dept: 'engineering', state: 'owed' }], ...over });
const items = [
  row('fine'),
  row('done', { state: 'COMMITTED', decided: true, releaseAt: day(2), deptStates: [{ dept: 'engineering', state: 'in' }] }),
  row('slow', { stuck: true, stuckWhy: 'waiting', oldestOwed: { since: day(-2.5) } }),
  row('late', { stuck: true, stuckWhy: 'overdue', state: 'PENDING_SIGNOFF', releaseAt: day(4), waitingOnYou: true, yourTurn: [{ dept: 'engineering', what: 'signoff', since: day(-1), dueAt: day(-0.1) }] }),
  row('empty', { stuck: true, stuckWhy: 'nobody', deptStates: [{ dept: 'marketing', state: 'nobody' }] }),
  row('clash', { state: 'ESCALATED', infeasible: true, reason: 'No plan fits.', waitingOnYou: true, yourTurn: [{ dept: null, what: 'decision', since: day(-1), dueAt: null }] }),
  row('mine', { dueAt: day(1), waitingOnYou: true, yourTurn: [{ dept: 'engineering', what: 'conditions', since: day(-1), dueAt: day(1) }] }),
  row('far', { state: 'COMMITTED', decided: true, releaseAt: day(20) }),
];

t('counts: moving, stuck (nobody, overdue, owed over a day, or no time fits), waiting for me, releasing in 7 days', () => {
  const m = routeModel({ items }, NOW);
  assert.deepEqual(m.counts, { moving: 6, stuck: 4, mine: 3, soon: 2, total: 8, decided: 2 });
  assert.deepEqual(m.departments, ['engineering', 'marketing']);
});

t('one reason per row, the worst first', () => {
  const m = routeModel({ items }, NOW);
  assert.deepEqual(m.rows.slice(0, 5).map((r) => [r.proposalId, r.status]), [['clash', 'No time fits'], ['empty', 'Stuck: nobody listed'], ['late', 'Stuck: overdue'], ['slow', 'Stuck: 2d'], ['mine', 'Collecting']]);
});

t('lanes share one axis from now: decided runs to its diamond, stuck stops half way, no fit is its own line', () => {
  const m = routeModel({ items }, NOW);
  const by = Object.fromEntries(m.rows.map((r) => [r.proposalId, r]));
  assert.ok(by.done.diamond > 0 && by.done.diamond < by.far.diamond && by.far.diamond <= 1);
  assert.deepEqual([by.done.line.kind, by.done.line.to], ['decided', by.done.diamond]);
  assert.equal(by.late.line.kind, 'stuck');
  assert.ok(by.late.line.to < by.late.diamond, 'a stuck line stops before its release');
  assert.ok(by.slow.line.to <= 0.45);
  assert.deepEqual([by.clash.line.kind, by.fine.line.kind, by.fine.diamond], ['infeasible', 'nodate', null]);
});

t('the numbers filter: stuck, what I owe, the next seven days', () => {
  assert.deepEqual(routeModel({ items }, NOW, { filter: 'stuck' }).rows.map((r) => r.proposalId).sort(), ['clash', 'empty', 'late', 'slow']);
  assert.deepEqual(routeModel({ items }, NOW, { filter: 'mine' }).rows.map((r) => r.proposalId).sort(), ['clash', 'late', 'mine']);
  assert.deepEqual(routeModel({ items }, NOW, { filter: 'soon' }).rows.map((r) => r.proposalId).sort(), ['done', 'late']);
  assert.equal(routeModel({ items }, NOW, { filter: 'stuck' }).counts.total, 8, 'the counts stay those of everything');
});

t('needs you: earliest due first, each with its one action and how much of the time has gone', () => {
  const n = routeModel({ items }, NOW).needs;
  assert.deepEqual(n.map((x) => [x.proposalId, x.action, x.late]), [['late', 'Approve', true], ['mine', 'Answer', false], ['clash', 'Decide', false]]);
  assert.equal(n[1].used, 0.5);
  assert.deepEqual([n[2].dueAt, n[2].used], [null, null]);
});

t(`more than ${ROUTE_LIMIT} rows are counted, not drawn, until asked; bad input does not throw`, () => {
  const many = Array.from({ length: 19 }, (_, i) => row(`r${i}`));
  assert.deepEqual([ROUTE_LIMIT, routeModel({ items: many }, NOW).rows.length, routeModel({ items: many }, NOW).more], [15, 15, 4]);
  assert.equal(routeModel({ items: many }, NOW, { limit: 100 }).more, 0);
  assert.equal(routeModel(null, NOW).counts.total, 0);
});
console.log(`route: ${ok} passed`);
