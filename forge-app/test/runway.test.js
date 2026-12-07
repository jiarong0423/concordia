/**
 * Time left (design 2026-12-04): only recorded moments on the line, nothing estimated, and the words match the facts.
 */
import assert from 'node:assert/strict';
import { runwayModel, spanWords } from '../static/ui/src/panel.js';

let ok = 0;
const t = (name, fn) => { fn(); ok += 1; console.log(`ok ${ok} - ${name}`); };
const H = 3600000, T0 = Date.parse('2026-12-04T00:00:00Z');
const iso = (h) => new Date(T0 + h * H).toISOString();

t('span words stay short', () => {
  assert.equal(spanWords(40 * 60000), '40m');
  assert.equal(spanWords(5 * H + 20 * 60000), '5h 20m');
  assert.equal(spanWords(53 * H), '2d 5h');
  assert.equal(spanWords(72 * H), '3d');
  assert.equal(spanWords(-2 * H), '2h', 'a past span is said by its size; the caption says it is past');
});

t('your turn: time left to approve, the line starts at the first recorded moment', () => {
  const r = runwayModel({ state: 'PENDING_SIGNOFF', dueAt: iso(48), releaseAt: iso(72), notifiedAt: iso(-1), signs: [], total: 5 }, T0);
  assert.deepEqual(r.big, ['2d', 'left to approve']);
  assert.equal(r.startLabel, 'Step notified');
  assert.equal(r.startAt, iso(-1));
  assert.equal(r.late, false);
  assert.equal(r.over, null);
  assert.ok(r.duePct > r.nowPct && r.duePct < 100);
});

t('signatures sit where they were recorded; the earliest one can start the line', () => {
  const r = runwayModel({ state: 'PENDING_SIGNOFF', dueAt: iso(48), releaseAt: iso(72), notifiedAt: iso(-2), signs: [{ label: 'Cross-review', at: iso(-10) }, { label: 'PM draft review', at: iso(-3) }], total: 5 }, T0);
  assert.equal(r.startLabel, 'First signature');
  assert.equal(r.signs[0].pct, 0);
  assert.equal(r.signedCount, 2);
  assert.ok(r.signs[1].pct > 0 && r.signs[1].pct < r.nowPct);
});

t('past the approval time: said as past, the overrun is drawn, late', () => {
  const r = runwayModel({ state: 'PENDING_SIGNOFF', dueAt: iso(-3), releaseAt: iso(20), signs: [{ label: 'a', at: iso(-30) }], total: 5 }, T0);
  assert.deepEqual(r.big, ['3h', 'past the approval time']);
  assert.equal(r.late, true);
  assert.ok(r.over && r.over.width > 0);
});

t('all signed in time: the spare time, no overrun', () => {
  const signs = [1, 2, 3, 4, 5].map((i) => ({ label: `s${i}`, at: iso(-20 + i) }));
  const r = runwayModel({ state: 'COMMITTED', dueAt: iso(0), releaseAt: iso(10), signs, total: 5 }, T0);
  assert.deepEqual(r.big, ['Signed in time', '15h to spare']);
  assert.equal(r.over, null);
  assert.equal(r.late, false);
});

t('no release time, an old state, or a release before any fact: no chart', () => {
  assert.equal(runwayModel({ state: 'PENDING_SIGNOFF', dueAt: iso(5) }, T0), null);
  assert.equal(runwayModel({ state: 'COLLECTING', releaseAt: iso(5) }, T0), null);
  assert.equal(runwayModel({ state: 'COMMITTED', releaseAt: iso(-5) }, T0), null);
  assert.equal(runwayModel(), null);
});

console.log(`runway: ${ok} passed`);
