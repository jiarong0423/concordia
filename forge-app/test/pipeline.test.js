/**
 * The path to one release time (2026-12-01): the picture says only what the board and the blocker list say.
 */
import assert from 'node:assert/strict';
import { pipelineModel } from '../static/ui/src/panel.js';

let ok = 0;
const t = (name, fn) => { fn(); ok += 1; console.log(`ok ${ok} - ${name}`); };
const NOW = Date.parse('2026-12-01T08:00:00Z');
const at = (h) => new Date(NOW + h * 3_600_000).toISOString();
const base = { state: 'COLLECTING', requiredDepts: ['engineering', 'security', 'marketing'], depts: { engineering: 'SUBMITTED', security: 'WAITING', marketing: 'WAITING' } };
const stuck = {
  hold: { releaseAt: at(40), actBy: at(10), provisional: true, conflict: false },
  blockers: [{ dept: 'marketing', noOne: true, what: 'conditions', waited: '2 h' }, { dept: 'security', noOne: false, what: 'conditions', waited: '2 h' }],
};

t('collecting: each department as it stands, the earliest time and the runway', () => {
  const m = pipelineModel(base, stuck, NOW);
  assert.deepEqual(m.nodes.map((n) => [n.dept, n.tone]), [['engineering', 'green'], ['security', 'amber'], ['marketing', 'red']]);
  assert.equal(m.nodes[1].note, 'owes conditions · 2 h');
  assert.match(m.nodes[2].note, /^nobody listed/);
  assert.deepEqual(m.release, { tone: 'blue', label: 'Earliest release if nothing is added', at: at(40) });
  assert.deepEqual([m.runway.pct, m.runway.late, m.waiting], [25, false, 2]);
});

t('the time to answer has passed: marked late, never a negative bar', () => {
  const m = pipelineModel(base, { ...stuck, hold: { ...stuck.hold, actBy: at(-1) } }, NOW);
  assert.deepEqual([m.runway.late, m.runway.pct], [true, 0]);
});

t('before the blocker list arrives nothing is invented', () => {
  const m = pipelineModel(base, null, NOW);
  assert.equal(m.release.label, 'No release time yet');
  assert.equal(m.runway, null);
  assert.equal(m.nodes[1].note, 'owes conditions');
});

t('conflict and escalation show no time', () => {
  assert.equal(pipelineModel(base, { hold: { conflict: true }, blockers: [] }, NOW).release.at, null);
  assert.equal(pipelineModel({ ...base, state: 'ESCALATED' }, stuck, NOW).release.label, 'A person must decide');
});

t('sign-off: approvals owed against the proposed time', () => {
  const m = pipelineModel({ ...base, state: 'PENDING_SIGNOFF', releaseAt: at(30), depts: { engineering: 'ACK', security: 'SUBMITTED', marketing: 'DRAFT' } }, { hold: { releaseAt: at(30), actBy: at(5) }, blockers: [] }, NOW);
  assert.deepEqual(m.nodes.map((n) => n.note), ['approved', 'owes approval', 'draft waits for a person']);
  assert.equal(m.release.label, 'Proposed release');
});

t('decided: the time, no runway, nobody waited for; withdrawn: no picture', () => {
  const m = pipelineModel({ ...base, state: 'COMMITTED', releaseAt: at(30), depts: { engineering: 'ACK', security: 'ACK', marketing: 'ACK' } }, stuck, NOW);
  assert.deepEqual([m.release.label, m.runway, m.waiting], ['Release decided', null, 0]);
  assert.equal(pipelineModel({ ...base, state: 'REJECTED' }, null, NOW), null);
});

console.log(`pipeline: ${ok} passed`);
