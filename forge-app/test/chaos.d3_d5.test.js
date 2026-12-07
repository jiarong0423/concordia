/**
 * Chaos Engineering Test Suite — Dimensions 3 & 5:
 *   Dimension 3: Tamper-Evident Resilience & Cryptographic Hash Anchoring
 *   Dimension 5: Identity Boundary, Delegation Cycles & Masquerading Defenses
 *
 * Systematic multi-round penetration testing on:
 *   - src/core/auditChain.js
 *   - src/adapters/accessDirectory.js
 *   - src/adapters/groupDirectory.js
 *   - src/core/service.js
 *
 * Tested on both MemoryRepo and ForgeSqlRepo (SQLite) with fixed deterministic PRNG.
 */

import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { sqliteClient } from './helpers/sqliteClient.js';
import { createAccessDirectory } from '../src/adapters/accessDirectory.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { createJiraAdapter } from '../src/adapters/jiraAdapter.js';
import { chainHash, GENESIS, verifyChain, verifyWithAnchors } from '../src/core/auditChain.js';
import { ConcordiaError, Codes } from '../src/core/errors.js';

// Deterministic PRNG (Mulberry32) for reproducible attack fuzzing
function createPrng(seed = 20261108) {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (min, max) => min + Math.floor(next() * (max - min + 1)),
    pick: (arr) => arr[Math.floor(next() * arr.length)],
    chance: (p) => next() < p,
  };
}

let testIndex = 0;
const report = (round, desc) => console.log(`  [Round ${round}] ok ${++testIndex} - ${desc}`);

const ACC = (name) => `acct-${name}-000000`;
const H = 3_600_000;

console.log('================================================================================');
console.log('CHAOS ATTACK SUITE: DIMENSION 3 (CRYPTO) & DIMENSION 5 (IDENTITY BOUNDARY)');
console.log('Seed: 20261108 (100% Deterministic & Reproducible)');
console.log('================================================================================\n');

const REPO_FACTORIES = {
  MemoryRepo: () => new MemoryRepo(),
  ForgeSqlRepo: () => new ForgeSqlRepo(sqliteClient()),
};

for (const [repoName, makeRepo] of Object.entries(REPO_FACTORIES)) {
  console.log(`>>> Executing Adversarial Tests on Repository Backend: [${repoName}]`);
  const prng = createPrng(20261108);

  // ============================================================================
  // ROUND 1: Cyclic Delegation, Masquerading & Channel Boundary Penetration
  // ============================================================================
  console.log('\n--- Round 1: Cyclic Delegation, Masquerading & Channel Boundaries ---');

  // Test 1.1: Multi-level / Transitive Delegation Penetration (A -> B, B -> C)
  {
    let now = Date.parse('2026-11-08T00:00:00Z');
    const clock = () => now;
    const repo = makeRepo();
    const siteAdmins = new Set(['judge']);
    const directory = createAccessDirectory({
      repo,
      lookupGroups: async () => [],
      lookupMembers: async () => [],
      siteAdmin: async (id) => siteAdmins.has(id),
      ttlMs: 0,
      clock,
    });
    const app = createApp({ repo, directory, arbiter: new JsArbiter(), clock });
    const act = (key, inputs, who) => app.handleAction({ action: key, inputs, context: { accountId: who } });
    const ui = (call, payload, who) => app.handleUiResolver({ call, payload: payload ?? {}, context: { accountId: who } });

    const alice = ACC('alice');
    const bob = ACC('bob');
    const charlie = ACC('charlie');

    // Setup: Alice owns engineering
    await ui('addMember', { accountId: alice, dept: 'engineering' }, 'judge');
    assert.deepEqual((await act('who-am-i-action', {}, alice)).departments, ['engineering']);
    assert.deepEqual((await act('who-am-i-action', {}, bob)).departments, []);
    assert.deepEqual((await act('who-am-i-action', {}, charlie)).departments, []);

    // A delegates to B
    const del1 = await ui('setDelegate', { toAccountId: bob, hours: 24 }, alice);
    assert.ok(!del1.error, `Alice -> Bob delegation failed: ${JSON.stringify(del1)}`);
    assert.deepEqual((await act('who-am-i-action', {}, bob)).departments, ['engineering'], 'Bob acquired engineering via delegation');

    // Attack 1.1a: B attempts to transitively delegate A\'s role to C (B -> C)
    // In accessDirectory, delegation resolution is strictly one-level (ownDepts of delegator only).
    // Even if B sets a delegation to C in repo:
    await repo.setDelegation({ fromAccount: bob, toAccount: charlie, untilAt: now + 24 * H, setBy: bob, createdAt: now });
    // Directory deptsOf(C) must evaluate to EMPTY because Bob does not own engineering!
    const charlieDepts = await act('who-am-i-action', {}, charlie);
    assert.deepEqual(charlieDepts.departments, [], 'Transitive delegation strictly blocked: Charlie gets 0 departments');

    // Charlie attempts to create a proposal requiring engineering
    const propAttack = await act('create-proposal-action', { issueKey: 'SEC-101', title: 'T', requiredDepts: 'engineering,security' }, charlie);
    assert.equal(propAttack.error?.code, 'E_NOT_DEPT_MEMBER', 'Charlie cannot act on transitively delegated department');
    report(1, `[${repoName}] Transitive delegation A->B->C is strictly blocked; C gets 0 departments`);

    // Attack 1.1b: Mutual / Cyclic Delegation Loop (A -> B and B -> A)
    // A already delegated to B. Now B sets delegation to A.
    await repo.setDelegation({ fromAccount: bob, toAccount: alice, untilAt: now + 24 * H, setBy: bob, createdAt: now });
    // Directory lookups for Alice and Bob must NOT enter infinite loop or stack overflow
    const aliceDepts = await act('who-am-i-action', {}, alice);
    const bobDepts = await act('who-am-i-action', {}, bob);
    assert.deepEqual(aliceDepts.departments, ['engineering']);
    assert.deepEqual(bobDepts.departments, ['engineering']);
    report(1, `[${repoName}] Mutual delegation A<->B does not cycle or cause stack overflow; terminates in O(1)`);

    // Attack 1.1c: 3-Node Cycle (A -> B -> C -> A)
    const david = ACC('david');
    await repo.setDelegation({ fromAccount: alice, toAccount: bob, untilAt: now + 24 * H, setBy: alice, createdAt: now });
    await repo.setDelegation({ fromAccount: bob, toAccount: charlie, untilAt: now + 24 * H, setBy: bob, createdAt: now });
    await repo.setDelegation({ fromAccount: charlie, toAccount: david, untilAt: now + 24 * H, setBy: charlie, createdAt: now });
    await repo.setDelegation({ fromAccount: david, toAccount: alice, untilAt: now + 24 * H, setBy: david, createdAt: now });

    const davidDepts = await act('who-am-i-action', {}, david);
    assert.deepEqual(davidDepts.departments, [], 'Cycle node without own depts receives nothing');
    report(1, `[${repoName}] Multi-node delegation cycle (A->B->C->D->A) terminates cleanly without recursion`);

    // Attack 1.1d: Self-delegation attempt
    const selfDel = await ui('setDelegate', { toAccountId: alice }, alice);
    assert.equal(selfDel.error?.code, 'E_SCHEMA', 'Self delegation is rejected with E_SCHEMA');
    report(1, `[${repoName}] Self delegation A->A strictly blocked with E_SCHEMA`);
  }

  // Test 1.2: Non-Admin Masquerading & Privilege Escalation
  {
    const repo = makeRepo();
    const siteAdmins = new Set(['judge']);
    const directory = createAccessDirectory({
      repo,
      lookupGroups: async () => [],
      lookupMembers: async () => [],
      siteAdmin: async (id) => siteAdmins.has(id),
      ttlMs: 0,
    });
    const app = createApp({ repo, directory, arbiter: new JsArbiter() });
    const act = (key, inputs, who) => app.handleAction({ action: key, inputs, context: { accountId: who } });
    const ui = (call, payload, who) => app.handleUiResolver({ call, payload: payload ?? {}, context: { accountId: who } });

    const mallory = ACC('mallory');
    const alice = ACC('alice');
    const bob = ACC('bob');
    await ui('addMember', { accountId: alice, dept: 'engineering' }, 'judge');

    // Mallory (non-admin) tries to delegate on behalf of Alice
    const spoofDel = await ui('setDelegate', { fromAccountId: alice, toAccountId: bob, hours: 24 }, mallory);
    assert.equal(spoofDel.error?.code, 'E_FORBIDDEN', 'Non-admin masquerading in setDelegate blocked');

    // Mallory calls assignMeAll via UI
    const spoofAssignUI = await ui('assignMeAll', {}, mallory);
    assert.equal(spoofAssignUI.error?.code, 'E_FORBIDDEN', 'Non-admin assignMeAll via UI blocked');

    // Mallory calls assignMeAll via service with spoofed channel='api'
    await assert.rejects(
      () => app.service.assignMeAll({ accountId: mallory, via: 'agent', channel: 'api' }, {}),
      (err) => err instanceof ConcordiaError && err.code === Codes.FORBIDDEN,
      'assignMeAll via API channel blocked'
    );

    // Mallory calls admin table operations (addMember, removeMember, setClock)
    assert.equal((await ui('addMember', { accountId: bob, dept: 'security' }, mallory)).error?.code, 'E_FORBIDDEN');
    assert.equal((await ui('removeMember', { accountId: alice, dept: 'engineering' }, mallory)).error?.code, 'E_FORBIDDEN');
    assert.equal((await ui('setClock', { preset: 'business' }, mallory)).error?.code, 'E_FORBIDDEN');
    report(1, `[${repoName}] Non-admin privilege escalation on setDelegate, assignMeAll & admin ops 100% blocked`);

    // Legal department delegation lockdown
    const lena = ACC('lena');
    await ui('addMember', { accountId: lena, dept: 'legal' }, 'judge');
    const legalSelfDel = await ui('setDelegate', { toAccountId: bob, hours: 24 }, lena);
    assert.equal(legalSelfDel.error?.code, 'E_FORBIDDEN', 'Legal member cannot self-delegate Legal without admin privilege');
    report(1, `[${repoName}] Legal department delegation requires administrator role`);
  }

  // Test 1.3: Channel Spoofing & Legal Manual Confirmation Bypass
  {
    const repo = makeRepo();
    const siteAdmins = new Set(['judge']);
    const directory = createAccessDirectory({
      repo,
      lookupGroups: async () => [],
      lookupMembers: async () => [],
      siteAdmin: async (id) => siteAdmins.has(id),
      ttlMs: 0,
    });
    const app = createApp({ repo, directory, arbiter: new JsArbiter() });
    const act = (key, inputs, who) => app.handleAction({ action: key, inputs, context: { accountId: who } });
    const ui = (call, payload, who) => app.handleUiResolver({ call, payload: payload ?? {}, context: { accountId: who } });

    const eli = ACC('eli');
    const raj = ACC('raj');
    const lena = ACC('lena');
    await ui('addMember', { accountId: eli, dept: 'engineering' }, 'judge');
    await ui('addMember', { accountId: raj, dept: 'security' }, 'judge');
    await ui('addMember', { accountId: lena, dept: 'legal' }, 'judge');

    // Create proposal requiring legal
    const p = await act('create-proposal-action', { issueKey: 'LEG-1', title: 'Legal Contract Review', requiredDepts: 'engineering,security,legal' }, eli);
    assert.ok(p.proposalId);

    let v = p.version;
    const r1 = await act('submit-release-window-action', { proposalId: p.proposalId, expectedVersion: v, urgency: 'normal' }, eli);
    v = r1.version;
    const r2 = await act('submit-required-checks-action', { proposalId: p.proposalId, expectedVersion: v, checks: 'key_rotation' }, raj);
    v = r2.version;
    const r3 = await act('submit-review-requirement-action', { proposalId: p.proposalId, expectedVersion: v, minReviewHours: 4 }, lena);
    v = r3.version;

    const solId = r3.arbitration.chosen.id;

    // Engineering & security sign off
    const s1 = await act('sign-off-action', { proposalId: p.proposalId, solutionId: solId, dept: 'engineering', decision: 'ack', expectedVersion: v }, eli);
    v = s1.version;
    const s2 = await act('sign-off-action', { proposalId: p.proposalId, solutionId: solId, dept: 'security', decision: 'ack', expectedVersion: v }, raj);
    v = s2.version;

    // ATTACK: Agent attempts to sign off legal via handleAction while spoofing channel='ui' in inputs and context
    const spoofAgentAck = await act('sign-off-action', {
      proposalId: p.proposalId,
      solutionId: solId,
      dept: 'legal',
      decision: 'ack',
      expectedVersion: v,
      channel: 'ui', // Spoofed payload attribute
    }, lena);

    // Verify handleAction forced caller.channel='api', resulting in drafted=true rather than COMMITTED
    assert.equal(spoofAgentAck.drafted, true, 'Legal approval via API was only drafted');
    assert.match(spoofAgentAck.message, /A human must confirm it in the Concordia panel/);

    // Check status: Proposal is NOT committed
    const statusBefore = await act('get-status-action', { proposalId: p.proposalId }, eli);
    assert.notEqual(statusBefore.state, 'COMMITTED', 'Proposal must not reach COMMITTED via agent legal signoff');

    // ATTACK: Agent attempts to reject legal via handleAction
    const spoofAgentReject = await act('sign-off-action', {
      proposalId: p.proposalId,
      solutionId: solId,
      dept: 'legal',
      decision: 'reject',
      reason: 'Legal compliance objection',
      newConstraintsJson: JSON.stringify([{ kind: 'hard', type: 'review_duration', min_hours: 8, preferred_hours: 8 }]),
      expectedVersion: v,
      channel: 'ui',
    }, lena);
    assert.equal(spoofAgentReject.error?.code, 'E_FORBIDDEN', 'Legal reject via agent channel strictly prohibited');

    // Verify real human in UI panel can sign off legal
    const humanAck = await ui('signOff', {
      proposalId: p.proposalId,
      solutionId: solId,
      dept: 'legal',
      decision: 'ack',
      expectedVersion: v,
    }, lena);
    assert.ok(!humanAck.error, `Human legal signoff failed: ${JSON.stringify(humanAck)}`);
    assert.equal(humanAck.state, 'COMMITTED', 'Human UI legal signoff successfully committed');
    report(1, `[${repoName}] Channel spoofing cannot bypass legal human confirmation; agent forced to draft only`);

    // Direct invocation with empty/missing caller credentials
    const missingCaller = await app.handleAction({ action: 'who-am-i-action', inputs: {}, context: {} });
    assert.equal(missingCaller.error?.code, 'E_UNAUTHENTICATED');
    const emptyCaller = await app.handleUiResolver({ call: 'whoAmI', payload: {}, context: { accountId: '' } });
    assert.equal(emptyCaller.error?.code, 'E_UNAUTHENTICATED');
    report(1, `[${repoName}] Missing/empty caller identity 100% fail-closed with E_UNAUTHENTICATED`);
  }

  // Test 1.4: Directory Service Failure & Fail-Closed Invariants
  {
    const repo = makeRepo();
    let directoryShouldFail = true;
    const loggedErrors = [];
    const directory = createAccessDirectory({
      repo,
      lookupGroups: async () => {
        if (directoryShouldFail) throw new Error('Jira Directory Network Timeout 504');
        return ['concordia-eng'];
      },
      siteAdmin: async () => {
        if (directoryShouldFail) throw new Error('Jira Admin Lookup Service Unavailable');
        return true;
      },
      onError: (err) => loggedErrors.push(err.message),
      ttlMs: 0,
    });
    const app = createApp({ repo, directory, arbiter: new JsArbiter() });
    const act = (key, inputs, who) => app.handleAction({ action: key, inputs, context: { accountId: who } });

    const alice = ACC('alice');
    const res = await act('who-am-i-action', {}, alice);
    assert.deepEqual(res.departments, [], 'On network failure, departments fail-closed to empty');
    assert.equal(res.isAdministrator, false, 'On lookup failure, isAdministrator fails-closed to false');
    assert.ok(loggedErrors.length > 0, 'Errors were caught and logged without crashing');
    report(1, `[${repoName}] Directory network failures fail-closed 100% with 0 leaked permissions`);
  }

  // ============================================================================
  // ROUND 2: Cryptographic Hash Collision & Dual Anchor Divergence
  // ============================================================================
  console.log('\n--- Round 2: Cryptographic Hash Collisions & Dual Anchor Divergence ---');

  // Test 2.1: Remote Jira Anchor Write Failure & Network Partition Fork
  {
    const repo = makeRepo();
    const props = new Map();
    let jiraAnchorFails = true;

    const request = async (method, path, body) => {
      const m = path.match(/properties\/(concordia\.anchor\.[^/?]+)/);
      if (m && method === 'PUT') {
        if (jiraAnchorFails) {
          return { status: 503, json: async () => ({ error: 'Jira issue properties network partition' }) };
        }
        props.set(m[1], body);
        return { status: 200, json: async () => ({}) };
      }
      if (m && method === 'GET') {
        return props.has(m[1]) ? { status: 200, json: async () => ({ value: props.get(m[1]) }) } : { status: 404, json: async () => ({}) };
      }
      return { status: 200, json: async () => ({ fields: { project: { id: '1' }, issuetype: { subtask: false } } }) };
    };

    const jira = createJiraAdapter({ request });
    const directory = createGroupDirectory({ lookupGroups: async (id) => id === 'alice' ? ['concordia-eng'] : ['concordia-sec'] });
    const app = createApp({ repo, directory, arbiter: new JsArbiter(), jira });
    const act = (key, inputs, who) => app.handleAction({ action: key, inputs, context: { accountId: who } });

    // Step 1: Create and advance proposal to COMMITTED while Jira anchor write fails (network partition)
    const c = await act('create-proposal-action', { issueKey: 'PART-1', title: 'Network Partition Test', requiredDepts: 'engineering,security' }, 'alice');
    let v = c.version;
    const r1 = await act('submit-release-window-action', { proposalId: c.proposalId, expectedVersion: v, urgency: 'normal' }, 'alice'); v = r1.version;
    const r2 = await act('submit-required-checks-action', { proposalId: c.proposalId, expectedVersion: v, checks: 'key_rotation' }, 'bob'); v = r2.version;
    const sol = r2.arbitration.chosen.id;
    let s = await act('sign-off-action', { proposalId: c.proposalId, solutionId: sol, dept: 'engineering', decision: 'ack', expectedVersion: v }, 'alice'); v = s.version;
    s = await act('sign-off-action', { proposalId: c.proposalId, solutionId: sol, dept: 'security', decision: 'ack', expectedVersion: v }, 'bob');

    assert.equal(s.state, 'COMMITTED');
    assert.equal(props.has(`concordia.anchor.${c.proposalId}`), false, 'Precondition: Jira anchor was NOT written due to network outage');

    // Local audit chain remains valid and locally anchored
    const auditLocal = await act('get-audit-action', { proposalId: c.proposalId }, 'alice');
    assert.equal(auditLocal.chain.valid, true, 'Local chain remains intact');
    assert.ok(auditLocal.chain.head, 'Local head exists');

    // Step 2: Now simulate partition recovery where Jira issue property has a divergent/stale anchor from an older event
    const events = await repo.listAudit(c.proposalId);
    const staleEvent = events[1]; // older event in chain
    props.set(`concordia.anchor.${c.proposalId}`, { eventId: staleEvent.id, hash: '000000000000000000000000000000000000000000000000000000000000ffff' });

    // Enable Jira reads
    jiraAnchorFails = false;
    const auditDivergent = await app.service.getAuditTrail({ accountId: 'alice', channel: 'api' }, { proposalId: c.proposalId });
    assert.equal(auditDivergent.chain.valid, false, 'Divergent remote anchor detected as invalid');
    assert.match(auditDivergent.chain.reason, /rewritten/, 'Identifies anchor mismatch');
    assert.equal(auditDivergent.chain.anchor, 'Jira issue');
    report(2, `[${repoName}] Jira remote anchor divergence / partition recovery anomaly detected 100%`);
  }

  // Test 2.2: Intermediate History Tampering & Full Re-hash Attack
  {
    const repo = makeRepo();
    const props = new Map();
    const request = async (method, path, body) => {
      const m = path.match(/properties\/(concordia\.anchor\.[^/?]+)/);
      if (m && method === 'PUT') { props.set(m[1], body); return { status: 200, json: async () => ({}) }; }
      if (m && method === 'GET') return props.has(m[1]) ? { status: 200, json: async () => ({ value: props.get(m[1]) }) } : { status: 404, json: async () => ({}) };
      return { status: 200, json: async () => ({ fields: { project: { id: '1' }, issuetype: { subtask: false } } }) };
    };

    const jira = createJiraAdapter({ request });
    const directory = createGroupDirectory({ lookupGroups: async (id) => id === 'alice' ? ['concordia-eng'] : ['concordia-sec'] });
    const app = createApp({ repo, directory, arbiter: new JsArbiter(), jira });
    const act = (key, inputs, who) => app.handleAction({ action: key, inputs, context: { accountId: who } });

    // Normal commit
    const c = await act('create-proposal-action', { issueKey: 'REHASH-1', title: 'Rehash Attack Test', requiredDepts: 'engineering,security' }, 'alice');
    let v = c.version;
    const r1 = await act('submit-release-window-action', { proposalId: c.proposalId, expectedVersion: v, urgency: 'normal' }, 'alice'); v = r1.version;
    const r2 = await act('submit-required-checks-action', { proposalId: c.proposalId, expectedVersion: v, checks: 'key_rotation' }, 'bob'); v = r2.version;
    const sol = r2.arbitration.chosen.id;
    let s = await act('sign-off-action', { proposalId: c.proposalId, solutionId: sol, dept: 'engineering', decision: 'ack', expectedVersion: v }, 'alice'); v = s.version;
    s = await act('sign-off-action', { proposalId: c.proposalId, solutionId: sol, dept: 'security', decision: 'ack', expectedVersion: v }, 'bob');
    assert.equal(s.state, 'COMMITTED');

    // Precondition: Jira property anchor exists
    assert.ok(props.has(`concordia.anchor.${c.proposalId}`), 'Jira issue property anchor recorded');
    const jiraAnchor = props.get(`concordia.anchor.${c.proposalId}`);

    // ATTACK: Tamper with intermediate node in database, then recalculate all SHA-256 hashes
    if (repoName === 'MemoryRepo') {
      const chainList = repo._audit.get(c.proposalId);
      // Tamper with middle event
      const mid = Math.floor(chainList.length / 2);
      chainList[mid].result = 'HACKED_BY_ADVERSARY';

      // Perform Full Re-hash Attack
      let prev = chainList[0].prevHash;
      for (let i = 0; i < chainList.length; i++) {
        chainList[i].prevHash = prev;
        chainList[i].hash = chainHash(prev, chainList[i]);
        prev = chainList[i].hash;
      }
      // Also tamper with local setting anchor to match the rehashed head
      repo._settings.set(`anchor:${c.proposalId}`, {
        value: { eventId: chainList.at(-1).id, hash: chainList.at(-1).hash },
        updatedBy: 'system',
        updatedAt: Date.now(),
      });
    } else {
      // ForgeSqlRepo backend
      const client = repo._db;
      const rows = client.db.prepare('SELECT * FROM audit_log WHERE proposal_id = ? ORDER BY seq').all(c.proposalId);
      const mid = Math.floor(rows.length / 2);
      client.db.prepare('UPDATE audit_log SET result = ? WHERE seq = ?').run('HACKED_BY_ADVERSARY', rows[mid].seq);

      // Re-hash everything in SQLite
      let prev = GENESIS;
      const updatedRows = client.db.prepare('SELECT * FROM audit_log WHERE proposal_id = ? ORDER BY seq').all(c.proposalId);
      let lastHash = '';
      let lastId = '';
      for (const r of updatedRows) {
        const e = { id: r.id, proposalId: r.proposal_id, at: Number(r.at), actor: r.actor, via: r.via, tool: r.tool, result: r.result, version: r.version };
        const h = chainHash(prev, e);
        client.db.prepare('UPDATE audit_log SET prev_hash = ?, hash = ? WHERE seq = ?').run(prev, h, r.seq);
        prev = h;
        lastHash = h;
        lastId = r.id;
      }
      // Overwrite local anchor setting
      client.db.prepare('UPDATE settings SET v = ? WHERE k = ?').run(JSON.stringify({ eventId: lastId, hash: lastHash }), `anchor:${c.proposalId}`);
    }

    // Step 3: Verify local chain alone verifies!
    const eventsTampered = await repo.listAudit(c.proposalId);
    const localPlain = verifyChain(eventsTampered);
    assert.equal(localPlain.valid, true, 'Precondition: Bare hash chain verifies because re-hash was mathematically consistent');

    // Step 4: Verify with remote immutable Jira anchor
    const auditVerified = await app.service.getAuditTrail({ accountId: 'alice', channel: 'api' }, { proposalId: c.proposalId });
    assert.equal(auditVerified.chain.valid, false, 'Re-hash attack 100% intercepted by remote Jira anchor');
    assert.match(auditVerified.chain.reason, /rewritten/);
    assert.equal(auditVerified.chain.anchor, 'Jira issue');
    report(2, `[${repoName}] Full history rewrite & re-hash attack 100% detected by immutable Jira anchor`);
  }

  // Test 2.3: Deterministic Pseudo-Random Fuzzing against SHA-256 Chain
  {
    const repo = makeRepo();
    const directory = createGroupDirectory({ lookupGroups: async () => ['concordia-eng'] });
    const app = createApp({ repo, directory, arbiter: new JsArbiter() });
    const act = (key, inputs, who) => app.handleAction({ action: key, inputs, context: { accountId: who } });

    const c = await act('create-proposal-action', { issueKey: 'FUZZ-1', title: 'Fuzzing Audit Chain', requiredDepts: 'engineering,security' }, 'alice');
    await act('submit-release-window-action', { proposalId: c.proposalId, expectedVersion: c.version }, 'alice');

    const originalEvents = await repo.listAudit(c.proposalId);
    assert.ok(originalEvents.length >= 2);

    let detectedCount = 0;
    const NUM_TRIALS = 60;
    const MUTABLE_FIELDS = ['id', 'at', 'actor', 'via', 'tool', 'result', 'prevHash', 'hash'];

    for (let t = 0; t < NUM_TRIALS; t++) {
      // Clone events
      const cloned = originalEvents.map((e) => ({ ...e }));
      const targetIdx = prng.int(0, cloned.length - 1);
      const targetField = prng.pick(MUTABLE_FIELDS);

      // Perform random mutation
      if (targetField === 'at') {
        cloned[targetIdx].at += prng.int(1, 1000);
      } else if (targetField === 'hash' || targetField === 'prevHash') {
        const chars = cloned[targetIdx][targetField].split('');
        const pos = prng.int(0, chars.length - 1);
        chars[pos] = chars[pos] === 'a' ? 'b' : 'a';
        cloned[targetIdx][targetField] = chars.join('');
      } else {
        cloned[targetIdx][targetField] += `_mut_${t}`;
      }

      const res = verifyChain(cloned);
      if (!res.valid) detectedCount++;
    }

    assert.equal(detectedCount, NUM_TRIALS, `Every bit/field mutation must be detected (detected ${detectedCount}/${NUM_TRIALS})`);
    report(2, `[${repoName}] Cryptographic fuzzing: ${NUM_TRIALS}/${NUM_TRIALS} random audit mutations detected (0 false negatives)`);
  }

  // ============================================================================
  // ROUND 3: Revoked Account Last-Second Signing & Phantom Operations
  // ============================================================================
  console.log('\n--- Round 3: Revoked Account Last-Second Signing & Phantom Operations ---');

  // Test 3.1: App-Level Member Revocation Immediate Cut-off (0ms window)
  {
    let now = Date.parse('2026-11-08T12:00:00Z');
    const clock = () => now;
    const repo = makeRepo();
    const directory = createAccessDirectory({
      repo,
      lookupGroups: async () => [],
      siteAdmin: async (id) => id === 'judge',
      clock,
      ttlMs: 30_000,
    });
    const app = createApp({ repo, directory, arbiter: new JsArbiter(), clock });
    const act = (key, inputs, who) => app.handleAction({ action: key, inputs, context: { accountId: who } });
    const ui = (call, payload, who) => app.handleUiResolver({ call, payload: payload ?? {}, context: { accountId: who } });

    const eve = ACC('eve');
    const bob = ACC('bob');
    await ui('addMember', { accountId: eve, dept: 'engineering' }, 'judge');
    await ui('addMember', { accountId: bob, dept: 'security' }, 'judge');

    // Create proposal
    const p = await act('create-proposal-action', { issueKey: 'REV-1', title: 'Revocation Test', requiredDepts: 'engineering,security' }, eve);
    let v = p.version;
    const r1 = await act('submit-release-window-action', { proposalId: p.proposalId, expectedVersion: v, urgency: 'normal' }, eve); v = r1.version;
    const r2 = await act('submit-required-checks-action', { proposalId: p.proposalId, expectedVersion: v, checks: 'key_rotation' }, bob); v = r2.version;
    const solId = r2.arbitration.chosen.id;

    // Eve verifies her identity and pre-loads cache
    const who = await act('who-am-i-action', {}, eve);
    assert.deepEqual(who.departments, ['engineering']);

    // Admin immediately revokes Eve at this exact moment
    const rev = await ui('removeMember', { accountId: eve, dept: 'engineering' }, 'judge');
    assert.equal(rev.removed, true);

    // Eve attempts last-second sign-off in the exact same millisecond
    const attack = await act('sign-off-action', {
      proposalId: p.proposalId,
      solutionId: solId,
      dept: 'engineering',
      decision: 'ack',
      expectedVersion: v,
    }, eve);

    assert.equal(attack.error?.code, 'E_NOT_DEPT_MEMBER', 'Immediate cache eviction blocked revoked user');
    report(3, `[${repoName}] Immediate app-level revocation purges cache; last-second sign-off rejected`);
  }

  // Test 3.2: Directory-Level External Revocation & TTL Expiry
  {
    let now = Date.parse('2026-11-08T14:00:00Z');
    const clock = () => now;
    const repo = makeRepo();

    const activeDirectoryMembers = new Set(['bob', 'eve']);
    const directory = createGroupDirectory({
      lookupGroups: async (id) => activeDirectoryMembers.has(id) ? ['concordia-eng'] : [],
      ttlMs: 30_000,
      clock,
    });
    const app = createApp({ repo, directory, arbiter: new JsArbiter(), clock });
    const act = (key, inputs, who) => app.handleAction({ action: key, inputs, context: { accountId: who } });

    // Eve queries whoami at t0 -> cache is warm
    const pre = await act('who-am-i-action', {}, 'eve');
    assert.deepEqual(pre.departments, ['engineering']);

    // Eve is revoked in central corporate directory (e.g. LDAP / Atlassian Admin)
    activeDirectoryMembers.delete('eve');

    // Attempt before TTL expires (cache still valid for 30s)
    now += 15_000; // +15s
    const mid = await act('who-am-i-action', {}, 'eve');
    assert.deepEqual(mid.departments, ['engineering'], 'Within TTL cache retains previous state');

    // Clock crosses TTL boundary (+31s total)
    now += 16_000; // now +31s
    const post = await act('who-am-i-action', {}, 'eve');
    assert.deepEqual(post.departments, [], 'After TTL expiry, revoked directory status takes effect');

    // Eve attempts sign-off with expired directory privileges
    const p = await act('create-proposal-action', { issueKey: 'TTL-1', title: 'TTL Test', requiredDepts: 'engineering,security' }, 'bob');
    const signAttack = await act('submit-release-window-action', { proposalId: p.proposalId, expectedVersion: p.version }, 'eve');
    assert.equal(signAttack.error?.code, 'E_NOT_DEPT_MEMBER', 'Sign-off after TTL expiry fails-closed');
    report(3, `[${repoName}] Corporate directory revocation takes effect upon TTL expiry; fails-closed`);
  }

  // Test 3.3: Directory Suspension / 401 / 500 Outage on Revocation
  {
    let now = Date.parse('2026-11-08T16:00:00Z');
    const clock = () => now;
    const repo = makeRepo();
    let accountStatus = 'active';

    const directory = createGroupDirectory({
      lookupGroups: async (id) => {
        if (accountStatus === 'suspended') {
          throw new Error('HTTP 401 Unauthorized: User account disabled');
        }
        return ['concordia-eng'];
      },
      ttlMs: 10_000,
      clock,
      onError: () => {}, // suppress stderr in test
    });
    const app = createApp({ repo, directory, arbiter: new JsArbiter(), clock });
    const act = (key, inputs, who) => app.handleAction({ action: key, inputs, context: { accountId: who } });

    assert.deepEqual((await act('who-am-i-action', {}, 'user1')).departments, ['engineering']);

    // Account suspended in IAM
    accountStatus = 'suspended';
    now += 35_000; // expire service _deptCache and groupDirectory cache

    const suspendedAttempt = await act('who-am-i-action', {}, 'user1');
    assert.deepEqual(suspendedAttempt.departments, [], 'Suspended/errored IAM account yields empty departments');
    report(3, `[${repoName}] Directory account suspension (HTTP 401/error) fails-closed 100%`);
  }

  // Test 3.4: Delegation Expiration & Last-Millisecond Revocation
  {
    let now = Date.parse('2026-11-08T18:00:00Z');
    const clock = () => now;
    const repo = makeRepo();
    const directory = createAccessDirectory({
      repo,
      lookupGroups: async () => [],
      siteAdmin: async (id) => id === 'judge',
      clock,
      ttlMs: 0,
    });
    const app = createApp({ repo, directory, arbiter: new JsArbiter(), clock });
    const act = (key, inputs, who) => app.handleAction({ action: key, inputs, context: { accountId: who } });
    const ui = (call, payload, who) => app.handleUiResolver({ call, payload: payload ?? {}, context: { accountId: who } });

    const alice = ACC('alice');
    const bob = ACC('bob');
    await ui('addMember', { accountId: alice, dept: 'engineering' }, 'judge');

    // Alice delegates to Bob for 2 hours
    await ui('setDelegate', { toAccountId: bob, hours: 2 }, alice);
    assert.deepEqual((await act('who-am-i-action', {}, bob)).departments, ['engineering']);

    // Advance clock by 2 hours and 1 millisecond
    now += 2 * H + 1;
    assert.deepEqual((await act('who-am-i-action', {}, bob)).departments, [], 'Delegation expired automatically');

    // Re-delegate for 2 hours
    await ui('setDelegate', { toAccountId: bob, hours: 2 }, alice);
    assert.deepEqual((await act('who-am-i-action', {}, bob)).departments, ['engineering']);

    // Explicit early cancellation
    await ui('clearDelegate', {}, alice);
    assert.deepEqual((await act('who-am-i-action', {}, bob)).departments, [], 'Delegation cancelled explicitly');
    report(3, `[${repoName}] Delegation expires deterministically at untilAt and on clearDelegate`);
  }

  // Test 3.5: OCC Replay Attack & Stale SolutionId Interception
  {
    const repo = makeRepo();
    const directory = createGroupDirectory({
      lookupGroups: async (id) => id === 'alice' ? ['concordia-eng'] : ['concordia-sec'],
    });
    const app = createApp({ repo, directory, arbiter: new JsArbiter() });
    const act = (key, inputs, who) => app.handleAction({ action: key, inputs, context: { accountId: who } });

    const c = await act('create-proposal-action', { issueKey: 'OCC-1', title: 'OCC Replay Attack Test', requiredDepts: 'engineering,security' }, 'alice');
    let v = c.version;
    const r1 = await act('submit-release-window-action', { proposalId: c.proposalId, expectedVersion: v, urgency: 'normal' }, 'alice'); v = r1.version;
    const r2 = await act('submit-required-checks-action', { proposalId: c.proposalId, expectedVersion: v, checks: 'key_rotation' }, 'bob'); v = r2.version;
    const validSolId = r2.arbitration.chosen.id;

    // Alice records payload for version v
    const stalePayload = {
      proposalId: c.proposalId,
      solutionId: validSolId,
      dept: 'engineering',
      decision: 'ack',
      expectedVersion: v,
    };

    // Valid sign-off advances version to v + 1
    const validAck = await act('sign-off-action', stalePayload, 'alice');
    assert.equal(validAck.version, v + 1);

    // ATTACK: Mallory / Replay bot replays the exact same payload with stale expectedVersion
    const replayAttack = await act('sign-off-action', stalePayload, 'alice');
    assert.equal(replayAttack.error?.code, 'E_VERSION_CONFLICT', 'Replay with stale version blocked by OCC');

    // ATTACK: Attacker provides stale/non-matching solutionId
    const staleSolAttack = await act('sign-off-action', {
      proposalId: c.proposalId,
      solutionId: 's999-r0',
      dept: 'security',
      decision: 'ack',
      expectedVersion: validAck.version,
    }, 'bob');
    assert.equal(staleSolAttack.error?.code, 'E_STATE_INVALID', 'Sign-off with non-existent/stale solutionId blocked');
    report(3, `[${repoName}] Replay attacks and phantom sign-offs blocked by OCC and solutionId guards`);
  }
}

console.log('\n================================================================================');
console.log(`ALL CHAOS D3 & D5 PENETRATION ATTACKS PASSED: ${testIndex} CHECKS VERIFIED 100%`);
console.log('Cryptographic Integrity & Identity Boundary Invariants Fully Preserved.');
console.log('================================================================================');
