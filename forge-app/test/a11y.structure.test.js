/**
 * Accessibility structure of the panel, checked against the real script in a fake DOM:
 * tab list semantics and keyboard, every form control has an accessible name, focus survives a redraw,
 * announcements go through a dedicated live region (not the whole page), and no text is set below 11px.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildPreview } from '../scripts/preview-server.mjs';
import { mountLive, all, N } from './helpers/fakeDom.js';

let n = 0;
const ok = (m) => console.log(`  ok ${++n} ${m}`);
const pv = buildPreview();
await pv.ready;
const attr = (el, k) => el.getAttribute(k);
const tagged = (root, pred) => { const out = []; const walk = (x) => { if (x.nodeType !== 1) return; if (pred(x)) out.push(x); x.kids.forEach(walk); }; walk(root); return out; };

// 1. tab list semantics and keyboard
{
  const page = await mountLive({ user: 'alice', pv });
  // The proposal sections; Now may hold its own inner tab list ("Parts of Now"), checked in panel.study1205.test.js.
  const list = tagged(page.root, (x) => attr(x, 'role') === 'tablist' && attr(x, 'aria-label') === 'Proposal sections');
  assert.equal(list.length, 1);
  assert.ok(attr(list[0], 'aria-label'), 'the tab list has a name');
  const tabs = tagged(list[0], (x) => attr(x, 'role') === 'tab');
  assert.equal(tabs.length, 3);
  assert.deepEqual(tabs.map((t) => t.textContent.trim()), ['Now', 'Context', 'Record']);
  assert.deepEqual(tabs.map((t) => attr(t, 'tabindex')), ['0', '-1', '-1'], 'only the selected tab is in the tab order');
  const panels = tagged(page.root, (x) => attr(x, 'role') === 'tabpanel' && /^panel-/.test(attr(x, 'id') ?? ''));
  assert.equal(panels.length, 3);
  assert.deepEqual(panels.map((x) => x.hidden), [false, true, true], 'one section is shown');
  tabs.forEach((t, i) => {
    assert.equal(attr(t, 'aria-controls'), attr(panels[i], 'id'), 'each tab controls its panel');
    assert.equal(attr(panels[i], 'aria-labelledby'), attr(t, 'id'));
  });
  // what was typed in a hidden section is kept: switching only hides and shows, nothing is redrawn
  const press = async (key) => { await Promise.all((list[0].listeners.keydown ?? []).map((f) => f({ key, preventDefault() {} }))); };
  const field = tagged(panels[0], (x) => x.tag === 'input' || x.tag === 'textarea')[0];
  field.value = 'typed before switching';
  // Context waits behind “More” (office-form rule): the arrows pass over it until More is pressed
  assert.equal(tabs[1].hidden, true, 'the Context tab is folded under More');
  await press('ArrowRight');
  assert.deepEqual(tabs.map((t) => attr(t, 'aria-selected')), ['false', 'false', 'true']);
  assert.deepEqual(tabs.map((t) => attr(t, 'tabindex')), ['-1', '-1', '0']);
  assert.equal(N.active && attr(N.active, 'id'), 'tab-record', 'focus follows the selected tab');
  assert.deepEqual(panels.map((x) => x.hidden), [true, true, false]);
  await press('End');
  assert.equal(N.active && attr(N.active, 'id'), 'tab-record');
  await press('ArrowRight');
  assert.equal(N.active && attr(N.active, 'id'), 'tab-now', 'the arrows wrap around');
  await press('ArrowLeft');
  assert.equal(N.active && attr(N.active, 'id'), 'tab-record');
  await press('Home');
  assert.equal(attr(tabs.find((x) => attr(x, 'aria-selected') === 'true'), 'id'), 'tab-now');
  await page.click('More');
  assert.equal(tabs[1].hidden, false, 'More shows the folded tab');
  await press('ArrowRight');
  assert.equal(N.active && attr(N.active, 'id'), 'tab-context', 'with More open the arrows reach Context');
  await page.click('Fewer');
  assert.equal(tabs[1].hidden, true, 'Fewer folds it again, and the selection moves back to Now');
  assert.equal(attr(tabs.find((x) => attr(x, 'aria-selected') === 'true'), 'id'), 'tab-now');
  assert.ok(tagged(page.root, (x) => x === field).length === 1 && field.value === 'typed before switching', 'the same field, with what was typed');
  // the other views are header buttons; the one shown is marked as the current page
  await page.click('All releases');
  const upcoming = tagged(page.root, (x) => attr(x, 'id') === 'view-upcoming');
  assert.equal(upcoming.length, 1);
  assert.equal(attr(upcoming[0], 'aria-labelledby'), 'nav-upcoming');
  assert.equal(attr(tagged(page.root, (x) => attr(x, 'id') === 'nav-upcoming')[0], 'aria-current'), 'page');
  await page.click('Board');
  assert.equal(tagged(tagged(page.root, (x) => attr(x, 'aria-label') === 'Proposal sections')[0], (x) => attr(x, 'role') === 'tab').length, 3);
  ok('tabs: tablist/tab/tabpanel wiring, roving tabindex, arrow keys, Home and End move between sections, keep focus and typed text; header buttons reach the other views');
}

// 2. every control has an accessible name
{
  const names = (page) => {
    const labels = tagged(page.root, (x) => x.tag === 'label');
    const bad = [];
    for (const c of tagged(page.root, (x) => ['input', 'select', 'textarea'].includes(x.tag) && attr(x, 'type') !== 'hidden')) {
      const id = attr(c, 'id');
      const byFor = id && labels.some((l) => attr(l, 'for') === id && l.textContent.trim());
      const byWrap = labels.some((l) => tagged(l, (x) => x === c).length && l.textContent.replace(/\s+/g, ' ').trim());
      if (!(attr(c, 'aria-label') || byFor || byWrap)) bad.push(`${c.tag}${attr(c, 'placeholder') ? ` "${attr(c, 'placeholder')}"` : ''}`);
    }
    return bad;
  };
  const press = async (page, label) => { await page.click(label); };
  let checked = 0;
  for (const user of ['alice', 'bob', 'carol', 'admin']) {
    const page = await mountLive({ user, pv });
    assert.deepEqual(names(page), [], `${user}: board`);
    checked += tagged(page.root, (x) => ['input', 'select', 'textarea'].includes(x.tag)).length;
    if (all(page.root, 'button').some((b) => b.textContent.trim() === 'People & access')) {
      await press(page, 'People & access');
      assert.deepEqual(names(page), [], `${user}: people & access`);
      checked += tagged(page.root, (x) => ['input', 'select', 'textarea'].includes(x.tag)).length;
    }
  }
  assert.ok(checked > 20, `a meaningful number of controls was inspected (${checked})`);
  ok(`${checked} form controls across four roles and both tabs all have an accessible name (label, wrapping label or aria-label)`);
}

// 3. focus survives a redraw
{
  const page = await mountLive({ user: 'alice', pv });
  const btn = all(page.root, 'button').find((b) => b.textContent.trim() === 'People & access');
  btn.focus();
  const key = attr(btn, 'data-fk');
  assert.ok(key, 'buttons carry a stable focus key');
  await page.click('People & access'); // redraws the whole page
  assert.ok(N.active, 'something still has focus after the redraw');
  assert.equal(attr(N.active, 'data-fk'), key, 'it is the same control');
  assert.notEqual(N.active, btn, 'it is the new element, not the discarded one');
  ok('focus returns to the same control after the page is redrawn');
}

// 4. announcements and page structure
{
  const html = readFileSync(new URL('../static/ui/src/index.html', import.meta.url), 'utf8');
  assert.ok(!/id="app"[^>]*aria-live/.test(html), 'the whole page is not a live region');
  assert.match(html, /id="toast"[^>]*role="status"/);
  assert.match(html, /<html lang="en">/);
  ok('announcements use one dedicated status region; the page itself is not a live region; the language is set');
}

// 5. no tiny text
{
  const panel = readFileSync(new URL('../static/ui/src/panel.js', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../static/ui/src/styles.css', import.meta.url), 'utf8');
  const tiny = [...panel.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g), ...css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g), ...css.matchAll(/font:\s*(\d+(?:\.\d+)?)px/g)].filter((m) => Number(m[1]) < 11);
  assert.deepEqual(tiny.map((m) => m[0]), [], 'no text smaller than 11px');
  assert.match(css, /:focus-visible/);
  assert.match(css, /prefers-reduced-motion/);
  ok('no font size below 11px; a visible keyboard focus style and reduced-motion support exist');
}
console.log('PASS a11y.structure.test.js');
