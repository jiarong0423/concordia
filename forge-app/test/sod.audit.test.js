/**
 * SoD (Segregation of Duties) self-approval audit and detection tests.
 *
 * Verifies:
 * 1. Pure function detectSod for various combinations.
 * 2. When distinct individuals approve each department:
 *    - No SoD warning (sod_warning: false).
 *    - No SoD audit event in chain.
 *    - Jira comment and property have no SoD warning.
 *    - SHA-256 audit chain is valid.
 * 3. When the same account_id signs off 2 or more departments:
 *    - Does NOT block commit (flow completes to COMMITTED).
 *    - sod_warning: true, sod_notice: "Multi-department self-approval detected: <accountId> approved for [departments]".
 *    - Audit trail contains explicit 'sod_warning' audit event.
 *    - Jira writeback includes SoD warning in comment and decision property.
 *    - SHA-256 tamper-evident hash chain remains completely valid.
 * 4. Demo mode (1 administrator approves all departments):
 *    - Reaches COMMITTED smoothly without obstruction.
 *    - Accurately captures multi-department conflict in audit trail and Jira.
 * 5. _commitIfReady path properly detects SoD and appends audit event.
 */
import assert from 'node:assert/strict';
import { ConcordiaService } from '../src/core/service.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { createJiraAdapter } from '../src/adapters/jiraAdapter.js';
import { verifyChain, verifyWithAnchors } from '../src/core/auditChain.js';
import { detectSod, describeCommitted } from '../src/core/tasks.js';

let n = 0;
const ok = (m) => console.log(`  ok ${++n} ${m}`);

// ---------------------------------------------------------------- 1. Unit: detectSod
{
  // No signoffs or empty
  assert.equal(detectSod({}).sod_warning, false);
  assert.equal(detectSod([]).sod_warning, false);

  // Different people
  const distinct = { engineering: 'alice', security: 'bob', legal: 'carol' };
  assert.equal(detectSod(distinct).sod_warning, false);
  assert.equal(detectSod(distinct).sod_notice, null);

  // Array of distinct signoffs
  const distinctList = [
    { dept: 'engineering', account_id: 'alice', decision: 'ack' },
    { dept: 'security', account_id: 'bob', decision: 'ack' },
  ];
  assert.equal(detectSod(distinctList).sod_warning, false);

  // Single person signs off 2 departments
  const dual = { engineering: 'alice', security: 'alice', legal: 'carol' };
  const rDual = detectSod(dual);
  assert.equal(rDual.sod_warning, true);
  assert.equal(
    rDual.sod_notice,
    'Multi-department self-approval detected: alice approved for [engineering, security]'
  );

  // Array format
  const dualList = [
    { dept: 'engineering', account_id: 'alice', decision: 'ack' },
    { dept: 'security', account_id: 'alice', decision: 'ack' },
    { dept: 'legal', account_id: 'carol', decision: 'ack' },
  ];
  const rDualList = detectSod(dualList);
  assert.equal(rDualList.sod_warning, true);
  assert.equal(
    rDualList.sod_notice,
    'Multi-department self-approval detected: alice approved for [engineering, security]'
  );

  // 1 person signs off 3 departments (Demo mode)
  const triple = { engineering: 'admin', security: 'admin', legal: 'admin' };
  const rTriple = detectSod(triple);
  assert.equal(rTriple.sod_warning, true);
  assert.equal(
    rTriple.sod_notice,
    'Multi-department self-approval detected: admin approved for [engineering, legal, security]'
  );

  ok('detectSod correctly flags multi-department approvals and formats sod_notice');
}

// ---------------------------------------------------------------- 2. Flow: Distinct sign-offs (no SoD warning)
{
  const users = {
    alice: new Set(['engineering']),
    bob: new Set(['security']),
    carol: new Set(['legal']),
  };
  const directory = { deptsOf: async (acc) => users[acc] || new Set(), isDecider: async () => false };
  const jiraCalls = [];
  const jira = {
    comment: async (key, msg) => { jiraCalls.push({ type: 'comment', key, msg }); },
    onCommitted: async (key, plan) => { jiraCalls.push({ type: 'commit', key, plan }); },
    onEscalated: async (key, reason) => { jiraCalls.push({ type: 'escalate', key, reason }); },
  };
  const repo = new MemoryRepo();
  const service = new ConcordiaService({ repo, directory, arbiter: new JsArbiter(), jira, clock: () => 1700000000000 });

  const alice = { accountId: 'alice', via: 'agent' };
  const bob = { accountId: 'bob', via: 'agent' };
  const carol = { accountId: 'carol', via: 'ui', channel: 'ui' };

  const p = await service.createProposal(alice, {
    issueKey: 'PROJ-1',
    title: 'Safe Release',
    requiredDepts: 'engineering,security,legal',
  });

  const e = await service.submitConstraints(alice, {
    proposalId: p.proposalId,
    dept: 'engineering',
    expectedVersion: p.version,
    constraintsJson: JSON.stringify([{ kind: 'soft', type: 'release_asap', horizon_hours: 24 }]),
  });
  const s = await service.submitConstraints(bob, {
    proposalId: p.proposalId,
    dept: 'security',
    expectedVersion: e.version,
    constraintsJson: JSON.stringify([{ kind: 'hard', type: 'required_check', key: 'key_rotation' }]),
  });
  const l = await service.submitConstraints(carol, {
    proposalId: p.proposalId,
    dept: 'legal',
    expectedVersion: s.version,
    constraintsJson: JSON.stringify([{ kind: 'hard', type: 'review_duration', min_hours: 4, preferred_hours: 4 }]),
  });

  const solId = l.arbitration.chosen.id;
  const s1 = await service.signOff(alice, { proposalId: p.proposalId, solutionId: solId, dept: 'engineering', decision: 'ack', expectedVersion: l.version });
  const s2 = await service.signOff(bob, { proposalId: p.proposalId, solutionId: solId, dept: 'security', decision: 'ack', expectedVersion: s1.version });
  const done = await service.signOff(carol, { proposalId: p.proposalId, solutionId: solId, dept: 'legal', decision: 'ack', expectedVersion: s2.version });

  assert.equal(done.state, 'COMMITTED');
  assert.equal(done.sod_warning, false);
  assert.equal(done.sod_notice, null);
  assert.equal(done.plan.sod_warning, false);

  const audit = await service.getAuditTrail(alice, { proposalId: p.proposalId });
  assert.equal(audit.chain.valid, true);
  assert.ok(!audit.events.some((evt) => evt.tool === 'sod_warning'), 'no sod_warning event when approvers are distinct');

  // Verify describeCommitted has no SoD warning
  const commentText = describeCommitted(done.plan, done.plan.tasks, 'arbitration explanation');
  assert.ok(!commentText.includes('one person approved more than one step'));

  ok('distinct sign-offs commit without SoD warning or audit notice, chain valid');
}

// ---------------------------------------------------------------- 3. Flow: Multi-department self-approval detected & audited
{
  // Alice is both Engineering and Security
  const users = {
    alice: new Set(['engineering', 'security']),
    carol: new Set(['legal']),
  };
  const directory = { deptsOf: async (acc) => users[acc] || new Set(), isDecider: async () => false };
  const jiraRequests = [];
  const jira = createJiraAdapter({
    request: async (method, path, body) => {
      jiraRequests.push({ method, path, body });
      return { status: 200, json: async () => ({}) };
    },
  });
  const repo = new MemoryRepo();
  const service = new ConcordiaService({ repo, directory, arbiter: new JsArbiter(), jira, clock: () => 1700000000000 });

  const alice = { accountId: 'alice', via: 'agent' };
  const carol = { accountId: 'carol', via: 'ui', channel: 'ui' };

  const p = await service.createProposal(alice, {
    issueKey: 'SEC-101',
    title: 'Payment Gateway Update',
    requiredDepts: 'engineering,security,legal',
  });

  let v = p.version;
  const e = await service.submitConstraints(alice, {
    proposalId: p.proposalId,
    dept: 'engineering',
    expectedVersion: v,
    constraintsJson: JSON.stringify([{ kind: 'soft', type: 'release_asap', horizon_hours: 24 }]),
  });
  v = e.version;

  const s = await service.submitConstraints(alice, {
    proposalId: p.proposalId,
    dept: 'security',
    expectedVersion: v,
    constraintsJson: JSON.stringify([{ kind: 'hard', type: 'required_check', key: 'key_rotation' }]),
  });
  v = s.version;

  const l = await service.submitConstraints(carol, {
    proposalId: p.proposalId,
    dept: 'legal',
    expectedVersion: v,
    constraintsJson: JSON.stringify([{ kind: 'hard', type: 'review_duration', min_hours: 4, preferred_hours: 4 }]),
  });
  v = l.version;

  const solId = l.arbitration.chosen.id;

  // Alice signs off for Engineering
  const s1 = await service.signOff(alice, { proposalId: p.proposalId, solutionId: solId, dept: 'engineering', decision: 'ack', expectedVersion: v });
  v = s1.version;

  // Alice ALSO signs off for Security (SoD conflict!)
  const s2 = await service.signOff(alice, { proposalId: p.proposalId, solutionId: solId, dept: 'security', decision: 'ack', expectedVersion: v });
  v = s2.version;

  // Carol signs off for Legal
  const done = await service.signOff(carol, { proposalId: p.proposalId, solutionId: solId, dept: 'legal', decision: 'ack', expectedVersion: v });

  // 1. Must NOT block: reaches COMMITTED
  assert.equal(done.state, 'COMMITTED');

  // 2. Clear SoD warning & notice on return value and plan
  assert.equal(done.sod_warning, true);
  const expectedNotice = 'Multi-department self-approval detected: alice approved for [engineering, security]';
  assert.equal(done.sod_notice, expectedNotice);
  assert.equal(done.plan.sod_warning, true);
  assert.equal(done.plan.sod_notice, expectedNotice);

  // 3. Stored in repository
  const stored = await repo.getProposal(p.proposalId);
  assert.equal(stored.outcome.plan.sod_warning, true);
  assert.equal(stored.outcome.plan.sod_notice, expectedNotice);

  // 4. Audit trail includes explicit SoD warning event
  const audit = await service.getAuditTrail(alice, { proposalId: p.proposalId });
  const sodEvent = audit.events.find((evt) => evt.tool === 'sod_warning');
  assert.ok(sodEvent, 'audit trail contains sod_warning event');
  assert.equal(sodEvent.result, expectedNotice);
  assert.equal(sodEvent.actor, 'system');

  // 5. SHA-256 chain is 100% valid
  assert.equal(audit.chain.valid, true);
  const rawEvents = await repo.listAudit(p.proposalId);
  assert.equal(verifyChain(rawEvents).valid, true);

  // 6. Jira write-back comment contains the warning
  const commentCalls = jiraRequests.filter((r) => r.path.includes('/comment'));
  const commitCommentCall = commentCalls[commentCalls.length - 1];
  assert.ok(commitCommentCall, 'Jira commit comment was posted');
  const commentText = JSON.stringify(commitCommentCall.body);
  assert.ok(commentText.includes('Note: one person approved more than one step'), 'comment text says one person approved twice');
  assert.ok(!commentText.includes('SoD'), 'no audit jargon in the comment');
  assert.ok(commentText.includes('(Engineering, Security)'), `comment names the departments: ${commentText}`);
  // the person is an @mention (Jira shows the display name), never a raw account id in the text (2026-11-08)
  const nodes = commitCommentCall.body.body.content.flatMap((x) => x.content ?? []);
  const sodLine = commitCommentCall.body.body.content.find((x) => (x.content ?? []).some((n) => n.type === 'text' && n.text.includes('approved more than one step')));
  assert.ok(sodLine.content.some((n) => n.type === 'mention' && n.attrs.id === 'alice'), 'SoD line @mentions the person');
  assert.ok(!nodes.some((n) => n.type === 'text' && /\balice\b/.test(n.text)), 'no raw account id in comment text');
  assert.ok(!commentText.includes('{{mention:'), 'no unrendered mention placeholder');

  // 7. Jira write-back property contains sod_warning flag and notice
  const propCall = jiraRequests.find((r) => r.path.includes(`/properties/concordia.decision.${p.proposalId}`));
  assert.ok(propCall, 'Jira decision property was saved');
  assert.equal(propCall.body.sod_warning, true);
  assert.equal(propCall.body.sod_notice, expectedNotice);

  // 8. Audit report includes SoD warning in timeline and markdown
  const report = await service.getAuditReport(alice, { proposalId: p.proposalId });
  assert.equal(report.chain.valid, true);
  assert.ok(report.entries.some((e) => e.what.startsWith('Note: one person approved more than one step') && !e.what.includes('SoD')));
  assert.ok(report.export.markdown.includes('one person approved more than one step'));

  ok('multi-department self-approval commits with sod_warning=true, audit event, Jira notice, and valid chain');
}

// ---------------------------------------------------------------- 4. Demo Mode: 1 person signs off all 3 departments
{
  const users = {
    admin: new Set(['engineering', 'security', 'legal']),
  };
  const directory = { deptsOf: async (acc) => users[acc] || new Set(), isDecider: async () => false };
  const jiraRequests = [];
  const jira = createJiraAdapter({
    request: async (method, path, body) => {
      jiraRequests.push({ method, path, body });
      return { status: 200, json: async () => ({}) };
    },
  });
  const repo = new MemoryRepo();
  const service = new ConcordiaService({ repo, directory, arbiter: new JsArbiter(), jira, clock: () => 1700000000000 });

  const admin = { accountId: 'admin', via: 'ui', channel: 'ui' };

  const p = await service.createProposal(admin, {
    issueKey: 'DEMO-42',
    title: 'Full Demo Run',
    requiredDepts: 'engineering,security,legal',
  });

  let v = p.version;
  const e = await service.submitConstraints(admin, {
    proposalId: p.proposalId,
    dept: 'engineering',
    expectedVersion: v,
    constraintsJson: JSON.stringify([{ kind: 'soft', type: 'release_asap', horizon_hours: 24 }]),
  });
  v = e.version;
  const s = await service.submitConstraints(admin, {
    proposalId: p.proposalId,
    dept: 'security',
    expectedVersion: v,
    constraintsJson: JSON.stringify([{ kind: 'hard', type: 'required_check', key: 'key_rotation' }]),
  });
  v = s.version;
  const l = await service.submitConstraints(admin, {
    proposalId: p.proposalId,
    dept: 'legal',
    expectedVersion: v,
    constraintsJson: JSON.stringify([{ kind: 'hard', type: 'review_duration', min_hours: 4, preferred_hours: 4 }]),
  });
  v = l.version;

  const solId = l.arbitration.chosen.id;

  // Admin signs off all 3 in demo mode
  const s1 = await service.signOff(admin, { proposalId: p.proposalId, solutionId: solId, dept: 'engineering', decision: 'ack', expectedVersion: v });
  v = s1.version;
  const s2 = await service.signOff(admin, { proposalId: p.proposalId, solutionId: solId, dept: 'security', decision: 'ack', expectedVersion: v });
  v = s2.version;
  const done = await service.signOff(admin, { proposalId: p.proposalId, solutionId: solId, dept: 'legal', decision: 'ack', expectedVersion: v });

  assert.equal(done.state, 'COMMITTED');
  assert.equal(done.sod_warning, true);
  const expectedNotice = 'Multi-department self-approval detected: admin approved for [engineering, legal, security]';
  assert.equal(done.sod_notice, expectedNotice);

  const audit = await service.getAuditTrail(admin, { proposalId: p.proposalId });
  assert.equal(audit.chain.valid, true);
  const sodEvent = audit.events.find((evt) => evt.tool === 'sod_warning');
  assert.ok(sodEvent);
  assert.equal(sodEvent.result, expectedNotice);

  ok('demo mode: 1 administrator approving all departments completes with SoD evidence and valid chain');
}

// ---------------------------------------------------------------- 5. _commitIfReady path
{
  const users = {
    alice: new Set(['engineering', 'security']),
  };
  const directory = { deptsOf: async (acc) => users[acc] || new Set(), isDecider: async () => false };
  const jiraRequests = [];
  const jira = createJiraAdapter({
    request: async (method, path, body) => {
      jiraRequests.push({ method, path, body });
      return { status: 200, json: async () => ({}) };
    },
  });
  const repo = new MemoryRepo();
  const service = new ConcordiaService({ repo, directory, arbiter: new JsArbiter(), jira, clock: () => 1700000000000 });

  const alice = { accountId: 'alice', via: 'agent' };

  const p = await service.createProposal(alice, {
    issueKey: 'ASYNC-1',
    title: 'Async commit proposal',
    requiredDepts: 'engineering,security',
  });

  let v = p.version;
  const e = await service.submitConstraints(alice, {
    proposalId: p.proposalId,
    dept: 'engineering',
    expectedVersion: v,
    constraintsJson: JSON.stringify([{ kind: 'soft', type: 'release_asap', horizon_hours: 24 }]),
  });
  v = e.version;
  const s = await service.submitConstraints(alice, {
    proposalId: p.proposalId,
    dept: 'security',
    expectedVersion: v,
    constraintsJson: JSON.stringify([{ kind: 'hard', type: 'required_check', key: 'key_rotation' }]),
  });
  v = s.version;
  const solId = s.arbitration.chosen.id;

  const arb = await repo.getLatestArbitration(p.proposalId);
  // Pre-seed signoffs in repo directly (simulating concurrent or asynchronous approvals)
  await repo.addSignoff({
    id: 'sig_1',
    arbitrationId: arb.id,
    dept: 'engineering',
    solutionId: solId,
    decision: 'ack',
    accountId: 'alice',
    status: 'final',
    reason: '',
    createdAt: 1700000000000,
  });
  await repo.addSignoff({
    id: 'sig_2',
    arbitrationId: arb.id,
    dept: 'security',
    solutionId: solId,
    decision: 'ack',
    accountId: 'alice',
    status: 'final',
    reason: '',
    createdAt: 1700000000000,
  });

  // Call _commitIfReady
  const res = await service._commitIfReady(p.proposalId);
  assert.ok(res);
  assert.equal(res.state, 'COMMITTED');
  assert.equal(res.sod_warning, true);
  assert.equal(
    res.sod_notice,
    'Multi-department self-approval detected: alice approved for [engineering, security]'
  );

  const audit = await service.getAuditTrail(alice, { proposalId: p.proposalId });
  assert.equal(audit.chain.valid, true);
  assert.ok(audit.events.some((evt) => evt.tool === 'sod_warning'));

  ok('_commitIfReady path flags SoD warning, records audit event, and keeps chain valid');
}

console.log('PASS sod.audit.test.js');
