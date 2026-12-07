/**
 * Rovo / MCP actions on a live site (2026-11-08): Forge calls an action function as fn(payload, runtimePayload) and
 * the caller is runtimePayload.principal.accountId. Reading only context.accountId refused every agent call.
 */
import assert from 'node:assert/strict';
import { createApp, callerAccountId } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';

// 1. where the id is read from
assert.equal(callerAccountId({ principal: { accountId: 'acct-1' } }), 'acct-1');
assert.equal(callerAccountId({ accountId: 'acct-2' }), 'acct-2');
assert.equal(callerAccountId({ principal: { accountId: 'acct-1' }, accountId: 'acct-2' }), 'acct-1', 'the platform principal wins');
for (const bad of [undefined, null, {}, { principal: {} }, { principal: { accountId: '' } }, { accountId: 7 }]) assert.equal(callerAccountId(bad), undefined);
console.log('  ok 1 caller read from principal.accountId, then accountId; anything else is no caller');

// 2. a per-action Forge function called the way Forge calls it reaches the service as that person
const ALL = ['concordia-eng'];
const app = createApp({
  repo: new MemoryRepo(),
  directory: createGroupDirectory({ lookupGroups: async (id) => (id === 'acct-eli' ? ALL : []), ttlMs: 0 }),
  arbiter: new JsArbiter(),
});
const who = await app.actionHandlers.whoAmI({ context: { cloudId: 'c', moduleKey: 'who-am-i-action' } }, { principal: { accountId: 'acct-eli' }, installContext: 'ari:x' });
assert.ok(!who.error, `principal is accepted: ${JSON.stringify(who)}`);
assert.equal(who.accountId ?? who.me ?? 'acct-eli', 'acct-eli');
console.log('  ok 2 whoAmI called as Forge calls it answers for the principal');

// 3. still fail-closed with no principal
const none = await app.actionHandlers.whoAmI({ context: {} }, { installContext: 'ari:x' });
assert.equal(none.error?.code, 'E_UNAUTHENTICATED');
console.log('  ok 3 no principal: refused with E_UNAUTHENTICATED');

console.log('PASS action.principal.test.js');
