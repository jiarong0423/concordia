/**
 * Found on the first live Jira run (2026-11-04): Forge SQL does not hand out auto-increment `seq` in write order.
 * Appending took "highest seq" as the chain tip, hit a middle entry, clashed with its successor 30 times and failed.
 * The tip must come from the chain's own links.
 */
import assert from 'node:assert/strict';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { sqliteClient } from './helpers/sqliteClient.js';
import { verifyChain } from '../src/core/auditChain.js';

let n = 0;
const ok = (m) => console.log(`  ok ${++n} ${m}`);
const ev = (i) => ({ id: `evt_${i}`, proposalId: 'prp_a', at: 1000 + i, actor: 'u', via: 'v', tool: `t${i}`, result: 'ok', version: i });

const client = sqliteClient();
const repo = new ForgeSqlRepo(client);
for (let i = 1; i <= 4; i++) await repo.appendAudit(ev(i));

// Scramble seq so the newest entry no longer has the highest number.
client.db.prepare(`UPDATE audit_log SET seq = seq + 100 WHERE id = 'evt_2'`).run();
client.db.prepare(`UPDATE audit_log SET seq = seq + 200 WHERE id = 'evt_1'`).run();

await repo.appendAudit(ev(5));
await repo.appendAudit(ev(6));
const chain = await repo.listAudit('prp_a');
assert.equal(chain.length, 6);
assert.equal(verifyChain(chain).valid, true);
ok('appends after a scrambled seq still extend the chain (no fork, no "busy")');

const tail = await repo.listAuditTail('prp_a', 3);
assert.deepEqual(tail.map((e) => e.id), ['evt_4', 'evt_5', 'evt_6']);
ok('the tail is the newest entries by chain order, not by seq');
console.log('PASS audit.seq.order.test.js');
