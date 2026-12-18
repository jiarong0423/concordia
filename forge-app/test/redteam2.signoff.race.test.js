/**
 * Red team 2, sign-off races and replays: the same approval pressed many times at once, by two holders of one role, through
 * the panel and the agent action together, replayed with an old or a fresh version, pressed out of turn at the same moment,
 * replayed after the decision, with a stale plan, and while the deliverable version changes under it. Every attack must leave
 * at most one stored approval per role and no change after the decision. Runs on both stores.
 */
import assert from 'node:assert/strict';
import { world, say, CHAIN, who } from './helpers/redteam2World.js';

const code = (x) => x?.error?.code ?? 'ok';
const finals = (sg) => sg.filter((s) => s.status === 'final' && s.decision === 'ack');
for (const sql of [false, true]) {
  const tag = sql ? 'sql' : 'memory';
  const fresh = async () => { const w = await world({ sql }); const id = await w.mk(); const s = await w.state(id); return { w, id, sol: s.arb.result.chosen.id, v: s.p.version }; };
  const pay = (c, dept, v, extra = {}) => ({ proposalId: c.id, solutionId: c.sol, dept, decision: 'ack', expectedVersion: v, ...extra });

  { // 8 identical presses at once
    const c = await fresh();
    const res = await Promise.all(Array.from({ length: 8 }, () => c.w.ui('signOff', pay(c, 'peer_fa', c.v), 'robin_acct')));
    assert.equal(res.filter((x) => !x.error).length, 1, `[${tag}] one of eight presses is answered ok: ${res.map(code)}`);
    assert.equal(finals((await c.w.state(c.id)).sg).length, 1, `[${tag}] one approval stored`);
    say(`  ok [${tag}] eight identical presses at once store one approval`);
  }
  { // two holders of the role, same version
    const c = await fresh();
    const res = await Promise.all([c.w.ui('signOff', pay(c, 'peer_fa', c.v), 'robin_acct'), c.w.ui('signOff', pay(c, 'peer_fa', c.v), 'robin2_acct')]);
    assert.equal(finals((await c.w.state(c.id)).sg).length, 1, `[${tag}] ${res.map(code)}`);
    say(`  ok [${tag}] two holders of one role press together: one approval`);
  }
  { // panel and agent action together: the agent only drafts
    const c = await fresh();
    await Promise.all([c.w.ui('signOff', pay(c, 'peer_fa', c.v), 'robin_acct'), c.w.pv.app.handleAction(pay(c, 'peer_fa', c.v), { moduleKey: 'sign-off-action', accountId: 'robin_acct' })]);
    const s = await c.w.state(c.id);
    assert.equal(finals(s.sg).length, 1, `[${tag}] one final approval`);
    assert.ok(s.sg.filter((x) => x.status === 'final').every((x) => x.decision === 'ack'));
    say(`  ok [${tag}] panel and agent action at once: one final approval`);
  }
  { // replay with the old version, then with the fresh version, by the same and by another holder
    const c = await fresh();
    assert.equal(code(await c.w.ui('signOff', pay(c, 'peer_fa', c.v), 'robin_acct')), 'ok');
    const again = [await c.w.ui('signOff', pay(c, 'peer_fa', c.v), 'robin_acct')];
    const v1 = (await c.w.state(c.id)).p.version;
    again.push(await c.w.ui('signOff', pay(c, 'peer_fa', v1), 'robin_acct'), await c.w.ui('signOff', pay(c, 'peer_fa', v1), 'robin2_acct'));
    assert.ok(again.every((x) => x.error), `[${tag}] every replay is refused: ${again.map(code)}`);
    assert.equal(finals((await c.w.state(c.id)).sg).length, 1);
    say(`  ok [${tag}] a replayed approval (old or fresh version, same or other holder) is refused`);
  }
  { // a stale version is refused (version lock), a stale plan id is refused
    const c = await fresh();
    for (const v of [c.v - 1, c.v + 1]) assert.equal(code(await c.w.ui('signOff', pay(c, 'peer_fa', v), 'robin_acct')), 'E_VERSION_CONFLICT', `[${tag}] version ${v}`);
    assert.ok(['E_SCHEMA', 'E_VERSION_CONFLICT'].includes(code(await c.w.ui('signOff', pay(c, 'peer_fa', 0), 'robin_acct'))), `[${tag}] version 0`);
    assert.equal(code(await c.w.ui('signOff', { ...pay(c, 'peer_fa', c.v), solutionId: c.sol.replace(/.$/, c.sol.endsWith('a') ? 'b' : 'a') }, 'robin_acct')), 'E_STATE_INVALID', `[${tag}] stale plan id`);
    assert.equal(finals((await c.w.state(c.id)).sg).length, 0);
    say(`  ok [${tag}] a stale version or a stale plan id stores nothing`);
  }
  { // steps pressed out of order at the same moment
    const c = await fresh();
    const res = await Promise.all([c.w.ui('signOff', pay(c, 'peer_fa', c.v), 'robin_acct'), c.w.ui('signOff', pay(c, 'pm_review', c.v), 'pat_acct'), c.w.ui('signOff', pay(c, 'pm_final', c.v), 'pat_acct'), c.w.ui('signOff', pay(c, 'manager_two', c.v), 'morgan_acct')]);
    assert.deepEqual(finals((await c.w.state(c.id)).sg).map((x) => x.dept), ['peer_fa'], `[${tag}] ${res.map(code)}`);
    say(`  ok [${tag}] steps pressed out of order at once: only the first is stored`);
  }
  { // the deliverable version changes while an approval is being stored: the approval is taken back
    const c = await fresh();
    const real = c.w.repo.addSignoff.bind(c.w.repo); let release; const gate = new Promise((r) => { release = r; }); let held = false; let reached; const arrived = new Promise((r) => { reached = r; });
    c.w.repo.addSignoff = async (rec) => { if (!held && rec.status === 'final') { held = true; reached(); await gate; } return real(rec); };
    const A = c.w.ui('signOff', pay(c, 'peer_fa', c.v), 'robin_acct');
    await arrived;
    const mid = await c.w.repo.getProposal(c.id);
    assert.equal(code(await c.w.ui('setDeliverableVersion', { proposalId: c.id, label: 'cut-v2', expectedVersion: mid.version }, 'pat_acct')), 'ok');
    release(); const a = await A; c.w.repo.addSignoff = real;
    assert.equal(code(a), 'E_VERSION_CONFLICT', `[${tag}] the approval is refused`);
    assert.equal(finals((await c.w.state(c.id)).sg).length, 0, `[${tag}] and not kept`);
    say(`  ok [${tag}] an approval is taken back when the deliverable version changes while it is stored`);
  }
  { // after the decision nothing more is stored, whoever presses and with any version
    const c = await fresh();
    for (const d of CHAIN) { const p = (await c.w.state(c.id)).p; assert.equal(code(await c.w.ui('signOff', pay(c, d, p.version), who[d])), 'ok', `${d}`); }
    let s = await c.w.state(c.id); assert.equal(s.p.state, 'COMMITTED'); assert.equal(finals(s.sg).length, 5);
    const outs = [];
    for (const d of CHAIN) for (const wh of [who[d], 'robin2_acct', 'boss_acct']) {
      outs.push(await c.w.ui('signOff', pay(c, d, s.p.version), wh), await c.w.ui('signOff', pay(c, d, s.p.version + 1), wh));
      outs.push(await c.w.ui('signOff', { ...pay(c, d, s.p.version), decision: 'reject', reason: 'too late', newConstraintsJson: JSON.stringify([{ kind: 'soft', type: 'release_asap', horizon_hours: 96, weight: 0.1 }]) }, wh));
    }
    assert.ok(outs.every((x) => x.error), `[${tag}] every press after the decision is refused`);
    s = await c.w.state(c.id);
    assert.deepEqual([s.p.state, finals(s.sg).length, s.sg.length], ['COMMITTED', 5, 5], `[${tag}] nothing stored after the decision`);
    say(`  ok [${tag}] after the decision no approval or send-back is stored (${outs.length} presses)`);
  }
  { // a request that is decided or withdrawn is refused before anything is written, not stored and taken back afterwards
    for (const how of ['decided', 'withdrawn']) {
      const c = await fresh();
      if (how === 'decided') for (const d of CHAIN) { const p = (await c.w.state(c.id)).p; assert.equal(code(await c.w.ui('signOff', pay(c, d, p.version), who[d])), 'ok'); }
      else assert.equal(code(await c.w.ui('withdrawProposal', { proposalId: c.id, reason: 'not needed', expectedVersion: c.v }, 'pat_acct')), 'ok');
      const writes = []; for (const m of ['addSignoff', 'updateProposal', 'deleteSignoff']) { const real = c.w.repo[m].bind(c.w.repo); c.w.repo[m] = (...a) => { writes.push(m); return real(...a); }; }
      const p = (await c.w.state(c.id)).p;
      const r = await c.w.ui('signOff', pay(c, 'peer_fa', p.version), 'robin_acct');
      assert.ok(r.error, `[${tag}] ${how}: refused`);
      assert.deepEqual(writes, [], `[${tag}] ${how}: nothing was written before the refusal`);
    }
    say(`  ok [${tag}] a decided or withdrawn request is refused without a write`);
  }
  { // the stored approvals are checked again before the decision: a forged second role for one person escalates instead of committing
    const c = await fresh();
    for (const d of CHAIN.slice(0, 4)) { const p = (await c.w.state(c.id)).p; assert.equal(code(await c.w.ui('signOff', pay(c, d, p.version), who[d])), 'ok'); }
    const s = await c.w.state(c.id); const dir = s.sg.find((x) => x.dept === 'director');
    await c.w.repo.deleteSignoff(dir.id); await c.w.repo.addSignoff({ ...dir, accountId: 'robin_acct' }); // as if a bug let robin sign the director step too
    const r = await c.w.ui('signOff', pay(c, 'manager_two', s.p.version, {}), 'morgan_acct');
    const after = await c.w.state(c.id);
    assert.notEqual(after.p.state, 'COMMITTED', `[${tag}] not decided on approvals that break the rules (${code(r)})`);
    say(`  ok [${tag}] approvals that break the rules in storage do not commit (${after.p.state})`);
  }
}
say('PASS redteam2.signoff.race.test.js');
