/**
 * G1 + G2: Forge handler signature, action dispatch, and fail-closed identity.
 * Run: node test/dispatch.test.js
 */
import assert from 'node:assert/strict';
import { createApp, readInvocation, normalizeModuleKey } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';

const GROUPS = {
  alice: ['concordia-eng'],
  bob: ['concordia-sec'],
  carol: ['concordia-legal'],
  mallory: ['some-other-group'],
};

function build({ lookup } = {}) {
  const errors = [];
  const directory = createGroupDirectory({
    lookupGroups: lookup ?? (async (id) => GROUPS[id] ?? []),
    onError: (e) => errors.push(String(e?.message ?? e)),
  });
  const app = createApp({ repo: new MemoryRepo(), directory, arbiter: new JsArbiter() });
  return { app, errors };
}

const create = (ctx, extra = {}) => ({
  payload: { issueKey: 'OPS-1', title: 'T', requiredDepts: 'engineering,security,legal', ...extra },
  context: { moduleKey: 'create-proposal-action', ...ctx },
});

let n = 0;
const ok = (name) => console.log(`  ok ${++n} ${name}`);

// --- signature handling
assert.equal(normalizeModuleKey('create-proposal-action'), 'create-proposal-action');
assert.equal(normalizeModuleKey('app/env/create-proposal-action'), 'create-proposal-action');
assert.equal(normalizeModuleKey(undefined), undefined);
ok('module key normalization');

assert.deepEqual(readInvocation({ a: 1 }, { moduleKey: 'x' }), { action: 'x', inputs: { a: 1 }, context: { moduleKey: 'x' } });
assert.equal(readInvocation({ action: 'y', inputs: { b: 2 }, context: { accountId: 'q' } }).action, 'y');
ok('forge (payload, context) and legacy shapes both parsed');

// --- dispatch through the real Forge signature
{
  const { app } = build();
  const c = create({ accountId: 'alice' });
  const res = await app.handleAction(c.payload, c.context);
  assert.ok(res.proposalId, JSON.stringify(res));
  const st = await app.handleAction({ proposalId: res.proposalId }, { moduleKey: 'get-status-action', accountId: 'bob' });
  assert.equal(st.state, 'COLLECTING', JSON.stringify(st));
  ok('dispatch by context.moduleKey; participant from another dept can read status');
}

// --- unknown action
{
  const { app } = build();
  const res = await app.handleAction({}, { moduleKey: 'nope-action', accountId: 'alice' });
  assert.equal(res.ok, false);
  assert.equal(res.error.code, 'E_SCHEMA');
  ok('unknown action rejected');
}

// --- identity: missing / anonymous / outsider / lookup failure all denied
{
  const { app } = build();
  const c = create({});
  const noId = await app.handleAction(c.payload, c.context);
  assert.equal(noId.error.code, 'E_UNAUTHENTICATED');
  const outsider = create({ accountId: 'mallory' });
  const r2 = await app.handleAction(outsider.payload, outsider.context);
  assert.equal(r2.error.code, 'E_NOT_DEPT_MEMBER');
  const anon = create({ accountId: 'anonymous-user' });
  const r3 = await app.handleAction(anon.payload, anon.context);
  assert.equal(r3.error.code, 'E_NOT_DEPT_MEMBER');
  ok('no identity, non-member and unknown account are all denied');
}

{
  const { app, errors } = build({
    lookup: async () => {
      throw new Error('jira down');
    },
  });
  const c = create({ accountId: 'alice' });
  const res = await app.handleAction(c.payload, c.context);
  assert.equal(res.error.code, 'E_NOT_DEPT_MEMBER');
  assert.ok(errors.some((e) => e.includes('jira down')), 'failure must leave a greppable trace');
  ok('directory failure fails closed and is logged');
}

// --- a department cannot act for another department
{
  const { app } = build();
  const c = create({ accountId: 'alice' });
  const { proposalId } = await app.handleAction(c.payload, c.context);
  const forged = await app.handleAction(
    {
      proposalId,
      dept: 'legal',
      expectedVersion: 1,
      constraintsJson: JSON.stringify([{ kind: 'hard', type: 'required_check', key: 'dpia' }]),
    },
    { moduleKey: 'submit-constraints-action', accountId: 'alice' },
  );
  assert.equal(forged.error.code, 'E_NOT_DEPT_MEMBER');
  ok('engineer cannot submit constraints as legal');
}

// --- membership is re-read, not cached forever
{
  let calls = 0;
  let groups = ['concordia-eng'];
  let now = 0;
  const dir = createGroupDirectory({ lookupGroups: async () => (calls++, groups), ttlMs: 1000, clock: () => now });
  assert.ok((await dir.deptsOf('x')).has('engineering'));
  await dir.deptsOf('x');
  assert.equal(calls, 1);
  groups = [];
  now = 2000;
  assert.equal((await dir.deptsOf('x')).size, 0);
  assert.equal(calls, 2);
  ok('directory cache expires and revocation takes effect');
}

console.log(`\nPASS dispatch.test.js (${n} checks)`);
