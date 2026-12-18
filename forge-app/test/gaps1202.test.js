/**
 * Gap queue 2026-12-02, items A1-A4 and A9, on BOTH stores (memory + sql):
 * - A1: the version each approval was given for, and the Proxy mark, come from the hash-chained record, not from a setting
 *       someone could edit (the setting is tampered here and the card does not follow it); the decision comment too
 * - A2: a receipt for an earlier plan version is exported as VOIDED, never as a valid approval
 * - A3: the record says how many approvals a version change or early move voided, from what to what; a link-only change
 *       is written as "link changed" (never the address)
 * - A4: moving a release earlier does not turn the Jira due date into a hard latest time
 * - A9: the public manifest text is in role words
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApp } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { teamProfile } from '../src/core/profiles.js';
import { chainKey } from '../src/core/chain.js';
import { sqliteClient } from './helpers/sqliteClient.js';

let n = 0;
const ok = (name) => console.log(`  ok ${++n} ${name}`);

const GROUPS = {
  fa_peer: ['concordia-peer-fa'],
  pm_lead: ['concordia-pm-review', 'concordia-pm-final'],
  dir_lead: ['concordia-director'],
  mgr2: ['concordia-manager-two'],
  admin: [],
  visitor: [],
};
const DEPTS = 'peer_fa,pm_review,pm_final,director,manager_two';
const ORDER = [['peer_fa', 'fa_peer'], ['pm_review', 'pm_lead'], ['pm_final', 'pm_lead'], ['director', 'dir_lead'], ['manager_two', 'mgr2']];

for (const kind of ['memory', 'sql']) {
  let now = Date.parse('2026-12-01T10:00:00Z');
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
  const committed = [];
  const jira = { comment: async () => {}, notify: async () => {}, onEscalated: async () => {}, onCommitted: async (_k, plan) => { committed.push(plan); return {}; } };
  // The Jira due date of every issue here: far enough to be a real deadline, near enough to matter.
  const context = { forIssue: async () => ({ source: 'jira-issue', nodes: [{ id: 'issue:X', type: 'issue', label: 'Video', metadata: {} }], edges: [], suggestedDepts: [], deadlineHint: { date: '2026-12-12', from: 'due date' }, issueId: '1' }) };
  const app = createApp({ repo, jira, directory: dir, context, arbiter: new JsArbiter(), departments: profile.departments, config: profile.config, clock: () => now });
  const act = (key, payload, accountId) => app.handleAction(payload, { moduleKey: key, accountId });
  const ui = (call, payload, accountId) => app.handleUiResolver({ call, payload, context: { accountId } });

  const make = async (issueKey, pmExtra = { urgency: 'normal' }) => {
    const c = await act('create-proposal-action', { issueKey, title: `Weekly Market Video ${issueKey}`, requiredDepts: DEPTS, sequential: true }, 'pm_lead');
    let v = c.version, last;
    for (const [key, extra, who] of [
      ['submit-required-checks-action', { dept: 'peer_fa', checks: 'brand_review' }, 'fa_peer'],
      ['submit-release-window-action', { dept: 'pm_review', ...pmExtra }, 'pm_lead'],
      ['submit-required-checks-action', { dept: 'pm_final', checks: 'launch_announcement' }, 'pm_lead'],
      ['submit-review-requirement-action', { dept: 'director', minReviewHours: 2, preferredReviewHours: 4 }, 'dir_lead'],
      ['submit-review-requirement-action', { dept: 'manager_two', minReviewHours: 2, preferredReviewHours: 4 }, 'mgr2'],
    ]) { last = await act(key, { proposalId: c.proposalId, expectedVersion: v, ...extra }, who); v = last.version; }
    // Every approval needs a file to review: the opener names one first.
    assert.equal((await ui('setDeliverableVersion', { proposalId: c.proposalId, label: 'cut-v0' }, 'pm_lead')).error, undefined, 'name the file');
    return c.proposalId;
  };
  const card = async (issueKey) => (await ui('getBoard', { issueKey }, 'pm_lead')).proposals[0];
  const sign = async (issueKey, pid, dept, who) => {
    const cur = await card(issueKey);
    return ui('signOff', { proposalId: pid, solutionId: cur.arbitration.chosen.id, dept, decision: 'ack', expectedVersion: cur.version }, who);
  };
  const said = async (pid) => (await ui('getAuditReport', { proposalId: pid }, 'pm_lead')).entries.map((e) => e.what).join('\n');

  // ---- A1: the chain card and the decision comment follow the record, not the settings
  {
    const pid = await make('GAP-1');
    assert.equal((await ui('setDeliverableVersion', { proposalId: pid, label: 'v1-cut' }, 'pm_lead')).error, undefined);
    assert.equal((await sign('GAP-1', pid, 'peer_fa', 'fa_peer')).error, undefined);
    // Someone edits the stored chain settings: a made-up version for the first step, and a made-up deputy mark on it.
    const key = chainKey(pid);
    const stored = await repo.getSetting(key);
    const arb = await repo.getLatestArbitration(pid);
    await repo.setSetting(key, { ...stored, versions: { peer_fa: 'FAKE-v9', pm_review: 'FAKE-v9' }, proxies: [{ arb: arb.id, dept: 'peer_fa', accountId: 'fa_peer' }] }, 'admin', now);
    let c = await card('GAP-1');
    assert.equal(c.signoffChain.steps[0].signedVersion, 'v1-cut', 'the version on the card is the one in the record');
    assert.equal(c.signoffChain.steps[0].viaStandIn, false, 'a deputy mark added in the settings is not shown');
    assert.equal(c.signoffChain.steps[1].signedVersion, undefined, 'a step that has not signed shows no version');
    for (const [dept, who] of ORDER.slice(1)) assert.equal((await sign('GAP-1', pid, dept, who)).error, undefined);
    assert.deepEqual(committed.at(-1).deliverable, { label: 'v1-cut', url: null, approvedFor: 5, of: 5 }, 'the decision comment counts from the record');
    c = await card('GAP-1');
    assert.ok(c.signoffChain.steps.filter((s) => s.dept !== 'publish').every((s) => s.signedVersion === 'v1-cut' && !s.viaStandIn));
    ok(`[${kind}] A1 the card's version and Proxy mark and the decision count come from the hash-chained record, not from the settings`);
  }

  // ---- A2: a receipt for an earlier plan is exported as voided
  // ---- A3: the record says how many approvals a change voided, and a link-only change is worded as such
  {
    assert.equal((await ui('addApprover', { dept: 'peer_fa', accountId: 'fa_peer' }, 'admin')).error, undefined);
    const pid = await make('GAP-2');
    assert.equal((await ui('setDeliverableVersion', { proposalId: pid, label: 'v1', url: 'https://files.example.test/secret-path/a' }, 'pm_lead')).error, undefined);
    assert.equal((await sign('GAP-2', pid, 'peer_fa', 'fa_peer')).error, undefined);
    let rep = await ui('getAuditReport', { proposalId: pid }, 'pm_lead');
    assert.equal(rep.receipts.length, 1);
    assert.ok(!rep.receipts[0].voided, 'the current approval has a valid receipt');
    assert.ok(!/VOIDED/.test(rep.export.receipts[0]));

    // Only the link changes: the label stays v1.
    const linked = await ui('setDeliverableVersion', { proposalId: pid, label: 'v1', url: 'https://files.example.test/secret-path/b' }, 'pm_lead');
    assert.equal(linked.error, undefined);
    assert.deepEqual([linked.labelChanged, linked.linkChanged, linked.voidedCount], [false, true, 1]);
    let text = await said(pid);
    assert.match(text, /Updated deliverable version — v1 \(1 prior sign-off\(s\) voided\) — link changed/, text);
    assert.ok(!/secret-path|files\.example/.test(text), 'the address itself is not copied into the record');
    assert.ok(!/v1 → v1|from v1 to v1/.test(text), 'a link-only change is not written as v1 to v1');
    {
      const b = await card('GAP-2');
      assert.match(b.signoffChain.voided.at(-1).voidedReason, /link changed \(still v1\)/);
      assert.ok(!/files\.example/.test(b.signoffChain.voided.at(-1).voidedReason));
    }

    // The approver signs again for the new plan: the old receipt stays on record but is voided in every export.
    assert.equal((await sign('GAP-2', pid, 'peer_fa', 'fa_peer')).error, undefined);
    rep = await ui('getAuditReport', { proposalId: pid }, 'pm_lead');
    assert.equal(rep.receipts.length, 2);
    assert.deepEqual(rep.receipts.map((r) => Boolean(r.voided)), [true, false], 'the earlier receipt is voided, the new one is valid');
    assert.match(rep.export.receipts[0], /Status: VOIDED/);
    assert.ok(!/VOIDED/.test(rep.export.receipts[1]));
    assert.equal((rep.export.markdown.match(/Status: VOIDED/g) ?? []).length, 1, 'the markdown record marks exactly the old receipt');
    const trail = await act('get-audit-action', { proposalId: pid }, 'pm_lead');
    assert.deepEqual((trail.receipts ?? []).map((r) => Boolean(r.voided)), [true, false]);
    ok(`[${kind}] A2 an approval receipt for an earlier plan is voided in the record and in both exports; A3 a link-only change reads "link changed" with no address`);

    // A label change names both labels and counts voided drafts and approvals.
    const relabelled = await ui('setDeliverableVersion', { proposalId: pid, label: 'v2' }, 'pm_lead');
    assert.deepEqual([relabelled.labelChanged, relabelled.linkChanged, relabelled.voidedCount], [true, true, 1], 'dropping the link is a change too');
    text = await said(pid);
    assert.match(text, /Updated deliverable version — v2 \(1 prior sign-off\(s\) voided\) — from v1, link also changed/, text);
  }

  // ---- A3b / A4: moving a release earlier
  {
    // No PM latest time: the Jira due date (12-12) must not become the hard latest time.
    const pid = await make('GAP-3', { urgency: 'planned', bufferHours: 48 });
    assert.equal((await sign('GAP-3', pid, 'peer_fa', 'fa_peer')).error, undefined);
    const peek = await ui('previewRescheduleEarlier', { proposalId: pid, earlierHours: 24 }, 'pm_lead');
    assert.equal(peek.error, undefined, JSON.stringify(peek));
    assert.equal(peek.feasible, true, JSON.stringify(peek));
    assert.equal(peek.dueDateIsLatest, undefined, 'without preparation time the due date is not made a hard time');
    const cur = await card('GAP-3');
    const moved = await ui('rescheduleEarlier', { proposalId: pid, expectedVersion: cur.version, earlierHours: 24 }, 'pm_lead');
    assert.equal(moved.error, undefined, JSON.stringify(moved));
    assert.equal(moved.voidedCount, 1);
    const pm = (await repo.listConstraints(pid)).find((x) => x.dept === 'pm_review').constraints.find((k) => k.type === 'release_window');
    const dueMinute = Date.parse('2026-12-12T00:00:00Z') / 60000;
    assert.ok(pm.latest > dueMinute + 24 * 60, `the PM's new hard latest time is not the Jira due date: ${new Date(pm.latest * 60000).toISOString()}`);
    const text = await said(pid);
    const line = text.split('\n').find((l) => /^Moved release earlier/.test(l));
    assert.match(line, /^Moved release earlier — \d+h earlier, \S+ → \S+, 1 sign-off\(s\) voided$/, line);
    assert.ok(line.includes(moved.previousReleaseAt.slice(0, 16)) && line.includes(moved.newReleaseAt.slice(0, 16)), 'the record has the original and the new time');
    ok(`[${kind}] A4 moving earlier keeps the Jira due date soft; A3 the record names the old and new time and the voided approvals`);

    // With preparation time after the release the due date is what that time counts back from: it stays, and the person is told.
    const pid2 = await make('GAP-4', { urgency: 'planned', bufferHours: 48, prepHours: 4 });
    const peek2 = await ui('previewRescheduleEarlier', { proposalId: pid2, earlierHours: 24 }, 'pm_lead');
    assert.equal(peek2.error, undefined, JSON.stringify(peek2));
    assert.equal(peek2.dueDateIsLatest, true, 'preparation time keeps the due date as the latest time, and the preview says so');
    ok(`[${kind}] A4 with PM preparation time the due date stays the latest time and the preview says so`);
  }
}

// ---- A9: the public manifest text
{
  const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
  const shown = manifest.split('\n').slice(184).filter((l) => /^\s*(title|name|description):/.test(l));
  assert.ok(shown.length > 50);
  assert.ok(!shown.some((l) => /epartment/.test(l)), `a department word is left in a public title, name or description: ${shown.find((l) => /epartment/.test(l))}`);
  assert.ok(!/cross-department/i.test(manifest), 'no cross-department in the manifest');
  assert.ok(!/\blegal\b/i.test(manifest), 'no legal role in the manifest');
  assert.ok(!/e\.g\. pm_review, product/.test(manifest));
  ok('A9 the public manifest names roles, not departments, and no longer lists roles the course team does not have');
}

console.log(`PASS gaps1202.test.js (${n} checks)`);
process.exit(0);
