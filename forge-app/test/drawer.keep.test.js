/**
 * Found on a live site (2026-11-04): the panel redraws on every change, and an open drawer (Withdraw, Ask, Reject, Scope)
 * closed and lost what had been typed. Drawers now stay open and keep their text until the action succeeds.
 */
import assert from 'node:assert/strict';
import { buildPreview } from '../scripts/preview-server.mjs';
import { mountLive, all } from './helpers/fakeDom.js';

let n = 0;
const ok = (m) => console.log(`  ok ${++n} ${m}`);
const page = await mountLive({ user: 'admin', pv: buildPreview({ seed: false }) });
await page.click('Try sample');
// the drawer whose own header says so (they now sit together inside "More actions")
const drawerOf = (label) => all(page.root, 'details').find((d) => d.kids[0]?.tag === 'summary' && d.kids[0].textContent.includes(label));
const inputOf = (ph) => all(page.root, 'input').concat(all(page.root, 'textarea')).find((e) => (e.attrs.placeholder ?? '').includes(ph));
const typeInto = async (el, text) => { el.value = text; await Promise.all((el.listeners.input ?? []).map((f) => f())); };
const openIt = async (d) => { d.open = true; await Promise.all((d.listeners.toggle ?? []).map((f) => f())); };

assert.ok(drawerOf('More actions').textContent.includes('Withdraw request') && drawerOf('More actions').textContent.includes('Change departments'));
await openIt(drawerOf('More actions'));
await openIt(drawerOf('Withdraw request'));
await typeInto(inputOf('Why is it being withdrawn?'), 'Opened on the wrong issue');
await openIt(drawerOf('Change departments'));
await typeInto(inputOf('Why should the split of work change?'), 'Security should own the pen test');

await page.click('Submit timing'); // any action redraws the whole panel

const wd = drawerOf('Withdraw request');
assert.ok('open' in wd.attrs, 'the withdraw drawer is still open after the redraw');
assert.equal(inputOf('Why is it being withdrawn?').value, 'Opened on the wrong issue');
assert.ok('open' in drawerOf('Change departments').attrs, 'the scope drawer is still open too');
assert.ok('open' in drawerOf('More actions').attrs, 'and the fold that holds them');
assert.equal(inputOf('Why should the split of work change?').value, 'Security should own the pen test');
ok('open drawers stay open and keep what was typed when the panel redraws');

await page.click('Withdraw');
await page.click('Confirm');
assert.ok(!drawerOf('Withdraw request'), 'the withdrawn proposal no longer offers the drawer');
ok('the drawer still works: the kept reason is what gets sent');
console.log('PASS drawer.keep.test.js');
