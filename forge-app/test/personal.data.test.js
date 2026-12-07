/**
 * Personal data (2026-11-09). Audit entries store a random reference per person, never the account id; the weekly
 * report tells Atlassian which ids Concordia keeps, and a closed account is erased everywhere — its reference row is
 * deleted, so the audit entries are untouched and the hash chain stays valid. The record then shows "Former user".
 * Runs on both repositories (MemoryRepo and ForgeSqlRepo on node:sqlite).
 */
import assert from 'node:assert/strict';
import { ConcordiaService, ERASED } from '../src/core/service.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { sqliteClient } from './helpers/sqliteClient.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { verifyChain } from '../src/core/auditChain.js';

const C = (a) => JSON.stringify(a);
const ALICE = '712020:00000000-0000-4000-8000-0000000000a1';
const BOB = '712020:00000000-0000-4000-8000-0000000000b2';

async function run(name, repo) {
  const service = new ConcordiaService({
    repo,
    directory: { deptsOf: async () => new Set(['engineering', 'security', 'legal']), isDecider: async () => true, isAdmin: async () => true, displayNames: async (ids) => Object.fromEntries(ids.filter((i) => i === BOB).map((i) => [i, 'Bob'])) },
    arbiter: new JsArbiter(),
    clock: () => Date.parse('2026-11-09T08:00:00Z'),
  });
  const alice = { accountId: ALICE, via: 'test', channel: 'ui' };
  const p = await service.createProposal(alice, { issueKey: 'OPS-1', title: 'Launch', requiredDepts: 'engineering,security,legal' });
  await service.submitConstraints(alice, { proposalId: p.proposalId, dept: 'engineering', expectedVersion: 1, constraintsJson: C([{ kind: 'soft', type: 'release_asap', horizon_hours: 24, weight: 1 }]) });
  await service.submitConstraints({ accountId: BOB, via: 'test' }, { proposalId: p.proposalId, dept: 'security', expectedVersion: 2, constraintsJson: C([{ kind: 'hard', type: 'required_check', key: 'key_rotation' }]) });
  const events = await repo.listAudit(p.proposalId);

  // 1. no audit entry stores an account id; actors are references
  const dump = JSON.stringify(events);
  assert.ok(!dump.includes(ALICE) && !dump.includes(BOB), `${name}: audit entries hold no account ids`);
  assert.ok(events.filter((e) => e.actor !== 'system').every((e) => /^u_[0-9a-f]{20}$/.test(e.actor)), `${name}: actors are references`);
  assert.equal(verifyChain(events).valid, true);
  console.log(`  ok 1 [${name}] audit entries store references, not account ids; chain valid`);

  // 2. the record still shows people while they exist
  const before = await service.getAuditTrail(alice, { proposalId: p.proposalId });
  assert.ok(before.events.some((e) => e.actor === ALICE), `${name}: references resolve back for display`);

  // 3. the weekly report: ids are reported; Alice's account is closed and erased
  let reported = [];
  const res = await service.reportPersonalData({ report: async (accounts) => { reported = accounts.map((a) => a.accountId); return [{ accountId: ALICE, status: 'closed' }, { accountId: BOB, status: 'updated' }]; } });
  assert.ok(reported.includes(ALICE) && reported.includes(BOB), `${name}: every stored id is reported: ${reported}`);
  assert.ok(reported.every((a) => typeof a === 'string' && !/^u_/.test(a)), 'references are not reported as accounts');
  assert.equal(res.closed, 1);
  console.log(`  ok 2 [${name}] weekly report lists the stored ids; a closed account is erased`);

  // 4. after erasure: chain still valid, no trace of Alice's id in Concordia's data, record says "Former user"
  const after = await repo.listAudit(p.proposalId);
  assert.equal(verifyChain(after).valid, true, `${name}: chain still valid after erasure`);
  assert.deepEqual(after.map((e) => e.hash), [...events.map((e) => e.hash), ...after.slice(events.length).map((e) => e.hash)], 'old entries unchanged');
  const ids = await repo.listStoredAccountIds();
  assert.ok(!ids.includes(ALICE), `${name}: Alice's id is gone from stored data: ${ids}`);
  assert.ok(ids.includes(BOB), 'other people are kept');
  const trail = await service.getAuditTrail({ accountId: BOB, via: 'test' }, { proposalId: p.proposalId });
  assert.ok(trail.chain.valid, `${name}: panel chain check still valid`);
  assert.ok(trail.events.some((e) => e.actor === ERASED), `${name}: erased person shown as ${ERASED}`);
  const report = await service.getAuditReport({ accountId: BOB, via: 'test' }, { proposalId: p.proposalId });
  assert.match(JSON.stringify(report), /Former user/, `${name}: the decision record names the erased person "Former user"`);
  console.log(`  ok 3 [${name}] after erasure the chain is intact, the id is gone, the record shows "Former user"`);
}

await run('MemoryRepo', new MemoryRepo());
const sql = new ForgeSqlRepo(await sqliteClient());
await run('ForgeSqlRepo', sql);
console.log('PASS personal.data.test.js');
