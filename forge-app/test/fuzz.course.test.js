/**
 * A few seeds of the course team's random runs (scripts/fuzz-course.mjs): random presses on the five sign-off steps, and 60
 * calls arriving at once. The rules are kept in the script, not taken from the app. The full run is `npm run fuzz:course`.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/fuzz-course.mjs', import.meta.url));
for (const args of [['walk', '60', '1', 'memory'], ['walk', '20', '61', 'sql'], ['flood', '10', '1', 'memory'], ['flood', '10', '11', 'sql']]) {
  const out = execFileSync(process.execPath, ['--no-warnings', script, ...args], { encoding: 'utf8' });
  assert.match(out, /all rules held/, out);
  console.log(`  ok ${out.split('\n')[0]}`);
}
// What one absence costs (scripts/away-compare.mjs, npm run away): the numbers the submission text and the video quote.
const { walk } = await import('../scripts/away-compare.mjs');
const log = console.info; console.info = () => {};
for (const sql of [false, true]) {
  const two = [await walk({ deputy: false, daysAway: 2, sql }), await walk({ deputy: true, daysAway: 2, sql })];
  const three = [await walk({ deputy: false, daysAway: 3, sql }), await walk({ deputy: true, daysAway: 3, sql })];
  assert.deepEqual(two.map((x) => [x.state, x.hours, x.signed.length]), [['COMMITTED', 54, 5], ['COMMITTED', 10, 5]]);
  assert.deepEqual(three.map((x) => [x.state, x.hours, x.signed.length]), [['ESCALATED', 73, 2], ['COMMITTED', 10, 5]]);
}
console.info = log;
console.log('  ok a two-day absence: 54 hours without a deputy, 10 with one; three days: out of time with 2 of 5 signed');
console.log('PASS fuzz.course.test.js');
