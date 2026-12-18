/**
 * The re-recorded demo video's click path, walked in the panel's own script: three
 * people, three open panels, every press a real button, on both storages. If a rule change breaks a shot, this fails.
 * Local only; it does not prove the same clicks on a real Jira site.
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildPreview } from '../scripts/preview-server.mjs';
import { mountLive, all } from './helpers/fakeDom.js';
const say = console.log.bind(console); const errors = [];
for (const k of ['log', 'info', 'warn']) console[k] = () => {}; console.error = (...a) => errors.push(a.join(' ').slice(0, 200));
const likeSite = process.argv.includes('--sql'); let now = Date.parse('2026-12-17T02:00:00Z');
// A stand-in for Forge LLMs, so the meeting beat's AI chair runs here as it does on the site (the site's model is real).
const chairCalls = [];
const reply = (o) => ({ choices: [{ message: { role: 'assistant', content: '```json\n' + JSON.stringify(o) + '\n```' } }], usage: { input_tokens: 1000, output_tokens: 200 } });
const llm = { async chat(req) { chairCalls.push(req); const sys = req.messages[0].content; const data = JSON.parse(req.messages[1].content);
  if (sys.includes('AI delegate')) return reply({ stance: 'ready', text: 'Subtitles in cut-v2 are re-synced after 04:20; ready to lock.' });
  if (data.round === 0) return reply({ outcome: 'Plan: lock cut-v2 or name what is left' });
  const open = new Set((data.stillStanding ?? []).map((x) => (typeof x === 'number' ? x : x.n ?? x.statement))); const names = [...new Set([...(data.mustName ?? []), ...open])];
  return reply({ agreed: names.filter((x) => !open.has(x)).map((x) => `#${x} Ready to lock`).join('\n'), disputed: names.filter((x) => open.has(x)).map((x) => `#${x} Still open`).join('\n') }); } };
const pv = buildPreview({ seed: false, courseTeam: true, likeSite, clock: () => (now += 1000), llm });
for (const k of Object.keys(pv.users)) delete pv.users[k];
Object.assign(pv.users, { pat_acct: { groups: [], siteAdmin: true, label: 'Pat' }, alex_acct: { groups: [], label: 'Alex' }, sam_acct: { groups: [], label: 'Sam' } });
await pv.ready;
const text = (n) => n.textContent.replace(/\s+/g, ' ').trim(); let fails = 0;
const check = (what, ok, more = '') => { if (!ok) fails += 1; say(`  ${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : ` ${more}`}`); };
const open = async (user) => mountLive({ user, pv });
const btns = (p) => [...new Set(all(p.root, 'button').map((b) => text(b)).filter(Boolean))];
const field = (p, label) => ['input', 'select', 'textarea'].flatMap((t) => all(p.root, t)).find((x) => (x.attrs['aria-label'] ?? '') === label || x.attrs.placeholder === label);
const press = async (p, label, o) => { const c = await p.click(label, o); const bad = c.filter((x) => x.res?.ok === false); if (bad.length) { fails += 1; say(`  FAIL ${p.user} pressed "${label}": ${bad.map((b) => `${b.name} ${b.res.error.code} ${b.res.error.message}`).join('; ').slice(0, 300)}`); } return c; };
const region = (p, label) => { const go = (n) => (n.attrs?.['aria-label'] === label ? n : (n.kids ?? []).map((k) => (k.nodeType === 1 ? go(k) : null)).find(Boolean)); return go(p.root); };
const done = () => { say(`${fails ? 'FAIL' : 'PASS'} faults=${fails} console errors=${errors.length}`); errors.slice(0, 5).forEach((e) => say('   ', e)); process.exitCode = fails ? 1 : 0; };
const board = async (who) => { const b = await pv.ui('getBoard', {}, who); return (b.proposals ?? []).find((x) => x.title?.startsWith('Sample')) ?? b.proposals?.[0]; };
const act = (key, payload, who) => pv.app.handleAction(payload, { moduleKey: key, accountId: who, extension: { issue: { key: 'DEMO-1' } } });
const pickPerson = async (p, label, name) => { const q = field(p, label); q.value = name; const row = (n, up = []) => (n === q ? up : (n.kids ?? []).map((k) => (k.nodeType === 1 ? row(k, [...up, n]) : null)).find(Boolean)); const box = row(p.root).at(-1); await p.click(text(all(box, 'button')[0]), { where: box }); const a = all(row(p.root).at(-2), 'a').find((x) => text(x).includes(name)); if (!a) throw new Error(`no ${name} in the search of ${label}`); await Promise.all(a.listeners.click.map((f) => f({ preventDefault() {} }))); await p.refresh(); };
const reload = async (who) => open(who);
const turn = async () => { const p = await board('pat_acct'); return `${p.state} step ${p.signoffChain?.step ?? '-'} ${p.signoffChain?.currentDept ?? '-'}`; };
const smallest = (n, ok) => { let best = null; const go = (x) => { if (x.nodeType !== 1) return; if (ok(x)) best = x; x.kids.forEach(go); }; go(n); return best; };
const has = (p, b) => btns(p).includes(b);

say('A. before the camera');
let pat = await open('pat_acct');
await press(pat, 'Try sample');
await press(pat, 'People & access');
const rm = all(pat.root, 'tr').find((x) => /Director/.test(text(x)) && /Pat/.test(text(x))); check('Pat’s Director row is listed with a remove button', Boolean(rm) && all(rm, 'button').length === 1, rm && text(rm));
await press(pat, text(all(rm, 'button')[0]), { where: rm }); const rm2 = all(pat.root, 'tr').find((x) => /Director/.test(text(x)) && /Pat/.test(text(x))); if (rm2) await press(pat, 'Confirm', { where: rm2 });
await pickPerson(pat, 'Search people by name', 'Alex'); const role = field(pat, 'Role') ?? field(pat, 'Department'); role.value = 'director'; await press(pat, 'Assign');
await pickPerson(pat, 'PM deputy: search a person by name', 'Sam'); await press(pat, 'Set PM deputy');
const b0 = await pv.ui('getBoard', {}, 'pat_acct'); check('Pat holds steps 1, 2, 3 and 5', b0.me.departments.sort().join() === 'manager_two,peer_fa,pm_final,pm_review', b0.me.departments.join());
check('the deputy card shows Sam', /Sam/.test(text(region(pat, 'PM deputy'))), text(region(pat, 'PM deputy')));
let alex = await open('alex_acct'); let sam = await open('sam_acct');
const submitDraft = async (p, send) => { await press(p, 'Use draft'); await press(p, send); };
await press(pat, 'Board');
// each card is pressed on the role's own panel; the typed call underneath is what the button sends
for (const [p, who, dept] of [[pat, 'pat_acct', 'peer_fa'], [pat, 'pat_acct', 'pm_final'], [alex, 'alex_acct', 'director']]) {
  const bd = await board(who); const s = (bd.suggestions ?? []).find((x) => x.dept === dept && x.status !== 'dismissed'); check(`${who} is offered the ${dept} sample draft`, Boolean(s), JSON.stringify(bd.suggestions?.map((x) => x.dept)));
  await press(p, 'Use draft'); const n = all(p.root, 'button').filter((x) => /^Submit (checks|review)$/.test(text(x))); check(`${who} has a send button for ${dept}`, n.length > 0);
  const label = dept === 'director' ? 'Submit review' : 'Submit checks'; const before = (await board(who)).depts[dept]; const name = { peer_fa: 'Peer Instructor', pm_final: 'PM Cut & Subtitles', director: 'Director' }[dept]; const card = smallest(p.root, (x) => text(x).startsWith(`${name} input`) && all(x, 'button').some((b) => text(b) === label)); check(`the ${dept} form stands in a card of its own`, Boolean(card)); await press(p, label, { where: card ?? p.root }); const aft = await board(who); check(`${dept} sent (${before} → ${aft.depts[dept]})`, aft.depts[dept] !== 'WAITING');
}
say('  ', await turn());

const id = (await board('pat_acct')).proposalId; const K = 'DEMO-1';
const openAll = async () => { pat = await reload('pat_acct'); alex = await reload('alex_acct'); sam = await reload('sam_acct'); };
const expect = async (state, dept) => { const p = await board('pat_acct'); check(`now ${state}${dept ? `, waiting for ${dept}` : ''}`, p.state === state && (p.signoffChain?.currentDept ?? null) === (dept ?? null), await turn()); };
const only = (who, p, can) => check(`${who} ${can ? 'has' : 'has no'} Approve plan`, (has(p, 'Approve plan') || has(p, 'Confirm approval')) === can, btns(p).join(' | ').slice(0, 300));
const mcp = async (key, payload, who) => { const r = await act(key, payload, who); if (r.error) { check(`${key} by ${who}`, false, JSON.stringify(r.error).slice(0, 250)); } return r; };
await expect('PENDING_SIGNOFF', 'peer_fa');
// The two Jira shots (J1, J2): the validator "No open Concordia decision" on the move to Done, asked the way Jira asks it.
const moveToDone = () => pv.app.gates.open({ issue: { key: K, id: '10001' } });
const j1 = await moveToDone(); check('J1 Jira refuses the move and says who it is waiting for', j1.result === false && /^Concordia: .*waiting for .*Peer Instructor/.test(j1.errorMessage), JSON.stringify(j1));

say('B. the assistant (Pat’s account, over MCP)');
let p = await board('pat_acct'); const sol = () => p.arbitration.chosen.id;
const seat = await mcp('take-seat-action', { proposalId: id, dept: 'peer_fa', agentLabel: 'review-helper' }, 'pat_acct'); check('review-helper is seated', seat.state === 'seated');
let d = await mcp('draft-signoff-action', { proposalId: id, expectedVersion: p.version, solutionId: sol(), dept: 'peer_fa', requireVerified: true }, 'pat_acct'); check('without a deliverable and evidence the draft is refused, privately', d.drafted === false && d.privateToCaller === true, JSON.stringify(d).slice(0, 200));
await openAll(); const lab = all(pat.root, 'input').filter((x) => /version|label|deliverable|link/i.test(`${x.attrs['aria-label']} ${x.attrs.placeholder}`)); lab[0].value = 'cut-v1'; lab[1].value = 'https://example.com/review-notes/week6'; await press(pat, 'Save deliverable'); if (has(pat, 'Confirm')) await press(pat, 'Confirm');
await mcp('attach-evidence-action', { proposalId: id, dept: 'peer_fa', check: 'content_review', url: 'https://example.com/review-notes/week6', note: 'Checked in the Week 6 review notes.' }, 'pat_acct');
p = await board('pat_acct'); check('the deliverable is cut-v1', p.deliverableVersion?.label === 'cut-v1');
d = await mcp('draft-signoff-action', { proposalId: id, expectedVersion: p.version, solutionId: sol(), dept: 'peer_fa', requireVerified: true }, 'pat_acct'); check('with both, the assistant drafts and says verified', d.drafted === true && d.verified === true, JSON.stringify(d).slice(0, 300));

say('C. steps 1 and 2, send back at 3, ready again, step 1 again');
await openAll(); check('Pat’s card shows Confirm approval', has(pat, 'Confirm approval')); only('Alex', alex, false); only('Sam', sam, false);
await press(pat, 'Confirm approval'); await expect('PENDING_SIGNOFF', 'pm_review');
await openAll(); if (has(pat, 'Got it')) await press(pat, 'Got it'); await press(pat, 'Approve plan'); await expect('PENDING_SIGNOFF', 'pm_final');
await openAll(); const why = field(pat, 'Why is it sent back?'); why.value = 'Subtitles drift after 04:20; please re-sync.'; const sb = btns(pat).filter((x) => /send back/i.test(x)); await press(pat, 'Send back'); if (has(pat, 'Confirm')) await press(pat, 'Confirm');
p = await board('pat_acct'); check('sent back with that reason, two approvals cancelled', p.signoffChain?.rework?.reason?.startsWith('Subtitles drift') && p.signoffChain.voided.length === 2, JSON.stringify(p.signoffChain?.rework));
await openAll(); await press(pat, 'Ready for review'); await expect('PENDING_SIGNOFF', 'peer_fa'); await openAll(); await press(pat, has(pat, 'Approve plan') ? 'Approve plan' : 'Confirm approval'); await expect('PENDING_SIGNOFF', 'pm_review');

say('D. the twelve shots');
pat = await reload('pat_acct'); await press(pat, 'People & access'); field(pat, 'First day of leave').value = '2026-12-17'; field(pat, 'Last day of leave').value = '2026-12-17'; const sel = field(pat, 'Leave for'); check('1  the form offers "PM (steps 2 and 3)"', /PM \(steps 2 and 3\)/.test(text(sel))); say(`   NOTE the form starts on "${sel.value}", so the PM has to be chosen`); sel.value = 'pm_review';
await press(pat, 'Note leave'); check('1  the deputy card still says Sam', /Sam/.test(text(region(pat, 'PM deputy'))));
await openAll(); only('2  Sam', sam, true); only('2  Pat (a cover adds the deputy, it does not lock the PM out)', pat, true); check('2  it says Sam covers Pat', /covers Pat/.test(text(sam.root))); check('2  Sam reads "Your turn as the PM’s deputy"', /Your turn as the PM’s deputy/.test(text(sam.root))); check('2  Pat is not called the deputy of Pat', /Your turn/.test(text(pat.root)) && !/Your turn as the PM’s deputy/.test(text(pat.root)));
await press(sam, 'Got it'); await press(sam, 'Approve plan'); await expect('PENDING_SIGNOFF', 'pm_final'); sam = await reload('sam_acct'); only('4  Sam (step 3, still covering)', sam, true);
// The meeting beat (owner 2026-12-18 「Add a 15 s beat」): while Pat is away, Alex calls a meeting on the new cut;
// Pat sends the built-in delegate for one seat, it speaks in Pat's turn, the AI chair sums up, Alex sets the direction.
say('E. the meeting beat (Pat away)');
const mlab = (pg, name) => ['input', 'textarea', 'select'].flatMap((t) => all(pg.root, t)).find((x) => x.attrs['aria-label'] === name);
const openMeeting = async () => (await pv.ui('getBoard', {}, 'alex_acct')).proposals.find((x) => x.proposalId === id)?.meetings?.find((m) => m.status === 'open');
const meetingTab = async (who) => { const pg = await reload(who); await press(pg, 'Progress & meetings'); return pg; };
alex = await meetingTab('alex_acct'); mlab(alex, 'Meeting topic').value = 'Is cut-v2 ready to lock?'; await press(alex, 'Open meeting');
let mt = await openMeeting(); check('M5 Alex (Director) opens a meeting on the request; every role in the order', mt?.order?.length === 6, JSON.stringify(mt?.order));
pat = await meetingTab('pat_acct'); mlab(pat, 'Send for').value = 'pm_final'; await press(pat, 'Send the built-in delegate');
mt = await openMeeting(); check('M6 Pat, away, sends the built-in AI delegate for one seat', mt?.sent?.pm_final?.builtin === true && mt.sent.pm_final.by === 'pat_acct', JSON.stringify(mt?.sent));
alex = await meetingTab('alex_acct'); await press(alex, 'Start round 1'); alex = await meetingTab('alex_acct');
check('M7 Alex speaks first, the clock and the order are on screen', /Now: Director/.test(text(alex.root)) && /Meeting ends in \d+:\d\d \(15 min\)/.test(text(alex.root)) && /Order: Director → Peer Instructor → PM Review → PM Cut & Subtitles/.test(text(alex.root)), text(alex.root).match(/Now:.{0,200}/)?.[0]);
mlab(alex, 'Your view').value = 'ready'; mlab(alex, 'What you say').value = 'The re-synced subtitles look right to me.'; await press(alex, 'Add your view');
const runChair = async (wait = 0) => { now += wait; return pv.ui('runChair', { proposalId: id, meeting: mt.number }, 'alex_acct'); };
let spoke = null;
for (let i = 0; i < 8; i += 1) { // Pat's other seats have nobody this round: Alex skips them (one person, one voice a round)
  alex = await meetingTab('alex_acct'); const who = text(alex.root).match(/Now: ([^·]+)/)?.[1]?.trim();
  if (!who) break;
  if (/PM Cut/.test(who)) { check('M8 on Pat\'s seat the panel says who sent the delegate', /Built-in AI delegate/.test(text(alex.root)) && /sent by Pat/.test(text(alex.root)), text(alex.root).match(/.{0,60}Built-in.{0,60}/)?.[0]); spoke = await runChair(); continue; }
  await press(alex, btns(alex).find((x) => /^Skip /.test(x)));
}
check('M8 the AI delegate speaks for Pat\'s seat in its turn, at once', spoke?.ran === true && spoke.seat === 'pm_final', JSON.stringify(spoke));
check('M8 nothing waits for Rovo before two minutes', (await runChair()).ran !== true);
const sum = await runChair(130000); check('M9 the AI chair sums up the round', sum.ran === true && sum.board === true, JSON.stringify(sum));
mt = await openMeeting(); check('M9 the delegate\'s word is in the minutes as said for Pat\'s seat', mt.turns.some((t) => t.role === 'pm_final' && /re-synced/.test(t.text)), JSON.stringify(mt.turns.map((t) => [t.role, t.via])));
alex = await meetingTab('alex_acct'); mlab(alex, 'Outcome').value = 'Lock cut-v2; signing goes on.'; const who1 = mlab(alex, 'Step 1: who'); if (who1) who1.value = '';
await press(alex, 'Set the direction');
const closed = (await pv.ui('getBoard', {}, 'alex_acct')).proposals.find((x) => x.proposalId === id)?.meetings?.find((m) => m.number === mt.number);
check('M10 Alex, a person, sets the direction; the meeting changes no sign-off', closed?.status !== 'open' && /Lock cut-v2/.test(JSON.stringify(closed)), JSON.stringify(closed).slice(0, 200));
check('M10 the AI wrote through the stand-in model only (delegate + board)', chairCalls.length === 2, String(chairCalls.length));
await expect('PENDING_SIGNOFF', 'pm_final');
pat = await reload('pat_acct'); await press(pat, 'People & access'); field(pat, 'Leave for').value = 'pm_review'; await press(pat, 'Remove leave'); await press(pat, 'Board'); only('5  Pat', pat, true); sam = await reload('sam_acct'); only('5  Sam', sam, false);
await press(pat, 'Approve plan'); await expect('PENDING_SIGNOFF', 'director'); await openAll(); only('6  Pat', pat, false); only('7  Alex', alex, true); await press(alex, 'Approve plan'); await expect('PENDING_SIGNOFF', 'manager_two'); pat = await reload('pat_acct'); only('8  Pat', pat, true); await press(pat, 'Approve plan'); p = await board('pat_acct'); check('8  committed', p.state === 'COMMITTED', p.state);
const j2 = await moveToDone(); check('J2 all five signed: Jira lets the same move through', j2.result === true, JSON.stringify(j2));
pat = await reload('pat_acct'); const opts = [...all(pat.root, 'select'), ...all(pat.root, 'input')].filter((x) => /Published early/.test(text(x)) || x.attrs.value === 'as_planned' || x.attrs.type === 'radio'); for (const x of opts) { if (x.tag === 'select') x.value = 'as_planned'; else if (x.attrs.value === 'as_planned') { x.checked = true; for (const f of x.listeners.change ?? []) await f({ target: x }); } }
await press(pat, 'Record early publish'); if (has(pat, 'Confirm')) await press(pat, 'Confirm'); pat = await reload('pat_acct'); check('9  published early is on the screen', /Published early/.test(text(pat.root)));
const rep = await pv.ui('getAuditReport', { proposalId: id }, 'pat_acct'); const lines = rep.entries.map((e) => `${e.who}: ${e.what}`); check('11 the record is intact', rep.chain.valid === true); say(`   ${rep.entries.length} entries`); check('11 one plain line for Ready for review', lines.filter((x) => /ready.for.review/i.test(x)).join() === 'Pat: Answered the send-back — marked ready for review', lines.filter((x) => /ready.for.review/i.test(x)).join(' / ')); check('11 the record says published early, like the board', lines.some((x) => /Recorded the release result — published early/.test(x)));
check('12 Signed as the PM’s deputy, by Sam', lines.some((x) => /^Sam: .*Signed as the PM.s deputy/.test(x)), lines.filter((x) => /deputy/i.test(x)).join(' / ')); check('12 the note that one person approved more than one step', lines.some((x) => /one person approved more than one step/i.test(x)));
check('no account id on the three screens', ![pat, await reload('alex_acct'), await reload('sam_acct')].some((x) => /(pat|alex|sam)_acct/.test(text(x.root)))); if (!likeSite) { // the same walk again on the SQL stand-in for Forge SQL
  try { execFileSync(process.execPath, ['--no-warnings', fileURLToPath(import.meta.url), '--sql'], { encoding: 'utf8' }); say('  ok   the same walk on the SQL storage'); } catch (e) { fails += 1; say(`  FAIL on the SQL storage:\n${String(e.stdout).split('\n').filter((x) => /FAIL/.test(x)).join('\n')}`); }
}
done();
if (!process.exitCode) say('PASS shoot.planB.test.js');
