/**
 * End-to-end dry-run of Option D (two-person relay: Pat = steps 1/2/3/5, Alex = step 4 Director + PM deputy)
 * combined with the review-notes workflow (KAN-3 Week 6 lesson video). The two document links below are neutral
 * placeholders: the real review documents stay private, so no document id is kept in this repository (the public
 * export copies this folder).
 *
 * Tests both MemoryRepo and ForgeSqlRepo (SQLite) without touching production. Jira's user lookup is stubbed with the
 * two demo display names, so no Jira call is attempted and the Record shows Pat and Alex as it does on screen (without
 * the stub every run printed six `ERROR access lookup failed` lines and the Record showed no names).
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createAccessDirectory } from '../src/adapters/accessDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { teamProfile } from '../src/core/profiles.js';
import { sqliteClient } from './helpers/sqliteClient.js';

const SCHEDULE_DOC_URL = 'https://example.com/review-notes/week6-schedule';
const REVIEW_DOC_URL = 'https://example.com/review-notes/week6';

let checks = 0;
const ok = (label) => console.log(`  ok ${++checks} ${label}`);

for (const kind of ['memory', 'sql']) {
  console.log(`\n=== Option D + Review Notes Dry-Run (${kind}) ===`);
  let now = Date.parse('2026-12-06T02:00:00Z'); // 2026-12-06 10:00 Taipei = 2026-12-06 UTC
  const profile = teamProfile('course');
  const repo = kind === 'sql' ? new ForgeSqlRepo(sqliteClient()) : new MemoryRepo();

  // Real accessDirectory (same adapter prod uses): starts with 0 roles, Pat is site admin, Alex is regular user
  const dir = createAccessDirectory({
    repo,
    registry: profile.registry,
    lookupGroups: async () => [],
    lookupMembers: async () => [],
    lookupNames: async (ids) => Object.fromEntries(ids.map((id) => [id, { pat: 'Pat', alex: 'Alex' }[id]]).filter(([, name]) => name)),
    siteAdmin: async (id) => id === 'pat',
    accountExists: async (id) => id === 'pat' || id === 'alex',
  });

  const comments = [];
  const notifies = [];
  const jira = {
    comment: async (key, text) => { comments.push({ key, text }); },
    notify: async (key, people, text) => { notifies.push({ key, people, text }); },
    onEscalated: async () => {},
    onCommitted: async () => ({}),
  };

  const app = createApp({
    repo,
    jira,
    directory: dir,
    arbiter: new JsArbiter(),
    departments: profile.departments,
    config: profile.config,
    clock: () => now,
  });
  const act = (key, payload, accountId) => app.handleAction(payload, { moduleKey: key, accountId });
  const ui = (call, payload, accountId) => app.handleUiResolver({ call, payload, context: { accountId } });

  // Shot 2/3 prep: Pat assigns roles (Option D: Pat = peer_fa, pm_review, pm_final, manager_two; Alex = director)
  const rAll = await ui('assignMeAll', {}, 'pat');
  assert.ok(!rAll.error, JSON.stringify(rAll));
  const rRmDir = await ui('removeMember', { accountId: 'pat', dept: 'director' }, 'pat');
  assert.ok(!rRmDir.error, JSON.stringify(rRmDir));
  const rAddDir = await ui('addMember', { accountId: 'alex', dept: 'director' }, 'pat');
  assert.ok(!rAddDir.error, JSON.stringify(rAddDir));
  ok('Option D role split configured (Pat=1,2,3,5; Alex=4 Director)');

  // Create KAN-3 sequential request + submit 5 roles' requirements
  const created = await act('create-proposal-action', {
    issueKey: 'KAN-3',
    title: 'Week 6 lesson video',
    requiredDepts: 'peer_fa,pm_review,pm_final,director,manager_two',
    sequential: true,
  }, 'pat');
  assert.ok(!created.error, JSON.stringify(created));
  const pid = created.proposalId;
  let v = created.version;
  let last;
  for (const [key, extra, who] of [
    ['submit-required-checks-action', { dept: 'peer_fa', checks: 'content_review' }, 'pat'],
    ['submit-release-window-action', { dept: 'pm_review', urgency: 'normal' }, 'pat'],
    ['submit-required-checks-action', { dept: 'pm_final', checks: 'final_cut_review,subtitle_proofread' }, 'pat'],
    ['submit-review-requirement-action', { dept: 'director', minReviewHours: 2, preferredReviewHours: 4 }, 'alex'],
    ['submit-review-requirement-action', { dept: 'manager_two', minReviewHours: 2, preferredReviewHours: 4 }, 'pat'],
  ]) {
    last = await act(key, { proposalId: pid, expectedVersion: v, ...extra }, who);
    assert.ok(!last.error, `${key}: ${JSON.stringify(last)}`);
    v = last.version;
  }
  const solutionId = last.arbitration.chosen.id;
  ok('KAN-3 created and all 5 requirements arbitrated into a sequential plan');

  // Shot 4: MCP subagent seats on peer_fa & audits status/progress/blockers
  const seated = await act('take-seat-action', { proposalId: pid, dept: 'peer_fa', agentLabel: 'review-helper' }, 'pat');
  assert.equal(seated.state, 'seated');
  const st = await act('get-status-action', { proposalId: pid }, 'pat');
  const blk = await act('get-blockers-action', { proposalId: pid }, 'pat');
  assert.ok(!st.error && !blk.error);
  ok(`MCP seat taken (review-helper) + status/blockers read (schedule doc: ${SCHEDULE_DOC_URL})`);

  // Shot 5: Strict draft-signoff fails privately when deliverable & evidence are missing
  const cBefore = comments.length;
  const blocked = await act('draft-signoff-action', {
    proposalId: pid, expectedVersion: v, solutionId, dept: 'peer_fa', requireVerified: true,
  }, 'pat');
  assert.equal(blocked.drafted, false);
  assert.equal(blocked.verified, false);
  assert.equal(blocked.privateToCaller, true);
  assert.equal(comments.length, cBefore);
  ok('Shot 5: requireVerified=true fails privately (0 Jira comments, 0 drafts)');

  // Shot 6: Bind deliverable cut-v1 + review-notes URL; ask-department for 04:20 subtitle drift; answer; attach evidence; verify!
  const deliv = await ui('setDeliverableVersion', { proposalId: pid, label: 'cut-v1', url: REVIEW_DOC_URL }, 'pat');
  assert.ok(!deliv.error, JSON.stringify(deliv));
  if (deliv.version) v = deliv.version;

  // Test async cross-role question (ask-department -> check if open question blocks strict verify!)
  const asked = await act('ask-department-action', {
    proposalId: pid, fromDept: 'peer_fa', toDept: 'pm_final',
    question: 'Captions drift at 04:20-04:45 in cut-v1; please verify before Step 3.',
  }, 'pat');
  assert.ok(!asked.error, JSON.stringify(asked));

  const ev = await act('attach-evidence-action', {
    proposalId: pid, dept: 'peer_fa', check: 'content_review', url: REVIEW_DOC_URL,
    note: 'Verified all 4 content_review items in the Week 6 review notes.',
  }, 'pat');
  assert.ok(!ev.error, JSON.stringify(ev));

  // An open ask-department does not hold back strict verification (probed 2026-12-06: verified=true, nothing missing): the
  // handoff note is a note, not a gate. An earlier version of this test also had a branch for "blocked until answered"; it never ran.
  const checkWithOpenQ = await act('draft-signoff-action', {
    proposalId: pid, expectedVersion: v, solutionId, dept: 'peer_fa', requireVerified: true,
  }, 'pat');
  assert.equal(checkWithOpenQ.verified, true, JSON.stringify(checkWithOpenQ));
  assert.equal(checkWithOpenQ.drafted, true, JSON.stringify(checkWithOpenQ));
  assert.deepEqual(checkWithOpenQ.verification?.missing ?? [], []);
  ok('Shot 6: ask-department + review-notes evidence -> verified=true directly!');

  // Shot 7: Pat confirms Step 1 (Peer Instructor)
  const s1 = await ui('signOff', { proposalId: pid, expectedVersion: v, solutionId, dept: 'peer_fa', decision: 'ack' }, 'pat');
  assert.ok(!s1.error, JSON.stringify(s1));
  v = s1.version;
  ok('Shot 7: Pat confirmed Step 1 (peer_fa)');

  // Shot 8: Pat Got it + approves Step 2 (pm_review); Alex (real Director!) tries to sign out of turn -> blocked!
  const got2 = await ui('acknowledgeTurn', { proposalId: pid, dept: 'pm_review' }, 'pat');
  assert.ok(!got2.error, JSON.stringify(got2));
  const s2 = await ui('signOff', { proposalId: pid, expectedVersion: v, solutionId, dept: 'pm_review', decision: 'ack' }, 'pat');
  assert.ok(!s2.error, JSON.stringify(s2));
  v = s2.version;
  const alexOutOfTurn = await ui('signOff', { proposalId: pid, expectedVersion: v, solutionId, dept: 'director', decision: 'ack' }, 'alex');
  assert.equal(alexOutOfTurn.error?.code, 'E_STATE_INVALID', `Alex (real Director) must be blocked out of turn: ${JSON.stringify(alexOutOfTurn)}`);
  assert.equal(alexOutOfTurn.error.details?.expectedDept, 'pm_final', 'the chain is waiting for PM Cut & Subtitles (Step 3)');
  assert.equal(alexOutOfTurn.error.details?.gotDept, 'director');
  ok('Shot 8: Pat signed Step 2; Alex (real Director) blocked out of turn on Step 3');

  // Shot 9: Pat (Step 3 pm_final) sends back with 04:20 subtitle reason -> voided -> Ready for review -> Pat re-signs Step 1 off-camera
  const sb = await ui('signOff', {
    proposalId: pid, expectedVersion: v, solutionId, dept: 'pm_final', decision: 'reject',
    reason: 'Subtitles drift after 04:20; please re-sync.',
    newConstraintsJson: JSON.stringify([{ kind: 'hard', type: 'required_check', key: 'final_cut_review' }, { kind: 'hard', type: 'required_check', key: 'subtitle_proofread' }]),
  }, 'pat');
  assert.ok(!sb.error, JSON.stringify(sb));
  v = sb.version;
  const rdy = await ui('readyForReview', { proposalId: pid }, 'pat');
  assert.ok(!rdy.error, JSON.stringify(rdy));
  // Reload latest arbitration solutionId & version
  const stAfterBack = await act('get-status-action', { proposalId: pid }, 'pat');
  v = stAfterBack.version;
  const sol2 = stAfterBack.arbitration.chosen.id;
  // Off-camera: Pat re-signs Step 1 (peer_fa)
  const s1b = await ui('signOff', { proposalId: pid, expectedVersion: v, solutionId: sol2, dept: 'peer_fa', decision: 'ack' }, 'pat');
  assert.ok(!s1b.error, JSON.stringify(s1b));
  v = s1b.version;
  ok('Shot 9: Send back voided Steps 1-2 -> Ready for review -> Pat re-signed Step 1 (chain now at Step 2)');

  // Shot 10: Pat sets PM deputy = Alex, notes UTC leave (2026-12-06) -> Alex Got it + signs Step 2 as Stand-in -> Pat removes leave -> Step 3 returns to Pat!
  const dep = await ui('setPmDeputy', { accountId: 'alex' }, 'pat');
  assert.ok(!dep.error, JSON.stringify(dep));
  const lv = await ui('setRoleDuty', { role: 'pm_review', from: '2026-12-06', to: '2026-12-06', note: 'Day Off' }, 'pat');
  assert.ok(!lv.error, JSON.stringify(lv));

  const alexGot = await ui('acknowledgeTurn', { proposalId: pid, dept: 'pm_review' }, 'alex');
  assert.ok(!alexGot.error, JSON.stringify(alexGot));
  const alexStep2 = await ui('signOff', { proposalId: pid, expectedVersion: v, solutionId: sol2, dept: 'pm_review', decision: 'ack' }, 'alex');
  assert.ok(!alexStep2.error, JSON.stringify(alexStep2));
  v = alexStep2.version;

  // Pat removes leave BEFORE Step 3!
  const rmLv = await ui('setRoleDuty', { role: 'pm_review', clear: true }, 'pat');
  assert.ok(!rmLv.error, JSON.stringify(rmLv));

  // Verify Alex can NO LONGER sign Step 3 (pm_final) once leave is removed!
  const alexAfterLeave = await ui('signOff', { proposalId: pid, expectedVersion: v, solutionId: sol2, dept: 'pm_final', decision: 'ack' }, 'alex');
  assert.equal(alexAfterLeave.error?.code, 'E_NOT_DEPT_MEMBER', `Alex must lose PM cover immediately after Pat removes leave: ${JSON.stringify(alexAfterLeave)}`);
  ok('Shot 10: Alex signed Step 2 as PM deputy -> Pat removed leave -> Step 3 returned to Pat (Alex blocked)');

  // Shot 11: Pat signs Step 3 -> Alex signs Step 4 (real Director!) -> Pat signs Step 5 -> COMMITTED + Record result
  const patStep3 = await ui('signOff', { proposalId: pid, expectedVersion: v, solutionId: sol2, dept: 'pm_final', decision: 'ack' }, 'pat');
  assert.ok(!patStep3.error, JSON.stringify(patStep3));
  v = patStep3.version;

  const alexStep4 = await ui('signOff', { proposalId: pid, expectedVersion: v, solutionId: sol2, dept: 'director', decision: 'ack' }, 'alex');
  assert.ok(!alexStep4.error, JSON.stringify(alexStep4));
  v = alexStep4.version;

  const patStep5 = await ui('signOff', { proposalId: pid, expectedVersion: v, solutionId: sol2, dept: 'manager_two', decision: 'ack' }, 'pat');
  assert.ok(!patStep5.error, JSON.stringify(patStep5));
  assert.equal(patStep5.state, 'COMMITTED');
  assert.equal(patStep5.sod_warning, true, 'sod_warning must be true (Pat signed 1,3,5; Alex signed 2,4)');

  const rec = await ui('recordResult', { proposalId: pid, result: 'as_planned', note: 'Published on schedule after 5 of 5 signed.' }, 'pat');
  assert.ok(!rec.error, JSON.stringify(rec));
  ok('Shot 11: Alternating relay Pat(3) -> Alex(4 Director) -> Pat(5) COMMITTED + Published early recorded');

  // Shot 12: Verify Record ✓ audit chain integrity, proxy_signature, sod_warning, and absence of demo_roles in proposal record
  const report = await ui('getAuditReport', { proposalId: pid }, 'pat');
  assert.ok(!report.error, JSON.stringify(report));
  assert.equal(report.chain.valid, true, 'Audit chain checksums must match');
  const whoNames = new Set(report.entries.map((e) => e.who));
  assert.ok(whoNames.has('Pat') && whoNames.has('Alex'), `the Record shows the display names Pat and Alex: ${[...whoNames]}`);
  assert.ok(!whoNames.has('pat') && !whoNames.has('alex'), 'no raw account id in the Record');
  assert.ok(report.evidence.some((e) => e.url === REVIEW_DOC_URL), 'Review-notes URL must be in Record evidence');
  const texts = report.entries.map((e) => e.what);
  assert.ok(texts.some((t) => /Signed as the PM’s deputy — PM Review/i.test(t)), 'Missing deputy line in Record');
  assert.ok(texts.some((t) => /Note: one person approved more than one step/i.test(t)), 'Missing sod_warning in Record');
  assert.ok(!texts.some((t) => /demo mode/i.test(t)), 'Confirmed: demo_roles is NOT in proposal Record ✓ (R8)');
  ok(`Shot 12: Record ✓ verified intact (${report.entries.length} entries, deputy + sod_warning present, demo_roles absent as predicted)`);
}

console.log(`\nPASS: all ${checks} Option D + review-notes dry-run checks passed on memory & sql!`);
