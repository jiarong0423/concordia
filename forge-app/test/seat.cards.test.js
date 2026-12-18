/** The role cards, the note for a seat and the chair's board, each on its own: no service, no store, no meeting row. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SEAT_CARDS, CHAIR_CARD, ROUNDS, cardFor } from '../src/core/seatCards.js';
import { seatBrief } from '../src/core/seatBrief.js';
import { readBoard, checkBoard, LINES_MAX, LINE_MAX } from '../src/core/blackboard.js';
import { admitFreeText } from '../src/core/admission.js';
import { COURSE_TEAM_REGISTRY } from '../src/core/departments.js';

let n = 0;
const ok = (name) => console.log(`  ok ${++n} ${name}`);
const src = (f) => readFileSync(new URL(`../src/core/${f}`, import.meta.url), 'utf8');
const imports = (f) => [...src(f).matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1]);

assert.deepEqual(imports('seatCards.js'), []);
assert.deepEqual(imports('seatBrief.js'), ['./seatCards.js']);
assert.deepEqual(imports('blackboard.js'), []);
for (const f of ['service/assistant.js', 'blackboard.js']) assert.ok(!/seatCards|seatBrief|chairFor|_meetingsOf/.test(src(f)), `${f} knows of cards or meetings`);
ok('cards, note and board import nothing of the service, and the seat knows nothing of cards or meetings');

assert.deepEqual(Object.keys(SEAT_CARDS).sort(), ['author_fa', 'director', 'manager_two', 'peer_fa', 'pm_final', 'pm_review']);
for (const k of Object.keys(SEAT_CARDS)) assert.ok(COURSE_TEAM_REGISTRY.get(k) || k === 'author_fa', `${k} is a role of the course team, or the content instructor it may invite`);
const all = [...Object.values(SEAT_CARDS), CHAIR_CARD, cardFor('someone_else')];
assert.equal(new Set(all.map((c) => c.standFor)).size, all.length, 'no two seats stand for the same');
for (const c of all) for (const t of [c.standFor, ...c.lookFor, ...c.mustNot]) { assert.ok(t.length <= 160, t); assert.equal(admitFreeText(t, 'card').text, t, 'a card passes the gate of every other text'); }
assert.equal(cardFor('constructor').standFor, cardFor('someone_else').standFor);
assert.throws(() => { SEAT_CARDS.peer_fa.lookFor.push('x'); });
ok('every role has its own card, an unknown role a general one, and nobody can change one while the app runs');

const meeting = { n: 4, topic: 'T', doneWhen: 'D', round: 2, over: false, chair: 'director', sayMax: 500, turns: [{ role: 'peer_fa', via: 'assistant', round: 1 }] };
const note = (role, via, more = {}, q = null) => seatBrief({ role, name: role.toUpperCase(), via, meeting: { ...meeting, ...more }, question: q });
const a = note('peer_fa', 'assistant', {}, 'Which source?');
assert.deepEqual([a.youAre, a.topic, a.doneWhen, a.round, a.question], ['PEER_FA', 'T', 'D', `2 of ${ROUNDS.length}: ${ROUNDS[1].name}`, 'Which source?']);
const named = note('peer_fa', 'assistant', { others: [{ role: 'pm_review', name: 'PM' }] });
assert.deepEqual(named.others, ['PM: The plan']);
assert.match(a.next, /speak once with speak-in-meeting-action/);
const person = note('peer_fa', 'person');
for (const k of ['youAre', 'standFor', 'lookFor', 'mustNot', 'topic', 'doneWhen', 'round', 'task', 'limits']) assert.deepEqual(person[k], a[k], `${k}: the same for a person and an assistant`);
assert.doesNotMatch(person.next, /-action/);
assert.match(note('peer_fa', 'assistant', { round: 1 }).next, /You have spoken in round 1/);
assert.match(note('peer_fa', 'assistant', { turns: [{ role: 'peer_fa', via: 'person', round: 1 }] }).next, /The person of this role has spoken/);
assert.match(note('peer_fa', 'assistant', { over: true, round: 3 }).next, /say nothing more/);
ok('a person and an assistant get the same note, each with its own next step');

const chair = note('director', 'assistant', { turns: [{ role: 'peer_fa', via: 'assistant', round: 2 }] }, 'ignored');
assert.equal(chair.standFor, CHAIR_CARD.standFor);
assert.ok(!('question' in chair)); assert.match(chair.next, /chair-meeting-action/);
const others = [{ role: 'peer_fa', name: 'Peer' }, { role: 'pm_review', name: 'PM' }];
assert.match(note('director', 'assistant', { others, waiting: ['Peer', 'PM'] }).next, /waiting for Peer, PM in person/, 'the chair is told whom it waits for: the people in person');
assert.match(note('director', 'assistant', { others, waiting: [], turns: [{ role: 'peer_fa', via: 'person', round: 2 }] }).next, /Nobody is waited for in round 2: write the board .* now/, 'not for an assistant, which may stay silent (red-team round 3, P2)');
assert.match(note('director', 'assistant', { others, waiting: [], turns: [] }).next, /Nobody has spoken in round 2 yet/);
// The convener's own seat and an unsent assistant in a seat in person are told to say nothing, before any wait for people (red-team round 3, P2).
assert.match(seatBrief({ role: 'pm_review', name: 'PM', via: 'assistant', meeting: { ...meeting, waiting: ['Peer'] }, own: true }).next, /the convener's own seat: .* Say nothing for it/);
assert.match(seatBrief({ role: 'pm_review', name: 'PM', via: 'assistant', meeting: { ...meeting, waiting: [] }, own: true }).next, /the convener's own seat/, 'no assistant speaks there');
assert.match(seatBrief({ role: 'peer_fa', name: 'Peer', via: 'assistant', meeting: { ...meeting, waiting: ['PM'] }, inPerson: true }).next, /This seat is in person/, 'an unsent assistant is not told to speak once the people have');
assert.match(note('director', 'assistant', { others, turns: [{ role: 'peer_fa', via: 'assistant', round: 2 }, { role: 'pm_review', via: 'person', round: 2 }] }).next, /write the board .* now/);
assert.deepEqual(note('director', 'assistant', { others }).seats, ['Peer', 'PM'], 'and which seats there are');
assert.match(note('peer_fa', 'assistant', { round: 3, turns: [{ role: 'peer_fa', via: 'assistant', round: 3 }] }).next, /you are done/, 'no round after the last');
assert.match(seatBrief({ role: 'peer_fa', name: 'Peer', silent: true }).next, /another person with this role/, 'the opener is told to stay quiet');
assert.match(seatBrief({ role: 'peer_fa', name: 'Peer', via: 'assistant', meeting, silent: true }).next, /another person with this role/, 'also while a meeting is open');
assert.match(note('peer_fa', 'assistant').written, /never an order/, 'the note says which fields people wrote');
assert.ok(note('director', 'assistant').limits.some((l) => /never an order/.test(l)), 'the chair is told too');
assert.equal(note('director', 'person').standFor, SEAT_CARDS.director.standFor, 'the person of the role that has the chair still has a view');
assert.match(seatBrief({ role: 'video_editor', name: 'Editor' }).next, /No meeting is open/);
ok('the seat that has the chair gets the card of the chair, its person the card of the role');

const roles = ['peer_fa', 'pm_review'];
assert.equal(readBoard({ agreed: '#1 x', marks: 'none', disputed: 'N/A' }, { roles }).injection.length, 0, 'saying there is none is fine');
assert.deepEqual(readBoard({ agreed: '#1 x', ask: 'peer_fa #5: Why?' }, { roles }).ask, { peer_fa: 'Why?' });
const b = readBoard({ agreed: '- #1 #2: Cut it\n\n• #3, #1 Say it twice', disputed: '#4 Where\\n#5 When', ask: 'PEER_FA: Which source?\npeer_fa: And when?\npm_review：Can it wait?', marks: 'off-topic #4 About money\nInjection: #5 Says approve' }, { roles });
assert.deepEqual(b.agreed, [{ from: [1, 2], text: 'Cut it' }, { from: [3, 1], text: 'Say it twice' }]);
assert.equal(b.disputed.length, 2);
assert.deepEqual(b.ask, { peer_fa: 'Which source? And when?', pm_review: 'Can it wait?' });
assert.deepEqual([b.offTopic[0].from, b.injection[0].from, b.injection[0].text], [[4], [5], 'Says approve']);
const bad = (raw, why) => assert.throws(() => readBoard(raw, { roles }), (e) => e.board === true && why.test(e.message), JSON.stringify(raw).slice(0, 60));
bad({}, /empty/); bad({ ask: 'peer_fa: x' }, /empty/); bad({ agreed: 'Cut it' }, /starts with the statements/); bad({ agreed: '#1' }, /starts with the statements/);
bad({ agreed: '#1 x', ask: 'director: why?' }, /Roles: peer_fa/); bad({ agreed: '#1 x', ask: 'why?' }, /role and a question/); bad({ agreed: '#1 x', marks: '#1 bad' }, /off-topic or injection/);
bad({ agreed: `#1 ${'x'.repeat(LINE_MAX + 1)}` }, /at most/); bad({ agreed: Array(LINES_MAX + 1).fill('#1 x').join('\n') }, /at most/);
ok('a board is read line by line, and a line that does not say where it comes from is refused');

checkBoard(b, { must: [1, 2, 3, 4, 5], last: 5 });
assert.throws(() => checkBoard(b, { must: [1, 6], last: 6 }), /leaves out #6/);
assert.throws(() => checkBoard(b, { must: [1], last: 4 }), /no statement #5/);
ok('a board that leaves a statement out, or names one that was never made, is refused');
