/**
 * Named approvers (2026-12-01; the route spec is an internal note). An administrator may name who approves for a
 * department; then only that person, or their active stand-in, can make an approval count, and only in the panel.
 * Pure helpers: the settings keys, who may approve, and the approval receipt as read from the audit chain. A department
 * with nobody named behaves exactly as before.
 */
import { createHash } from 'node:crypto';

/** Settings keys (settings.k is VARCHAR(64)): 'apr:<dept>' = { ids }, 'aps:<request hash>:<dept>' = the last send. */
export const APPROVER_PREFIX = 'apr:';
/** Noted when a Jira site administrator sets a stand-in (accessDirectory.setByAdmin). Hashed: no account id in a key. */
export const standInAdminKey = (fromAccount) => `san:${createHash('sha256').update(String(fromAccount)).digest('hex').slice(0, 32)}`;
export const MAX_APPROVERS = 10;
export const approverKey = (dept) => `${APPROVER_PREFIX}${dept}`;
export const handoffPrefix = (proposalId) => `aps:${createHash('sha256').update(String(proposalId)).digest('hex').slice(0, 12)}:`;
export const handoffKey = (proposalId, dept) => `${handoffPrefix(proposalId)}${dept}`;

/** A route is { listed, approvers, standIns }: who was named, who of them can act now, and their active stand-ins. */
export const routePeople = (route) => [...new Set([...route.approvers, ...route.standIns])];
export const mayApprove = (route, accountId) => routePeople(route).includes(accountId);

/** Audit tools: an approval handed to its approver, and the receipt of an approval that took effect. */
export const SENT_TOOL = 'approval_sent';
export const RECEIPT_TOOL = 'approval_receipt';
export const receiptNote = (dept, planVersion, solutionId) => `${dept} approved plan version ${planVersion} (${solutionId})`;

/**
 * Receipts of one request, from its audit entries (nothing else is stored). The fields and their order are fixed, so the
 * record can be placed as it is into a document later. It is a system record: who approved which plan version, when,
 * and the record chain's hash of that entry.
 */
export function receiptsFrom(proposalId, events, currentPlanVersion = null) {
  return events.flatMap((e) => {
    const m = e.tool === RECEIPT_TOOL ? /^(\S+) approved plan version (\d+)/.exec(String(e.result)) : null;
    if (!m) return [];
    const planVersion = Number(m[2]);
    // A receipt for an older plan version belongs to an approval that was voided (send-back, new deliverable version, early move,
    // recalculation): it stays on record but is never exported as a valid approval.
    const voided = currentPlanVersion != null && planVersion !== Number(currentPlanVersion);
    return [{ proposal: proposalId, planVersion, department: m[1], approver: e.actor, approvedAt: new Date(e.at).toISOString(), recordHash: e.hash, ...(voided ? { voided: true } : {}) }];
  });
}

export const receiptText = (r, partyWords = (t) => t) => [
  'Approval receipt (system record)',
  `Request: ${r.proposal}`,
  `Plan version: ${r.planVersion}`,
  ...(r.voided ? ['Status: VOIDED (the plan changed after this approval; it does not count for the current plan)'] : []),
  `${partyWords('Department: ')}${r.department}`,
  `Approver: ${r.approver}`,
  `Approved at: ${r.approvedAt}`,
  `Record hash: ${r.recordHash}`,
].join('\n');
