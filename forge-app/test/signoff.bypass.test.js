/**
 * Sign-off bypasses: each case reproduces one way a sign-off could be bypassed or broken, and passes only when it is refused.
 * Every case first shows the legitimate path works in the same set-up, runs on both stores, and the file reports all
 * failing cases before exiting non-zero.
 */
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { teamProfile } from '../src/core/profiles.js';
import { chainKey } from '../src/core/chain.js';
import { sqliteClient } from './helpers/sqliteClient.js';

const GROUPS = {
  fa_peer: ['concordia-peer-fa'],
  fa_other: ['concordia-peer-fa'],
  pm_lead: ['concordia-pm-review', 'concordia-pm-final'],
  dir_lead: ['concordia-director'],
  mgr2: ['concordia-manager-two'],
};
const ALL = 'peer_fa,pm_review,pm_final,director,manager_two';
const SIGNER = { peer_fa: 'fa_peer', pm_review: 'pm_lead', pm_final: 'pm_lead', director: 'dir_lead', manager_two: 'mgr2' };
const SUBMIT = {
  peer_fa: ['submit-required-checks-action', { checks: 'content_review' }],
  pm_review: ['submit-release-window-action', { urgency: 'normal' }],
  pm_final: ['submit-required-checks-action', { checks: 'final_cut_review' }],
  director: ['submit-review-requirement-action', { minReviewHours: 2, preferredReviewHours: 4 }],
  manager_two: ['submit-review-requirement-action', { minReviewHours: 2, preferredReviewHours: 4 }],
};

/** A fresh app. `hooks` lets a case make one storage call fail or run something just before it. */
function world(kind) {
  let now = Date.parse('2026-12-01T10:00:00Z');
  const profile = teamProfile('course');
  const repo = kind === 'sql' ? new ForgeSqlRepo(sqliteClient()) : new MemoryRepo();
  const hooks = {};
  for (const name of ['getSetting', 'setSetting', 'upsertConstraints', 'saveArbitration']) {
    const real = repo[name].bind(repo);
    repo[name] = async (...args) => {
      if (hooks[name]) await hooks[name](...args);
      return real(...args);
    };
  }
  const base = createGroupDirectory({
    registry: profile.registry,
    lookupGroups: async (id) => GROUPS[id] ?? [],
    lookupMembers: async (group) => Object.entries(GROUPS).filter(([, gs]) => gs.includes(group)).map(([id]) => id),
  });
  const names = {};
  const directory = {
    ...base,
    isAdmin: async () => false,
    isDecider: async () => false,
    accountExists: async (id) => id in GROUPS,
    displayNames: async (ids) => Object.fromEntries(ids.map((id) => [id, names[id] ?? `Name of ${id}`])),
  };
  directory.groupMembersOf = (dept) => directory.membersOf(dept);
  const blind = new Set(); // people who can no longer view the issue
  const issueAccess = { check: async (id) => ({ browse: !blind.has(id), comment: !blind.has(id) }) };
  const jira = { comment: async () => {}, notify: async () => {}, onEscalated: async () => {}, onCommitted: async () => ({}) };
  const app = createApp({ repo, jira, directory, issueAccess, arbiter: new JsArbiter(), departments: profile.departments, config: profile.config, clock: () => now });
  const act = (key, payload, accountId) => app.handleAction(payload, { moduleKey: key, accountId });
  const ui = (call, payload, accountId) => app.handleUiResolver({ call, payload, context: { accountId } });
  const version = async (id) => (await repo.getProposal(id)).version;

  const open = async (issueKey, { depts = ALL, sequential = true, creator = 'pm_lead', collect = true, timing } = {}) => {
    const made = await act('create-proposal-action', { issueKey, title: `Video ${issueKey}`, requiredDepts: depts, ...(sequential ? { sequential: true } : {}) }, creator);
    assert.ok(!made.error, `open: ${JSON.stringify(made.error)}`);
    if (collect) {
      for (const dept of depts.split(',')) {
        const [key, extra] = timing && dept === 'pm_review' ? ['submit-release-window-action', timing] : SUBMIT[dept];
        const sent = await act(key, { proposalId: made.proposalId, expectedVersion: await version(made.proposalId), dept, ...extra }, SIGNER[dept]);
        assert.ok(!sent.error, `${key}: ${JSON.stringify(sent.error)}`);
      }
    }
    return made.proposalId;
  };
  const payload = async (id, dept, extra = {}) => ({
    proposalId: id,
    solutionId: (await repo.getLatestArbitration(id)).result.chosen.id,
    dept,
    decision: 'ack',
    expectedVersion: await version(id),
    ...extra,
  });
  const sign = async (id, dept, extra, who = SIGNER[dept]) => ui('signOff', await payload(id, dept, extra), who);
  const approve = async (id, dept) => {
    const r = await sign(id, dept);
    assert.ok(!r.error, `approve ${dept}: ${JSON.stringify(r.error)}`);
  };
  const approvals = async (id) => (await repo.listSignoffs((await repo.getLatestArbitration(id)).id)).filter((s) => s.status === 'final' && s.decision === 'ack').map((s) => s.dept);
  return { app, repo, hooks, blind, names, act, ui, version, open, payload, sign, approve, approvals, tick: (ms) => { now += ms; } };
}

const failOn = (prefix) => async (key) => {
  if (String(key).startsWith(prefix)) throw new Error('storage unavailable');
};
const codeOf = (r) => r?.error?.code ?? 'ok';
// A window that starts days ahead leaves room to move the release earlier.
const MOVABLE = { timing: { earliestIso: '2026-12-10T10:00:00Z', latestIso: '2026-12-12T18:00:00Z' } };
// A 19-digit video id whose digits also pass the card checksum.
const luhnOk = (digits) => [...digits].reverse().reduce((sum, ch, i) => sum + (i % 2 ? [0, 2, 4, 6, 8, 1, 3, 5, 7, 9][ch] : Number(ch)), 0) % 10 === 0;
const LUHN_ID = [...'0123456789'].map((d) => `710659431229245367${d}`).find(luhnOk);

const CASES = {
  async 'a request id with a leading line break does not skip the Jira permission check'(w) {
    const id = await w.open('HRD-1');
    assert.equal(codeOf(await w.act('get-drafts-action', { proposalId: id }, 'fa_peer')), 'ok');
    w.blind.add('fa_peer');
    assert.equal(codeOf(await w.act('get-drafts-action', { proposalId: id }, 'fa_peer')), 'E_NO_ISSUE_ACCESS');
    assert.equal(codeOf(await w.act('get-drafts-action', { proposalId: `\n${id}` }, 'fa_peer')), 'E_NO_ISSUE_ACCESS');
    assert.equal(codeOf(await w.sign(id, 'peer_fa', { proposalId: `\n${id}` })), 'E_NO_ISSUE_ACCESS');
    assert.deepEqual(await w.approvals(id), []);
  },

  async 'a time far outside the calendar is refused and the panel keeps working'(w) {
    const id = await w.open('HRD-2');
    await w.approve(id, 'peer_fa');
    const poison = JSON.stringify([{ kind: 'hard', type: 'release_window', earliest: 0, latest: Number.MAX_SAFE_INTEGER }]);
    const r = await w.sign(id, 'pm_review', { decision: 'reject', reason: 'later', newConstraintsJson: poison });
    assert.equal(codeOf(r), 'E_SCHEMA');
    assert.equal(codeOf(await w.ui('getBoard', { issueKey: 'HRD-2' }, 'pm_lead')), 'ok');
  },

  async 'a course request is signed in the course order even when no chain was asked for'(w) {
    const id = await w.open('HRD-3', { sequential: false });
    assert.equal(codeOf(await w.sign(id, 'director')), 'E_STATE_INVALID');
    assert.deepEqual(await w.approvals(id), []);
    await w.approve(id, 'peer_fa');
  },

  async 'a course request cannot be given a reversed order'(w) {
    const id = await w.open('HRD-4', { depts: 'manager_two,director,pm_final,pm_review,peer_fa' });
    assert.equal(codeOf(await w.sign(id, 'manager_two')), 'E_STATE_INVALID');
    await w.approve(id, 'peer_fa');
  },

  async 'the person who opened the video cannot cross-review it'(w) {
    const id = await w.open('HRD-5', { sequential: false, creator: 'fa_peer' });
    assert.equal(codeOf(await w.sign(id, 'peer_fa')), 'E_FORBIDDEN');
    assert.equal(codeOf(await w.sign(id, 'peer_fa', {}, 'fa_other')), 'ok');
  },

  async 'an unreadable chain refuses the sign-off'(w) {
    const id = await w.open('HRD-8');
    const press = await w.payload(id, 'director');
    w.hooks.getSetting = failOn('chn:');
    const r = await w.ui('signOff', press, 'dir_lead');
    w.hooks.getSetting = null;
    assert.notEqual(codeOf(r), 'ok');
    assert.deepEqual(await w.approvals(id), []);
  },

  async 'a send-back still holds step 1 when a later write fails'(w) {
    const id = await w.open('HRD-9');
    await w.approve(id, 'peer_fa');
    let chainWrites = 0;
    const press = await w.payload(id, 'pm_review', { decision: 'reject', reason: 'recut', newConstraintsJson: JSON.stringify([{ kind: 'hard', type: 'release_window', earliest: '2026-12-02T00:00:00Z', latest: '2026-12-09T00:00:00Z' }]) });
    // The last chain write of a send-back fails (the one that lists the voided approvals).
    w.hooks.setSetting = async (key, value) => {
      if (!String(key).startsWith('chn:')) return;
      chainWrites += 1;
      if (value?.rework && Array.isArray(value.voided) && value.voided.length) throw new Error('storage unavailable');
    };
    await w.ui('signOff', press, 'pm_lead');
    w.hooks.setSetting = null;
    assert.ok(chainWrites > 0, 'the failure was reached');
    w.tick(11 * 60 * 1000);
    await w.app.service.sweepTimeouts();
    assert.notEqual(codeOf(await w.sign(id, 'peer_fa')), 'ok');
  },

  async 'a send-back that was only half stored is carried through by the sweeper'(w) {
    const id = await w.open('HRD-10');
    await w.approve(id, 'peer_fa');
    const press = await w.payload(id, 'pm_review', { decision: 'reject', reason: 'recut', newConstraintsJson: JSON.stringify([{ kind: 'hard', type: 'release_window', earliest: '2026-12-02T00:00:00Z', latest: '2026-12-09T00:00:00Z' }]) });
    // Every chain write fails: the send-back is on file, nothing that follows from it is.
    w.hooks.setSetting = failOn('chn:');
    assert.notEqual(codeOf(await w.ui('signOff', press, 'pm_lead')), 'ok');
    w.hooks.setSetting = null;
    w.tick(11 * 60 * 1000);
    await w.app.service.sweepTimeouts();
    assert.equal(codeOf(await w.sign(id, 'peer_fa')), 'E_STATE_INVALID');
    const chain = await w.repo.getSetting(chainKey(id));
    assert.deepEqual(chain.voided.map((x) => [x.dept, x.voidedBy]), [['peer_fa', 'pm_review']]);
    assert.equal(chain.rework?.by, 'pm_review');
    // The legitimate way out still works.
    assert.equal(codeOf(await w.ui('readyForReview', { proposalId: id }, 'pm_lead')), 'ok');
    await w.approve(id, 'peer_fa');
    w.tick(11 * 60 * 1000);
    await w.app.service.sweepTimeouts();
    assert.deepEqual(await w.approvals(id), ['peer_fa']);
  },

  async 'a new version that fails halfway leaves no way to commit the old approvals'(w) {
    const id = await w.open('HRD-11');
    const first = await w.ui('setDeliverableVersion', { proposalId: id, label: 'v1' }, 'pm_lead');
    assert.equal(codeOf(first), 'ok');
    for (const dept of ['peer_fa', 'pm_review', 'pm_final', 'director']) await w.approve(id, dept);
    w.hooks.setSetting = failOn('chn:');
    await w.ui('setDeliverableVersion', { proposalId: id, label: 'v2' }, 'pm_lead');
    w.hooks.setSetting = null;
    await w.ui('setDeliverableVersion', { proposalId: id, label: 'v2' }, 'pm_lead');
    await w.sign(id, 'manager_two');
    assert.notEqual((await w.repo.getProposal(id)).state, 'COMMITTED');
  },

  async 'moving the release earlier that fails before anything is stored can be retried at once'(w) {
    const id = await w.open('HRD-12', MOVABLE);
    await w.approve(id, 'peer_fa');
    let reached = false;
    w.hooks.upsertConstraints = async () => { reached = true; throw new Error('storage unavailable'); };
    await w.ui('rescheduleEarlier', { proposalId: id, expectedVersion: await w.version(id), earlierHours: 24 }, 'pm_lead');
    w.hooks.upsertConstraints = null;
    assert.ok(reached, 'the failure was reached');
    assert.deepEqual(await w.approvals(id), ['peer_fa']);
    await w.approve(id, 'pm_review');
  },

  async 'moving the release earlier that fails after the change is stored closes sign-off'(w) {
    const id = await w.open('HRD-18', MOVABLE);
    await w.approve(id, 'peer_fa');
    let reached = false;
    w.hooks.saveArbitration = async () => { reached = true; throw new Error('storage unavailable'); };
    await w.ui('rescheduleEarlier', { proposalId: id, expectedVersion: await w.version(id), earlierHours: 24 }, 'pm_lead');
    w.hooks.saveArbitration = null;
    assert.ok(reached, 'the failure was reached');
    assert.equal(codeOf(await w.sign(id, 'pm_review')), 'E_STATE_INVALID');
  },

  async 'a new version that cannot be stored leaves the request as it was'(w) {
    const id = await w.open('HRD-19');
    assert.equal(codeOf(await w.ui('setDeliverableVersion', { proposalId: id, label: 'v1' }, 'pm_lead')), 'ok');
    await w.approve(id, 'peer_fa');
    w.hooks.setSetting = failOn('ver:');
    assert.notEqual(codeOf(await w.ui('setDeliverableVersion', { proposalId: id, label: 'v2' }, 'pm_lead')), 'ok');
    w.hooks.setSetting = null;
    await w.approve(id, 'pm_review');
  },

  async 'a request whose order cannot be stored is not created'(w) {
    w.hooks.setSetting = failOn('chn:');
    const made = await w.act('create-proposal-action', { issueKey: 'HRD-20', title: 'Video', requiredDepts: ALL }, 'pm_lead');
    w.hooks.setSetting = null;
    assert.notEqual(codeOf(made), 'ok');
    assert.deepEqual(await w.repo.listProposalsByIssue('HRD-20'), []);
  },

  async 'a link with an encoded address is refused while a long video id and a retina file name pass'(w) {
    const id = await w.open('HRD-21');
    const set = async (url) => codeOf(await w.ui('setDeliverableVersion', { proposalId: id, label: 'v1', url }, 'pm_lead'));
    assert.equal(await set('https://example.com/share?to=jane.doe%40example.com'), 'E_ADMISSION');
    assert.equal(await set(`https://example.com/video/${LUHN_ID}`), 'ok');
    assert.equal(await set('https://example.com/img/cover@2x.png'), 'ok');
  },

  async 'a saved draft masks personal data'(w) {
    const id = await w.open('HRD-13', { collect: false });
    const saved = await w.act('save-draft-action', { proposalId: id, kind: 'release_window', dept: 'pm_review', urgency: 'normal', rationale: 'ask someone@example.com about the slot' }, 'pm_lead');
    assert.equal(codeOf(saved), 'ok');
    const text = JSON.stringify(await w.act('get-drafts-action', { proposalId: id }, 'pm_lead'));
    assert.match(text, /ask /);
    assert.doesNotMatch(text, /someone@example\.com/);
  },

  async 'a version link carrying personal data or a key is refused'(w) {
    const id = await w.open('HRD-14');
    assert.equal(codeOf(await w.ui('setDeliverableVersion', { proposalId: id, label: 'v1', url: 'https://example.com/video/v1' }, 'pm_lead')), 'ok');
    assert.equal(codeOf(await w.ui('setDeliverableVersion', { proposalId: id, label: 'v2', url: 'https://example.com/v2?to=someone@example.com' }, 'pm_lead')), 'E_ADMISSION');
    const key = ['AKIA', 'IOSFODNN7', 'EXAMPLE'].join('');
    assert.equal(codeOf(await w.ui('setDeliverableVersion', { proposalId: id, label: 'v3', url: `https://example.com/v3?key=${key}` }, 'pm_lead')), 'E_ADMISSION');
  },

  async 'answering a question with an extra proposalId does not skip the permission check'(w) {
    const id = await w.open('HRD-15');
    const ask = async () => (await w.act('ask-department-action', { proposalId: id, fromDept: 'pm_review', toDept: 'peer_fa', question: 'Which cut is final?' }, 'pm_lead')).requestId;
    const first = await ask();
    assert.equal(codeOf(await w.ui('answerRequest', { requestId: first, answer: 'The second one.' }, 'fa_peer')), 'ok');
    const second = await ask();
    w.blind.add('fa_peer');
    const r = await w.ui('answerRequest', { requestId: second, answer: 'The second one.', proposalId: 'prp_00000000-0000-0000-0000-000000000000' }, 'fa_peer');
    assert.equal(codeOf(r), 'E_NO_ISSUE_ACCESS');
  },

  async 'a request id given as a list is refused'(w) {
    const id = await w.open('HRD-16');
    assert.equal(codeOf(await w.act('draft-signoff-action', { proposalId: id, dept: 'peer_fa', verifyOnly: true }, 'fa_peer')), 'ok');
    w.blind.add('fa_peer');
    const r = await w.act('draft-signoff-action', { proposalId: [id], dept: 'peer_fa', verifyOnly: true }, 'fa_peer');
    assert.equal(codeOf(r), 'E_SCHEMA');
  },

  async 'a name that starts like a formula is neutralised in the export'(w) {
    w.names.fa_peer = '=HYPERLINK("https://example.com","open")';
    const id = await w.open('HRD-17');
    await w.approve(id, 'peer_fa');
    const report = await w.ui('getAuditReport', { proposalId: id }, 'pm_lead');
    assert.match(report.export.csv, /HYPERLINK/);
    assert.doesNotMatch(report.export.csv, /(^|,)"[=+@]/m);
  },
};

const failed = [];
let n = 0;
for (const kind of ['memory', 'sql']) {
  for (const [name, run] of Object.entries(CASES)) {
    try {
      await run(world(kind));
      console.log(`  ok ${++n} [${kind}] ${name}`);
    } catch (error) {
      failed.push(`[${kind}] ${name}: ${String(error?.message ?? error).split('\n')[0]}`);
    }
  }
}
for (const line of failed) console.error(`  FAIL ${line}`);
console.log(`signoff.bypass: ${n} passed, ${failed.length} failed`);
if (failed.length) process.exit(1);
