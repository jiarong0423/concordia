/** The decision record: writing it, its hash chain and anchors, marks for what could not be written, and its report. One part of ConcordiaService (service.js puts the parts together); `this` is the service. */
import { States } from '../stateMachine.js';
import { checkName } from '../checkLabels.js';
import { receiptsFrom, SENT_TOOL, RECEIPT_TOOL } from '../approvers.js';
import { HOT_KEYS } from '../../adapters/hotStore.js';
import { verifyWithAnchors } from '../auditChain.js';
import * as S from '../schema.js';
import { ANCHOR_LOST, TYPED_SENDS, transitionStates, iso, ERASED, partyWords, SIGNED_VERSION_TOOL, auditResult, auditGapKey, GAP_HIDES_NO_WORK, shortId, NOT_A_PERSON, UNREAD } from './shared.js';

/** The Forge Realtime channel the panel subscribes to (static/ui/src/main.js); it only carries a change marker. */
export const REALTIME_CHANNEL = 'concordia-board';
// Changes made outside a panel (Rovo agents, MCP clients, the sweeper) have no issue context: they go out site-wide, still
// only as a change marker, and every open panel asks the server whether its own board changed (2026-11-09).
export const REALTIME_GLOBAL = 'concordia-changes';
/** Record entries whose loss hides no work on a request (the release gate may still skip it as withdrawn by its opener). */
export const GAP_UNREAD = 'unknown: an earlier mark could not be read';
/** Key-value key listing the proposals that have a gap mark in the key-value store (the board reads it once). */
export const GAP_INDEX_KEY = 'gapindex';
export const MAX_UNANCHORED = 50;
export const unanchoredOf = (was, hash) => { const all = [...(was?.unanchored ?? []), ...(hash ? [hash] : [])]; return all.length ? { unanchored: all.slice(0, MAX_UNANCHORED) } : {}; };
/**
 * A gap made only of missed pointers is closed once every entry they were for is still in the record (the hashes of the chain
 * are checked besides): one short write failure used to hold the release gate shut for good.
 */
export const gapExplained = (gap, events) => {
  const lost = new Set(gap?.unanchored ?? []);
  if (!gap?.count || !lost.size || lost.size !== gap.count || !(gap.tools ?? []).every((t) => t === ANCHOR_LOST)) return false;
  const have = new Set(events.map((e) => e.hash));
  return [...lost].every((h) => have.has(h));
};
/** A status change recorded this long before a submission was caused while that submission was being handled. */
export const SAME_SEND_MS = 120_000;
/**
 * Presentation of the decision record only: the stored entries, their order and their hashes are never touched.
 * One send is stored as two or three entries (the conditions, the form that sent them, the kept draft): they are shown as
 * one row. The conditions entry is written after the status change its own arrival caused, so the row is shown before it.
 * @returns {{ event: object, sentBy?: string, fromDraft?: boolean }[]}
 */
export function recordRows(events) {
  const rows = [];
  const outcome = (e) => String(e.result).split(' · ')[0];
  for (const e of events) {
    if (TYPED_SENDS.has(e.tool) || e.tool === 'submit_draft') {
      const prev = rows.findLast((r) => r.event.actor === e.actor && r.event.via === e.via);
      const fits = prev && prev.event.tool === 'submit_constraints' && prev.event.version === e.version && outcome(prev.event) === outcome(e);
      if (fits && TYPED_SENDS.has(e.tool) && !prev.sentBy) { prev.sentBy = e.tool; continue; }
      if (fits && e.tool === 'submit_draft' && prev.sentBy && !prev.fromDraft) { prev.fromDraft = true; continue; }
    }
    rows.push({ event: e });
  }
  for (let i = 0; i < rows.length; i++) {
    const sent = rows[i].event;
    if (sent.tool !== 'submit_constraints' || outcome(sent) !== 'ok') continue;
    let at = -1;
    for (let k = i - 1; k >= 0; k--) {
      const e = rows[k].event;
      if (e.tool === 'submit_constraints' && outcome(e) === 'ok') break;
      const t = e.tool === 'transition' ? transitionStates(e.result) : null;
      if (t?.to === States.COLLECTING) break;
      if (t?.from === States.COLLECTING && sent.at - e.at <= SAME_SEND_MS) { at = k; break; }
    }
    if (at >= 0) rows.splice(at, 0, ...rows.splice(i, 1));
  }
  return rows;
}
/** A request's state as the decision record says it. */
export const RECORD_STATE = Object.freeze({ COLLECTING: 'collecting requirements', ARBITRATED: 'plan calculated', PENDING_SIGNOFF: 'waiting for approval', COMMITTED: 'decided', REJECTED: 'rejected', ESCALATED: 'needs a person', SCOPE_PENDING: 'waiting for a team-change answer' });
/** Reasons Concordia writes itself on a status change; a reason a person typed is shown as written. */
export const SYSTEM_REASONS = Object.freeze({ 'constraint collection timed out': 'requirements were not all in on time', 'sign-off timed out': 'approvals were not all in on time' });
/** A stored status change ("A→B→C (round 2)", "A→B: reason") as one sentence. */
export function statusInWords(e) {
  const m = String(e.result).match(/^([A-Z_]+)(?:→[A-Z_]+)*→([A-Z_]+)(?:: ([\s\S]*)| \(([\s\S]*)\))?$/);
  if (!m) return `Status changed (${e.result})`;
  const why = m[3] ?? m[4];
  const reason = why && e.actor === 'system' ? SYSTEM_REASONS[why] ?? why : why;
  return `Status changed: ${RECORD_STATE[m[1]] ?? m[1]} → ${RECORD_STATE[m[2]] ?? m[2]}${reason ? ` (${reason})` : ''}`;
}
/** The stored short form of a department's conditions ("engineering: soft asap 72h") in words; other text is kept. */
export function conditionsInWords(note) {
  const at = note.indexOf(': ');
  if (at < 0) return note;
  const words = (part) => {
    const m = part.match(/^(hard|soft) (.+)$/);
    if (!m) return part;
    const soft = m[1] === 'soft';
    const rest = m[2];
    let x;
    let text = null;
    if ((x = rest.match(/^asap (\d+)h$/))) text = `as soon as possible within ${x[1]} h`;
    else if ((x = rest.match(/^review (\d*)-(\d*)h$/))) text = soft ? `review of ${x[2]} h` : `review of at least ${x[1]} h`;
    else if ((x = rest.match(/^aim (\d+)h before the deadline$/))) text = `aim for ${x[1]} h before the deadline`;
    else if ((x = rest.match(/^(\d+)h of prep after the release$/))) text = `${x[1]} h of preparation after the release`;
    else if (rest === 'release_window') text = 'release date window';
    return text === null ? part : `${text}${soft ? ' (preferred)' : ''}`;
  };
  // Checks are named together under one heading; separate requirements are separated by semicolons, so a list of names
  // never reads as a list of keys.
  const parts = note.slice(at + 2).split(', ');
  const checks = { hard: [], soft: [] };
  const out = [];
  for (const part of parts) {
    const m = part.match(/^(hard|soft) check ([a-z0-9_]+)$/);
    if (!m) { out.push(words(part)); continue; }
    if (!checks[m[1]].length) out.push({ kind: m[1] });
    checks[m[1]].push(checkName(m[2]));
  }
  const listed = (kind) => `${kind === 'soft' ? 'preferred ' : ''}${checks[kind].length > 1 ? 'checks' : 'check'}: ${checks[kind].join(', ')}`;
  return `${note.slice(0, at)}: ${out.map((x) => (typeof x === 'string' ? x : listed(x.kind))).join('; ')}`;
}

export class Audit {
  getAuditTrail(caller, raw) {
    return this._run('get_audit_trail', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      const { proposalId } = S.parseProposalRef(raw);
      const p = await this._load(proposalId);
      await this._requireViewer(p, accountId);
      const events = await this._repo.listAudit(p.id);
      const chain = await this._chainStatus(p.id, events, { issueKey: p.issueKey });
      const shown = await this._deref(events);
      const receipts = receiptsFrom(p.id, shown, (await this._repo.getLatestArbitration(p.id))?.version ?? null);
      return { proposalId: p.id, chain, events: shown.map((e) => ({ ...e, at: iso(e.at) })), ...(receipts.length ? { receipts } : {}) };
    });
  }

  async _auditReport(p, events, names) {
    const who = (id) => (id === ERASED ? 'Former user' : names[id] ?? id);
    const nm = (d) => this._reg.get(d)?.name ?? d;
    // Department keys become names, only where Concordia wrote them: what people wrote (a reason, a question, a title) stays.
    const dd = (txt) => txt.replace(new RegExp(`\\b(${this._reg.keys.join('|')})\\b`, 'g'), (d) => nm(d));
    // A storeview change ("add support; move pen_test from security to qa — why") with names; the reason stays as written.
    const teamWords = (stored) => { const [head, ...why] = String(stored).replace(/^rev \d+: /, '').split(' — '); return `${dd(head.replace(/\bmove (\w+) from\b/g, (_, c) => `move ${checkName(c)} from`))}${why.length ? ` — ${why.join(' — ')}` : ''}`; };
    // A refused call is shown in words; the code stays in the stored entry.
    const REFUSED_WORDS = { E_STATE_INVALID: 'not possible at this step', E_VERSION_CONFLICT: 'the page was out of date', E_SCHEMA: 'what was entered was not valid', E_FORBIDDEN: 'this person may not do it', E_NOT_FOUND: 'it was not found' };
    const TOOL = { create_proposal: 'Opened the request', ready_for_review: 'Answered the send-back', submit_constraints: 'Sent requirements', submit_release_window: 'Submitted timing', submit_required_checks: 'Submitted required checks', submit_review_requirement: 'Submitted a review requirement', submit_draft: 'Sent a kept draft', sign_off: 'Answered the plan', draft_signoff: 'Drafted an approval', ask_department: 'Asked a question', answer_request: 'Answered a question', request_escalation: 'Asked a person to decide', resolve_escalation: 'A person decided', propose_scope: 'Proposed a team change', scope_propose: 'Team change waiting for answers', ack_scope: 'Answered a team change', attach_evidence: 'Attached evidence', run_arbitration: 'Asked for a plan', suggest_conditions: 'Suggested requirements', sod_warning: 'One person, two steps', ai_score: 'AI record updated', deadline_passed: 'Due date already passed', scope_ack: 'Answered a team change', scope_recovered: 'Team-change question recovered', replanned: 'Plan recalculated', replan_deferred: 'Recalculation postponed', confirm_wait: 'Waiting for a person', adopt_suggestion: 'Used a suggestion as a draft', dismiss_suggestion: 'Dismissed a suggestion', seed_sample_suggestions: 'Added the sample suggestions', send_reminder: 'Sent a reminder', keep_requirements: 'Kept the requirements on file', settle_open_point: 'Marked a point raised in a comment', record_result: 'Recorded the release result', approval_sent: 'Sent for approval', approval_receipt: 'Approval receipt', turn_dispatched: 'Told the role whose turn it is', acknowledge_turn: 'Marked the turn as received', set_role_progress: 'Entered progress', leave_noted: 'Noted leave', leave_removed: 'Removed leave', deputy_named: 'Named the PM deputy', deputy_removed: 'Removed the PM deputy', proxy_signature: 'Signed for someone else', proxy_send_back: 'Sent back for someone else', take_seat: 'Assistant joined a role', open_meeting: 'Opened a meeting', speak_in_meeting: 'Spoke in a meeting', chair_meeting: 'Ended a round of a meeting', run_chair: 'The chair prepared the meeting', steer_meeting: 'Changed how the meeting runs', send_my_assistant: 'Sent an assistant to speak for a role', get_meeting: 'Looked at a meeting', close_meeting: 'Closed a meeting', finish_step: 'Ticked off a step', set_review_rules: 'Changed the review rules', leave_seat: 'Assistant left a role', agent_seat_vacated: 'Assistant removed', set_deliverable_version: 'Updated deliverable version', set_step_milestones: 'Set step target dates', reschedule_earlier: 'Moved release earlier', signed_version: 'Approved deliverable version' };
    const rows = (keys) => String(keys).split(',').map((k) => this._policy.knownSupply(k)?.label ?? nm(k)).join(', ');
    return recordRows(events).map(({ event: e, sentBy, fromDraft }) => {
      let what;
      const [okPart, ...rest] = String(e.result).split(' · ');
      let note = rest.join(' · ');
      if (e.tool === 'submit_constraints') note = conditionsInWords(note);
      // A random id can hold a digit run that the personal-data filter masked when the entry was written: the rest goes too.
      note = note.replace(/\bsuggestion sug_(?:[0-9a-f]|\[REDACTED:pii\])+/g, 'a suggestion');
      // One send is one row, named after what the person pressed.
      const label = sentBy ? `${TOOL[sentBy]}${fromDraft ? ' from a kept draft' : ''}` : TOOL[e.tool] ?? e.tool.replaceAll('_', ' ');
      if (e.tool === 'transition') what = statusInWords(e);
      else if (e.tool === 'reminder') what = 'A reminder was sent';
      else if (e.tool === SENT_TOOL) {
        what = `${label} — ${String(e.result)
          .replace(/^(\S+) plan version/, (_, d) => `${nm(d)}, plan version`)
          .replace(/(sent to |kept for )([^(]+?)( \(|$)/, (_, lead, ids, tail) => `${lead}${ids.split(', ').map(who).join(', ')}${tail}`)}`;
      } else if (e.tool === RECEIPT_TOOL) what = `${label} — ${String(e.result).replace(/^(\S+) approved/, (_, d) => `${nm(d)} approved`).replace(/ \([^()]*\)$/, '')}`;
      else if (e.tool === 'arbitration_recovered') what = 'The plan record was rebuilt from the stored requirements';
      else if (e.tool === 'jira_side_effect') what = `A Jira update did not go through (${e.result})`;
      else if (e.tool === 'scope_apply') what = `${partyWords(this._reg, 'Departments changed')}: ${teamWords(e.result)}`;
      else if (e.tool === 'scope_propose') what = `${label} — ${teamWords(e.result)}`;
      else if (e.tool === 'scope_rejected' || e.tool === 'scope_expired') what = `Team change ${e.tool === 'scope_expired' ? 'expired' : 'refused'} — ${String(e.result).replace(/^rev \d+: /, '')}`;
      else if (e.tool === 'scope_ack') what = `${label} — ${String(e.result).replace(/^(\w+) (ack|reject)\b/, (_, d, a) => `${nm(d)} ${a === 'ack' ? 'accepted' : 'refused'}`)}`;
      else if (e.tool === 'replanned') what = `${label} — ${String(e.result).replace(/; now [\w.:-]+$/, '')}`;
      else if (e.tool === 'confirm_wait') what = `${label} — ${String(e.result).replace(/^(waiting for a person to confirm:? )([a-z, ]+?)(?=:|$)/, (_, lead, depts) => `${lead}${dd(depts)}`)}`;
      else if (e.tool === 'turn_dispatched') what = `${TOOL.turn_dispatched} — ${String(e.result).replace(/^step (\d+) (\w+)/, (_, n, d) => `step ${n}, ${nm(d)}`)}`;
      else if (e.tool === 'acknowledge_turn' && okPart === 'ok') what = `${TOOL.acknowledge_turn}${note ? ` — ${nm(note)}` : ''}`;
      else if (e.tool === 'sod_warning') {
        const plain = dd(String(e.result).replace(/^Multi-(?:department|role) self-approval detected:\s*/, '').replace(/\[([^\]]*)\]/g, '($1)'));
        what = `Note: one person approved more than one step — ${Object.keys(names).reduce((t, id) => t.split(id).join(who(id)), plain)}`;
      }
      else if (e.tool === 'speak_in_meeting' && okPart === 'ok') what = `${label} — ${note.replace(/^(meeting \d+, )(\S+)/, (_, lead, d) => `${lead}${nm(d)}`)}`;
      else if (e.tool === 'chair_meeting' && okPart === 'ok') what = `${label} — ${note.replace(/(summary by )(\S+)$/, (_, lead, d) => `${lead}${nm(d)}`)}`;
      else if (e.tool === 'leave_noted') what = `${label} — ${String(e.result).replace(/^(\S+) /, (_, keys) => `${rows(keys)}: `)}`;
      else if (e.tool === 'leave_removed') what = `${label} — ${rows(e.result)}`;
      else if (e.tool === 'agent_seat_vacated') {
        what = `${label} — ${String(e.result).replace(/^(\S+) /, (_, k) => `${rows(k)} `)}`;
      }
      else if (e.tool === 'deputy_named') what = `${label} — ${who(String(e.result))}`;
      else if (e.tool === 'deputy_removed') { const m = /^removed (\S+)$/.exec(String(e.result)); what = m ? `${label} — ${who(m[1])}` : label; }
      else if (e.tool === SIGNED_VERSION_TOOL) what = `${label} — ${String(e.result).replace(/^(\S+) /, (_, d) => `${d === 'override' ? 'Decision-maker override' : nm(d)}: `)}`;
      else if (e.tool === 'proxy_signature' || e.tool === 'proxy_send_back') {
        const verb = e.tool === 'proxy_signature' ? 'Signed' : 'Sent back';
        const m = String(e.result).match(/^(\w+) deputy (\S+) to (\S+); leave noted by (\S+); deputy named by (\S+)$/);
        what = m ? `${verb} as the PM’s deputy — ${nm(m[1])} (PM leave ${m[2]} to ${m[3]}, noted by ${who(m[4])}; deputy named by ${who(m[5])})`
          : `${verb} as the named stand-in — ${nm(String(e.result).split(' ')[0])}`;
      }
      else if (e.tool === 'ai_score') {
        what = `${TOOL.ai_score} — ${String(e.result)
          .replace(/\b(\w+)\/(release_window|required_checks|review_requirement)\b/, (_, d, k) => `${nm(d)} ${k.replaceAll('_', ' ')}`)
          .replace(/ · (L[0-2](?:→L[0-2])?) · used (\d+)\/(\d+)/, ' · level $1 · used $2 of $3')}`;
      } else if (okPart === 'ok') what = `${label}${note ? ` — ${note}` : ''}`;
      // A failed call is stored as its error code (E_…). Anything else is an event Concordia recorded in its own words
      // (score changes, re-planning, scope steps): shown as it happened, never as a refusal.
      else if (/^E[A-Z0-9_]*$/.test(okPart)) what = `${label}: not accepted (${REFUSED_WORDS[okPart] ?? 'it was not possible'})`;
      else what = `${label} — ${e.result}`;
      if (note && (okPart === 'ok' || /^E[A-Z0-9_]*$/.test(okPart))) {
        // Only the structured part of the note is reworded.
        const dash = what.indexOf(' — ');
        const prefix = what.slice(0, dash + 3);
        const n2 = what.slice(dash + 3);
        let x;
        if (okPart === 'ok' && e.tool === 'sign_off' && (x = note.match(/^([a-z][a-z0-9_]*) (ack|reject)(?:: ([\s\S]*?))?( \(draft\))?$/))) {
          const [, d, answer, reason, draft] = x;
          const head = draft ? `Drafted ${answer === 'ack' ? 'an approval' : 'a rejection'}` : answer === 'ack' ? 'Approved the plan' : 'Sent the plan back';
          what = `${head} — ${nm(d)}${reason ? `: ${reason}` : ''}${draft ? ' (a person still confirms)' : ''}`;
        } else if (okPart === 'ok' && e.tool === 'resolve_escalation' && (x = note.match(/^(approve|reopen|reject)(?=:|$)/))) {
          what = `${prefix}${{ approve: 'approved over the plan', reopen: 're-opened', reject: 'rejected' }[x[1]]}${note.slice(x[1].length)}`;
        } else if (e.tool === 'create_proposal') {
          const k = n2.lastIndexOf('" for ');
          what = k >= 0 ? `${prefix}${n2.slice(0, k + 6)}${dd(n2.slice(k + 6)).split(/\s*,\s*/).join(', ')}` : what;
        } else if (okPart === 'ok' && e.tool === 'set_role_progress' && (x = note.match(/^(\w+) ([\s\S]*)$/))) {
          what = `${prefix}${rows(x[1])}: ${x[2]}`;
        } else if (e.tool === 'attach_evidence') {
          what = `${prefix}${n2.replace(/^(\w+) for (\w+):/, (_, d, check) => `${nm(d)} for ${checkName(check)}:`)}`;
        } else if (e.tool === 'suggest_conditions') {
          what = `${prefix}${n2.replace(/^suggested for (\w+) \((\w+)\)/, (_, d, k) => `for ${nm(d)} (${k.replaceAll('_', ' ')})`)}`;
        } else if (dash >= 0) { const c = n2.indexOf(': '); what = `${prefix}${c >= 0 ? `${dd(n2.slice(0, c))}${n2.slice(c)}` : dd(n2)}`; }
      }
      return { at: iso(e.at), who: e.actor === 'system' ? 'Concordia (automatic)' : who(e.actor), via: e.via, what };
    });
  }

  getAuditReport(caller, raw) {
    return this._run('get_audit_report', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      const { proposalId } = S.parseProposalRef(raw);
      const p = await this._load(proposalId);
      await this._requireViewer(p, accountId);
      return this._buildReport(p);
    });
  }

  async _buildReport(p) {
    const events = await this._repo.listAudit(p.id);
    const evidence = await this._repo.listEvidence(p.id);
    const shown = await this._deref(events); // people for reading; the chain is checked on the stored entries
    const sentTo = shown.filter((e) => e.tool === SENT_TOOL).flatMap((e) => String(e.result).match(/(?:sent to |kept for )([^(]+?)(?: \(|$)/)?.[1]?.split(', ') ?? []);
    const namedIn = shown.flatMap((e) => (e.tool === 'deputy_named' ? [String(e.result)] : e.tool === 'deputy_removed' ? [String(e.result).replace(/^removed /, '')] : (e.tool === 'proxy_signature' || e.tool === 'proxy_send_back') ? [...String(e.result).matchAll(/ by ([^;\s]+)/g)].map((m) => m[1]) : []));
    const names = await this._names([...shown.map((e) => e.actor), ...evidence.map((e) => e.addedBy), ...sentTo, ...namedIn]);
    const chain = await this._chainStatus(p.id, events, { issueKey: p.issueKey });
    const receipts = receiptsFrom(p.id, shown, (await this._repo.getLatestArbitration(p.id))?.version ?? null).map((r) => ({ ...r, department: this._deptNames([r.department]), approver: r.approver === ERASED ? 'Former user' : names[r.approver] ?? r.approver }));
    const entries = await this._auditReport(p, shown, names);
    const ev = evidence.map((e) => ({ check: e.check, dept: e.dept, url: e.url, note: e.note, addedBy: names[e.addedBy] ?? e.addedBy, addedAt: iso(e.addedAt) }));
    const text = [
      `# Concordia decision record — ${p.title}`,
      `Issue: ${p.issueKey}   Request: ${p.id}   Status: ${RECORD_STATE[p.state] ?? p.state}   Round: ${p.round}`,
      `Audit chain: ${chain.valid ? 'intact' : `NOT INTACT (${chain.reason ?? `broken at entry ${chain.brokenAt + 1}`})`}, ${chain.length} entries, head ${chain.head}`,
      '',
      '## Timeline',
      ...entries.map((x) => `- ${x.at} · ${x.who}${x.via && x.via !== 'system' ? ` (${x.via})` : ''} · ${x.what}`),
      '',
      '## Evidence',
      ...(ev.length ? ev.map((x) => `- ${checkName(x.check)} (${this._deptNames([x.dept])}) · ${x.url}${x.note ? ` · ${x.note}` : ''} · added by ${x.addedBy} at ${x.addedAt}`) : ['- none attached']),
      '',
      ...(receipts.length ? ['## Approval receipts', '', ...receipts.flatMap((r) => [this._receiptText(r), ''])] : []),
    ].join('\n');
    // A cell that starts like a formula is prefixed, so a spreadsheet shows it as text.
    const q = (v) => `"${String(v ?? '').replace(/^[=+\-@\t\r]/, "'$&").replaceAll('"', '""')}"`;
    const csv = ['when,who,channel,what', ...entries.map((x) => [x.at, x.who, x.via, x.what].map(q).join(','))].join('\n');
    return { proposalId: p.id, issueKey: p.issueKey, title: p.title, state: p.state, chain, entries, evidence: ev, ...(receipts.length ? { receipts } : {}), export: { filename: `concordia-${p.issueKey}-${p.id.slice(0, 12)}.md`, markdown: text, csv, ...(receipts.length ? { receipts: receipts.map((r) => this._receiptText(r)) } : {}) } };
  }

  /**
   * Write the call's own record entry now, before the status changes it causes, so the record reads cause then effect.
   * `_run` then does not write it a second time.
   */
  async _auditFirst(proposalId, caller, tool, raw, version) {
    // Strict: an action whose own record entry cannot be written does not happen (five approvals and
    // a commit with no entry at all, and the chain check still said valid).
    await this._auditWrite(proposalId, caller, tool, auditResult(tool, raw, null), version);
    if (raw && typeof raw === 'object') this._auditedEarly.add(raw);
  }

  /** Best effort: a failure is logged and marks the proposal's record as incomplete (chain check and gate see it). */
  async _audit(proposalId, caller, tool, result, version = null, ids = [], { harmless = false } = {}) {
    try {
      await this._auditWrite(proposalId, caller, tool, result, version, ids);
    } catch (e) {
      console.error(`ERROR audit append failed for ${tool}: ${e?.message ?? e}`);
      if (proposalId && harmless) console.error(`ERROR ${tool} on ${proposalId} failed before it changed anything and could not be recorded either`);
      else if (proposalId) await this._markGap(proposalId, tool);
    }
  }

  /** Marks a proposal's record as incomplete (the chain check and the release gate read the mark). Never throws. */
  async _markGap(proposalId, tool, lost = null) {
    try {
      // A mark that cannot be read is not overwritten as if there were none: the new one says an earlier one may be lost,
      // which no withdrawal can explain away (a read failure replaced an earlier mark).
      let gap = null;
      let unread = false;
      try { gap = await this._repo.getSetting(auditGapKey(proposalId)); } catch { unread = true; }
      const base = gap ?? { count: 0, first: this._clock(), tools: [] };
      const tools = [...new Set([...(base.tools ?? []), tool, ...(unread ? [GAP_UNREAD] : [])])];
      await this._repo.setSetting(auditGapKey(proposalId), { count: (base.count ?? 0) + 1, first: base.first, last: this._clock(), tools: tools.slice(0, 20), ...unanchoredOf(base, lost) }, 'system', this._clock());
    } catch (e2) {
      console.error(`ERROR audit gap could not be marked for ${proposalId}: ${e2?.message ?? e2}`);
      // The database is down: the mark goes to the key-value store instead, which the release gate also reads (fault
      // test). A gap that hides no work has its own key, so it can never replace one that may hide work.
      // An earlier mark under the same key is added to, not replaced, and the proposal is listed in
      // one index key so the board can show the mark with a single read.
      if (this._hot) {
        const key = `${GAP_HIDES_NO_WORK.has(tool) ? 'gapx' : 'gap'}:${shortId(proposalId)}`;
        const was = await this._hot.get(key);
        await this._hot.set(key, { count: (was?.count ?? 0) + 1, tools: [...new Set([...(was?.tools ?? []), tool])].slice(0, 20), at: this._clock(), ...unanchoredOf(was, lost) });
        const index = (await this._hot.get(GAP_INDEX_KEY)) ?? [];
        if (Array.isArray(index) && !index.includes(shortId(proposalId))) await this._hot.set(GAP_INDEX_KEY, [...index, shortId(proposalId)].slice(-500));
        await this._markChanged('gap'); // cached boards are read again, so the badge shows the mark
      }
      // The third place: the Jira issue itself, so a mark survives the database and the key-value store failing together
      //. The issue key is the one this instance remembered when
      // it loaded the proposal, because the database cannot be asked now.
      const issueKey = this._issueOf?.get(proposalId);
      if (issueKey && this._jira.gapMark) {
        try {
          let was = null;
          try { was = this._jira.readGapMark ? await this._jira.readGapMark(issueKey, proposalId) : null; } catch { was = { count: 0, tools: [GAP_UNREAD] }; }
          await this._jira.gapMark(issueKey, proposalId, { count: (was?.count ?? 0) + 1, tools: [...new Set([...(was?.tools ?? []), tool])].slice(0, 20), at: this._clock(), ...unanchoredOf(was, lost) });
        } catch (e3) {
          console.error(`ERROR audit gap could not be marked on the Jira issue either for ${proposalId}: ${e3?.message ?? e3}`);
        }
      } else {
        console.error(`ERROR audit gap for ${proposalId} has no Jira fallback (issue key not known to this instance)`);
      }
    }
  }

  /**
   * Adds the key-value store's gap marks to the board's batched settings, so the panel's record badge shows a mark the
   * database could not take. One read of the index; the marks only for proposals listed in it.
   * Display only: a key-value read that fails is logged and the badge shows what the database holds. The release gate
   * reads every mark itself, strictly, and closes on a failed read.
   */
  async _withKvGaps(settings, proposals) {
    if (!this._hot || !settings?.set) return settings;
    const index = await this._hot.get(GAP_INDEX_KEY);
    if (!Array.isArray(index) || !index.length) return settings;
    for (const p of proposals) {
      if (!index.includes(shortId(p.id))) continue;
      const marks = [settings.get(auditGapKey(p.id))];
      for (const k of ['gap', 'gapx']) marks.push(await this._hot.get(`${k}:${shortId(p.id)}`));
      const found = marks.filter((m) => m && (m.count ?? 0) > 0);
      if (found.length) settings.set(auditGapKey(p.id), { count: found.reduce((n, m) => n + (m.count ?? 0), 0), tools: [...new Set(found.flatMap((m) => (Array.isArray(m.tools) && m.tools.length ? m.tools : [GAP_UNREAD])))], unanchored: found.flatMap((m) => m.unanchored ?? []) });
    }
    return settings;
  }

  /**
   * Every gap mark of a proposal, from the database and the key-value store together. Strict: a read that fails throws,
   * so the caller closes rather than reading "no gap" (the key-value read failed open).
   */
  async _readGap(proposalId, issueKey = null, { jiraStrict = true } = {}) {
    const marks = [await this._repo.getSetting(auditGapKey(proposalId))];
    if (this._hot) for (const k of ['gap', 'gapx']) marks.push(await this._hot.read(`${k}:${shortId(proposalId)}`));
    // The mark on the Jira issue (the third place) is read too; a failed read throws like the others.
    // The audit view passes jiraStrict: false, so Jira being down does not make every record look broken there; the gate
    // never does.
    if (issueKey && this._jira.readGapMark) {
      marks.push(jiraStrict ? await this._jira.readGapMark(issueKey, proposalId) : await this._jira.readGapMark(issueKey, proposalId).catch((e) => { console.error(`ERROR Jira gap mark read failed: ${e?.message ?? e}`); return null; }));
    }
    const found = marks.filter((m) => m && (m.count ?? 0) > 0);
    if (!found.length) return null;
    return { count: found.reduce((n, m) => n + (m.count ?? 0), 0), tools: [...new Set(found.flatMap((m) => (Array.isArray(m.tools) && m.tools.length ? m.tools : [GAP_UNREAD])))], unanchored: found.flatMap((m) => m.unanchored ?? []) };
  }

  /** Writes one record entry; throws when the entry itself is not written. What follows it (anchors, markers) never throws. */
  async _auditWrite(proposalId, caller, tool, result, version = null, ids = []) {
    {
      const at = this._clock();
      // Personal data: the entry stores a random reference per person, never the account id, so erasing a closed
      // account (deleting its reference) does not change any hashed entry. Ids the text mentions are swapped too.
      const actorId = caller?.accountId ?? 'unknown';
      const actor = await this._refFor(actorId);
      let text = String(result ?? '');
      for (const id of new Set([actorId, ...ids].filter((x) => typeof x === 'string' && x && !NOT_A_PERSON.has(x)))) {
        if (text.includes(id)) text = text.split(id).join(`@${await this._refFor(id)}`);
      }
      result = text;
      const done = await this._repo.appendAudit({
        id: this._newId('evt'),
        proposalId,
        at,
        actor,
        via: caller?.via ?? 'unknown',
        tool,
        result,
        version,
      });
      try {
      await this._anchor(proposalId, done, tool, result, at);
      // Every audited change moves the site's change marker, so pollers and the sweeper know SQL is worth reading again.
      this._boardCache?.clear(); // this instance at once, even when the shared marker below cannot be written
      if (this._hot) await this._hot.set(HOT_KEYS.change, done?.id ?? `${at}`);
      // A change made from the panel is pushed at once to the other panels open on the same issue (Forge Realtime scopes
      // a channel to the module and issue the call came from). Only a marker is sent, never content; they then ask the
      // server as usual. Changes made by agents, MCP clients or the sweeper go out on the site-wide channel instead.
      if (this._realtime && caller?.channel === 'ui') await this._realtime.publish(REALTIME_CHANNEL, { change: done?.id ?? `${at}` });
      else if (this._realtime?.publishGlobal) await this._realtime.publishGlobal(REALTIME_GLOBAL, { change: done?.id ?? `${at}` });
      } catch (e) {
        console.error(`ERROR after the record entry for ${tool}: ${e?.message ?? e}`);
      }
    }
  }

  /**
   * Remember the newest chain entry so cutting off the end, or rewriting and re-hashing the chain, is detected.
   * Local anchor on every append (one small write); external anchor on the Jira issue when the decision reaches an end state.
   */
  async _anchor(proposalId, done, tool, result, at) {
    if (!done?.id) return;
    const a = { eventId: done.id, hash: done.hash, at };
    try {
      await this._repo.setSetting(`anchor:${proposalId ?? '_global'}`, a, 'system', at);
    } catch (e) {
      // The anchor now lags: entries after it could be cut off unseen. The record is marked incomplete instead, so the
      // chain check and the release gate say so.
      console.error(`ERROR local audit anchor failed: ${e?.message ?? e}`);
      if (proposalId) await this._markGap(proposalId, ANCHOR_LOST, done.hash);
    }
    if (proposalId && tool === 'transition' && /(COMMITTED|REJECTED|ESCALATED)/.test(String(result))) await this._externalAnchor(proposalId, a);
  }

  /** Put the newest chain entry on the Jira issue, so it is kept outside Concordia's own database. */
  async _externalAnchor(proposalId, a = null) {
    const p = await this._repo.getProposal(proposalId).catch(() => null);
    if (!p) return;
    const anchor = a ?? (await this._repo.getSetting(`anchor:${proposalId}`).catch(() => null));
    if (anchor) await this._sideEffect(proposalId, () => this._jira.anchor?.(p.issueKey, proposalId, anchor));
  }

  async _cacheChain(proposalId, key, chain) {
    if (key) this._chainCache.set(proposalId, { key, chain, at: this._clock() });
    return chain;
  }

  /** Chain check including anchors. `external` adds the anchor stored on the Jira issue (one extra Jira call; audit view only). */
  async _chainStatus(proposalId, events, { anchors, issueKey = null, gate = false } = {}) {
    const list = [];
    // An anchor that cannot be read proves nothing: the record is shown as not checked rather than whole (a failed anchor or board settings read showed a cut-off record as complete).
    const unchecked = (why) => ({ ...verifyWithAnchors(events, list), valid: false, reason: why });
    if (anchors?.[UNREAD]) return unchecked('the record could not be checked just now (its anchor could not be read); try again');
    try {
      const local = anchors ? anchors.get(`anchor:${proposalId}`) : await this._repo.getSetting(`anchor:${proposalId}`);
      if (local) list.push({ ...local, source: 'local' });
    } catch (e) {
      console.error(`ERROR anchor read failed: ${e?.message ?? e}`);
      return unchecked('the record could not be checked just now (its anchor could not be read); try again');
    }
    if (issueKey && this._jira.readAnchor) {
      try {
        const ext = await this._jira.readAnchor(issueKey, proposalId);
        if (ext) list.push({ ...ext, source: 'Jira issue' });
      } catch (e) {
        console.error(`ERROR external anchor read failed: ${e?.message ?? e}`);
      }
    }
    // Entries that could not be written leave no hole the hashes can show: the gap marker says so.
    let gap = null;
    if (proposalId) {
      // The board passes its batched settings (anchors and gap markers in one read); the release gate reads the store itself.
      try { gap = anchors ? anchors.get(auditGapKey(proposalId)) : (await this._readGap(proposalId, issueKey, { jiraStrict: gate })); } catch (e) { console.error(`ERROR audit gap read failed: ${e?.message ?? e}`); gap = { count: 1, tools: ['unknown: the check could not be read'] }; }
    }
    if (gap?.count && !gapExplained(gap, events)) {
      const v = verifyWithAnchors(events, list);
      return { ...v, valid: false, reason: v.valid ? `${gap.count} record entr${gap.count === 1 ? 'y' : 'ies'} could not be written (${(gap.tools ?? []).join(', ')})` : v.reason, missing: gap.count };
    }
    return verifyWithAnchors(events, list);
  }
}
