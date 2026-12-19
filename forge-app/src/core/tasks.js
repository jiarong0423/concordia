/**
 * Turn a committed plan into follow-up tasks, one or more per department. Pure and deterministic:
 * same plan + same constraints -> same task ids, owners and due dates, so it can be replayed and tested.
 *
 * release_at is epoch minutes (the arbiter's unit). Owners are the people who approved for that
 * department in the handshake (plan.approvals), never someone guessed from a prompt.
 */
import { BUILT_IN_TASK_ROLES } from './policy.js';
import { checkName } from './checkLabels.js';
import { defaultDeptName } from './departments.js';
import { humanUtc } from './humanTime.js';

const MIN = 60_000;
const iso = (minutes) => new Date(minutes * MIN).toISOString();

/**
 * @param {object} plan   committed plan: release_at, review_hours, checks, approvals{dept->accountId}
 * @param {string[]} requiredDepts
 * @param {{dept:string, constraints:object[]}[]} constraintsByDept
 * @param {{ proposalId:string }} ctx
 * @returns {{ id:string, dept:string, kind:string, title:string, ownerAccountId:string|null, dueAt:string, status:'OPEN' }[]}
 */
export function buildTasks(plan, requiredDepts, constraintsByDept, { proposalId, signed = [], roles = BUILT_IN_TASK_ROLES }) {
  // In a sign-off chain an approval says that role's check is done, so nothing is asked of a role that has signed except
  // what comes after the decision (publish and record).
  const done = new Set(signed);
  const owner = (d) => plan.approvals?.[d] ?? null;
  const release = plan.release_at;
  const tasks = [];
  const add = (dept, kind, key, title, dueMin) =>
    tasks.push({ id: `${proposalId}:${dept}:${kind}${key ? `:${key}` : ''}`, dept, kind, title, ownerAccountId: owner(dept), dueAt: iso(dueMin), status: 'OPEN' });

  const checkOwner = new Map();
  for (const row of constraintsByDept ?? []) {
    for (const c of row.constraints ?? []) if (c.type === 'required_check' && !checkOwner.has(c.key)) checkOwner.set(c.key, row.dept);
  }
  for (const key of plan.checks ?? []) {
    const dept = checkOwner.get(key);
    if (dept && !done.has(dept)) add(dept, 'check', key, `Complete the ${checkName(key)} before the release`, release);
  }
  if ((plan.review_hours ?? 0) > 0) {
    const legal = (constraintsByDept ?? []).find((r) => (r.constraints ?? []).some((c) => c.type === 'review_duration'))?.dept;
    if (legal && !done.has(legal)) add(legal, 'review', '', `Finish the ${plan.review_hours}h review before the release`, release);
  }
  // The course team: after the last sign-off the PM publishes, outside Concordia, and records how it went.
  if ((requiredDepts ?? []).includes(roles.publisher)) add(roles.publisher, 'release', '', 'Publish the video, then record the result', release);
  const doing = new Set(tasks.map((t) => t.dept));
  for (const d of requiredDepts ?? []) {
    if (!doing.has(d) && !done.has(d)) add(d, 'prepare', '', `Be ready for the release at ${humanUtc(release * MIN)}`, release);
  }
  const eng = (requiredDepts ?? []).find((d) => d === roles.shipper);
  if (eng) add(eng, 'release', '', `Ship the release`, release);
  const mktRow = (constraintsByDept ?? []).find((r) => r.dept === roles.prep);
  const mktPrepConstraint = (mktRow?.constraints ?? []).find((c) => c.type === 'prep_after_release');
  let mktPrep = mktPrepConstraint?.prep_hours ?? mktPrepConstraint?.prepHours ?? 0;
  if (!mktPrep) {
    for (const row of constraintsByDept ?? []) {
      for (const c of row.constraints ?? []) {
        if (c.type === 'prep_after_release') {
          mktPrep = Math.max(mktPrep, c.prep_hours ?? c.prepHours ?? 0);
        }
      }
    }
  }
  if (!mktPrep && (plan?.prep_hours || plan?.prepHours)) {
    mktPrep = plan.prep_hours ?? plan.prepHours ?? 0;
  }
  if (mktPrep > 0) {
    const mktDept = (constraintsByDept ?? []).find((r) => (r.constraints ?? []).some((c) => c.type === 'prep_after_release'))?.dept
      ?? (requiredDepts ?? []).find((d) => d === roles.prep)
      ?? (requiredDepts ?? [])[0]
      ?? roles.prep;
    const taskTitle = mktDept === roles.prep ? `${roles.prepTitle} (${mktPrep} h)` : `Preparation after release (${mktPrep} h)`;
    tasks.push({
      id: `${proposalId}:${mktDept}:prep`,
      dept: mktDept,
      kind: 'prep',
      title: taskTitle,
      task: taskTitle,
      ownerAccountId: owner(mktDept),
      dueAt: iso(release + mktPrep * 60),
      status: 'OPEN',
    });
  }
  return tasks.sort((a, b) => a.dueAt.localeCompare(b.dueAt) || a.id.localeCompare(b.id));
}

/**
 * Placeholder for a person in comment text. The Jira adapter turns it into an ADF @mention, which Jira shows as the
 * person's display name, so the comment never prints a raw account id (it would be on screen in every demo).
 */
export const mentionToken = (accountId) => `{{mention:${accountId}}}`;
export const MENTION_RE = /\{\{mention:([^}\s]+)\}\}/g;

/** Plain-language text for a Jira comment (English only). People appear as mention placeholders, never as raw ids. */
export function describeCommitted(plan, tasks, explanation) {
  const lines = [`Concordia decision committed. Release: ${humanUtc(plan.release_at * MIN)}. ${explanation ?? ''}`.trim(), 'Follow-up tasks:'];
  for (const t of tasks) lines.push(`- [${defaultDeptName(t.dept)}] ${t.title} (due ${humanUtc(Date.parse(t.dueAt))}${t.ownerAccountId ? `, owner ${mentionToken(t.ownerAccountId)}` : ', owner not assigned'})`);
  // Teamwork Graph: the company goals this release supports (from the issue, or its parent).
  if (Array.isArray(plan.goals) && plan.goals.length) {
    lines.push(`Supports goal${plan.goals.length > 1 ? 's' : ''}: ${plan.goals.slice(0, 3).map((g) => `${g.name}${g.via === 'parent' ? ' (via the parent work item)' : ''}${/^\d{4}-\d\d-\d\d$/.test(g.dueDate ?? '') ? `, target ${g.dueDate}` : ''}`).join('; ')}`);
  }
  if (plan.deliverable?.label) {
    const d = plan.deliverable, link = d.url ? ` (${d.url})` : '';
    // "Approved" only when every approval was given for this version; otherwise say how many were, and that the rest came earlier.
    if (d.of == null) lines.push(`Deliverable version on file: ${d.label}${link}`);
    else if (d.approvedFor === d.of) lines.push(`Approved deliverable version: ${d.label}${link}`);
    else lines.push(`Deliverable version on file: ${d.label}${link}. ${d.approvedFor} of ${d.of} approvals were given for it; the others were given before a version was bound or for another one.`);
  }
  if (plan.sod_warning) {
    const conflicts = plan.approvals ? detectSod(plan.approvals).conflicts : [];
    if (conflicts.length) {
      for (const c of conflicts) lines.push(`Note: one person approved more than one step: ${mentionToken(c.accountId)} (${c.departments.map(defaultDeptName).join(', ')}).`);
    } else {
      lines.push('Note: one person approved more than one step (see Record).');
    }
  }
  return lines.join('\n');
}

/**
 * Detect Segregation of Duties (SoD) conflicts where a single account
 * approved for two or more different departments.
 *
 * @param {object|Array} input approvals map { [dept]: accountId } or array of signoff records
 * @returns {{ sod_warning: boolean, sod_notice: string|null, conflicts: Array<{ accountId: string, departments: string[] }> }}
 */
export function detectSod(input, partyWords = (t) => t) {
  const byAccount = new Map();
  if (Array.isArray(input)) {
    for (const s of input) {
      if (!s) continue;
      if (s.decision && s.decision !== 'ack') continue;
      const accountId = s.account_id ?? s.accountId;
      const dept = s.dept;
      if (!accountId || !dept || accountId === 'system') continue;
      if (!byAccount.has(accountId)) byAccount.set(accountId, new Set());
      byAccount.get(accountId).add(dept);
    }
  } else if (input && typeof input === 'object') {
    for (const [dept, accountId] of Object.entries(input)) {
      if (!accountId || !dept || accountId === 'system' || dept === 'override') continue;
      if (!byAccount.has(accountId)) byAccount.set(accountId, new Set());
      byAccount.get(accountId).add(dept);
    }
  }

  const conflicts = [];
  for (const [accountId, deptsSet] of byAccount.entries()) {
    if (deptsSet.size >= 2) {
      conflicts.push({
        accountId,
        departments: [...deptsSet].sort(),
      });
    }
  }

  conflicts.sort((a, b) => a.accountId.localeCompare(b.accountId));

  if (conflicts.length === 0) {
    return {
      sod_warning: false,
      sod_notice: null,
      conflicts: [],
    };
  }

  const notices = conflicts.map(
    (c) => `${partyWords('Multi-department self-approval detected: ')}${c.accountId} approved for [${c.departments.join(', ')}]`
  );

  return {
    sod_warning: true,
    sod_notice: notices.join('; '),
    conflicts,
  };
}
