/**
 * The borders inside ConcordiaService (src/core/service/): what each part may call, what each part may write, where a rule stands.
 * The parts share one `this`, so nothing in the language stops one from reaching into another. This test does.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { serviceFiles } from './helpers/serviceSource.js';
import { ConcordiaService } from '../src/core/service.js';
import { UI_CALLS } from '../src/app.js';
import { together } from '../src/core/service/shared.js';

const text = Object.fromEntries(serviceFiles.map((f) => [f.replace('service/', '').replace('.js', ''), readFileSync(new URL(`../src/core/${f}`, import.meta.url), 'utf8')]));
const parts = Object.keys(text).filter((k) => !['service', 'shared'].includes(k));
const bare = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, '');

// Every method, its part and its text.
const methods = Object.create(null);
for (const k of ['service', ...parts]) {
  const body = text[k].slice(text[k].search(/^export class /m));
  const heads = [...body.matchAll(/^  (?:async |get )?([A-Za-z_]\w*)\([^\n]*\{.*$/gm)];
  heads.forEach((m, i) => {
    assert.ok(!methods[m[1]], `${m[1]} stands in ${methods[m[1]]?.part} and in ${k}`);
    methods[m[1]] = { part: k, text: bare(body.slice(m.index, heads[i + 1]?.index ?? body.length)) };
  });
}
const onClass = Object.getOwnPropertyNames(ConcordiaService.prototype);
assert.deepEqual(Object.keys(methods).filter((m) => !onClass.includes(m)), [], 'methods of a part that the service does not have');
assert.deepEqual(onClass.filter((m) => !methods[m]), [], 'methods of the service this test does not see');

// 1. A part uses another part only through `this`: no imports between parts, and a name used is a name imported.
const names = {};
for (const k of Object.keys(text)) {
  for (const m of text[k].matchAll(/^import \{([^}]*)\} from '([^']+)';/gm)) {
    if (k !== 'service') assert.ok(!parts.some((x) => m[2] === `./${x}.js`), `${k}.js imports from ${m[2]}: move what both need to shared.js`);
    for (const n of m[1].split(',')) names[n.trim().split(' as ').pop()] = true;
  }
  for (const m of text[k].matchAll(/^export (?:const|function|class) (\w+)/gm)) names[m[1]] = true;
}
for (const k of Object.keys(text)) {
  const own = new Set([...text[k].matchAll(/^import \{([^}]*)\}/gm)].flatMap((m) => m[1].split(',').map((n) => n.trim().split(' as ').pop())));
  for (const m of text[k].matchAll(/^export (?:const|function|class) (\w+)/gm)) own.add(m[1]);
  const code = bare(text[k]).replace(/^(?:import|export \{).*$/gm, '').replace(/'(?:[^'\\\n]|\\.)*'/g, "''");
  const lacking = Object.keys(names).filter((n) => !own.has(n) && new RegExp(`(?<![.\\w$'"\`-])${n}(?=\\()`).test(code) && !new RegExp(`(?:const|let|function|\\()\\s*${n}\\b|\\b${n}(?:, \\w+)*\\) =>|^  (?:async )?${n}\\(`, 'm').test(code));
  assert.deepEqual(lacking, [], `${k}.js calls names it does not import`);
}

// 2. Who may call whom. A new line here is a decision: add it on purpose, or move the method.
const MAY_CALL = {
  service: ['access', 'audit', 'intake'],
  access: ['people', 'planning'],
  people: ['access', 'assistant', 'audit'],
  audit: ['access', 'people'],
  assistant: ['access', 'audit', 'people'],
  signoff: ['access', 'assistant', 'audit', 'intake', 'people', 'planning'],
  intake: ['access', 'assistant', 'audit', 'people', 'planning', 'signoff'],
  planning: ['access', 'assistant', 'audit', 'intake', 'people', 'signoff'],
  chair: ['access', 'meeting'],
  meeting: ['access', 'people'],
  board: ['access', 'assistant', 'audit', 'intake', 'meeting', 'people', 'planning', 'signoff'], // only looks; nothing calls it
};
const calls = {};
for (const { part, text: t } of Object.values(methods)) for (const m of t.matchAll(/\bthis\.(\w+)/g)) { const to = methods[m[1]]?.part; if (to && to !== part && to !== 'service') (calls[part] ??= new Set()).add(to); }
for (const k of Object.keys(MAY_CALL)) assert.deepEqual([...(calls[k] ?? [])].sort(), MAY_CALL[k], `the parts ${k}.js calls changed`);

// 3. Who may write what. Only these parts touch these rows, so a right to approve cannot be written from anywhere else.
const WRITES = {
  addSignoff: ['signoff'], deleteSignoff: ['signoff'], saveArbitration: ['planning'], appendAudit: ['audit'],
  addMember: ['people'], removeMember: ['people'], addAdmin: ['people'], removeAdmin: ['people'], addWatcher: ['people'], removeWatcher: ['people'],
  setDelegation: ['people'], clearDelegation: ['people'], forgetAccount: ['people'],
  createProposal: ['intake'], createRequestIfAbsent: ['intake'], addEvidence: ['intake'], createScopeRevision: ['intake'], deleteConstraints: ['intake'],
  updateProposal: ['intake', 'planning', 'signoff'], upsertConstraints: ['intake', 'planning', 'signoff'], moveIssue: ['access'],
};
for (const [call, may] of Object.entries(WRITES)) {
  const who = [...new Set(Object.values(methods).filter((m) => new RegExp(`this\\._repo\\.${call}\\(`).test(m.text)).map((m) => m.part))].sort();
  assert.deepEqual(who, may, `${call} is written from ${who.join(', ') || 'nowhere'}`);
}
const commits = Object.entries(methods).filter(([, m]) => /state: States\.COMMITTED, outcome/.test(m.text)).map(([n]) => n);
assert.deepEqual(commits, ['_commitPlan'], 'a request becomes COMMITTED in one method only');

// 4. "Only a person in the panel" is refused in one method. The others that look at the channel do it for another reason.
const CHANNEL = {
  'access._requirePanel': 'the refusal itself',
  'audit._auditWrite': 'tells open panels that something changed',
  'board._history': 'says why the caller cannot record a result',
  'chair.chairMeeting': 'a person may move on without a board, an assistant only from the seat that has the chair',
  'intake.ackScope': 'an answer by an assistant waits for the person, for a role that needs one',
  'intake.proposeScope': 'an assistant cannot hand on a role that needs a person',
  'intake.saveDraft': 'a role that switched suggestions off gets no drafts from assistants either',
  'intake.submitTyped': 'approval in advance is a tick in the panel',
  'meeting.getMeeting': 'an assistant reads the board and this round, not everything again',
  'meeting.speakInMeeting': 'a person speaks for a role, an assistant only from its seat',
  'people._handOver': 'words of the message',
  'signoff.signOff': 'an approval by an assistant is kept as a draft, for a role that needs a person',
};
const looks = Object.entries(methods).filter(([, m]) => /channel (?:!==|===) 'ui'/.test(m.text)).map(([n, m]) => `${m.part}.${n}`).sort();
assert.deepEqual(looks, Object.keys(CHANNEL), 'the methods that look at the channel themselves changed: use _requirePanel, or say here why not');

// 5. Every call of the panel asks who is calling, and every one that is about a request checks the caller's right to it.
const CHECKS = /this\.(_requireAdmin|_requireDept|_actingDept|_requireIssue|_requireViewer|_requireParticipant|_requireScheduler|_requireOfficeRow|_visibleContext|_requirePanel|_mayRecordResult)\(|NOT_DEPT_MEMBER|_deptsOf\(/;
const reaches = (name, seen = new Set()) => { const m = methods[name]; if (!m || seen.has(name)) return false; seen.add(name); return CHECKS.test(m.text) || [...m.text.matchAll(/\bthis\.(\w+)\(/g)].some((x) => x[1] !== '_run' && reaches(x[1], seen)); };
const UNCHECKED = ['getBoardVersion']; // a mark of change for anyone signed in, never content (docs/THREAT_MODEL.md, item 5 of the limits)
const ALIAS = { getStatus: 'getArbitrationStatus', submitReleaseWindow: 'submitTyped', submitRequiredChecks: 'submitTyped', submitReviewRequirement: 'submitTyped' }; // src/app.js
const entry = (c) => ALIAS[c] ?? c;
assert.deepEqual(UI_CALLS.filter((c) => !methods[entry(c)]), [], 'panel calls without a method of the service');
assert.deepEqual(UI_CALLS.filter((c) => !reaches(entry(c))).sort(), UNCHECKED, 'panel calls that reach no permission check');

// 6. Steps run at the same time: all of them end before the call answers, the first failure is reported, and what must stay in
// order (record entries, approvals, the request's version) is never among them.
{
  const ended = [];
  const step = (n, ms, bad) => async () => { await new Promise((r) => setTimeout(r, ms)); ended.push(n); if (bad) throw new Error(`step ${n}`); return n; };
  assert.deepEqual(await together([step(1, 12), step(2, 1)]), [1, 2], 'answers come in the order asked');
  ended.length = 0;
  await assert.rejects(together([step(1, 1, true), step(2, 15), () => { throw new Error('at once'); }]), /step 1/, 'the first failure in the order asked');
  assert.deepEqual(ended, [1, 2], 'the others are waited for, so nothing is still being written after the answer');
  const uses = Object.entries(methods).filter(([, m]) => /\btogether\(/.test(m.text)).map(([n]) => n).sort();
  assert.deepEqual(uses, ['_syncRequests', 'createProposal', 'seedSampleSuggestions'], 'another method runs steps at the same time: check that they do not depend on each other');
  for (const n of uses) for (const [call] of methods[n].text.matchAll(/\btogether\([^;]*;/g)) assert.doesNotMatch(call, /_audit|appendAudit|addSignoff|updateProposal/, `${n} runs an ordered write inside together()`);
}
console.log(`PASS service.parts.test.js (${Object.keys(methods).length} methods in ${parts.length} parts)`);
