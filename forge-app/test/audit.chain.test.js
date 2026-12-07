/**
 * G6: tamper-evident audit chain on both repositories and through the service.
 */
import assert from 'node:assert/strict';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { sqliteClient } from './helpers/sqliteClient.js';
import { GENESIS, chainHash, verifyChain } from '../src/core/auditChain.js';
import { createApp } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';

let n = 0;
const ok = (name) => console.log(`  ok ${++n} ${name}`);
const ev = (i, over = {}) => ({ id: `evt_${String(i).padStart(4, '0')}`, proposalId: 'prp_a', at: 500, actor: 'u', via: 'v', tool: `t${i}`, result: 'ok', version: i, ...over });

// --- pure functions
{
  const e = ev(1);
  assert.equal(chainHash(GENESIS, e), chainHash(GENESIS, { ...e }));
  assert.notEqual(chainHash(GENESIS, e), chainHash(GENESIS, { ...e, result: 'E_X' }));
  assert.notEqual(chainHash(GENESIS, e), chainHash('f'.repeat(64), e));
  assert.deepEqual(verifyChain([]), { valid: true, length: 0, head: GENESIS, brokenAt: null });
  ok('hash depends on content and on the previous hash; empty chain is valid');
}

const impls = {
  MemoryRepo: () => ({ repo: new MemoryRepo(), tamper: (repo, idx, patch) => Object.assign(repo._audit.get('prp_a')[idx], patch), drop: (repo, idx) => repo._audit.get('prp_a').splice(idx, 1) }),
  ForgeSqlRepo: () => {
    const client = sqliteClient();
    return {
      repo: new ForgeSqlRepo(client),
      tamper: (_r, idx, patch) => {
        const [row] = client.db.prepare(`SELECT seq FROM audit_log WHERE proposal_id = 'prp_a' ORDER BY seq LIMIT 1 OFFSET ?`).all(idx);
        const [k, v] = Object.entries(patch)[0];
        client.db.prepare(`UPDATE audit_log SET ${k === 'prevHash' ? 'prev_hash' : k} = ? WHERE seq = ?`).run(v, row.seq);
      },
      drop: (_r, idx) => {
        const [row] = client.db.prepare(`SELECT seq FROM audit_log WHERE proposal_id = 'prp_a' ORDER BY seq LIMIT 1 OFFSET ?`).all(idx);
        client.db.prepare(`DELETE FROM audit_log WHERE seq = ?`).run(row.seq);
      },
    };
  },
};

for (const [name, make] of Object.entries(impls)) {
  // linear chain, then each kind of tampering is detected at the right place
  {
    const { repo, tamper, drop } = make();
    for (let i = 0; i < 6; i++) await repo.appendAudit(ev(i));
    let list = await repo.listAudit('prp_a');
    assert.equal(list[0].prevHash, GENESIS);
    for (let i = 1; i < 6; i++) assert.equal(list[i].prevHash, list[i - 1].hash);
    const good = verifyChain(list);
    assert.equal(good.valid, true);
    assert.equal(good.head, list[5].hash);
    ok(`[${name}] 6 appends form one linear chain from GENESIS`);

    tamper(repo, 2, { result: 'rewritten' });
    const edited = verifyChain(await repo.listAudit('prp_a'));
    assert.deepEqual([edited.valid, edited.brokenAt], [false, 2]);
    tamper(repo, 2, { result: 'ok' });
    assert.equal(verifyChain(await repo.listAudit('prp_a')).valid, true, 'restoring the value heals the chain');
    ok(`[${name}] editing a past event is detected at that event`);

    drop(repo, 3);
    const cut = verifyChain(await repo.listAudit('prp_a'));
    assert.deepEqual([cut.valid, cut.brokenAt], [false, 3]);
    ok(`[${name}] deleting a middle event is detected`);
  }
  // concurrent appends do not fork the chain
  {
    const { repo } = make();
    await Promise.all(Array.from({ length: 12 }, (_, i) => repo.appendAudit(ev(i))));
    const list = await repo.listAudit('prp_a');
    assert.equal(list.length, 12);
    assert.equal(new Set(list.map((e) => e.id)).size, 12);
    const v = verifyChain(list);
    assert.equal(v.valid, true, JSON.stringify(v));
    ok(`[${name}] 12 concurrent appends: nothing lost, chain still linear and valid`);
  }
  // chains are independent per proposal
  {
    const { repo } = make();
    await repo.appendAudit(ev(1, { proposalId: 'prp_a' }));
    await repo.appendAudit(ev(2, { proposalId: 'prp_b' }));
    assert.equal((await repo.listAudit('prp_b'))[0].prevHash, GENESIS);
    ok(`[${name}] each proposal has its own chain`);
  }
}

// --- through the service: getAuditTrail reports chain status
{
  const sql = sqliteClient();
  const app = createApp({
    repo: new ForgeSqlRepo(sql),
    directory: createGroupDirectory({ lookupGroups: async (id) => (id === 'alice' ? ['concordia-eng'] : []) }),
    arbiter: new JsArbiter(),
  });
  const c = await app.handleAction({ issueKey: 'OPS-1', title: 'T', requiredDepts: 'engineering,security' }, { moduleKey: 'create-proposal-action', accountId: 'alice' });
  await app.handleAction({ proposalId: c.proposalId, expectedVersion: c.version, urgency: 'normal' }, { moduleKey: 'submit-release-window-action', accountId: 'alice' }); // a change is audited; reads are not
  let trail = await app.handleAction({ proposalId: c.proposalId }, { moduleKey: 'get-audit-action', accountId: 'alice' });
  assert.equal(trail.chain.valid, true);
  assert.ok(trail.chain.length >= 2);
  assert.equal(trail.events.at(-1).hash, trail.chain.head);

  sql.db.prepare(`UPDATE audit_log SET actor = 'mallory' WHERE seq = (SELECT MIN(seq) FROM audit_log WHERE proposal_id = ?)`).run(c.proposalId);
  trail = await app.handleAction({ proposalId: c.proposalId }, { moduleKey: 'get-audit-action', accountId: 'alice' });
  assert.equal(trail.chain.valid, false);
  assert.equal(trail.chain.brokenAt, 0);
  ok('get-audit-action returns chain status and flags a tampered row');
}

console.log(`\nPASS audit.chain.test.js (${n} checks)`);
