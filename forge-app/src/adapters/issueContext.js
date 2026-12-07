/**
 * Context for an issue, read from Jira itself (REST) as the app: type, priority, labels, components,
 * fix versions, parent, linked work items. From that it suggests which departments should join, with
 * the reason for each, using fixed keyword rules (no model, same issue -> same answer).
 *
 * This is NOT the Teamwork Graph: no Teamwork Graph API is called. `source` says what was read:
 *   'jira-issue'   real data from this issue
 *   'unavailable'  Jira did not answer; nothing is made up
 * Text that comes from Jira fields is untrusted: it is cut short and anything that looks like a secret
 * or an instruction to an agent is replaced before it can reach an agent or a panel.
 */
import { detect } from '../core/admission.js';

const MAX_TEXT = 120;
const MAX_ITEMS = 20;

const RULES = [
  { dept: 'security', re: /\b(security|vuln\w*|cve-?\d*|auth\w*|encrypt\w*|crypto|key|keys|token|secret|pentest|pen-test|tls|ssl|cert\w*)\b/i },
  { dept: 'legal', re: /\b(gdpr|privacy|pii|dpia|legal|contract|licen[cs]e|terms|compliance|dpa|consent)\b/i },
  { dept: 'marketing', re: /\b(launch|campaign|pricing|announce\w*|press|release[- ]notes|webinar|brand)\b/i },
  { dept: 'support', re: /\b(customer\w*|outage|incident|support|sla|escalat\w*)\b/i },
  { dept: 'qa', re: /\b(regression|qa|test\w*|flaky|coverage)\b/i },
  { dept: 'peer_fa', re: /\b(cross[- ]?review|peer|instructor|script|content[- ]?review)\b|交叉審|老師|腳本|稿件/i },
  { dept: 'pm_review', re: /\b(pm|draft[- ]?review|schedule|publish|release[- ]?window|buffer)\b|審稿|排程|上架|存檔/i },
  { dept: 'pm_final', re: /\b(final[- ]?cut|subtitle\w*|srt|caption\w*|editor|editing)\b|剪輯|成片|字幕/i },
  { dept: 'director', re: /\b(director|release[- ]?sign[- ]?off)\b|總監|主管一/i },
  { dept: 'manager_two', re: /\b(second[- ]?manager|double[- ]?review|manager[- ]?two)\b|主管二|複審/i },
];

/** Departments a piece of text points to, with the word that matched (shared by issue fields and recent comments). */
export function deptHintsFromText(text) {
  if (typeof text !== 'string' || !text) return [];
  const out = [];
  for (const r of RULES) {
    const m = text.match(r.re);
    if (m) out.push({ dept: r.dept, word: m[0].toLowerCase() });
  }
  return out;
}

const ISSUE_KEY = /^[A-Z][A-Z0-9_]{1,20}-\d{1,9}$/;
const clean = (v) => {
  if (typeof v !== 'string') return null;
  const t = v.normalize('NFKC').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
  if (!t) return null;
  return detect(t).some((s) => s.cls === 'secret' || s.cls === 'injection') ? '[withheld]' : t;
};

/** Pure: Jira issue JSON -> context. Exported for tests. */
export function contextFromIssue(issueKey, issue, knownDepts) {
  const f = issue?.fields ?? {};
  const nodes = [{ id: `issue:${issueKey}`, type: 'issue', label: clean(f.summary) ?? issueKey, metadata: { issueType: clean(f.issuetype?.name), priority: clean(f.priority?.name), status: clean(f.status?.name), dueDate: /^\d{4}-\d\d-\d\d$/.test(f.duedate ?? '') ? f.duedate : null } }];
  const edges = [];
  const add = (type, id, label, rel, metadata) => {
    const l = clean(label);
    if (!l) return;
    nodes.push({ id: `${type}:${id}`, type, label: l, ...(metadata ? { metadata } : {}) });
    edges.push({ from: `issue:${issueKey}`, to: `${type}:${id}`, rel });
  };
  // Ids never contain Jira free text (only positions or Jira's own numeric ids), so a hostile label cannot leak through an id.
  (f.labels ?? []).slice(0, MAX_ITEMS).forEach((l, i) => add('label', i, l, 'labelled'));
  (f.components ?? []).slice(0, MAX_ITEMS).forEach((c, i) => add('component', /^\d+$/.test(String(c.id)) ? c.id : i, c.name, 'in_component'));
  (f.fixVersions ?? []).slice(0, MAX_ITEMS).forEach((v, i) => add('version', /^\d+$/.test(String(v.id)) ? v.id : i, v.name, 'fix_version', { releaseDate: /^\d{4}-\d\d-\d\d$/.test(v.releaseDate ?? '') ? v.releaseDate : null }));
  if (ISSUE_KEY.test(f.parent?.key ?? '')) add('issue', f.parent.key, f.parent.fields?.summary ?? f.parent.key, 'child_of', { issueType: clean(f.parent.fields?.issuetype?.name) });
  for (const link of (f.issuelinks ?? []).slice(0, MAX_ITEMS)) {
    const other = link.outwardIssue ?? link.inwardIssue;
    if (!ISSUE_KEY.test(other?.key ?? '')) continue;
    add('issue', other.key, other.fields?.summary ?? other.key, clean(link.type?.[link.outwardIssue ? 'outward' : 'inward']) ?? 'linked', { status: clean(other.fields?.status?.name) });
  }
  if (f.assignee?.displayName) add('person', /^[A-Za-z0-9:_-]{1,128}$/.test(f.assignee.accountId ?? '') ? f.assignee.accountId : 'assignee', f.assignee.displayName, 'assigned_to');

  // Department suggestions, each with the evidence that caused it.
  const reasons = new Map();
  const note = (dept, because) => {
    if (!knownDepts.includes(dept)) return;
    if (!reasons.has(dept)) reasons.set(dept, []);
    if (reasons.get(dept).length < 3) reasons.get(dept).push(because);
  };
  const fields = [['summary', f.summary], ...(f.labels ?? []).map((l) => ['label', l]), ...(f.components ?? []).map((c) => ['component', c.name])];
  for (const [where, text] of fields) {
    const t = clean(text);
    if (!t || t === '[withheld]') continue;
    for (const r of RULES) {
      const m = t.match(r.re);
      if (m) note(r.dept, `${where} "${t}" mentions "${m[0].toLowerCase()}"`);
    }
  }
  if (/^(bug|defect)$/i.test(f.issuetype?.name ?? '')) { note('qa', 'issue type is Bug'); note('engineering', 'issue type is Bug'); }
  if (/^(story|task|epic|improvement|new feature)$/i.test(f.issuetype?.name ?? '')) note('engineering', `issue type is ${clean(f.issuetype.name)}`);
  if (/^(highest|high|blocker|critical)$/i.test(f.priority?.name ?? '')) note('support', `priority is ${clean(f.priority.name)}`);
  if ((f.fixVersions ?? []).length) note('product', `has fix version "${clean(f.fixVersions[0].name)}"`);
  if (f.parent?.key) note('product', `belongs to parent ${f.parent.key}`);
  const suggestedDepts = knownDepts.filter((d) => reasons.has(d)).map((dept) => ({ dept, because: reasons.get(dept) }));
  // A date Jira already holds for this work: the issue's own due date, else the soonest fix-version release date.
  const dates = [f.duedate, ...(f.fixVersions ?? []).map((v) => v.releaseDate)].filter((d) => /^\d{4}-\d\d-\d\d$/.test(d ?? '')).sort();
  const deadlineHint = dates.length ? { date: dates[0], from: f.duedate === dates[0] ? 'due date' : 'fix version release date' } : null;
  // Numeric ids for Teamwork Graph (an issue's ARI uses its id, not its key); the parent's for inherited goals.
  const issueId = /^\d{1,18}$/.test(String(issue?.id ?? '')) ? String(issue.id) : null;
  const parentId = /^\d{1,18}$/.test(String(f.parent?.id ?? '')) ? String(f.parent.id) : null;
  return { source: 'jira-issue', nodes, edges, suggestedDepts, deadlineHint, issueId, parentId };
}

/** @param {{ request: (method:string, path:string) => Promise<{status:number, json:() => Promise<any>}> }} deps */
export function createIssueContext({ request }) {
  return {
    /** The account ids of the issue's reporter and assignee. */
    async peopleOn(issueKey) {
      const res = await request('GET', `/rest/api/3/issue/${encodeURIComponent(issueKey)}?fields=assignee,reporter`);
      if (res.status < 200 || res.status >= 300) throw new Error(`Jira answered HTTP ${res.status}`);
      const f = (await res.json())?.fields ?? {};
      return [...new Set([f.reporter?.accountId, f.assignee?.accountId].filter((a) => /^[A-Za-z0-9:_-]{1,128}$/.test(a ?? '')))];
    },
    async forIssue(issueKey, { departments = [] } = {}) {
      try {
        const fields = 'summary,status,issuetype,priority,labels,components,fixVersions,parent,issuelinks,assignee,duedate';
        const res = await request('GET', `/rest/api/3/issue/${encodeURIComponent(issueKey)}?fields=${fields}`);
        if (res.status < 200 || res.status >= 300) return { source: 'unavailable', httpStatus: res.status, nodes: [], edges: [], suggestedDepts: [], deadlineHint: null, note: `Jira answered HTTP ${res.status}` };
        return contextFromIssue(issueKey, await res.json(), departments);
      } catch (e) {
        console.error(`ERROR issue context failed for ${issueKey}: ${e?.message ?? e}`);
        return { source: 'unavailable', nodes: [], edges: [], suggestedDepts: [], deadlineHint: null, note: 'Jira did not answer' };
      }
    },
  };
}
