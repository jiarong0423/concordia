/**
 * Check names people read (2026-11-08): the panel and the backend show "Penetration test", not "pen_test", and
 * dates are written in English whatever the browser's language.
 */
import { serviceSource } from './helpers/serviceSource.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CHECK_LABELS as CORE, checkName as coreName } from '../src/core/checkLabels.js';
import { CHECK_LABELS as UI, checkName as uiName, UI_LOCALE, isWebUrl } from '../static/ui/src/panel.js';
import { DEFAULT_CONFIG } from '../src/core/service.js';
import { buildTasks, describeCommitted } from '../src/core/tasks.js';
import { humanUtc } from '../src/core/humanTime.js';

// 1. the two tables are the same, and every built-in check has a name
assert.deepEqual({ ...UI }, { ...CORE }, 'panel and backend use the same names');
for (const c of DEFAULT_CONFIG.checks) assert.ok(CORE[c.key], `${c.key} has a plain name`);
console.log('  ok 1 one name table, every built-in check named');

// 2. unknown keys fall back to readable words; both functions agree
for (const k of ['pen_test', 'custom_soc_review', '', null]) assert.equal(uiName(k), coreName(k));
assert.equal(coreName('custom_soc_review'), 'Custom soc review');
console.log('  ok 2 unknown keys read as words');

// 3. Jira sub-task titles use the name, the id keeps the key
const tasks = buildTasks({ release_at: 29000000, checks: ['pen_test'], approvals: { qa: 'qa-1' } }, ['qa'],
  [{ dept: 'qa', constraints: [{ type: 'required_check', key: 'pen_test' }] }], { proposalId: 'p1' });
const t = tasks.find((x) => x.kind === 'check');
assert.equal(t.id, 'p1:qa:check:pen_test');
assert.equal(t.title, 'Complete the Penetration test before the release');
console.log('  ok 3 sub-task title says "Penetration test"');

// 4. dates in English; no browser-language formatting left in the panel
assert.equal(UI_LOCALE, 'en-US');
const src = readFileSync(new URL('../static/ui/src/panel.js', import.meta.url), 'utf8');
assert.ok(!/toLocale(?:Date|Time)?String\(\[\]/.test(src), 'no toLocale*String([]) left');
assert.ok(!/target: '_blank'[^)]*\}, e\./.test(src), 'evidence links go through extLink');
console.log('  ok 4 English dates; evidence links go through one helper');

// 5. only web links become links
for (const u of ['https://example.com/r/1', 'http://x.y']) assert.ok(isWebUrl(u), u);
for (const u of ['javascript:alert(1)', 'data:text/html,x', 'ftp://x', 'https://a b', '', null]) assert.ok(!isWebUrl(u), String(u));
console.log('  ok 5 javascript:/data: links are shown as text');

// 6. plain status words and chart descriptions (2026-11-08)
assert.ok(/'Collecting requirements'/.test(src) && /'Plan calculated'/.test(src) && !/'Arbitrated'/.test(src), 'state names in plain words');
assert.ok(/Record unchanged/.test(src) && !/Audit chain intact/.test(src), 'audit pill in plain words');
assert.ok(!/chain\.length\} steps`/.test(src), 'one step is not written "1 steps"');
assert.ok(/role: 'region', 'aria-label': 'Where this decision is'/.test(src), 'the guide strip is a named region');
assert.ok(/Gantt chart to time scale: \$\{items\.length\}/.test(src) && /Timeline of what happened: \$\{sys\.length\}/.test(src), 'charts describe their content');
console.log('  ok 6 plain status words; charts and guide strip are described for screen readers');

// 7. times people read in Jira are "2026-11-09 21:00 UTC", not ISO; no candidate ids in the plan heading (2026-11-09)
assert.equal(humanUtc(Date.UTC(2026, 10, 9, 21, 0, 0)), '2026-11-09 21:00 UTC');
assert.equal(humanUtc(NaN), 'NaN');
const rel = Date.UTC(2026, 10, 9, 21, 0) / 60000;
const prep = buildTasks({ release_at: rel, checks: [], approvals: {} }, ['engineering'], [], { proposalId: 'p9' });
assert.ok(prep.some((x) => x.title === 'Be ready for the release at 2026-11-09 21:00 UTC'), JSON.stringify(prep.map((x) => x.title)));
const text = describeCommitted({ release_at: rel }, [], 'why');
assert.ok(text.startsWith('Concordia decision committed. Release: 2026-11-09 21:00 UTC.'), text);
assert.ok(!/\d{4}-\d\d-\d\dT\d\d:\d\d/.test(text), 'no ISO timestamp in the decision comment');
assert.ok(!/Proposed plan \$\{c\.id\}/.test(src) && /'Proposed plan'/.test(src), 'plan heading has no candidate id');
const svc = serviceSource();
assert.ok(!/Concordia proposed \$\{result\.chosen\.id\}/.test(svc), 'the proposed-plan comment has no candidate id');
assert.ok(!svc.split('\n').some((l) => l.includes('_notify(') && l.includes('.toISOString()')), 'notifications use readable times');
console.log('  ok 7 readable UTC times in Jira text; no candidate ids');

console.log('PASS check.labels.test.js');
