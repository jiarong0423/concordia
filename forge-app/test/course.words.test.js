/**
 * The course team calls them roles. Nothing it reads may say "department": not a screen, not a label for a screen
 * reader, not a progress line, not a notification (2026-12-03: such words were fixed one place at a time and kept
 * coming back).
 */
import assert from 'node:assert/strict';
import { buildPreview } from '../scripts/preview-server.mjs';
import { createApp } from '../src/app.js';
import { createGroupDirectory } from '../src/adapters/groupDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { teamProfile } from '../src/core/profiles.js';
import { mountLive } from './helpers/fakeDom.js';

const WORD = /\bdepartments?\b/i;
const found = new Map(); // sentence -> where it was first seen
const check = (text, where) => { const t = String(text ?? '').replace(/\s+/g, ' ').trim(); if (WORD.test(t) && !found.has(t)) found.set(t, where); };
const READ_ALOUD = ['aria-label', 'title', 'placeholder', 'alt', 'data-label'];
const scan = (node, where) => {
  if (node.nodeType === 3) return check(node.text, where);
  for (const a of READ_ALOUD) if (node.attrs?.[a]) check(node.attrs[a], `${where} [${a}]`);
  for (const k of node.kids ?? []) scan(k, where);
  return null;
};
const walk = (node, out = []) => { if (node.nodeType !== 3) { out.push(node); for (const k of node.kids ?? []) walk(k, out); } return out; };
const wait = () => new Promise((r) => setTimeout(r, 40));

// The screens, as each person, on the issue with the sample request and on an issue with none.
const pv = buildPreview({ courseTeam: true });
await pv.ready;
let screens = 0;
for (const user of ['admin', 'fa_peer', 'pm_lead', 'director', 'mgr2', 'pm_proxy', 'visitor']) {
  for (const issueKey of [null, 'DEMO-9']) {
    const view = issueKey ? { ...pv, ui: (call, payload, who) => pv.ui(call, payload, who, issueKey) } : pv;
    const page = await mountLive({ user, pv: view });
    await wait();
    const press = async (label) => {
      const b = page.buttons().find((x) => x.textContent.trim().startsWith(label));
      if (!b) return false;
      for (const f of b.listeners.click ?? []) await f({ preventDefault() {}, stopPropagation() {} });
      await wait();
      return true;
    };
    for (const label of ['Board', 'Status', 'Progress', 'Context', 'Record', 'All releases', 'People & access']) {
      if (!await press(label)) continue;
      for (const d of walk(page.root).filter((n) => n.tag === 'details')) { d.open = true; for (const f of d.listeners.toggle ?? []) f({}); }
      await wait();
      scan(page.root, `${user} ${issueKey ?? 'DEMO-1'} ${label}`);
      screens += 1;
    }
  }
}
assert.ok(screens > 40, `only ${screens} screens were read`);

// What the server writes for people: notifications, comments, progress lines.
{
  let now = Date.parse('2026-12-03T08:00:00Z');
  const profile = teamProfile('course');
  const GROUPS = { fa_peer: ['concordia-peer-fa'], pm_lead: ['concordia-pm-review', 'concordia-pm-final'], director: ['concordia-director'], mgr2: ['concordia-manager-two'], admin: [] };
  const sent = [];
  const directory = {
    ...createGroupDirectory({ registry: profile.registry, lookupGroups: async (id) => GROUPS[id] ?? [], lookupMembers: async (g) => Object.keys(GROUPS).filter((id) => GROUPS[id].includes(g)) }),
    isAdmin: async (id) => id === 'admin', accountExists: async (id) => id in GROUPS,
  };
  directory.groupMembersOf = (d) => directory.membersOf(d);
  const jira = {
    comment: async (...a) => sent.push(JSON.stringify(a)), notify: async (...a) => sent.push(JSON.stringify(a.at(-1))),
    onEscalated: async (...a) => sent.push(JSON.stringify(a)), onCommitted: async () => ({}),
  };
  const app = createApp({ repo: new MemoryRepo(), jira, directory, arbiter: new JsArbiter(), departments: profile.departments, config: profile.config, clock: () => now });
  const act = (key, payload, accountId) => app.handleAction(payload, { moduleKey: key, accountId });
  const made = await act('create-proposal-action', { issueKey: 'VID-1', title: 'Weekly Market Video', requiredDepts: 'peer_fa,pm_review,pm_final,director,manager_two', sequential: true }, 'pm_lead');
  assert.ok(!made.error, JSON.stringify(made));
  const progress = await act('get-progress-action', { proposalId: made.proposalId }, 'pm_lead');
  assert.ok(!progress.error, JSON.stringify(progress));
  now += 30 * 86_400_000;
  await app.service.sweepTimeouts();
  const after = await act('get-progress-action', { proposalId: made.proposalId }, 'pm_lead');
  assert.ok(sent.some((t) => /was sent to a person|escalated|Decision needed/i.test(t)), `no escalation was sent: ${sent.length} messages`);
  for (const t of sent) check(t, 'message to people');
  for (const t of [progress, after]) for (const s of JSON.stringify(t).match(/"[^"]*[Dd]epartment[^"]*"\s*:?/g) ?? []) if (!/"\s*:$/.test(s)) check(s, "get-progress");
}

assert.deepEqual([...found].map(([t, where]) => `${where}: ${t.slice(0, 160)}`), [], 'the course team reads "department"');
console.log(`PASS course.words.test.js (${screens} screens)`);
process.exit(0);
