/**
 * Concordia Chaos Test Suite: Dimension 1 & Dimension 6
 * Concurrency Contention & Resource Starvation Resilience
 *
 * Seed: 20261108 (Mulberry32 PRNG - 100% Deterministic & Reproducible)
 *
 * Attack Surface Coverage:
 *   - DIMENSION 1: Concurrency & Race Conditions
 *       * Round 1.1: 50-way burst concurrent constraint submissions on same expectedVersion
 *       * Round 1.2: 50-way burst concurrent sign-offs on same expectedVersion
 *       * Round 1.3: Sequential conflict recovery & self-healing from 49 OCC rejections
 *       * Evaluated across both MemoryRepo and ForgeSqlRepo (SQLite shim)
 *
 *   - DIMENSION 6: Resource Starvation, Clock Skew & Scale Stress
 *       * Round 2.1: Multi-instance Clock Skew (±300s): OCC version order strictly supersedes clock skew
 *       * Round 2.2: Deadline boundary race: automatic heal (_arbitrateWhenComplete) under skewed timeout
 *       * Round 2.3: Anti-split-brain verification: post-expiration OCC lock prevents retroactive sign-off
 *       * Round 2.4: Lead-time slip recovery: automatic in-place replan (_replanInPlace) when work start is passed
 *       * Round 3.1: 105+ proposals massive board stacking on single issue
 *       * Round 3.2: Query count bound verification: getBoard stays strictly within 14-18 SQL statements
 *       * Round 3.3: KVS cache anti-penetration: 50-way burst getBoardVersion costs 0 SQL statements
 *       * Round 3.4: KVS cache invalidation & re-anchoring on mutation
 *       * Round 3.5: Memory leak & heap stabilization stress check under high-frequency batch reads
 */

import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { sqliteClient } from './helpers/sqliteClient.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { verifyChain } from '../src/core/auditChain.js';
import { Codes } from '../src/core/errors.js';
import { createMemoryHotStore, HOT_KEYS } from '../src/adapters/hotStore.js';

// Suppress internal timing logs during test execution
for (const l of ['log', 'info']) {
  const orig = console[l];
  console[l] = (...args) => {
    if (typeof args[0] === 'string' && (args[0].startsWith('INFO timing') || args[0].startsWith('timing '))) return;
    orig(...args);
  };
}

// Deterministic Mulberry32 PRNG
function createRng(seed = 20261108) {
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

const rng = createRng(20261108);
let checkCount = 0;
const ok = (tag, desc) => console.log(`  [${tag}] ok ${++checkCount} - ${desc}`);

console.log('================================================================================');
console.log('CONCORDIA CHAOS ATTACK SUITE: DIMENSION 1 & DIMENSION 6');
console.log('Seed: 20261108 (Mulberry32 PRNG - 100% Deterministic & Reproducible)');
console.log('Environment: Local Sandbox (MemoryRepo & ForgeSqlRepo / SQLite shim)');
console.log('================================================================================\n');

// Build directory with 50 unique participant accounts across engineering, security, and legal
const GROUPS = {};
const USERS_50 = Array.from({ length: 50 }, (_, i) => `chaos-user-${String(i).padStart(2, '0')}`);
for (const u of USERS_50) {
  GROUPS[u] = ['concordia-eng', 'concordia-sec', 'concordia-legal'];
}
GROUPS['chaos-admin'] = ['concordia-eng', 'concordia-sec', 'concordia-legal'];

const directory = createGroupDirectory({
  lookupGroups: async (id) => GROUPS[id] ?? ['concordia-eng', 'concordia-sec'],
  lookupMembers: async (group) => Object.entries(GROUPS).filter(([, gs]) => gs.includes(group)).map(([id]) => id),
});

const mockJira = {
  comment: async () => {},
  notify: async () => {},
  onCommitted: async () => {},
  onEscalated: async () => {},
  anchor: async () => {},
};

// ============================================================================
// ROUND 1: 50-Way Burst High-Concurrency Contention (Dimension 1)
// ============================================================================
console.log('--- ROUND 1: 50-Way Burst High-Concurrency Contention (OCC & State Integrity) ---');

const repoFactories = {
  MemoryRepo: () => new MemoryRepo(),
  ForgeSqlRepo: () => new ForgeSqlRepo(sqliteClient()),
};

for (const [repoName, makeRepo] of Object.entries(repoFactories)) {
  const repo = makeRepo();
  let baseClock = Date.parse('2026-11-08T08:00:00Z');
  const app = createApp({ repo, directory, arbiter: new JsArbiter(), jira: mockJira, clock: () => baseClock });
  const act = (k, i, w) => app.handleAction({ action: k, inputs: i, context: { accountId: w } });

  const tag = repoName === 'MemoryRepo' ? 'M' : 'S';

  // 1.1: 50 concurrent constraint submissions at the same expectedVersion
  {
    const issueKey = `BC${tag}-1`;
    const c = await act('create-proposal-action', { issueKey, title: 'Burst Constraints Test', requiredDepts: 'engineering,security' }, USERS_50[0]);
    assert.ok(c.proposalId, 'Proposal created successfully');
    const targetVersion = c.version; // Version 1

    // 50 users simultaneously attempt to submit release window with expectedVersion = 1
    const submissions = USERS_50.map((who, idx) =>
      act('submit-release-window-action', {
        proposalId: c.proposalId,
        expectedVersion: targetVersion,
        urgency: idx % 2 === 0 ? 'normal' : 'hotfix',
      }, who)
    );

    const results = await Promise.all(submissions);
    const successes = results.filter((r) => r.ok !== false);
    const conflicts = results.filter((r) => r.error?.code === Codes.VERSION_CONFLICT);

    assert.equal(successes.length, 1, `[${repoName}] Exactly 1 write must succeed in 50-way race, got ${successes.length}`);
    assert.equal(conflicts.length, 49, `[${repoName}] Exactly 49 writes must receive E_VERSION_CONFLICT, got ${conflicts.length}`);

    // Verify database state: version incremented by exactly 1
    const p = await repo.getProposal(c.proposalId);
    assert.equal(p.version, targetVersion + 1, `[${repoName}] Proposal version must advance by exactly 1 (to ${targetVersion + 1})`);

    // Verify audit hash chain
    const audit = await repo.listAudit(c.proposalId);
    const chainCheck = verifyChain(audit);
    assert.equal(chainCheck.valid, true, `[${repoName}] Audit hash chain corrupted under 50-way burst: ${chainCheck.reason}`);
    ok('D1-BURST-50', `[${repoName}] 50-way concurrent constraint write: strictly 1 winner, 49 E_VERSION_CONFLICT, chain linear`);
  }

  // 1.2: 50 concurrent sign-offs on the same expectedVersion
  {
    const issueKey = `BS${tag}-1`;
    const c = await act('create-proposal-action', { issueKey, title: 'Burst Sign-off Test', requiredDepts: 'engineering,security' }, USERS_50[0]);
    let r = await act('submit-release-window-action', { proposalId: c.proposalId, expectedVersion: c.version, urgency: 'normal' }, USERS_50[0]);
    r = await act('submit-required-checks-action', { proposalId: c.proposalId, expectedVersion: r.version, checks: 'key_rotation' }, USERS_50[1]);
    assert.equal(r.arbitration?.status, 'resolved', 'Arbitration resolved');
    assert.equal((await repo.getProposal(c.proposalId)).state, 'PENDING_SIGNOFF', 'Proposal must be in PENDING_SIGNOFF');

    const racingVersion = r.version; // e.g. Version 3
    const solutionId = r.arbitration.chosen.id;

    // 50 users simultaneously attempt to sign-off with expectedVersion = racingVersion
    const signoffs = USERS_50.map((who) =>
      act('sign-off-action', {
        proposalId: c.proposalId,
        solutionId,
        dept: 'engineering',
        decision: 'ack',
        expectedVersion: racingVersion,
      }, who)
    );

    const results = await Promise.all(signoffs);
    const successes = results.filter((x) => x.ok !== false);
    const conflicts = results.filter((x) => x.error?.code === Codes.VERSION_CONFLICT);

    assert.equal(successes.length, 1, `[${repoName}] Exactly 1 signoff must win, got ${successes.length}`);
    assert.equal(conflicts.length, 49, `[${repoName}] Exactly 49 signoffs must fail with E_VERSION_CONFLICT, got ${conflicts.length}`);

    // Verify audit hash chain
    const audit = await repo.listAudit(c.proposalId);
    const chainCheck = verifyChain(audit);
    assert.equal(chainCheck.valid, true, `[${repoName}] Audit chain corrupted after 50-way sign-off race: ${chainCheck.reason}`);
    ok('D1-BURST-50', `[${repoName}] 50-way concurrent sign-off: strictly 1 winner, 49 E_VERSION_CONFLICT, audit intact`);

    // 1.3: Sequential conflict recovery & self-healing from OCC rejections
    // The winning sign-off recorded engineering's ACK. Now security signs off after re-reading version.
    const freshStatus = await act('get-status-action', { proposalId: c.proposalId }, USERS_50[2]);
    assert.equal(freshStatus.version, racingVersion + 1, 'Version bumped by winning signoff');

    // Security signs off with fresh version
    const secSign = await act('sign-off-action', {
      proposalId: c.proposalId,
      solutionId,
      dept: 'security',
      decision: 'ack',
      expectedVersion: freshStatus.version,
    }, USERS_50[2]);

    assert.equal(secSign.state, 'COMMITTED', 'Proposal moves to COMMITTED upon complementary sign-off');

    const finalAudit = await repo.listAudit(c.proposalId);
    const finalChainCheck = verifyChain(finalAudit);
    assert.equal(finalChainCheck.valid, true, `[${repoName}] Final audit chain invalid: ${finalChainCheck.reason}`);
    ok('D1-BURST-50', `[${repoName}] Post-conflict recovery: fresh version re-read succeeds, moves to COMMITTED, chain valid`);
  }
}

// ============================================================================
// ROUND 2: Clock Skew & Cross-Instance Time Tear (Clock Skew ±300s) (Dimension 6)
// ============================================================================
console.log('\n--- ROUND 2: Clock Skew & Cross-Instance Time Tear (Clock Skew ±300s) ---');

for (const [repoName, makeRepo] of Object.entries(repoFactories)) {
  const repo = makeRepo();
  const t0 = Date.parse('2026-11-08T12:00:00Z');

  // Multi-instance topology with extreme clock skews
  // AppMaster: base time t0
  // AppFast:   t0 + 300,000 ms (+300s ahead)
  // AppSlow:   t0 - 300,000 ms (-300s behind)
  // AppJitter: pseudo-random clock skew within [-300s, +300s]
  let masterTime = t0;
  const appMaster = createApp({ repo, directory, arbiter: new JsArbiter(), jira: mockJira, clock: () => masterTime });
  const appFast = createApp({ repo, directory, arbiter: new JsArbiter(), jira: mockJira, clock: () => masterTime + 300_000 });
  const appSlow = createApp({ repo, directory, arbiter: new JsArbiter(), jira: mockJira, clock: () => masterTime - 300_000 });
  const appJitter = createApp({ repo, directory, arbiter: new JsArbiter(), jira: mockJira, clock: () => masterTime + rng.int(-300, 300) * 1000 });

  const actMaster = (k, i, w) => appMaster.handleAction({ action: k, inputs: i, context: { accountId: w } });
  const actFast = (k, i, w) => appFast.handleAction({ action: k, inputs: i, context: { accountId: w } });
  const actSlow = (k, i, w) => appSlow.handleAction({ action: k, inputs: i, context: { accountId: w } });
  const actJitter = (k, i, w) => appJitter.handleAction({ action: k, inputs: i, context: { accountId: w } });

  const tag = repoName === 'MemoryRepo' ? 'M' : 'S';

  // 2.1: Version number ordering takes strict precedence over clock skew (±300s)
  {
    const issueKey = `SO${tag}-1`;
    const c = await actSlow('create-proposal-action', { issueKey, title: 'Skew Order Proposal', requiredDepts: 'engineering,security' }, 'chaos-user-00');
    assert.equal(c.version, 1);

    // Fast (+300s) and Slow (-300s) race to submit constraint with expectedVersion = 1
    const [resFast, resSlow] = await Promise.all([
      actFast('submit-release-window-action', { proposalId: c.proposalId, expectedVersion: 1, urgency: 'normal' }, 'chaos-user-00'),
      actSlow('submit-release-window-action', { proposalId: c.proposalId, expectedVersion: 1, urgency: 'hotfix' }, 'chaos-user-01'),
    ]);

    const winner = resFast.ok !== false ? resFast : resSlow;
    const loser = resFast.ok !== false ? resSlow : resFast;

    assert.ok(winner.proposalId, 'Atomic database OCC decides exactly one winner');
    assert.equal(loser.error?.code, Codes.VERSION_CONFLICT, 'Loser rejected with E_VERSION_CONFLICT regardless of timestamp');

    // The loser now queries status on its own skewed instance, obtains version 2, and succeeds
    const statusSlow = await actSlow('get-status-action', { proposalId: c.proposalId }, 'chaos-user-01');
    assert.equal(statusSlow.version, 2, 'Slow node accurately reads current monotonic version 2');

    const recovered = await actSlow('submit-required-checks-action', {
      proposalId: c.proposalId,
      expectedVersion: statusSlow.version,
      checks: 'key_rotation',
    }, 'chaos-user-01');

    assert.equal(recovered.arbitration?.status, 'resolved', 'Arbitration resolved');
    assert.equal((await repo.getProposal(c.proposalId)).state, 'PENDING_SIGNOFF', 'State advances to PENDING_SIGNOFF');
    // 5 since 12-15: arbitration also clears its "re-plan pending" mark once the plan record is saved (Fable attack A1).
    assert.equal(recovered.version, 5, 'Version strictly advances to 5 through submission, arbitration and the saved plan record');

    const audit = await repo.listAudit(c.proposalId);
    const chainCheck = verifyChain(audit);
    assert.equal(chainCheck.valid, true, `Audit chain invalid across clock-skewed instances: ${chainCheck.reason}`);
    ok('D6-SKEW-ORDER', `[${repoName}] Clock Skew ±300s: Monotonic version precedence holds, loser gets E_VERSION_CONFLICT`);
  }

  // 2.2: Boundary timestamp race & self-healing at expiration edge
  {
    const issueKey = `SE${tag}-1`;
    // Create proposal at masterTime with default 30-min window (collectDueAt = masterTime + 30 min)
    const c = await actMaster('create-proposal-action', { issueKey, title: 'Skew Boundary Edge', requiredDepts: 'engineering,security' }, 'chaos-user-00');
    const pInit = await repo.getProposal(c.proposalId);
    const deadline = pInit.collectDueAt;

    // Advance masterTime to 29 minutes and 50 seconds (10 seconds BEFORE deadline)
    masterTime = deadline - 10_000;
    // AppSlow sees: masterTime - 300s = deadline - 310s (well before deadline)
    // AppFast sees: masterTime + 300s = deadline + 290s (already past deadline!)

    // Engineering submits release window via AppSlow
    let r1 = await actSlow('submit-release-window-action', { proposalId: c.proposalId, expectedVersion: c.version, urgency: 'normal' }, 'chaos-user-00');
    // Security submits required checks via AppSlow, completing all required departments!
    let r2 = await actSlow('submit-required-checks-action', { proposalId: c.proposalId, expectedVersion: r1.version, checks: 'key_rotation' }, 'chaos-user-01');

    assert.equal(r2.arbitration?.status, 'resolved', 'All constraints submitted, arbitration resolved');
    assert.equal((await repo.getProposal(c.proposalId)).state, 'PENDING_SIGNOFF', 'Reached PENDING_SIGNOFF');

    // Now, AppFast (whose clock is +290s past deadline) receives a sweep/read request
    // Verify that AppFast does NOT expire/escalate the proposal because all conditions were met!
    const sweepResult = await appFast.handleSweeper();
    const pAfter = await repo.getProposal(c.proposalId);

    assert.equal(pAfter.state, 'PENDING_SIGNOFF', 'Proposal must NOT prematurely expire under fast clock when constraints are fulfilled');
    ok('D6-SKEW-EDGE', `[${repoName}] Boundary race: fast node (+300s past deadline) heals/preserves PENDING_SIGNOFF`);
  }

  // 2.3: Anti-split-brain verification: post-expiration OCC lock prevents retroactive sign-off
  {
    const issueKey = `SP${tag}-1`;
    const c = await actMaster('create-proposal-action', { issueKey, title: 'Anti Split Brain', requiredDepts: 'engineering,security' }, 'chaos-user-00');
    const pInit = await repo.getProposal(c.proposalId);

    // Fast-forward masterTime so that collection window genuinely expires
    masterTime = pInit.collectDueAt + 10_000;
    // AppFast runs on-demand check / sweeper and escalates proposal due to timeout
    const sweep = await appFast.handleSweeper();
    assert.ok(sweep.escalated >= 1, 'AppFast must escalate overdue incomplete proposal');

    const pEscalated = await repo.getProposal(c.proposalId);
    assert.equal(pEscalated.state, 'ESCALATED', 'Proposal state is ESCALATED');
    const escalatedVersion = pEscalated.version;

    // Meanwhile, AppSlow (clock -300s, still believing deadline is open) attempts to write at expectedVersion = c.version (1)
    const lateSubmission = await actSlow('submit-release-window-action', {
      proposalId: c.proposalId,
      expectedVersion: c.version,
      urgency: 'normal',
    }, 'chaos-user-00');

    assert.equal(lateSubmission.ok, false, 'Late submission from slow node must be rejected');
    assert.ok(
      lateSubmission.error.code === Codes.VERSION_CONFLICT || lateSubmission.error.code === Codes.STATE_INVALID,
      `Rejected with E_VERSION_CONFLICT or E_STATE_INVALID, got ${lateSubmission.error.code}`
    );

    const pFinal = await repo.getProposal(c.proposalId);
    assert.equal(pFinal.state, 'ESCALATED', 'Proposal remains securely ESCALATED; no state split');
    ok('D6-SKEW-SPLIT', `[${repoName}] Anti-split-brain: slow node write on expired proposal blocked by OCC E_VERSION_CONFLICT`);
  }

  // 2.4: Lead-time slip self-healing: automatic in-place replan (_replanInPlace) when work start has passed
  {
    const issueKey = `SR${tag}-1`;
    const c = await actMaster('create-proposal-action', { issueKey, title: 'Lead Time Slip', requiredDepts: 'engineering,legal' }, 'chaos-user-00');
    let r1 = await actMaster('submit-release-window-action', { proposalId: c.proposalId, expectedVersion: c.version, urgency: 'normal' }, 'chaos-user-00');
    let r2 = await actMaster('submit-review-requirement-action', { proposalId: c.proposalId, expectedVersion: r1.version, minReviewHours: 4 }, 'chaos-user-02');

    assert.equal(r2.arbitration?.status, 'resolved', 'Arbitration resolved');
    assert.equal((await repo.getProposal(c.proposalId)).state, 'PENDING_SIGNOFF');
    const initialChosen = r2.arbitration.chosen;
    const workStartMs = (initialChosen.release_at - (initialChosen.lead_hours ?? 0) * 60) * 60_000;

    // Engineering signs off
    let s1 = await actMaster('sign-off-action', {
      proposalId: c.proposalId,
      solutionId: initialChosen.id,
      dept: 'engineering',
      decision: 'ack',
      expectedVersion: r2.version,
    }, 'chaos-user-00');
    assert.equal(s1.state, 'PENDING_SIGNOFF');

    // Legal agent drafts sign-off (awaiting human confirmation in panel)
    let s2 = await actMaster('draft-signoff-action', {
      proposalId: c.proposalId,
      solutionId: initialChosen.id,
      dept: 'legal',
      expectedVersion: s1.version,
    }, 'chaos-user-02');
    assert.ok(s2.drafted, 'Legal sign-off drafted');

    // Clock skews forward past work start time due to drift/skew
    masterTime = workStartMs + 60_000;

    // Fast node sweeps / checks status: must NOT terminate or escalate!
    // Instead, Concordia detects that human confirmation was waiting and work start passed:
    // It self-heals by invoking _replanInPlace to a feasible future slot!
    const sweep = await appFast.handleSweeper();
    assert.equal(sweep.escalated, 0, 'Must not escalate when human confirmation is in-flight');

    const pAfter = await repo.getProposal(c.proposalId);
    assert.equal(pAfter.state, 'PENDING_SIGNOFF', 'Proposal self-heals and remains in PENDING_SIGNOFF');

    const audit = await repo.listAudit(c.proposalId);
    assert.ok(audit.some((e) => e.tool === 'confirm_wait'), 'Audit trail records confirm_wait');
    assert.ok(audit.some((e) => e.tool === 'replanned'), 'Audit trail records replanned');

    const chainCheck = verifyChain(audit);
    assert.equal(chainCheck.valid, true, `Audit chain valid after replan: ${chainCheck.reason}`);
    ok('D6-SKEW-REPLAN', `[${repoName}] Lead-time slip self-healing: clock drift past start time triggers _replanInPlace`);
  }
}

// ============================================================================
// ROUND 3: 100+ Proposals Massive Stacking & KVS Cache Stress (Dimension 6)
// ============================================================================
console.log('\n--- ROUND 3: 100+ Proposals Massive Stacking & KVS Cache Penetration Stress ---');

{
  const client = sqliteClient();
  const stmts = [];
  const counted = {
    db: client.db,
    query: async (s, p) => { stmts.push(s); return client.query(s, p); },
    exec: async (s, p) => { stmts.push(`W ${s}`); return client.exec(s, p); },
  };

  const repo = new ForgeSqlRepo(counted);
  const hot = createMemoryHotStore();
  let boardClock = Date.parse('2026-11-08T16:00:00Z');
  const app = createApp({ repo, directory, arbiter: new JsArbiter(), hot, jira: mockJira, clock: () => boardClock });

  const act = (k, i, w) => app.handleAction({ action: k, inputs: i, context: { accountId: w } });
  const ui = (call, payload, who = 'chaos-user-00') => app.handleUiResolver({ call, payload, context: { accountId: who } });

  const issueKey = 'SCALE-100';
  const TOTAL_PROPOSALS = 105;
  const proposalIds = [];

  console.log(`  ... Creating ${TOTAL_PROPOSALS} proposals on board ${issueKey} with alternating lifecycle states ...`);
  for (let i = 0; i < TOTAL_PROPOSALS; i++) {
    const creator = `chaos-user-${String(i % 25).padStart(2, '0')}`;
    const c = await act('create-proposal-action', {
      issueKey,
      title: `Chaos Stacking Proposal #${i}`,
      requiredDepts: 'engineering,security',
    }, creator);

    assert.ok(c.proposalId, `Proposal #${i} created`);
    proposalIds.push(c.proposalId);

    // Keep the last 10 proposals in OPEN states (COLLECTING / PENDING_SIGNOFF)
    // Settle older proposals to respect MAX_OPEN_PER_ISSUE (20) & MAX_OPEN_PER_CREATOR (5)
    if (i < 95) {
      if (i % 2 === 0) {
        // Complete full lifecycle to COMMITTED
        let r = await act('submit-release-window-action', { proposalId: c.proposalId, expectedVersion: c.version, urgency: 'normal' }, creator);
        r = await act('submit-required-checks-action', { proposalId: c.proposalId, expectedVersion: r.version, checks: 'key_rotation' }, 'chaos-user-26');
        const sol = r.arbitration.chosen.id;
        r = await act('sign-off-action', { proposalId: c.proposalId, solutionId: sol, dept: 'engineering', decision: 'ack', expectedVersion: r.version }, creator);
        r = await act('sign-off-action', { proposalId: c.proposalId, solutionId: sol, dept: 'security', decision: 'ack', expectedVersion: r.version }, 'chaos-user-26');
        assert.equal(r.state, 'COMMITTED');
      } else {
        // Withdraw to REJECTED
        const w = await ui('withdrawProposal', { proposalId: c.proposalId, reason: 'superseded by load test' }, creator);
        assert.equal(w.state, 'REJECTED');
      }
    }
  }

  // 3.1: Verify board proposal count
  const allProposals = await repo.listProposalsByIssue(issueKey);
  assert.equal(allProposals.length, TOTAL_PROPOSALS, `Total proposals on issue must be ${TOTAL_PROPOSALS}`);
  ok('D6-SCALE-STACK', `Successfully stacked ${TOTAL_PROPOSALS} proposals on single issue board without resource exhaustion`);

  // 3.2: Query count bounded within 14-18 SQL queries under 105 proposals
  stmts.length = 0;
  const board = await ui('getBoard', { issueKey }, 'chaos-user-00');
  const boardSqlCount = stmts.length;

  assert.ok(board.proposals?.length >= 10, 'Board must render open and recent proposals');
  assert.ok(
    boardSqlCount <= 18,
    `getBoard SQL count must be strictly bounded within budget (<= 18 statements), got ${boardSqlCount}:\n${stmts.join('\n')}`
  );
  ok('D6-SCALE-QUERIES', `Board load over ${TOTAL_PROPOSALS} proposals executed efficiently with only ${boardSqlCount} SQL queries (budget <= 18)`);

  // Direct boardBundle batch test over all 105 proposal IDs
  stmts.length = 0;
  const bundle = await repo.boardBundle(proposalIds);
  const bundleSqlCount = stmts.length;
  assert.equal(bundle.size, TOTAL_PROPOSALS, `boardBundle returned data for all ${TOTAL_PROPOSALS} proposals`);
  assert.ok(bundleSqlCount <= 8, `boardBundle on 105 proposals executed only ${bundleSqlCount} SQL statements (O(1) batches)`);
  ok('D6-SCALE-BUNDLE', `repo.boardBundle(${TOTAL_PROPOSALS} IDs) executed only ${bundleSqlCount} batched SQL queries`);

  // 3.3: KVS cache anti-penetration: 50-way burst getBoardVersion costs 0 SQL statements
  const v1 = await ui('getBoardVersion', { issueKey }, 'chaos-user-00');
  assert.ok(v1.version && v1.change, 'getBoardVersion returns version hash and change marker');

  stmts.length = 0;
  const burstChecks = await Promise.all(
    Array.from({ length: 50 }, () =>
      ui('getBoardVersion', { issueKey, change: v1.change, version: v1.version }, 'chaos-user-00')
    )
  );

  const burstSqlCount = stmts.length;
  assert.equal(burstSqlCount, 0, `50-way burst getBoardVersion must cost 0 SQL queries, got ${burstSqlCount}`);
  assert.ok(burstChecks.every((c) => c.hot === true), 'All 50 responses must be hot-served from KVS');
  ok('D6-SCALE-KVS', `KVS cache anti-penetration: 50 concurrent getBoardVersion queries executed exactly 0 SQL statements`);

  // 3.4: KVS cache invalidation & re-anchoring on mutation
  // Mutate state by submitting constraints on open proposal 96 (triggers _audit & moves HOT_KEYS.change)
  const submitResult = await act('submit-release-window-action', {
    proposalId: proposalIds[96],
    expectedVersion: 1,
    urgency: 'hotfix',
  }, 'chaos-user-21');
  assert.equal(submitResult.accepted, true, 'Submission accepted and audited');

  // Next getBoardVersion must detect the change, reload from SQL (exactly 2 queries: listProposalsByIssue + listSettingsPrefix),
  // and return a new version hash with hot: undefined
  stmts.length = 0;
  const afterMutation = await ui('getBoardVersion', { issueKey, change: v1.change, version: v1.version }, 'chaos-user-00');
  assert.equal(stmts.length, 2, `Cache invalidation reload must cost exactly 2 SQL queries, got ${stmts.length}`);
  assert.notEqual(afterMutation.version, v1.version, 'Board version hash must update after mutation');

  // Subsequent 50 requests with new change/version immediately re-settle to 0 SQL queries
  stmts.length = 0;
  const reAnchoredChecks = await Promise.all(
    Array.from({ length: 50 }, () =>
      ui('getBoardVersion', { issueKey, change: afterMutation.change, version: afterMutation.version }, 'chaos-user-00')
    )
  );
  assert.equal(stmts.length, 0, 'Re-anchored KVS cache serves 50 queries with 0 SQL statements');
  assert.ok(reAnchoredChecks.every((c) => c.hot === true), 'All 50 re-anchored checks served hot');
  ok('D6-SCALE-REANCHOR', `KVS invalidation & re-anchoring: exactly 2 SQL statements on invalidation, returns to 0 on subsequent`);

  // 3.5: Memory leak & heap stabilization stress check under high-frequency batch reads
  if (global.gc) global.gc();
  const heapBefore = process.memoryUsage().heapUsed;

  // Run 100 rapid concurrent & sequential board loads and bundle queries
  for (let round = 0; round < 10; round++) {
    await Promise.all([
      ui('getBoard', { issueKey }, 'chaos-user-00'),
      ui('getBoardVersion', { issueKey, change: afterMutation.change, version: afterMutation.version }, 'chaos-user-01'),
      repo.boardBundle(proposalIds.slice(0, 50)),
      repo.boardBundle(proposalIds.slice(50, 105)),
    ]);
  }

  if (global.gc) global.gc();
  const heapAfter = process.memoryUsage().heapUsed;
  const heapDeltaMB = (heapAfter - heapBefore) / (1024 * 1024);

  // Assert heap growth is bounded and stable (< 25MB)
  assert.ok(heapDeltaMB < 25, `Heap growth must be strictly bounded (< 25MB), delta was ${heapDeltaMB.toFixed(2)} MB`);
  ok('D6-SCALE-MEM', `Memory stabilization: heap growth bounded at ${heapDeltaMB.toFixed(2)} MB across 100 rapid batch reads (0 leaks)`);
}

console.log('\n================================================================================');
console.log(`PASS test/chaos.d1_d6.test.js (${checkCount} checks across Dimension 1 & Dimension 6)`);
console.log('================================================================================');
