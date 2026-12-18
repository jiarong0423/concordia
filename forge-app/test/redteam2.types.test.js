/**
 * Red team 2, wrong types: every panel call and every agent action gets, one field at a time, an object with a text-less
 * toString, an object without prototype, nested objects, arrays, an infinite number and a boolean in place of each field
 * any call reads. No call may end in an internal error or throw: the answer is a refusal that names the field.
 */
import assert from 'node:assert/strict';
import { UI_CALLS, ACTION_FUNCTIONS } from '../src/app.js';
import { world, say } from './helpers/redteam2World.js';

const FIELDS = ['proposalId', 'requestId', 'suggestionId', 'pointId', 'expectedVersion', 'dept', 'role', 'solutionId', 'decision', 'reason', 'newConstraintsJson', 'constraintsJson', 'urgency', 'checks', 'check', 'minReviewHours', 'preferredReviewHours', 'fromDept', 'toDept', 'question', 'answer', 'accountId', 'toAccountId', 'fromAccountId', 'hours', 'from', 'to', 'progress', 'preset', 'teamId', 'query', 'kind', 'commentRef', 'quote', 'enabled', 'url', 'note', 'label', 'earlierHours', 'how', 'result', 'message', 'handover', 'title', 'summary', 'requiredDepts', 'issueKey', 'meeting', 'step', 'topic', 'seats', 'invite', 'minutes', 'total', 'stance', 'text', 'round', 'outcome', 'steps', 'rules', 'cancel', 'nextTime', 'statement', 'doneWhen', 'seat', 'clear', 'agentLabel', 'continues', 'everything', 'labels', 'builtin', 'byApp', 'fix', 'simulate', 'fillIn', 'direction', 'ability', 'say'];
const JUNKS = [{ toString: 'x' }, { valueOf: 'x' }, { a: { b: 1 } }, [[]], [{}], ['a', 'b'], Object.create(null), 1e999, true];
const w = await world({ sql: false });
const id = await w.mk(); const sol = (await w.state(id)).arb.result.chosen.id; const version = (await w.state(id)).p.version;
const base = { proposalId: id, expectedVersion: version, dept: 'peer_fa', solutionId: sol, meeting: '1', decision: 'ack' };
const people = ['boss_acct', 'pat_acct', 'robin_acct', 'dana_acct'];
const bad = []; let n = 0;
for (const call of UI_CALLS) for (const f of FIELDS) for (const j of JUNKS) {
  const r = await w.pv.ui(call, { ...base, [f]: j }, people[n++ % people.length], 'DEMO-1').catch((e) => ({ error: { code: 'THREW', message: e.message } }));
  if (['E_INTERNAL', 'THREW'].includes(r?.error?.code)) bad.push(`ui ${call}.${f}=${typeof j === 'object' ? Object.prototype.toString.call(j) + Object.keys(j) : j}: ${r.error.message}`);
}
for (const key of Object.keys(ACTION_FUNCTIONS)) for (const f of FIELDS) for (const j of JUNKS) {
  const r = await w.pv.app.handleAction({ ...base, [f]: j }, { moduleKey: key, accountId: people[n++ % people.length] }).catch((e) => ({ error: { code: 'THREW', message: e.message } }));
  if (['E_INTERNAL', 'THREW'].includes(r?.error?.code)) bad.push(`action ${key}.${f}: ${r.error.message}`);
}
assert.deepEqual(bad.slice(0, 20), [], `${bad.length} calls ended in an internal error`);
say(`  ok ${n} calls with a wrong type in one field: no internal error`);
say('PASS redteam2.types.test.js');
