/**
 * getBoard: presence ("who is here"), the activity feed, and what is hidden from outsiders.
 */
import assert from 'node:assert/strict';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { sqliteClient } from './helpers/sqliteClient.js';
import { ConcordiaService } from '../src/core/service.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';

const people = { alice: 'engineering', bob: 'security', carol: 'legal' };
const c = (id) => ({ accountId: id, via: id, channel: 'ui' });
let n = 0;
const ok = (impl, name) => console.log(`  ok ${++n} [${impl}] ${name}`);

async function run(impl, makeRepo) {
  let now = 1_700_000_000_000;
  const repo = makeRepo();
  const svc = new ConcordiaService({
    repo,
    directory: { deptsOf: async (a) => new Set(people[a] ? [people[a]] : []), isDecider: async () => false, isAdmin: async () => false },
    arbiter: new JsArbiter(),
    clock: () => now,
  });
  const p = await svc.createProposal(c('alice'), { issueKey: 'OPS-1', title: 'Hotfix', requiredDepts: 'engineering,security,legal' });
  const board = (who, raw = {}) => svc.getBoard(c(who), { issueKey: 'OPS-1', ...raw });

  // presence
  {
    let b = await board('alice');
    assert.deepEqual(b.online.map((o) => [o.you, o.depts]), [[true, ['engineering']]]);
    now += 5_000;
    b = await board('bob');
    assert.equal(b.online.length, 2);
    assert.deepEqual(b.online.filter((o) => o.you).map((o) => o.depts), [['security']]);
    now += 17 * 60_000; // alice and bob stop polling (presence window 16 min, longer than the panel's 15-min full refresh)
    b = await board('carol');
    assert.deepEqual(b.online.map((o) => o.depts), [['legal']], 'people who left drop off after about 16 minutes');
    await board('alice', { heartbeat: false });
    assert.equal((await board('carol', { heartbeat: false })).online.length, 1, 'a read without heartbeat does not mark someone present');
    assert.deepEqual((await board('mallory')).online.length, 1, 'someone without a department is not shown as present');
    ok(impl, 'presence: shown while polling, gone after ~2.5 min, optional heartbeat, outsiders not listed');
  }

  // activity
  {
    await svc.submitTyped('submit_release_window', c('alice'), { proposalId: p.proposalId, expectedVersion: p.version, urgency: 'hotfix' });
    now += 1000;
    const q = await svc.askDepartment(c('bob'), { proposalId: p.proposalId, fromDept: 'security', toDept: 'legal', question: 'Does the DPIA cover the log export?' });
    now += 1000;
    await svc.answerRequest(c('carol'), { requestId: q.requestId, answer: 'Yes, section 4.' });
    const b = await board('alice');
    const texts = b.proposals[0].activity.map((a) => a.text);
    assert.match(texts[0], /Legal answered Security: “Yes, section 4\.”/);
    assert.ok(texts.some((t) => /Security asked Legal: “Does the DPIA cover the log export\?”/.test(t)));
    assert.ok(texts.some((t) => /Engineering submitted its constraints/.test(t)));
    assert.match(texts.at(-1), /Proposal opened for Engineering, Security, Legal/);
    const times = b.proposals[0].activity.map((a) => Date.parse(a.at));
    assert.deepEqual(times, [...times].sort((x, y) => y - x), 'newest first');
    assert.equal(b.serverTime, new Date(now).toISOString());
    ok(impl, 'activity feed: readable lines from stored facts, newest first');
  }

  // outsiders
  {
    const b = await board('mallory');
    assert.deepEqual([b.proposals.length, b.hidden], [0, 1]);
    assert.equal(JSON.stringify(b).includes('DPIA'), false, 'nothing about the proposal leaks');
    ok(impl, 'someone outside the proposal sees only a count');
  }
}

await run('MemoryRepo', () => new MemoryRepo());
await run('ForgeSqlRepo', () => new ForgeSqlRepo(sqliteClient()));
console.log(`\nPASS board.test.js (${n} checks)`);
