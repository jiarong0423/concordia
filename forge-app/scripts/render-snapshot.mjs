/**
 * Renders the panel with real backend responses frozen into the page, for screenshots and offline review.
 * Usage: node scripts/render-snapshot.mjs <outDir>
 * Writes board-collecting.html and board-signoff.html. Actions are not executed in a snapshot.
 */
import { writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { buildPreview, DEMO_USERS } from './preview-server.mjs';
import { previewPage } from './preview-page.mjs';

const out = process.argv[2];
if (!out) throw new Error('usage: node scripts/render-snapshot.mjs <outDir>');
const here = path.dirname(fileURLToPath(import.meta.url));
await mkdir(out, { recursive: true });

function spreadClock(hoursBack) {
  let t = Date.now() - hoursBack * 3600_000;
  const clock = () => t;
  clock.advance = (minutes) => { t += minutes * 60_000; };
  clock.toNow = () => { t = Date.now(); };
  return clock;
}

async function snapshot(name, advance, views) {
  const clock = spreadClock(5);
  const pv = buildPreview({ clock });
  const seeded = await pv.ready;
  clock.advance(0);
  pv.clock = clock;
  if (advance) await advance(pv, seeded);
  clock.toNow();
  for (const u of ['alice', 'bob', 'carol']) await pv.ui('getBoard', {}, u); // they are "here now"
  const responses = {};
  for (const u of Object.keys(DEMO_USERS)) {
    responses[u] = { getBoard: await pv.ui('getBoard', {}, u) };
    if (DEMO_USERS[u].siteAdmin) responses[u].listMembers = await pv.ui('listMembers', {}, u);
  }
  const users = Object.fromEntries(Object.entries(DEMO_USERS).map(([k, v]) => [k, v.label]));
  for (const [user, tab] of views) {
    for (const theme of ['light', 'dark']) {
      const file = path.join(out, `${name}-${user}${tab ? `-${tab}` : ''}${theme === 'dark' ? '-dark' : ''}.html`);
      await writeFile(file, await previewPage({ snapshot: { users, responses, defaultUser: user, defaultTab: tab, defaultTheme: theme } }));
      console.log('wrote', file);
    }
  }
}

await snapshot('collecting', null, [['alice'], ['carol']]);
await snapshot(
  'signoff',
  async (pv, seeded) => {
    const as = (id) => ({ accountId: id, via: 'seed', channel: 'ui' });
    pv.clock.advance(40);
    const s = await pv.app.service.submitTyped('submit_required_checks', as('bob'), { proposalId: seeded.proposalId, expectedVersion: seeded.version, checks: 'key_rotation' });
    pv.clock.advance(55);
    const l = await pv.app.service.submitTyped('submit_review_requirement', as('carol'), { proposalId: seeded.proposalId, expectedVersion: s.version, minReviewHours: 4, preferredReviewHours: 24, gdprImpact: true });
    pv.clock.advance(35);
    const q = await pv.app.service.submitConstraints(as('sam'), { proposalId: seeded.proposalId, dept: 'support', expectedVersion: l.version, constraintsJson: JSON.stringify([{ kind: 'soft', type: 'release_asap', horizon_hours: 72, weight: 0.5 }]) });
    const sol = q.arbitration.chosen.id;
    pv.clock.advance(50);
    const a = await pv.app.service.signOff(as('alice'), { proposalId: seeded.proposalId, solutionId: sol, dept: 'engineering', decision: 'ack', expectedVersion: q.version });
    pv.clock.advance(20);
    await pv.app.service.signOff({ accountId: 'carol', via: 'agent', channel: 'api' }, { proposalId: seeded.proposalId, solutionId: sol, dept: 'legal', decision: 'ack', expectedVersion: a.version });
  },
  [['carol'], ['bob'], ['admin', 'access']],
);
