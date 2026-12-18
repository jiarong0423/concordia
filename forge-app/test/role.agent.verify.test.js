/**
 * Role sub-agent deterministic pre-flight verification & in-flight evidence display:
 * - Missing deliverable / missing required check evidence / open question returns privately to caller (no Jira comment, no broadcast, no draft) when requireVerified is set
 * - Parallel question via ask-department-action notifies only the target role and flags pre-flight until answered
 * - Once deliverable + evidence are in place and questions answered, draft-signoff marks the seat verified=true with evidenceCount
 * - Send-back resets verified=false and evidenceCount=0
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { teamProfile } from '../src/core/profiles.js';
import { sqliteClient } from './helpers/sqliteClient.js';

let n = 0;
const ok = (name) => console.log(`  ok ${++n} ${name}`);

const GROUPS = {
  fa_peer: ['concordia-peer-fa'],
  pm_lead: ['concordia-pm-review', 'concordia-pm-final'],
  director: ['concordia-director'],
  mgr2: ['concordia-manager-two'],
  admin: [],
};

for (const kind of ['memory', 'sql']) {
  let now = Date.parse('2026-12-05T10:00:00Z');
  const profile = teamProfile('course');
  const repo = kind === 'sql' ? new ForgeSqlRepo(sqliteClient()) : new MemoryRepo();
  const dir = {
    ...createGroupDirectory({
      registry: profile.registry,
      lookupGroups: async (id) => GROUPS[id] ?? [],
      lookupMembers: async (group) => Object.entries(GROUPS).filter(([, gs]) => gs.includes(group)).map(([id]) => id),
    }),
    isAdmin: async (id) => id === 'admin',
    accountExists: async (id) => id in GROUPS,
  };
  dir.groupMembersOf = (dept) => dir.membersOf(dept);

  const comments = [];
  const notifies = [];
  const jira = {
    comment: async (key, text) => { comments.push({ key, text }); },
    notify: async (key, people, text) => { notifies.push({ key, people, text }); },
    onEscalated: async () => {},
    onCommitted: async () => ({}),
  };
  const app = createApp({ repo, jira, directory: dir, arbiter: new JsArbiter(), departments: profile.departments, config: profile.config, clock: () => now });
  const act = (key, payload, accountId) => app.handleAction(payload, { moduleKey: key, accountId });
  const ui = (call, payload, accountId) => app.handleUiResolver({ call, payload, context: { accountId } });

  const created = await act('create-proposal-action', {
    issueKey: 'VID-42',
    title: 'Weekly Market Video #42',
    requiredDepts: 'peer_fa,pm_review,pm_final,director,manager_two',
    sequential: true,
  }, 'pm_lead');
  assert.ok(!created.error, JSON.stringify(created));

  let v = created.version, last;
  for (const [key, extra, who] of [
    ['submit-required-checks-action', { dept: 'peer_fa', checks: 'content_review' }, 'fa_peer'],
    ['submit-release-window-action', { dept: 'pm_review', urgency: 'normal' }, 'pm_lead'],
    ['submit-required-checks-action', { dept: 'pm_final', checks: 'final_cut_review,subtitle_proofread' }, 'pm_lead'],
    ['submit-review-requirement-action', { dept: 'director', minReviewHours: 2, preferredReviewHours: 4 }, 'director'],
    ['submit-review-requirement-action', { dept: 'manager_two', minReviewHours: 2, preferredReviewHours: 4 }, 'mgr2'],
  ]) {
    last = await act(key, { proposalId: created.proposalId, expectedVersion: v, ...extra }, who);
    assert.ok(!last.error, `${key}: ${JSON.stringify(last)}`);
    v = last.version;
  }
  const pid = created.proposalId;
  const solutionId = last.arbitration.chosen.id;

  // Seat peer_fa's role sub-agent
  const seated = await act('take-seat-action', { proposalId: pid, dept: 'peer_fa', agentLabel: 'fa-verifier' }, 'fa_peer');
  assert.equal(seated.state, 'seated');

  // 1. Strict pre-flight fails privately when deliverable & evidence are missing: 0 new Jira comments/notifies, 0 drafts
  const cBefore = comments.length;
  const nBefore = notifies.length;
  const aBefore = (await repo.listAudit(pid)).length;
  const blocked = await act('draft-signoff-action', {
    proposalId: pid,
    expectedVersion: v,
    solutionId,
    dept: 'peer_fa',
    requireVerified: true,
  }, 'fa_peer');
  assert.equal(blocked.drafted, false);
  assert.equal(blocked.verified, false);
  assert.equal(blocked.privateToCaller, true);
  assert.equal(comments.length, cBefore, 'private verification failure must not post a Jira comment');
  assert.equal(notifies.length, nBefore, 'private verification failure must not broadcast or notify');
  assert.ok(blocked.verification.missing.some((m) => /Deliverable version/i.test(m)));
  assert.ok(blocked.verification.missing.some((m) => /content_review/i.test(m)));
  assert.equal((await repo.listAudit(pid)).length, aBefore, 'nothing was drafted, so the record gets no "Drafted an approval" line');
  ok(`[${kind}] missing deliverable/evidence returns privately to caller with 0 Jira comments and 0 broadcasts`);

  // E5 walk 2026-12-06: a tool gateway may send the yes/no input as the string "true"; strict mode must hold just the same.
  for (const flag of ['requireVerified', 'verifyOnly']) {
    const aStr = (await repo.listAudit(pid)).length;
    const asText = await act('draft-signoff-action', { proposalId: pid, expectedVersion: v, solutionId, dept: 'peer_fa', [flag]: 'true' }, 'fa_peer');
    assert.equal(asText.drafted, false, `${flag}: "true" as text still refuses to draft while items are missing`);
    assert.equal(asText.privateToCaller, true);
    assert.equal((await repo.listAudit(pid)).length, aStr, `${flag}: nothing written`);
  }
  ok(`[${kind}] requireVerified and verifyOnly sent as the text "true" act the same as true`);

  // 2. Parallel question raised by PM targets only peer_fa and shows up in pre-flight missing list
  const q = await act('ask-department-action', {
    proposalId: pid,
    fromDept: 'pm_review',
    toDept: 'peer_fa',
    question: 'Please confirm slide 3 figures before review.',
  }, 'pm_lead');
  assert.equal(q.status, 'OPEN');
  assert.deepEqual(notifies.at(-1).people, ['fa_peer'], 'parallel question notifies only the target role');

  // Bind deliverable + attach evidence, but leave question unanswered -> still fails strict verify
  const dv = await ui('setDeliverableVersion', { proposalId: pid, label: '課程1-1', url: 'https://example.com/video/course-1-1' }, 'pm_lead');
  assert.equal(dv.error, undefined);
  const ev = await act('attach-evidence-action', {
    proposalId: pid,
    dept: 'peer_fa',
    check: 'content_review',
    url: 'https://example.com/checks/content-review-42',
    note: 'Cross-review checklist complete',
  }, 'fa_peer');
  assert.equal(ev.error, undefined);

  const stillBlocked = await act('draft-signoff-action', {
    proposalId: pid,
    expectedVersion: v,
    solutionId,
    dept: 'peer_fa',
    requireVerified: true,
  }, 'fa_peer');
  assert.equal(stillBlocked.drafted, false);
  assert.equal(stillBlocked.verified, false);
  assert.equal(stillBlocked.verification.deliverable.ok, true);
  assert.equal(stillBlocked.verification.requiredChecks.missing.length, 0);
  assert.equal(stillBlocked.verification.openQuestions.length, 1);
  ok(`[${kind}] parallel open question blocks strict verification until answered`);

  // 3. Answer parallel question -> strict verify passes, seat updates to verified=true + evidenceCount=1
  const ans = await act('answer-request-action', { requestId: q.requestId, answer: 'Slide 3 figures verified against source.' }, 'fa_peer');
  assert.equal(ans.status, 'DONE');

  // verifyOnly reports and never drafts, even when every check passes
  const onlyCheck = await act('draft-signoff-action', { proposalId: pid, expectedVersion: v, solutionId, dept: 'peer_fa', verifyOnly: true }, 'fa_peer');
  assert.equal(onlyCheck.drafted, false);
  assert.equal(onlyCheck.verified, true);
  assert.equal((await act('get-seats-action', { proposalId: pid }, 'pm_lead')).seats.find((s) => s.dept === 'peer_fa').state, 'seated', 'verifyOnly left no draft');
  ok(`[${kind}] verifyOnly reports a pass without drafting`);

  // A draft must name the version it was made on (r5 P2: a stale draft is refused); answering the question changed it.
  v = (await ui('getBoard', { issueKey: 'VID-42' }, 'fa_peer')).proposals[0].version;
  const verifiedDraft = await act('draft-signoff-action', {
    proposalId: pid,
    expectedVersion: v,
    solutionId,
    dept: 'peer_fa',
    requireVerified: true,
  }, 'fa_peer');
  assert.equal(verifiedDraft.drafted, true);
  assert.equal(verifiedDraft.verified, true);
  assert.equal(verifiedDraft.verification.evidenceCount, 1);

  const seats = await act('get-seats-action', { proposalId: pid }, 'pm_lead');
  const faSeat = seats.seats.find((s) => s.dept === 'peer_fa');
  assert.equal(faSeat.state, 'draft_ready');
  assert.equal(faSeat.verified, true);
  assert.equal(faSeat.evidenceCount, 1);

  const board = await ui('getBoard', { issueKey: 'VID-42' }, 'fa_peer');
  assert.equal(board.proposals[0].agentSeats.peer_fa.verified, true);
  assert.equal(board.proposals[0].agentSeats.peer_fa.evidenceCount, 1);
  assert.equal(board.proposals[0].evidence.length, 1);
  ok(`[${kind}] verified draft updates seat metadata (verified=true, evidenceCount=1) and exposes evidence on board`);

  // 4. Human confirms approval, then PM sends back -> seat verified flag resets
  v = board.proposals[0].version;
  const signed = await ui('signOff', { proposalId: pid, solutionId, dept: 'peer_fa', decision: 'ack', expectedVersion: v }, 'fa_peer');
  assert.equal(signed.error, undefined);
  v = signed.version;

  const sentBack = await ui('signOff', {
    proposalId: pid,
    solutionId,
    dept: 'pm_review',
    decision: 'reject',
    expectedVersion: v,
    reason: 'Needs updated chart',
    newConstraintsJson: JSON.stringify([{ type: 'release_asap', kind: 'soft', horizon_hours: 48 }]),
  }, 'pm_lead');
  assert.equal(sentBack.error, undefined);

  const seatsAfter = await act('get-seats-action', { proposalId: pid }, 'pm_lead');
  const faSeatAfter = seatsAfter.seats.find((s) => s.dept === 'peer_fa');
  assert.equal(faSeatAfter.state, 'seated');
  assert.equal(faSeatAfter.verified, false);
  assert.equal(faSeatAfter.evidenceCount, 0);
  ok(`[${kind}] send-back resets seat verified flag and evidenceCount`);

  // 5. Review-only roles (director, manager_two) can attach review_note evidence
  const dirEv = await act('attach-evidence-action', {
    proposalId: pid,
    dept: 'director',
    check: 'review_note',
    url: 'https://example.com/reviews/director-42',
    note: 'Director release review checked',
  }, 'director');
  assert.equal(dirEv.error, undefined);
  assert.equal(dirEv.dept, 'director');
  assert.equal(dirEv.check, 'review_note');
  ok(`[${kind}] review-only role (director) can attach review_note evidence`);
}

// The MCP and Rovo tool must offer the strict mode, or an assistant cannot ask for it.
const manifest = (await import('node:fs')).readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
const draftTool = manifest.slice(manifest.indexOf('key: draft-signoff-action'), manifest.indexOf('- key:', manifest.indexOf('key: draft-signoff-action') + 10));
assert.match(draftTool, /requireVerified:\s*\n\s*title: "Require verification"\s*\n\s*type: boolean/);
ok('draft-signoff-action offers requireVerified to MCP and Rovo');

console.log(`PASS role.agent.verify.test.js (${n} checks)`);
