/**
 * Red team 2, roles: leave days at the edges of the UTC day, cover ending the moment the leave or the deputy changes, a person
 * taken out of a role after signing, and role names written with other case, blanks, look-alike or invisible characters.
 * Every attack must be refused, and a legitimate step beside it must still work. Runs on both stores.
 */
import assert from 'node:assert/strict';
import { world, say, CHAIN, who } from './helpers/redteam2World.js';

const code = (x) => x?.error?.code ?? 'ok';
const finals = (sg) => sg.filter((s) => s.status === 'final' && s.decision === 'ack');
for (const sql of [false, true]) {
  const tag = sql ? 'sql' : 'memory';
  const setup = async (start) => { const w = await world({ sql, start }); const id = await w.mk(); const sol = (await w.state(id)).arb.result.chosen.id; return { w, id, sol }; };
  const sign = async (c, dept, by, extra = {}) => c.w.ui('signOff', { proposalId: c.id, solutionId: c.sol, dept, decision: 'ack', expectedVersion: (await c.w.state(c.id)).p.version, ...extra }, by);

  // Leave of one UTC day: the deputy covers from 00:00:00 to 23:59:59 and not a second outside.
  for (const [label, start, expect] of [['first second', '2026-12-17T00:00:00Z', 'ok'], ['last second', '2026-12-17T23:59:59Z', 'ok']]) {
    const c = await setup(start);
    assert.equal(code(await c.w.ui('setRoleDuty', { role: 'pm_review', from: '2026-12-17', to: '2026-12-17' }, 'pat_acct')), 'ok');
    assert.equal(code(await sign(c, 'peer_fa', 'robin_acct')), 'ok');
    assert.equal(code(await sign(c, 'pm_review', 'sam_acct')), expect, `[${tag}] deputy at the ${label} of the leave day`);
  }
  for (const [label, start] of [['one second before the leave day', '2026-12-16T23:59:59Z']]) {
    const c = await setup(start);
    assert.equal(code(await c.w.ui('setRoleDuty', { role: 'pm_review', from: '2026-12-17', to: '2026-12-17' }, 'pat_acct')), 'ok');
    assert.equal(code(await sign(c, 'peer_fa', 'robin_acct')), 'ok');
    assert.equal(code(await sign(c, 'pm_review', 'sam_acct')), 'E_NOT_DEPT_MEMBER', `[${tag}] deputy ${label}`);
    c.w.pass(1000); // 00:00:00 of the leave day: now he covers
    assert.equal(code(await sign(c, 'pm_review', 'sam_acct')), 'ok', `[${tag}] deputy at 00:00:00 of the leave day`);
  }
  { // the second after the leave day
    const c = await setup('2026-12-17T23:59:58Z');
    assert.equal(code(await c.w.ui('setRoleDuty', { role: 'pm_review', from: '2026-12-17', to: '2026-12-17' }, 'pat_acct')), 'ok');
    assert.equal(code(await sign(c, 'peer_fa', 'robin_acct')), 'ok');
    c.w.pass(2000); // 2026-12-18T00:00:00Z
    assert.equal(code(await sign(c, 'pm_review', 'sam_acct')), 'E_NOT_DEPT_MEMBER', `[${tag}] deputy the second after the leave`);
  }
  { // cover ends at once when the PM removes the leave, and when the administrator names another deputy; a new deputy covers
    const c = await setup('2026-12-17T10:00:00Z');
    await c.w.ui('setRoleDuty', { role: 'pm_review', from: '2026-12-17', to: '2026-12-20' }, 'pat_acct');
    assert.equal(code(await sign(c, 'peer_fa', 'robin_acct')), 'ok');
    await c.w.ui('getBoard', {}, 'sam_acct'); // warms his role cache
    assert.equal(code(await c.w.ui('setRoleDuty', { role: 'pm_review', clear: true }, 'pat_acct')), 'ok');
    assert.equal(code(await sign(c, 'pm_review', 'sam_acct')), 'E_NOT_DEPT_MEMBER', `[${tag}] leave removed: no cover`);
    await c.w.ui('setRoleDuty', { role: 'pm_review', from: '2026-12-17', to: '2026-12-20' }, 'pat_acct');
    await c.w.ui('getBoard', {}, 'sam_acct');
    assert.equal(code(await c.w.ui('setPmDeputy', { accountId: 'vic_acct' }, 'boss_acct')), 'ok');
    assert.equal(code(await sign(c, 'pm_review', 'sam_acct')), 'E_NOT_DEPT_MEMBER', `[${tag}] old deputy after a new one is named`);
    assert.equal(code(await sign(c, 'pm_review', 'vic_acct')), 'ok', `[${tag}] new deputy covers`);
    assert.deepEqual(finals((await c.w.state(c.id)).sg).map((x) => `${x.dept}:${x.accountId}`), ['peer_fa:robin_acct', 'pm_review:vic_acct']);
    assert.equal(code(await sign(c, 'director', 'dana_acct')), 'E_STATE_INVALID', `[${tag}] out of turn is still out of turn`);
  }
  { // demotion: a person taken out of a role keeps what they signed, signs nothing more, and the chain goes on
    const c = await setup('2026-12-17T10:00:00Z');
    assert.equal(code(await sign(c, 'peer_fa', 'robin_acct')), 'ok');
    assert.equal(code(await c.w.ui('removeMember', { accountId: 'robin_acct', dept: 'peer_fa' }, 'boss_acct')), 'ok');
    assert.equal(finals((await c.w.state(c.id)).sg).length, 1, `[${tag}] the approval stays`);
    for (const d of ['peer_fa', 'pm_review', 'director']) assert.equal(code(await sign(c, d, 'robin_acct')), 'E_NOT_DEPT_MEMBER', `[${tag}] removed robin signs ${d}`);
    for (const d of CHAIN.slice(1)) assert.equal(code(await sign(c, d, who[d])), 'ok', `[${tag}] ${d}`);
    assert.equal((await c.w.state(c.id)).p.state, 'COMMITTED');
  }
  { // role names: only the exact role (trimmed, any case) counts; look-alikes, invisible characters, arrays and objects do not
    const c = await setup('2026-12-17T10:00:00Z');
    for (const d of ['peer_fa\u200b', '\uff50eer_fa', 'p\u0435er_fa', 'peer_fa\u0000', ['peer_fa'], { toString: 'peer_fa' }, 'PEER-FA', 'peer fa', 'peer_fa\u0301']) {
      const r = await sign(c, d, 'robin_acct');
      assert.ok(r.error, `[${tag}] ${JSON.stringify(d)} is refused`);
      assert.equal(finals((await c.w.state(c.id)).sg).length, 0);
    }
    for (const d of ['DIRECTOR', 'Director', ' director ']) assert.equal(code(await sign(c, d, 'pat_acct')), 'E_NOT_DEPT_MEMBER', `[${tag}] pat is not director as ${JSON.stringify(d)}`);
    assert.equal(code(await sign(c, ' PEER_FA ', 'robin_acct')), 'ok', `[${tag}] the exact role in other case is the same role`);
  }
  say(`  ok [${tag}] leave edges, cover end, demotion and role-name tricks`);
}
say('PASS redteam2.roles.test.js');
