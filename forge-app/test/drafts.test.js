/**
 * Draft mode (staging area): each department keeps its work in progress on the server before sending it.
 * Same scenarios on both repositories, driven the way an MCP client / agent would.
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { sqliteClient } from './helpers/sqliteClient.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';

let n = 0;
const ok = (impl, m) => console.log(`  ok ${++n} [${impl}] ${m}`);
const GROUPS = { eli: ['concordia-eng'], raj: ['concordia-sec'], lena: ['concordia-legal'] };

async function run(impl, makeRepo) {
  const repo = makeRepo();
  const mk = () => createApp({ repo, directory: createGroupDirectory({ lookupGroups: async (id) => GROUPS[id] ?? [], lookupMembers: async () => [] }), arbiter: new JsArbiter() });
  let app = mk();
  const act = (key, inputs, who) => app.handleAction({ action: key, inputs, context: { accountId: who } });
  const c = await act('create-proposal-action', { issueKey: 'REL-8', title: 'T', requiredDepts: 'engineering,security,legal' }, 'eli');
  const pid = c.proposalId;
  const auditLen = async () => (await act('get-audit-action', { proposalId: pid }, 'eli')).events.length;

  // 1. an agent stages Security's checks; nothing reaches the other departments
  const before = await auditLen();
  const saved = await act('save-draft-action', { proposalId: pid, kind: 'required_checks', checks: 'key_rotation', rationale: 'rotate first' }, 'raj');
  assert.equal(saved.saved, true, JSON.stringify(saved));
  assert.equal(await auditLen(), before, 'saving a draft is not a decision: nothing is written to the audit chain');
  assert.equal((await repo.listConstraints(pid)).length, 0, 'no constraint is stored yet');
  ok(impl, 'a draft is staged without being sent: no constraint stored, nothing audited');

  // 2. the conversation is reset (new app instance, same storage): the draft is still there
  app = mk();
  const mine = await act('get-drafts-action', { proposalId: pid }, 'raj');
  assert.equal(mine.drafts.length, 1);
  assert.deepEqual([mine.drafts[0].dept, mine.drafts[0].kind, mine.drafts[0].fields.checks], ['security', 'required_checks', 'key_rotation']);
  ok(impl, 'after a reset the draft is found again');

  // 3. nobody else sees it; nobody else can submit or discard it
  assert.equal((await act('get-drafts-action', { proposalId: pid }, 'eli')).drafts.length, 0, 'engineering sees none of security\'s drafts');
  assert.ok((await act('submit-draft-action', { proposalId: pid, kind: 'required_checks', dept: 'security', expectedVersion: c.version }, 'eli')).error, 'engineering cannot submit security\'s draft');
  assert.ok((await act('discard-draft-action', { proposalId: pid, kind: 'required_checks', dept: 'security' }, 'eli')).error);
  assert.ok((await act('save-draft-action', { proposalId: pid, kind: 'review_requirement', minReviewHours: 4 }, 'raj')).error, 'security may not keep a legal draft');
  ok(impl, 'drafts are private to the department; a department cannot keep another department\'s kind of draft');

  // 4. only valid work can be kept: the same rules as the real submit
  const bad = await act('save-draft-action', { proposalId: pid, kind: 'required_checks', checks: 'no_such_check' }, 'raj');
  assert.equal(bad.error?.code, 'E_SCHEMA', JSON.stringify(bad));
  assert.equal((await act('get-drafts-action', { proposalId: pid }, 'raj')).drafts[0].fields.checks, 'key_rotation', 'a rejected save leaves the previous draft untouched');
  const secret = await act('save-draft-action', { proposalId: pid, kind: 'required_checks', checks: 'key_rotation', rationale: 'api_key = AKIAABCDEFGHIJKLMNOP' }, 'raj');
  assert.ok(secret.error, 'the admission gate applies to drafts too');
  ok(impl, 'invalid or unsafe content cannot be kept; the earlier draft stays');

  // 5. editing replaces the draft (one per department and kind)
  await act('save-draft-action', { proposalId: pid, kind: 'required_checks', checks: 'key_rotation,pen_test' }, 'raj');
  const d2 = (await act('get-drafts-action', { proposalId: pid }, 'raj')).drafts;
  assert.equal(d2.length, 1);
  assert.equal(d2[0].fields.checks, 'key_rotation,pen_test');
  ok(impl, 'saving again replaces the draft');

  // 6. submitting a draft goes through the normal path and clears it
  const v = (await act('get-status-action', { proposalId: pid }, 'raj')).version;
  const sent = await act('submit-draft-action', { proposalId: pid, kind: 'required_checks', expectedVersion: v }, 'raj');
  assert.ok(!sent.error, JSON.stringify(sent));
  assert.equal((await repo.listConstraints(pid)).find((x) => x.dept === 'security').constraints.length, 2, 'both checks became constraints');
  assert.equal((await act('get-drafts-action', { proposalId: pid }, 'raj')).drafts.length, 0, 'the draft is gone once sent');
  assert.ok((await act('get-audit-action', { proposalId: pid }, 'eli')).events.some((e) => e.tool === 'submit_required_checks'), 'the submission itself is audited');
  ok(impl, 'submit-draft sends exactly what was staged, audits the submission, and clears the draft');

  // 7. a draft survives a new round (reject -> COLLECTING again)
  let ver = (await act('get-status-action', { proposalId: pid }, 'eli')).version;
  let r = await act('submit-release-window-action', { proposalId: pid, expectedVersion: ver, urgency: 'normal' }, 'eli'); ver = r.version;
  assert.equal((await act('save-draft-action', { proposalId: pid, kind: 'release_window', urgency: 'hotfix' }, 'eli')).saved, true);
  await act('save-draft-action', { proposalId: pid, kind: 'review_requirement', minReviewHours: 3, gdprImpact: true }, 'lena');
  r = await act('submit-review-requirement-action', { proposalId: pid, expectedVersion: ver, minReviewHours: 2 }, 'lena');
  const sol = r.arbitration.chosen.id;
  ver = r.version;
  const rej = await act('sign-off-action', { proposalId: pid, solutionId: sol, dept: 'security', decision: 'reject', reason: 'need pen test', expectedVersion: ver, newConstraintsJson: JSON.stringify([{ kind: 'hard', type: 'required_check', key: 'pen_test' }]) }, 'raj');
  assert.ok(!rej.error, JSON.stringify(rej));
  assert.equal((await repo.getProposal(pid)).round, 1, 'a new round has started (re-arbitrated at once, so it waits for sign-off again)');
  const kept = (await act('get-drafts-action', { proposalId: pid }, 'eli')).drafts;
  assert.deepEqual(kept.map((d) => [d.kind, d.fields.urgency]), [['release_window', 'hotfix']], 'engineering\'s staged work is still there in the new round');
  ok(impl, 'a reject starts a new round without touching other departments\' work in progress');

  // 8. drafts only while collecting
  assert.equal((await repo.getProposal(pid)).state, 'PENDING_SIGNOFF');
  assert.ok((await act('save-draft-action', { proposalId: pid, kind: 'release_window', urgency: 'low' }, 'eli')).error, 'not collecting: no new drafts');
  ok(impl, 'drafts are only accepted while the proposal is collecting');
}

await run('memory', () => new MemoryRepo());
await run('sql', () => new ForgeSqlRepo(sqliteClient()));
console.log('PASS drafts.test.js');
