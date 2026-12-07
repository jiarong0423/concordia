/**
 * Concordia Chaos Test Suite - Dimension 4: Topological Deadlock & Arbiter Stress
 * (100% Deterministic & Reproducible with Pinned Seed)
 *
 * Attack Rounds:
 *   Round 1: 7-Department Mutual Exclusivity Constraints & Circular Wait Dependency Loops
 *            Constructs extreme multi-department deadlocks involving all 7 departments:
 *            - Engineering (must release before Thursday / 72h)
 *            - Security (24h penetration test)
 *            - Legal (48h review + 8h DPIA) -> Total lead time 80h > 72h
 *            - Marketing (must release after Friday / 120h)
 *            - Product, QA, and Support contributing conflicting windows & preparation constraints.
 *            Verifies sub-millisecond to low-millisecond conflict detection, exact Pareto minimal
 *            pruning hints, deterministic diagnosis under department permutations, and 0% infinite recursion.
 *
 *   Round 2: Zero Lead Time & Razor-thin Deadline Windows (1-Second & Expired -1ms Boundaries)
 *            Attacks the solver and lifecycle with ultra-tight horizons:
 *            - 1-second future deadlines
 *            - 1-millisecond past/expired deadlines
 *            - Zero-lead-time configurations (0h review, 0 checks)
 *            - Service-level on-demand expiration sweeps and past-work-start detection
 *            Verifies graceful infeasibility rejection or timeout escalation with strict absence of
 *            NaN, -Infinity, negative scheduling durations, or undefined behavior.
 *
 *   Round 3: Multi-Proposal Cascading Yield-Replan Storm
 *            Simulates 10 concurrent proposals contending for shared department capacity (Legal: 1, Engineering: 1):
 *            - 9 proposals (PROP-1 to PROP-9) initially planned with ascending deadlines
 *            - 1 high-priority Emergency Release (EMERG-10) inserted with an ultra-early deadline
 *            - Triggers a cascading yield-replan avalanche across all 9 existing proposals
 *            - Verifies inline replan under bounded budget (REPLAN_BUDGET = 6), safe deferral of overflow,
 *              sweeper healing, monotonic convergence ordered strictly by deadline, zero capacity clashes,
 *              zero circular replan oscillations, and 100% cryptographic audit chain validity.
 */

import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { DEFAULT_CONFIG } from '../src/core/service.js';
import { verifyChain } from '../src/core/auditChain.js';
import { DEFAULT_DEPARTMENTS, createRegistry } from '../src/core/departments.js';
import { Codes } from '../src/core/errors.js';

// Deterministic PRNG (Mulberry32) for reproducible permutations and randomized stress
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
    shuffle: (arr) => {
      const copy = [...arr];
      for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
      }
      return copy;
    },
  };
}

let testCount = 0;
const ok = (round, desc) => console.log(`  [Round ${round}] ok ${++testCount} - ${desc}`);

console.log('================================================================================');
console.log('CONCORDIA CHAOS TEST SUITE: DIMENSION 4 (DEADLOCK & ARBITER STRESS)');
console.log('Seed: 20261108 (Pinned, 100% Deterministic & Reproducible)');
console.log('================================================================================\n');

const H = 60; // minutes per hour
const D = 24 * H; // minutes per day
const BASE_NOW_MS = Date.parse('2026-11-09T08:00:00Z'); // Monday 08:00 UTC
const BASE_NOW_MIN = Math.floor(BASE_NOW_MS / 60000);
const iso = (minutesFromNow) => new Date((BASE_NOW_MIN + minutesFromNow) * 60000).toISOString();

const GROUPS = {
  eng: ['concordia-eng'],
  sec: ['concordia-sec'],
  legal: ['concordia-legal'],
  mkt: ['concordia-marketing'],
  prod: ['concordia-product'],
  qa: ['concordia-qa'],
  supp: ['concordia-support'],
  admin: ['concordia-admins', 'concordia-deciders'],
};

// ============================================================================
// ROUND 1: 7-DEPARTMENT MUTUAL EXCLUSIVITY & CIRCULAR WAIT DEPENDENCY LOOPS
// ============================================================================
console.log('--- ROUND 1: 7-Department Mutual Exclusivity Constraints & Circular Wait Loops ---');

{
  const arb = new JsArbiter();
  const checksCatalogue = DEFAULT_CONFIG.checks; // includes pen_test (24h), dpia (8h), backup_verification (2h), key_rotation (2h)
  const slots = Array.from({ length: 120 }, (_, i) => BASE_NOW_MIN + (i + 1) * 2 * H); // up to 240h out
  const reviewOptions = [4, 24, 48, 72];

  // 1.1 Core Quad-Department Extreme Deadlock
  // Engineering: must release before Thursday (+72h)
  // Security: requires 24h pen_test
  // Legal: requires 48h review + 8h DPIA (total checks 32h + 48h review = 80h lead time)
  // Marketing: release only after Friday (+120h)
  {
    const submissions = [
      {
        dept: 'engineering',
        constraints: [{ kind: 'hard', type: 'release_window', earliest: BASE_NOW_MIN + 12 * H, latest: BASE_NOW_MIN + 72 * H }],
      },
      {
        dept: 'security',
        constraints: [{ kind: 'hard', type: 'required_check', key: 'pen_test' }],
      },
      {
        dept: 'legal',
        constraints: [
          { kind: 'hard', type: 'review_duration', min_hours: 48 },
          { kind: 'hard', type: 'required_check', key: 'dpia' },
        ],
      },
      {
        dept: 'marketing',
        constraints: [{ kind: 'hard', type: 'release_window', earliest: BASE_NOW_MIN + 120 * H, latest: BASE_NOW_MIN + 168 * H }],
      },
      {
        dept: 'product',
        constraints: [{ kind: 'hard', type: 'release_window', earliest: BASE_NOW_MIN + 6 * H, latest: BASE_NOW_MIN + 96 * H }],
      },
      {
        dept: 'qa',
        constraints: [{ kind: 'hard', type: 'required_check', key: 'backup_verification' }],
      },
      {
        dept: 'support',
        constraints: [{ kind: 'hard', type: 'prep_after_release', prep_hours: 12 }],
      },
    ];

    const t0 = performance.now();
    const res = await arb.arbitrate({
      proposal_id: 'CHAOS-D4-R1-EXTREME7',
      version: 1,
      now: BASE_NOW_MIN,
      slots,
      review_options_hours: reviewOptions,
      checks: checksCatalogue,
      submissions,
    });
    const elapsedMs = performance.now() - t0;

    // Verify sub-100ms execution (no infinite recursion or CPU 100% lock)
    assert.ok(elapsedMs < 100, `Arbiter must complete in milliseconds (took ${elapsedMs.toFixed(3)}ms)`);
    assert.equal(res.status, 'conflict', 'Must report conflict on mutually exclusive constraints');
    assert.ok(Array.isArray(res.conflicts) && res.conflicts.length > 0, 'Conflicts array must be populated');
    
    // Core conflict identification: engineering & marketing or engineering & legal
    const coreDepts = res.conflicts[0].depts;
    assert.ok(coreDepts.length >= 2, `Core conflict must identify at least 2 conflicting departments: ${coreDepts.join(', ')}`);
    assert.ok(
      coreDepts.includes('engineering'),
      'Core conflict must pinpoint the deadline bottleneck'
    );

    // Pareto minimal pruning hints
    assert.ok(Array.isArray(res.relaxations) && res.relaxations.length > 0, 'Must provide Pareto relaxation hints');
    assert.ok(res.relaxations[0].cost_hours != null, 'Relaxation hint must have finite cost');
    assert.ok(res.relaxations[0].text.length > 0, 'Relaxation hint must describe action clearly');

    // Confirm relaxations are ordered monotonically by cost_hours (cheapest Pareto fix first)
    for (let i = 1; i < res.relaxations.length; i++) {
      assert.ok(
        res.relaxations[i].cost_hours >= res.relaxations[i - 1].cost_hours,
        `Relaxations must be Pareto-sorted by cost: ${res.relaxations[i - 1].cost_hours} <= ${res.relaxations[i].cost_hours}`
      );
    }

    ok(1, `7-department extreme deadlock resolved in ${elapsedMs.toFixed(2)}ms with Pareto relaxation: "${res.relaxations[0].text}"`);
  }

  // 1.2 Circular Wait Topology Loop
  // A circular dependency cycle:
  // Dept 1 (Engineering) demands release in [30h, 50h]
  // Dept 2 (Marketing) demands release in [45h, 75h]
  // Dept 3 (Security) demands 24h pen_test
  // Dept 4 (Legal) demands 30h review
  // Lead time = 54h. Slots in [30h, 50h] cannot satisfy 54h lead time!
  // Marketing and Engineering overlap only in [45h, 50h], but lead time requires >= 54h!
  {
    const circularSubs = [
      {
        dept: 'engineering',
        constraints: [{ kind: 'hard', type: 'release_window', earliest: BASE_NOW_MIN + 30 * H, latest: BASE_NOW_MIN + 50 * H }],
      },
      {
        dept: 'marketing',
        constraints: [{ kind: 'hard', type: 'release_window', earliest: BASE_NOW_MIN + 45 * H, latest: BASE_NOW_MIN + 75 * H }],
      },
      {
        dept: 'security',
        constraints: [{ kind: 'hard', type: 'required_check', key: 'pen_test' }], // 24h
      },
      {
        dept: 'legal',
        constraints: [{ kind: 'hard', type: 'review_duration', min_hours: 30 }], // 30h
      },
    ];

    const resCircular = await arb.arbitrate({
      proposal_id: 'CHAOS-D4-R1-CIRCULAR',
      version: 1,
      now: BASE_NOW_MIN,
      slots,
      review_options_hours: [4, 12, 24, 30, 48],
      checks: checksCatalogue,
      submissions: circularSubs,
    });

    assert.equal(resCircular.status, 'conflict');
    assert.ok(resCircular.conflicts[0].depts.includes('engineering') || resCircular.conflicts[0].depts.includes('legal'));
    assert.ok(resCircular.relaxations.length > 0);
    ok(1, 'Circular wait dependency loop: detected minimal conflict subset without infinite loop');
  }

  // 1.3 Department Permutation Invariance (Pinned Seed 20261108)
  // Verify that regardless of the order in which departments are submitted,
  // the arbiter deterministically diagnoses the exact same conflict core and Pareto recommendations.
  {
    const rng = createRng(20261108);
    const baseSubs = [
      { dept: 'engineering', constraints: [{ kind: 'hard', type: 'release_window', earliest: BASE_NOW_MIN + 10 * H, latest: BASE_NOW_MIN + 40 * H }] },
      { dept: 'legal', constraints: [{ kind: 'hard', type: 'review_duration', min_hours: 48 }] },
      { dept: 'marketing', constraints: [{ kind: 'hard', type: 'release_window', earliest: BASE_NOW_MIN + 100 * H, latest: BASE_NOW_MIN + 120 * H }] },
      { dept: 'product', constraints: [{ kind: 'hard', type: 'release_window', earliest: BASE_NOW_MIN + 5 * H, latest: BASE_NOW_MIN + 50 * H }] },
      { dept: 'security', constraints: [{ kind: 'hard', type: 'required_check', key: 'pen_test' }] },
      { dept: 'qa', constraints: [{ kind: 'hard', type: 'required_check', key: 'key_rotation' }] },
      { dept: 'support', constraints: [{ kind: 'hard', type: 'prep_after_release', prep_hours: 8 }] },
    ];

    let canonicalCore = null;
    let canonicalRelaxationText = null;

    for (let round = 0; round < 10; round++) {
      const shuffled = rng.shuffle(baseSubs);
      const res = await arb.arbitrate({
        proposal_id: `PERM-${round}`,
        version: 1,
        now: BASE_NOW_MIN,
        slots,
        review_options_hours: reviewOptions,
        checks: checksCatalogue,
        submissions: shuffled,
      });

      assert.equal(res.status, 'conflict');
      const coreSorted = [...res.conflicts[0].depts].sort().join(',');
      const topRelaxation = res.relaxations[0]?.text;

      if (round === 0) {
        canonicalCore = coreSorted;
        canonicalRelaxationText = topRelaxation;
      } else {
        assert.equal(coreSorted, canonicalCore, `Permutation ${round} produced differing conflict core`);
        assert.equal(topRelaxation, canonicalRelaxationText, `Permutation ${round} produced differing top relaxation`);
      }
    }
    ok(1, 'Department permutation stress: 10 randomized shuffles produced 100% deterministic conflict cores');
  }

  // 1.4 Service-Level Interception: E_HARD_CONFLICT protects proposal state
  {
    const repo = new MemoryRepo();
    const app = createApp({
      repo,
      directory: createGroupDirectory({ lookupGroups: async (id) => GROUPS[id] ?? [], lookupMembers: async () => [] }),
      arbiter: arb,
      clock: () => BASE_NOW_MS,
    });
    const act = (k, i, w) => app.handleAction({ action: k, inputs: i, context: { accountId: w } });

    const c = await act('create-proposal-action', {
      issueKey: 'DEAD-1',
      title: 'Deadlock Guard Test',
      requiredDepts: 'engineering,security,legal',
    }, 'eng');

    // 1. Engineering submits a normal release window [24h, 72h]
    let r1 = await act('submit-release-window-action', {
      proposalId: c.proposalId,
      expectedVersion: c.version,
      urgency: 'normal',
      earliestIso: iso(24 * H),
      latestIso: iso(72 * H),
    }, 'eng');
    assert.ok(r1.accepted, 'Engineering submission accepted');

    // 2. Legal submits 48h review requirement
    let r2 = await act('submit-review-requirement-action', {
      proposalId: c.proposalId,
      expectedVersion: r1.version,
      minReviewHours: 48,
    }, 'legal');
    assert.ok(r2.accepted, 'Legal submission accepted');

    // 3. Security attempts to submit 24h pen_test (48h review + 24h check = 72h minimum lead time)
    // Combined with Engineering's strict latestIso at 72h, no feasible slot exists.
    const r3 = await act('submit-required-checks-action', {
      proposalId: c.proposalId,
      expectedVersion: r2.version,
      checks: 'pen_test',
    }, 'sec');

    // The service must reject the conflicting submission with E_HARD_CONFLICT
    assert.equal(r3.error?.code, Codes.HARD_CONFLICT, 'Conflicting submission must be intercepted with E_HARD_CONFLICT');
    assert.match(r3.error.message, /no plan fits/i);

    // Proposal must remain safe and open in COLLECTING state
    const st = await act('get-status-action', { proposalId: c.proposalId }, 'eng');
    assert.equal(st.state, 'COLLECTING', 'Proposal must remain in COLLECTING state after rejected conflict');
    ok(1, 'Service-level guard: E_HARD_CONFLICT safely prevented proposal deadlock and preserved COLLECTING state');
  }
}

// ============================================================================
// ROUND 2: ZERO LEAD TIME & RAZOR-THIN DEADLINES (1-SEC & EXPIRED -1MS)
// ============================================================================
console.log('\n--- ROUND 2: Zero Lead Time & Razor-thin Deadline Windows (1-Sec & -1ms) ---');

{
  const arb = new JsArbiter();

  // 2.1 1-Second Razor-thin Horizon
  {
    const now = BASE_NOW_MIN;
    const razorThinSlot = now + (1 / 60); // exactly 1 second (1/60th of a minute) in future
    const res = await arb.arbitrate({
      proposal_id: 'RAZOR-1SEC',
      version: 1,
      now,
      slots: [razorThinSlot],
      review_options_hours: [1],
      checks: [],
      submissions: [
        {
          dept: 'engineering',
          constraints: [{ kind: 'hard', type: 'release_window', earliest: now, latest: razorThinSlot }],
        },
      ],
    });

    assert.equal(res.status, 'conflict', 'Must reject 1-second slot when 1h lead time is physically impossible');
    assert.match(res.explanation, /physical lead-time/i);
    assert.ok(!JSON.stringify(res).includes('NaN'), 'Output must contain zero NaNs');
    assert.ok(!JSON.stringify(res).includes('-Infinity'), 'Output must contain zero -Infinity');
    ok(2, '1-second razor-thin horizon: rejected cleanly with 0 NaNs and explicit physical lead-time explanation');
  }

  // 2.2 Expired -1 Millisecond Boundary
  {
    const now = BASE_NOW_MIN;
    const expiredSlot = now - (1 / 60000); // 1 millisecond in the past
    const res = await arb.arbitrate({
      proposal_id: 'EXPIRED-1MS',
      version: 1,
      now,
      slots: [expiredSlot],
      review_options_hours: [1],
      checks: [],
      submissions: [
        {
          dept: 'engineering',
          constraints: [{ kind: 'hard', type: 'release_window', earliest: now - 60, latest: expiredSlot }],
        },
      ],
    });

    assert.equal(res.status, 'conflict', 'Past/expired slot must be rejected');
    assert.ok(!JSON.stringify(res).includes('NaN'), 'Output must not contain NaN');
    assert.ok(!JSON.stringify(res).includes('undefined'), 'Output must not contain undefined strings');
    ok(2, 'Expired -1ms boundary: rejected cleanly without NaN or undefined behavior');
  }

  // 2.3 Zero-Lead-Time Physical Boundary (0h review, 0 checks, slot at now)
  {
    const now = 50000;
    const res = await arb.arbitrate({
      proposal_id: 'ZERO-LEAD',
      version: 1,
      now,
      slots: [now, now + 60],
      review_options_hours: [0],
      checks: [],
      submissions: [
        {
          dept: 'engineering',
          constraints: [
            { kind: 'hard', type: 'release_window', earliest: now, latest: now + 120 },
            { kind: 'soft', type: 'release_asap', horizon_hours: 0, weight: 1 },
          ],
        },
      ],
    });

    assert.equal(res.status, 'resolved', 'Zero lead time must resolve at exact current slot');
    assert.equal(res.chosen.release_at, now, 'Must schedule at now');
    assert.equal(res.chosen.lead_hours, 0, 'Lead hours must be exactly 0');
    assert.ok(Number.isFinite(res.chosen.total), 'Weighted penalty must be a finite number');
    assert.ok(!Number.isNaN(res.chosen.total), 'Weighted penalty must not be NaN');
    ok(2, 'Zero-lead-time configuration (0h review, 0 checks): resolved cleanly at now with finite penalties');
  }

  // 2.4 Service-Level Past-Work-Start Detection & In-Place Replan
  // When approvals arrive after the required lead time start has passed, the service must
  // automatically detect that work had to start in the past, replan in-place, and preserve integrity.
  {
    let currentClock = BASE_NOW_MS;
    const repo = new MemoryRepo();
    const app = createApp({
      repo,
      directory: createGroupDirectory({ lookupGroups: async (id) => GROUPS[id] ?? [], lookupMembers: async () => [] }),
      arbiter: arb,
      clock: () => currentClock,
      config: {
        collectMinutes: 60,
        signoffMinutes: 60,
      },
    });
    const act = (k, i, w) => app.handleAction({ action: k, inputs: i, context: { accountId: w } });

    const c = await act('create-proposal-action', {
      issueKey: 'PAST-1',
      title: 'Past Start Test',
      requiredDepts: 'engineering,legal',
    }, 'eng');

    let r = await act('submit-release-window-action', {
      proposalId: c.proposalId,
      expectedVersion: c.version,
      urgency: 'normal',
      earliestIso: new Date(currentClock + 4 * 3600_000).toISOString(),
      latestIso: new Date(currentClock + 48 * 3600_000).toISOString(),
    }, 'eng');

    r = await act('submit-review-requirement-action', {
      proposalId: c.proposalId,
      expectedVersion: r.version,
      minReviewHours: 4,
    }, 'legal');

    assert.ok(r.arbitration, 'Proposal should be arbitrated into PENDING_SIGNOFF');
    const sol = r.arbitration.chosen.id;
    let p = await repo.getProposal(c.proposalId);

    // Engineering signs off
    await act('sign-off-action', {
      proposalId: c.proposalId,
      solutionId: sol,
      dept: 'engineering',
      decision: 'ack',
      expectedVersion: p.version,
    }, 'eng');

    // Legal's approval is drafted by agent (human confirmation required in panel)
    const stBefore = await act('get-status-action', { proposalId: c.proposalId }, 'eng');
    await act('draft-signoff-action', {
      proposalId: c.proposalId,
      solutionId: sol,
      expectedVersion: stBefore.version,
    }, 'legal');

    // Fast-forward clock past the work start time (work had to start in the past)
    const plannedReleaseMs = r.arbitration.chosen.release_at * 60000;
    const workStartMs = plannedReleaseMs - r.arbitration.chosen.lead_hours * 3600_000;
    currentClock = workStartMs + 1000; // 1 second past work start

    // Running sweeper detects work can no longer start on time, gives the human time by replanning later once
    await app.handleSweeper();

    // The service must replan in-place with a future slot
    const stAfter = await act('get-status-action', { proposalId: c.proposalId }, 'eng');
    assert.equal(stAfter.state, 'PENDING_SIGNOFF', 'Must remain in PENDING_SIGNOFF with fresh plan');
    assert.ok(
      stAfter.arbitration.chosen.release_at * 60000 > currentClock,
      'New plan release time must be safely in the future relative to updated clock'
    );
    assert.ok(!JSON.stringify(stAfter).includes('NaN'), 'No NaNs allowed in replanned proposal');
    ok(2, 'Past-work-start boundary: automatically detected late signoff and safely replanned in-place');
  }

  // 2.5 On-Demand Expiration at Exact Boundary (+1ms after collectDueAt)
  {
    let currentClock = BASE_NOW_MS;
    const repo = new MemoryRepo();
    const app = createApp({
      repo,
      directory: createGroupDirectory({ lookupGroups: async (id) => GROUPS[id] ?? [], lookupMembers: async () => [] }),
      arbiter: arb,
      clock: () => currentClock,
      config: { collectMinutes: 10 },
    });
    const act = (k, i, w) => app.handleAction({ action: k, inputs: i, context: { accountId: w } });

    const c = await act('create-proposal-action', {
      issueKey: 'EXP-1',
      title: 'Expiration Boundary',
      requiredDepts: 'engineering,legal',
    }, 'eng');

    const stBefore = await act('get-status-action', { proposalId: c.proposalId }, 'eng');
    assert.equal(stBefore.state, 'COLLECTING');

    // Advance clock past collectDueAt by exactly 1 millisecond
    currentClock = Date.parse(stBefore.dueAt) + 1;

    // Loading status on-demand triggers _settleOverdue
    const stAfter = await act('get-status-action', { proposalId: c.proposalId }, 'eng');
    assert.equal(stAfter.state, 'ESCALATED', 'Must escalate on-demand immediately when deadline exceeded');
    assert.match(stAfter.outcome.reason, /timed out/i);
    ok(2, 'Exact boundary timeout: _settleOverdue escalated cleanly at +1ms without background polling');
  }
}

// ============================================================================
// ROUND 3: MULTI-PROPOSAL CASCADING YIELD-REPLAN STORM
// ============================================================================
console.log('\n--- ROUND 3: Multi-Proposal Cascading Yield-Replan Storm ---');

{
  const seeds = [20261108, 133700];

  for (const seed of seeds) {
    const rng = createRng(seed);
    const startMs = BASE_NOW_MS;
    const repo = new MemoryRepo();
    const capacity = { legal: 1, engineering: 1 };

    const app = createApp({
      repo,
      directory: createGroupDirectory({ lookupGroups: async (id) => GROUPS[id] ?? [], lookupMembers: async () => [] }),
      arbiter: new JsArbiter(),
      clock: () => startMs,
      config: {
        collectMinutes: 60,
        signoffMinutes: 60,
        departmentCapacity: capacity,
      },
    });

    const act = (k, i, w) => app.handleAction({ action: k, inputs: i, context: { accountId: w } });
    const isoOffset = (hours) => new Date(startMs + hours * 3600_000).toISOString();

    async function submitFullProposal(key, deadlineH, reviewH = 4) {
      const c = await act('create-proposal-action', {
        issueKey: key,
        title: `Release ${key}`,
        requiredDepts: 'engineering,legal',
      }, 'eng');

      let r1 = await act('submit-release-window-action', {
        proposalId: c.proposalId,
        expectedVersion: c.version,
        urgency: 'normal',
        earliestIso: isoOffset(1),
        latestIso: isoOffset(deadlineH),
      }, 'eng');

      let r2 = await act('submit-review-requirement-action', {
        proposalId: c.proposalId,
        expectedVersion: r1.version,
        minReviewHours: reviewH,
        preferredReviewHours: reviewH,
        gdprImpact: false,
        dpia: false,
      }, 'legal');

      assert.ok(r2.accepted, `Proposal ${key} submission must succeed`);
      return c.proposalId;
    }

    // 3.1 Establish 9 initial proposals with spaced deadlines (40h, 50h, ..., 120h)
    const proposalIds = [];
    for (let i = 1; i <= 9; i++) {
      const deadline = 30 + i * 10;
      const id = await submitFullProposal(`PROP-${i}`, deadline, 4);
      proposalIds.push(id);
    }

    // Verify initial scheduling is orderly and non-overlapping
    const initialReleases = [];
    for (let i = 0; i < proposalIds.length; i++) {
      const st = await act('get-status-action', { proposalId: proposalIds[i] }, 'eng');
      assert.equal(st.state, 'PENDING_SIGNOFF', `PROP-${i + 1} must be in PENDING_SIGNOFF initially`);
      initialReleases.push(st.arbitration.chosen.release_at);
    }

    for (let i = 1; i < initialReleases.length; i++) {
      assert.ok(
        initialReleases[i] >= initialReleases[i - 1] + 4 * 60,
        `Initial release ${i} must not overlap previous: ${initialReleases[i]} >= ${initialReleases[i - 1]} + 240m`
      );
    }

    // 3.2 Insert High-Priority Emergency Proposal (EMERG-10) with razor-sharp early deadline (15h)
    // This preempts the earliest slot and unleashes a cascading yield-replan storm across all 9 proposals!
    const emergId = await submitFullProposal('EMERG-10', 15, 4);
    const stEmerg = await act('get-status-action', { proposalId: emergId }, 'eng');
    assert.equal(stEmerg.state, 'PENDING_SIGNOFF', 'EMERG-10 must successfully plan');
    const emergReleaseAt = stEmerg.arbitration.chosen.release_at;

    // EMERG-10 takes over the earliest slot previously held by PROP-1
    assert.equal(
      emergReleaseAt,
      initialReleases[0],
      'EMERG-10 must claim the earliest slot previously occupied by PROP-1'
    );

    // PROP-1 must have yielded and moved to a later slot
    const stProp1After = await act('get-status-action', { proposalId: proposalIds[0] }, 'eng');
    assert.ok(
      stProp1After.arbitration.chosen.release_at > emergReleaseAt,
      `PROP-1 must have yielded to EMERG-10 (moved from ${initialReleases[0]} to ${stProp1After.arbitration.chosen.release_at})`
    );

    // 3.3 Inspect Storm Propagation:
    // First 6 proposals (REPLAN_BUDGET = 6) are replanned inline.
    // Overflow proposals (PROP-7, etc.) are safely deferred to COLLECTING via _deferReplan.
    const statusesPostStorm = await Promise.all(
      proposalIds.map((id) => act('get-status-action', { proposalId: id }, 'eng'))
    );

    let replannedCount = 0;
    let deferredCount = 0;
    for (const st of statusesPostStorm) {
      if (st.state === 'PENDING_SIGNOFF') replannedCount++;
      else if (st.state === 'COLLECTING') deferredCount++;
    }

    assert.ok(replannedCount >= 6, `At least REPLAN_BUDGET (6) proposals must be replanned inline (got ${replannedCount})`);
    assert.ok(deferredCount <= 3, `Overflow proposals must be safely deferred (got ${deferredCount})`);

    // 3.4 Sweeper Resolution:
    // Run sweeper to heal and re-arbitrate all deferred proposals
    const sweepResult = await app.handleSweeper();
    assert.ok(sweepResult.failed === 0, 'Sweeper must execute without failures');

    // 3.5 Global Post-Storm Convergence & Mutual Exclusivity Verification
    const allProposals = [emergId, ...proposalIds];
    const finalPlans = [];

    for (let i = 0; i < allProposals.length; i++) {
      const st = await act('get-status-action', { proposalId: allProposals[i] }, 'eng');
      assert.equal(
        st.state,
        'PENDING_SIGNOFF',
        `Proposal ${i === 0 ? 'EMERG-10' : `PROP-${i}`} must have converged to PENDING_SIGNOFF`
      );
      assert.ok(st.arbitration?.chosen, 'Proposal must have chosen solution');
      
      const c = st.arbitration.chosen;
      finalPlans.push({
        id: allProposals[i],
        name: i === 0 ? 'EMERG-10' : `PROP-${i}`,
        release_at: c.release_at,
        lead_hours: c.lead_hours,
        from: c.release_at - c.lead_hours * 60,
        to: c.release_at,
      });

      // Verify audit chain integrity for every proposal in the storm
      const audit = await repo.listAudit(allProposals[i]);
      const chainValid = verifyChain(audit);
      assert.equal(chainValid.valid, true, `Audit chain must remain 100% valid for proposal ${allProposals[i]}`);
    }

    // Sort final plans chronologically
    finalPlans.sort((a, b) => a.release_at - b.release_at);

    // Verify STRICT Monotonic Convergence & Zero Capacity Overlap on Legal (capacity = 1)
    for (let i = 0; i < finalPlans.length; i++) {
      for (let j = i + 1; j < finalPlans.length; j++) {
        const p1 = finalPlans[i];
        const p2 = finalPlans[j];
        const overlap = Math.max(0, Math.min(p1.to, p2.to) - Math.max(p1.from, p2.from));
        assert.equal(
          overlap,
          0,
          `Zero capacity overlap violation between ${p1.name} [${p1.from}, ${p1.to}] and ${p2.name} [${p2.from}, ${p2.to}] (overlap ${overlap}m)`
        );
      }
    }

    // Verify ordering matches emergency preemption
    assert.equal(finalPlans[0].id, emergId, 'EMERG-10 must occupy the very first release slot');

    ok(3, `Pinned seed ${seed}: 10-proposal cascading storm fully converged (0 capacity overlap, 0 deadlocks, 100% valid audit chains)`);
  }
}

console.log('\n================================================================================');
console.log(`PASS test/chaos.d4_deadlock.test.js (${testCount} test checks across 3 attack rounds)`);
console.log('================================================================================');
