/**
 * A Jira due date that has already passed (2026-11-09). It used to be treated as a hard deadline: the plan said
 * "11589.0h after the Jira due date", Marketing's preparation time was refused and an old issue jumped ahead of every
 * other release. Now it is information only: no deadline, no huge numbers, a plain sentence, and the person who opens a
 * proposal is told once (an @mention comment). Readable durations everywhere.
 */
import assert from 'node:assert/strict';
import { ConcordiaService } from '../src/core/service.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { humanDuration } from '../src/core/humanDuration.js';

const C = (a) => JSON.stringify(a);
const NOW = Date.parse('2026-11-09T08:00:00Z');

// 1. durations read as words, never "11589.0h"
assert.equal(humanDuration(40), 'about 40 minutes');
assert.equal(humanDuration(28 * 60 + 20), 'about 28 hours');
assert.equal(humanDuration(73 * 60), 'about 3 days');
assert.equal(humanDuration(11589 * 60), 'about 16 months');
assert.equal(humanDuration(NaN), 'some time');
console.log('  ok 1 durations in words');

function setup(dueDate) {
  const notes = [];
  const service = new ConcordiaService({
    repo: new MemoryRepo(),
    directory: { deptsOf: async () => new Set(['marketing', 'legal', 'engineering']), isDecider: async () => true, isAdmin: async () => false },
    arbiter: new JsArbiter(),
    clock: () => NOW,
    context: { forIssue: async () => ({ source: 'jira-issue', nodes: [{ id: 'issue:MC-1', type: 'issue', label: 'Campaign', metadata: {} }], edges: [], suggestedDepts: [], deadlineHint: { date: dueDate, from: 'due date' }, issueId: '1' }) },
    jira: { comment: async () => {}, notify: async (issueKey, people, text) => notes.push({ issueKey, people, text }), onCommitted: async () => {}, onEscalated: async () => {} },
  });
  return { service, notes };
}
const me = { accountId: 'mia', via: 'test', channel: 'ui' };

// 2. past due date: the opener is told once; the plan resolves, has no huge numbers and says the date passed
{
  const { service, notes } = setup('2025-07-14');
  const p = await service.createProposal(me, { issueKey: 'MC-1', title: 'Pricing launch', requiredDepts: 'marketing,legal' });
  const told = notes.filter((n) => /has already passed/.test(n.text));
  assert.equal(told.length, 1, 'one proactive notice');
  assert.deepEqual(told[0].people, ['mia'], 'to the person who opened it');
  assert.match(told[0].text, /2025-07-14/);
  await service.submitConstraints(me, { proposalId: p.proposalId, dept: 'marketing', expectedVersion: 1, constraintsJson: C([{ kind: 'hard', type: 'prep_after_release', prep_hours: 8 }]) });
  const r = await service.submitConstraints(me, { proposalId: p.proposalId, dept: 'legal', expectedVersion: 2, constraintsJson: C([{ kind: 'hard', type: 'review_duration', min_hours: 24, preferred_hours: 24 }]) });
  assert.equal(r.arbitration?.status, 'resolved', `marketing preparation is no longer refused: ${JSON.stringify(r.arbitration).slice(0, 200)}`);
  const text = r.arbitration.explanation;
  assert.ok(!/\d+\.\d+h/.test(text), `no raw hour counts: ${text}`);
  assert.match(text, /The Jira due date \(2025-07-14\) has already passed/);
  assert.match(text, /after planning\)/);
  console.log('  ok 2 past due date: opener told once; preparation allowed; plan text says the date passed, no hour counts');
}

// 3. a future due date is still a deadline and nobody is told anything
{
  const { service, notes } = setup('2026-11-20');
  const p = await service.createProposal(me, { issueKey: 'MC-1', title: 'Launch', requiredDepts: 'engineering,legal' });
  assert.equal(notes.filter((n) => /already passed/.test(n.text)).length, 0);
  await service.submitConstraints(me, { proposalId: p.proposalId, dept: 'engineering', expectedVersion: 1, constraintsJson: C([{ kind: 'soft', type: 'release_asap', horizon_hours: 24, weight: 1 }]) });
  const r = await service.submitConstraints(me, { proposalId: p.proposalId, dept: 'legal', expectedVersion: 2, constraintsJson: C([{ kind: 'hard', type: 'review_duration', min_hours: 24, preferred_hours: 24 }]) });
  assert.match(r.arbitration.explanation, /Meets the Jira due date \(2026-11-20\)/);
  assert.ok(!/already passed/.test(r.arbitration.explanation));
  console.log('  ok 3 a future due date stays a deadline; no notice');
}
console.log('PASS deadline.passed.test.js');
