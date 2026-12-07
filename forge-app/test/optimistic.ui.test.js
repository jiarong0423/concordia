/**
 * A press shows its result at once, before the server answers (each server round trip costs seconds on a live site),
 * and the real board comes back if the server refuses.
 */
import assert from 'node:assert/strict';
import { buildPreview } from '../scripts/preview-server.mjs';
import { mountLive, all } from './helpers/fakeDom.js';

let n = 0;
const ok = (m) => console.log(`  ok ${++n} ${m}`);
const base = buildPreview({ seed: false });
let gate = null; // when set: the next signOff waits for it
let held = null;
const pv = { ...base, ui: async (name, payload, user) => { if (name === 'signOff' && gate) { held = gate; gate = null; const r = await held.promise; if (r) return r; } return base.ui(name, payload, user); } };
const guide = (page) => {
  const found = [];
  const walk = (x) => { if (x.nodeType !== 1) return; if ((x.className ?? '').includes('guide')) found.push(x); x.kids.forEach(walk); };
  walk(page.root);
  return found[0].textContent.replace(/\s+/g, ' ');
};
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
const tick = () => new Promise((r) => setTimeout(r, 20));

const page = await mountLive({ user: 'admin', pv });
await page.click('Try sample');
await page.click('Submit timing');
all(page.root, 'label').find((x) => x.textContent.includes('Key rotation') && x.firstChild?.tag === 'input').firstChild.checked = true;
await page.click('Submit checks');
await page.click('Submit review');
assert.match(guide(page), /Approval 0 of 3 approved/);

// 1. the screen is ahead of the server
gate = deferred();
const pressed = page.click('Approve plan', { nth: 0 });
await tick();
assert.match(guide(page), /Approval 1 of 3 approved/, 'one approval shows before the server has answered');
held.resolve(null);
await pressed;
await tick();
assert.match(guide(page), /Approval 1 of 3 approved/, 'and stays after the server confirms');
ok('approving shows "1 of 3 approved" before the server answers, and still after');

// 2. a refusal brings the real board back
gate = deferred();
const refused = page.click('Approve plan', { nth: 0 });
await tick();
assert.match(guide(page), /2 of 3 approved/);
held.resolve({ ok: false, error: { code: 'E_STATE', message: 'The plan changed', hint: 'Reload' } });
await refused;
await tick(); await tick();
assert.match(guide(page), /Approval 1 of 3 approved/, 'the refused approval is taken back');
assert.match(page.toast() ?? '', /The plan changed/);
ok('a refused approval is taken back and the reason is shown');
console.log('PASS optimistic.ui.test.js');
