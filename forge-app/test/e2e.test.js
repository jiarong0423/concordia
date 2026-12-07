/**
 * End to end through the service: three departments, constraints, arbitration, two-phase handshake, commit.
 * Every step is asserted (state, pending departments, plan contents, Jira calls, audit trail).
 */
import assert from 'node:assert/strict';
import { ConcordiaService } from '../src/core/service.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';

let n = 0;
const ok = (m) => console.log(`  ok ${++n} ${m}`);

const users = {
  'alice-eng': new Set(['engineering']),
  'bob-sec': new Set(['security']),
  'carol-legal': new Set(['legal']),
};
const directory = { deptsOf: async (acc) => users[acc] || new Set(), isDecider: async () => false };
const jiraLog = [];
const jira = {
  comment: async (key, msg) => { jiraLog.push({ type: 'comment', key, msg }); },
  onCommitted: async (key, plan) => { jiraLog.push({ type: 'commit', key, plan }); },
  onEscalated: async (key, reason) => { jiraLog.push({ type: 'escalate', key, reason }); },
};
const service = new ConcordiaService({ repo: new MemoryRepo(), directory, arbiter: new JsArbiter(), jira, clock: () => 1700000000000 });
const alice = { accountId: 'alice-eng', via: 'Engineering-Agent' };
const bob = { accountId: 'bob-sec', via: 'Security-Agent' };
const carolAgent = { accountId: 'carol-legal', via: 'Legal-Agent' };
const carolHuman = { accountId: 'carol-legal', via: 'Carol-Lawyer', channel: 'ui' };

const p = await service.createProposal(alice, { issueKey: 'OPS-142', title: 'Payment API Emergency Hotfix', summary: 'Patch token verification bypass', requiredDepts: 'engineering,security,legal' });
assert.equal(p.state, 'COLLECTING');
assert.deepEqual(p.requiredDepts, ['engineering', 'security', 'legal']);
ok('proposal opens in COLLECTING with the three required departments');

const eng = await service.submitConstraints(alice, { proposalId: p.proposalId, dept: 'engineering', expectedVersion: p.version, constraintsJson: JSON.stringify([{ kind: 'soft', type: 'release_asap', horizon_hours: 24, weight: 1.0 }]) });
assert.deepEqual([...eng.pendingDepts].sort(), ['legal', 'security']);
assert.ok(eng.version > p.version);
const sec = await service.submitConstraints(bob, { proposalId: p.proposalId, dept: 'security', expectedVersion: eng.version, constraintsJson: JSON.stringify([{ kind: 'hard', type: 'required_check', key: 'key_rotation' }]) });
assert.deepEqual(sec.pendingDepts, ['legal']);
assert.equal(sec.arbitration, undefined, 'no plan until everyone has spoken');
ok('pending departments shrink as each submits; no arbitration before the last one');

const legal = await service.submitConstraints(carolAgent, {
  proposalId: p.proposalId, dept: 'legal', expectedVersion: sec.version,
  constraintsJson: JSON.stringify([
    { kind: 'hard', type: 'required_check', key: 'gdpr_impact_review' },
    { kind: 'hard', type: 'review_duration', min_hours: 4, preferred_hours: 4 },
    { kind: 'soft', type: 'review_duration', min_hours: 4, preferred_hours: 24, weight: 1.0 },
  ]),
});
assert.deepEqual(legal.pendingDepts, []);
const chosen = legal.arbitration.chosen;
assert.equal(legal.arbitration.status, 'resolved');
assert.ok(chosen.review_hours >= 4, 'legal\'s hard minimum review is respected');
assert.ok(chosen.checks.includes('key_rotation') && chosen.checks.includes('gdpr_impact_review'), `checks: ${chosen.checks}`);
assert.ok(chosen.lead_hours >= chosen.review_hours, 'lead time covers the review');
assert.match(legal.arbitration.explanation, /^Release \d{4}-\d\d-\d\d \d\d:\d\d UTC/);
ok('the last submission triggers arbitration; the plan satisfies every hard constraint and explains itself');

const solId = chosen.id;
const a1 = await service.signOff(alice, { proposalId: p.proposalId, solutionId: solId, dept: 'engineering', decision: 'ack', expectedVersion: legal.version });
assert.equal(a1.state, 'PENDING_SIGNOFF');
assert.deepEqual([...a1.missing].sort(), ['legal', 'security']);
const a2 = await service.signOff(bob, { proposalId: p.proposalId, solutionId: solId, dept: 'security', decision: 'ack', expectedVersion: a1.version });
assert.deepEqual(a2.missing, ['legal']);
ok('handshake: acknowledgements are tracked one by one');

// Legal through the agent channel is only a draft: it must not complete the commit
const draft = await service.signOff(carolAgent, { proposalId: p.proposalId, solutionId: solId, dept: 'legal', decision: 'ack', expectedVersion: a2.version });
assert.notEqual(draft.state, 'COMMITTED', 'an agent cannot finish legal\'s sign-off');
assert.ok(!jiraLog.some((x) => x.type === 'commit'));
ok('legal via an agent is only a draft; nothing is committed');

const done = await service.signOff(carolHuman, { proposalId: p.proposalId, solutionId: solId, dept: 'legal', decision: 'ack', expectedVersion: draft.version ?? a2.version });
assert.equal(done.state, 'COMMITTED', JSON.stringify(done));
assert.equal(done.plan.solution_id, solId);
assert.deepEqual(Object.keys(done.plan.approvals).sort(), ['engineering', 'legal', 'security']);
assert.equal(done.plan.approvals.engineering, 'alice-eng');
assert.equal(done.plan.approvals.legal, 'carol-legal');
ok('a person confirms legal in the UI: COMMITTED, with who approved for each department');

assert.equal(jiraLog.filter((x) => x.type === 'commit').length, 1, 'exactly one commit notification');
assert.equal(jiraLog.filter((x) => x.type === 'escalate').length, 0);
assert.ok(jiraLog.some((x) => x.type === 'comment' && /opened/.test(x.msg)));
ok('Jira got exactly one commit, no escalation');

const audit = await service.getAuditTrail(alice, { proposalId: p.proposalId });
assert.equal(audit.chain.valid, true);
const tools = audit.events.map((e) => e.tool);
for (const t of ['create_proposal', 'submit_constraints', 'sign_off']) assert.ok(tools.includes(t), `audit has ${t}`);
assert.ok(audit.events.some((e) => e.tool === 'transition' && /COMMITTED/.test(e.result)));
assert.ok(audit.events.every((e) => e.at !== undefined && e.actor));
ok(`audit trail: ${audit.events.length} events, chain valid, create/submit/sign-off/commit all recorded`);
console.log('PASS e2e.test.js');
