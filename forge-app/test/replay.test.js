/** The replay page (docs/replay): the recorded steps still happen as the page says, and the page is complete and closed. */
import assert from 'node:assert/strict';
const say = console.log.bind(console); console.log = console.info = () => {};
const { recordReplay } = await import('../scripts/record-replay.mjs');
const { replayPage } = await import('../scripts/build-replay.mjs');

const rec = await recordReplay(); // stops by itself when a step does not do what its caption says
const by = Object.fromEntries(rec.scenes.map((s) => [s.key, s]));
assert.deepEqual(rec.scenes.map((s) => s.key), ['open', 'refused', 'blocked', 'drafted', 'leave', 'deputy', 'sentback', 'director', 'last', 'allowed', 'record']);
assert.ok(rec.scenes.every((s, n) => n === 0 || s.at > rec.scenes[n - 1].at), 'time only goes forward');
assert.equal(by.refused.jira.allowed, false); assert.match(by.refused.jira.message, /^Concordia: .*Peer Instructor/);
assert.equal(by.allowed.jira.allowed, true);
assert.equal(by.blocked.mcp.reply.drafted, false); assert.equal(by.drafted.mcp.reply.verified, true);
assert.deepEqual(by.sentback.sentBack.cancelled.sort(), ['peer_fa', 'pm_review']); assert.deepEqual(by.sentback.signed, []);
assert.deepEqual(by.director.signed, [{ dept: 'peer_fa', deputy: false }, { dept: 'pm_review', deputy: true }, { dept: 'pm_final', deputy: true }]);
assert.equal(by.allowed.signed.length, 5);
assert.equal(by.record.chain.valid, true);
for (const s of rec.scenes) assert.ok(!s.responses.getBoard.error, `${s.key} has a board`);

const page = await replayPage();
assert.ok(!/REPLAY_DATA|REPLAY_PANEL/.test(page), 'both placeholders are filled');
assert.equal(page.split('<script>').length, 2, 'the panel inside the data cannot open a script element of the page');
assert.equal(page.split('</script>').length, 2, 'nor close it');
const shell = page.slice(0, page.indexOf('<script>'));
assert.ok(!/(?:src|href)="(?:https?:)?\/\//.test(shell), 'the page loads nothing from the network');
assert.match(shell, /What is drawn\./); assert.match(shell, /Illustration/);
say('PASS replay.test.js');
