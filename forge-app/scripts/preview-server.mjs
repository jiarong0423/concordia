/**
 * Local preview of the Jira panel: serves static/ui/build and answers /api/invoke with the real
 * handleUiResolver on an in-memory app. Not part of the Forge app. Run: node scripts/preview-server.mjs
 *
 * Identity is a demo switch (?as=alice or the dropdown in the page); in Jira it comes from Forge.
 *
 * "Like the site" (--like-site, npm run preview:site) makes the preview behave more like the installed app, without
 * touching any site: the SQL store (SQLite stand-in) with the board kept in memory behind a change marker, every
 * statement counted in the server log, a wait before each answer (?delay=seconds) and stand-ins for Jira's flags (?flags=1).
 */
import { createMemoryHotStore } from '../src/adapters/hotStore.js';
import http from 'node:http';
import { previewPage } from './preview-page.mjs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { teamProfile } from '../src/core/profiles.js';
import { createAccessDirectory } from '../src/adapters/accessDirectory.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { ForgeSqlRepo } from '../src/adapters/forgeSqlRepo.js';
import { noteSql } from '../src/core/trace.js';
import { sqliteClient } from '../test/helpers/sqliteClient.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || (process.argv.includes('--like-site') ? 5178 : 5177));
const ISSUE = 'DEMO-1';

// Only the usage count is kept: without a change marker the preview reads the board afresh every time.
const countingOnly = () => { const m = createMemoryHotStore(); return { ...m, get: async () => null, set: async () => {} , add: m.add, read: m.read }; };

export const DEMO_USERS = {
  admin: { groups: [], siteAdmin: true, label: 'Site admin (no department yet)' },
  alice: { groups: ['concordia-eng'], label: 'Alice · Engineering' },
  bob: { groups: ['concordia-sec'], label: 'Bob · Security' },
  carol: { groups: ['concordia-legal'], label: 'Carol · Legal' },
  pam: { groups: ['concordia-product'], label: 'Pam · Product' },
  quinn: { groups: ['concordia-qa'], label: 'Quinn · QA' },
  maya: { groups: ['concordia-marketing'], label: 'Maya · Marketing' },
  sam: { groups: ['concordia-support'], label: 'Sam · Support' },
  visitor: { groups: [], label: 'Visitor (not assigned)' },
};

/**
 * Preview only: a stand-in Jira for the follow-up. The sub-task keys and their statuses are MADE UP (one in three is
 * done at once, one is finished half an hour after it was due, one stays open) and every reading says source 'preview',
 * which the panel shows. Nothing here is read from or written to Jira.
 */
export function previewJira(clock) {
  const made = new Map(); // sub-task key -> { n, createdAt, dueAt }
  let n = 100;
  const jira = {
    comment: async () => {},
    notify: async () => {},
    onEscalated: async () => {},
    onCommitted: async (_issueKey, plan) => ({
      subtasks: (plan.tasks ?? []).map((t) => {
        n += 1;
        const key = `DEMO-${n}`;
        made.set(key, { n, createdAt: clock(), dueAt: Date.parse(t.dueAt) });
        return { taskId: t.id, key };
      }),
    }),
  };
  const done = (ms) => ({ category: 'done', resolvedAt: new Date(ms).toISOString(), doneAtFrom: 'resolution' });
  const subtasks = {
    read: async ({ keys = [] } = {}) => {
      const items = {};
      for (const key of keys) {
        const s = made.get(key);
        if (!s) continue;
        const late = s.dueAt + 30 * 60_000;
        items[key] = s.n % 3 === 1 ? done(s.createdAt) : s.n % 3 === 2 && clock() >= late ? done(late) : { category: s.n % 3 === 2 ? 'indeterminate' : 'new', resolvedAt: null, doneAtFrom: null };
      }
      return { source: 'preview', items };
    },
  };
  return { jira, subtasks };
}

export const COURSE_DEMO_USERS = {
  // A made-up academy team: the names belong to nobody.
  admin: { groups: [], siteAdmin: true, label: 'Site admin (no role yet)' },
  fa_peer: { groups: ['concordia-peer-fa'], label: 'Robin · Peer Instructor' },
  pm_lead: { groups: ['concordia-pm-review', 'concordia-pm-final'], label: 'Pat · PM' },
  pm_proxy: { groups: [], label: 'Alex · PM deputy' }, // holds no role: takes the PM steps only during the PM's leave
  director: { groups: ['concordia-director'], label: 'Dana · Director' },
  mgr2: { groups: ['concordia-manager-two'], label: 'Morgan · Second Manager' },
  visitor: { groups: [], label: 'Visitor (not assigned)' },
};

/** The seconds a "like the site" preview waits before each answer; live presses were seen to take about 8 to 30 s. */
export const SITE_DELAY_SECONDS = 8;

/** The SQLite stand-in, counting each statement the way the Forge SQL client does (adapters/forgeSqlClient.js). */
function countedSql() {
  const client = sqliteClient();
  const timed = (fn) => async (...args) => { const t0 = Date.now(); try { return await fn(...args); } finally { noteSql(Date.now() - t0); } };
  return { db: client.db, query: timed(client.query), exec: timed(client.exec) };
}

export function buildPreview({ seed = true, clock, courseTeam = process.env.COURSE_TEAM === '1', likeSite = false, issuePeople = null, onNotify = null, issueAccess, llm = null } = {}) {
  const users = courseTeam ? COURSE_DEMO_USERS : DEMO_USERS;
  const profile = teamProfile(courseTeam ? 'course' : 'general');
  const repo = likeSite ? new ForgeSqlRepo(countedSql()) : new MemoryRepo();
  const directory = createAccessDirectory({
    repo,
    registry: profile.registry,
    clock: () => time(), // the same clock as the service: a stand-in ends when the moved clock says so
    lookupGroups: async (id) => users[id]?.groups ?? [],
    siteAdmin: async (id) => users[id]?.siteAdmin === true,
    lookupMembers: async (group) => Object.entries(users).filter(([, u]) => u.groups.includes(group)).map(([id]) => id),
    searchUsers: async (q) => Object.entries(users).filter(([id, u]) => `${id} ${u.label}`.toLowerCase().includes(q.toLowerCase())).map(([id, u]) => ({ accountId: id.padEnd(6, '_'), displayName: u.label })),
    // Jira shows people by name; the demo people have these (search results pad short ids with "_").
    lookupNames: async (ids) => Object.fromEntries(ids.map((id) => [id, users[String(id).replace(/_+$/, '')]?.label.split(' · ')[0].split(' (')[0]]).filter(([, name]) => name)),
    ttlMs: 0,
  });
  // The preview clock can be moved forward (GET /api/advance?hours=48), so a decided release can be seen to pass.
  let ahead = 0;
  const time = clock ?? (() => Date.now() + ahead);
  const advance = (hours) => { ahead += hours * 3_600_000; return new Date(time()).toISOString(); };
  // Tests only: who reports or is assigned to the issue, and what would have been posted as an @mention.
  const stand = previewJira(time);
  if (onNotify) stand.jira.notify = async (issueKey, to, text) => onNotify({ issueKey, to, text });
  const context = issuePeople ? { forIssue: async () => null, peopleOn: async () => issuePeople } : undefined;
  const app = createApp({ repo, directory, arbiter: new JsArbiter(), context, ...(issueAccess ? { issueAccess } : {}), ...stand, hot: likeSite ? createMemoryHotStore() : countingOnly(), clock: time, departments: profile.departments, config: { collectMinutes: 240, signoffMinutes: 120, scopeMinutes: 60, ...profile.config }, ...(llm ? { llm } : {}) }); // llm: a stand-in model for the AI chair in tests; the preview page has none
  // The preview stands on one issue (DEMO-1) unless another is named, so the all-releases view can show several.
  const ctx = (accountId, issueKey) => ({ accountId, extension: { issue: { key: issueKey } } });
  const ui = (call, payload, as, issueKey = ISSUE) => app.handleUiResolver({ call: { functionKey: call, payload }, context: ctx(as, issueKey) });

  async function seedDemo() {
    if (courseTeam) {
      // The PM's first step has a named approver, so the stand-in and the approval receipt can be shown.
      const named = await ui('addApprover', { dept: 'pm_review', accountId: 'pm_lead' }, 'admin');
      if (named?.error) throw new Error(`preview approver not set: ${named.error.message}`);
      const deputy = await ui('setPmDeputy', { accountId: 'pm_proxy' }, 'admin');
      if (deputy?.error) throw new Error(`preview deputy not set: ${deputy.error.message}`);
      const c = await app.service.createProposal({ accountId: 'pm_lead', via: 'seed', channel: 'ui' }, { issueKey: ISSUE, title: 'Weekly Market Video #1', summary: 'One course video, five sign-offs in order. The PM then publishes and records the result.', requiredDepts: 'peer_fa,pm_review,pm_final,director,manager_two', sequential: true });
      let v = c.version;
      for (const [fn, extra, who] of [
        ['submit_required_checks', { dept: 'peer_fa', checks: 'content_review' }, 'fa_peer'],
        ['submit_release_window', { dept: 'pm_review', urgency: 'normal' }, 'pm_lead'],
        ['submit_required_checks', { dept: 'pm_final', checks: 'final_cut_review,subtitle_proofread' }, 'pm_lead'],
        ['submit_review_requirement', { dept: 'director', minReviewHours: 2, preferredReviewHours: 4 }, 'director'],
        ['submit_review_requirement', { dept: 'manager_two', minReviewHours: 2, preferredReviewHours: 4 }, 'mgr2'],
      ]) {
        const r = await app.service.submitTyped(fn, { accountId: who, via: 'seed', channel: 'ui' }, { proposalId: c.proposalId, expectedVersion: v, ...extra });
        v = r.version;
      }
      return { proposalId: c.proposalId, version: v };
    }
    const c = await app.service.createProposal({ accountId: 'alice', via: 'seed', channel: 'ui' }, { issueKey: ISSUE, title: 'Payment API hotfix 2.4.1', summary: 'Patch token verification bypass', requiredDepts: 'engineering,security,legal,support' });
    const e = await app.service.submitTyped('submit_release_window', { accountId: 'alice', via: 'seed', channel: 'ui' }, { proposalId: c.proposalId, expectedVersion: c.version, urgency: 'hotfix', rationale: 'Customer-facing outage risk' });
    await app.service.askDepartment({ accountId: 'bob', via: 'seed', channel: 'ui' }, { proposalId: c.proposalId, fromDept: 'security', toDept: 'legal', question: 'Does the DPIA cover the new log export?' });
    return { proposalId: c.proposalId, version: e.version };
  }
  return { app, repo, ui, advance, users, ready: seed ? seedDemo() : Promise.resolve(null) };
}

export async function startPreview(port = PORT, { likeSite = process.argv.includes('--like-site') } = {}) {
  // The preview shows the course team, like the installed app; COURSE_TEAM=0 shows the seven general departments.
  const courseTeam = process.env.COURSE_TEAM !== '0';
  const preview = buildPreview({ courseTeam, likeSite });
  await preview.ready;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    try {
      if (req.method === 'POST' && url.pathname === '/api/invoke') {
        let body = '';
        for await (const chunk of req) body += chunk;
        const { call, payload } = JSON.parse(body || '{}');
        const as = url.searchParams.get('as') || 'visitor';
        if (!preview.users[as]) throw new Error(`unknown demo user ${as}`);
        // Preview only: ?issue= chooses the issue the panel stands on; a new request may also name one in its payload.
        const issue = url.searchParams.get('issue') || (call === 'createProposal' && payload?.issueKey) || undefined;
        if (issue !== undefined && !/^[A-Z][A-Z0-9_]{1,10}-\d{1,6}$/.test(issue)) throw new Error('issue must look like ABC-1');
        const out = await preview.ui(call, payload ?? {}, as, issue);
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
      } else if (req.method === 'POST' && url.pathname === '/api/action') {
        // Preview only: plays an outside assistant calling one MCP/Rovo action as a demo user, to walk the role-agent flow locally.
        let body = '';
        for await (const chunk of req) body += chunk;
        const { action, payload } = JSON.parse(body || '{}');
        const as = url.searchParams.get('as') || 'visitor';
        if (!preview.users[as]) throw new Error(`unknown demo user ${as}`);
        if (!/^[a-z][a-z-]{2,40}-action$/.test(String(action ?? ''))) throw new Error('action must be an action key such as take-seat-action');
        const out = await preview.app.handleAction(payload ?? {}, { moduleKey: action, accountId: as });
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
      } else if (url.pathname === '/api/advance') {
        const hours = Number(url.searchParams.get('hours'));
        if (!Number.isInteger(hours) || hours < 1 || hours > 720) throw new Error('hours must be a whole number from 1 to 720');
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, previewTime: preview.advance(hours) }));
      } else if (url.pathname === '/api/users') {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(Object.fromEntries(Object.entries(preview.users).map(([k, v]) => [k, v.label]))));
      } else if (url.pathname === '/' || url.pathname === '/index.html') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(await previewPage(likeSite ? { delaySeconds: SITE_DELAY_SECONDS, flags: true } : {}));
      } else {
        res.writeHead(404).end('not found');
      }
    } catch (e) {
      res.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: false, error: { code: 'E_PREVIEW', message: String(e?.message ?? e) } }));
    }
  });
  const defaultAs = courseTeam ? 'pm_lead' : 'alice';
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  console.log(`preview on http://127.0.0.1:${port}/?preview=1&as=${defaultAs}`);
  console.log(`(server running — open the URL in your browser; press Ctrl+C to stop)`);
  if (likeSite) console.log(`like the site: answers wait ${SITE_DELAY_SECONDS} s (?delay=0..60), Jira-like flags (?flags=0 to switch off), board kept in memory; "INFO timing ... sql=N" below counts statements`);
  console.log(`after a decision, pass its release time with http://127.0.0.1:${port}/api/advance?hours=48 (preview data only)`);
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await startPreview();
