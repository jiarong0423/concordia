/**
 * The panel stops asking the server when nobody is using it (Forge SQL free tier: one hour of query time a month; it was
 * half used on 2026-11-04 by panels left open). pollPlan decides, for each round: pause, skip (tab hidden) or ask, and
 * how long to wait. Also checks that the panel wires it up: activity wakes it, the header says it is paused.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pollPlan, IDLE_MS } from '../static/ui/src/panel.js';

let n = 0;
const ok = (m) => console.log(`  ok ${++n} ${m}`);
const T = 1_000_000_000;

// 1. pause after three minutes without input, whatever else is going on
assert.equal(IDLE_MS, 180000);
assert.deepEqual(pollPlan({ now: T, lastInput: T - IDLE_MS, quiet: 0, hidden: false }), { pause: true, ask: false, delay: null });
assert.equal(pollPlan({ now: T, lastInput: T - IDLE_MS, quiet: 0, hidden: true }).pause, true);
assert.equal(pollPlan({ now: T, lastInput: T - IDLE_MS + 1000, quiet: 0, hidden: false }).pause, false);
ok('three minutes without a click, key, scroll or touch: polling pauses (no server calls)');

// 2. a hidden tab asks nothing
assert.deepEqual(pollPlan({ now: T, lastInput: T, quiet: 0, hidden: true }), { pause: false, ask: false, delay: 15000 });
ok('a hidden tab looks again in 15 s without calling the server');

// 3. back off while nothing changes
const delays = [0, 7, 8, 29, 30, 200].map((quiet) => pollPlan({ now: T, lastInput: T, quiet, hidden: false }).delay);
assert.deepEqual(delays, [15000, 15000, 30000, 30000, 60000, 60000]);
ok('15 s while things change, 30 s after 8 quiet rounds, a minute after 30 (SQL quota, 2026-11-22)');

// 4. the cost this saves: a panel left open for an hour
const rounds = (ms) => { let t = 0, q = 0, c = 0; const start = 0; while (t < ms) { const p = pollPlan({ now: t, lastInput: start, quiet: q, hidden: false }); if (p.pause) break; if (p.ask) c += 1; q += 1; t += p.delay; } return c; };
const before = Math.floor(3600000 / 15000); // the old loop: every 15 s for as long as the tab is open
assert.ok(rounds(3600000) <= 20, `at most 20 version checks in an idle hour (was ${before})`);
ok(`an hour with the panel open and nobody there: ${rounds(3600000)} version checks instead of ${before}`);

// 5. the panel uses it: activity wakes it, the header tells the viewer
const src = await readFile(new URL('../static/ui/src/panel.js', import.meta.url), 'utf8');
assert.match(src, /pollPlan\(\{ now: Date\.now\(\), lastInput: S\.lastInput/);
for (const ev of ['pointerdown', 'keydown', 'wheel', 'focusin', 'touchstart']) assert.ok(src.includes(`'${ev}'`), `${ev} wakes the panel`);
assert.match(src, /Updates paused. Click to refresh./);
assert.match(src, /visibilitychange[^\n]*wake\(\)/);
ok('clicks, keys, scrolling, focus and touch wake it; the header reads "Updates paused. Click to refresh."; coming back to the tab resumes');
console.log('PASS poll.idle.test.js');
