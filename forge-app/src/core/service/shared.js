/** Settings keys, limits, word lists and small pure functions that more than one part of the service uses. Nothing here reads or writes a store. */
import { speaksOfRoles } from '../policy.js';
import { DEFAULT_DEPARTMENTS } from '../departments.js';
import { Codes, ConcordiaError } from '../errors.js';
import { States } from '../stateMachine.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { admitFreeText } from '../admission.js';
import { resultLabel, RESULT_NOTE_MAX } from '../outcomes.js';
import * as T from '../typedActions.js';

/** A name or a sentence a person wrote stands in quotation marks in every sentence composed here. */
export const QUOTED = /(“[^”]*”|"[^"]*")/;
export const asRoles = (text) => text.replace(/\bdepartment(s?)\b/g, 'role$1').replace(/\bDepartment(s?)\b/g, 'Role$1');
/** What this team calls its parties: a course team has roles, a software team departments. Quoted text stays as written. */
export const partyWords = (reg, text) => (speaksOfRoles(reg) ? String(text).split(QUOTED).map((part, i) => (i % 2 ? part : asRoles(part))).join('') : String(text));
export const DEFAULT_CONFIG = Object.freeze({
  checks: [
    { key: 'key_rotation', duration_hours: 2 },
    { key: 'gdpr_impact_review', duration_hours: 2 },
    { key: 'dpia', duration_hours: 8 },
    { key: 'pen_test', duration_hours: 24 },
    { key: 'backup_verification', duration_hours: 2 },
    { key: 'dependency_scan', duration_hours: 1 },
    { key: 'secret_leak_check', duration_hours: 1 },
    // Business checks (2026-11-09): what Marketing, Product and Support need before a launch, not only engineering gates.
    { key: 'brand_review', duration_hours: 4 },
    { key: 'pricing_approval', duration_hours: 4 },
    { key: 'launch_announcement', duration_hours: 2 },
    { key: 'support_readiness', duration_hours: 4 },
  ],
  reviewOptionsHours: [4, 24, 72],
  slotStepHours: 2,
  slotHorizonHours: 96,
  /** When a department gives a hard latest date beyond the default horizon, plans may go up to it, but never past this. */
  maxHorizonHours: 60 * 24,
  /**
   * How many releases each department can work on at once, across all of the site's decisions (W1). Empty = unlimited,
   * which keeps every decision independent (the behaviour before W1). Example: { legal: 1, marketing: 1 }.
   */
  departmentCapacity: {},
  /** Departments, their weights and human-confirmation needs come from the registry (departments.js). */
  departments: DEFAULT_DEPARTMENTS,
  roundLimit: 3,
  scopeLimit: 3,
  scopeMinutes: 15,
  collectMinutes: 30,
  signoffMinutes: 15,
  minReplanSignoffMinutes: 30,
});
export const MINUTE = 60_000;
// A yes/no input from the panel, Rovo or MCP: tool gateways may send a boolean or the string "true"; both mean yes.
export const flagOn = (v) => v === true || v === 'true';
/** A field as text. An object is refused: String({ toString: 'x' }) throws, and the caller saw "internal error" (attack matrix 2026-12-16). */
export const asText = (v, field) => {
  if (v === undefined || v === null) return '';
  if (typeof v === 'object' || typeof v === 'function') throw new ConcordiaError(Codes.SCHEMA, `\`${field}\` must be text`);
  return String(v);
};
export const READ_TOOLS = new Set(['get_board', 'get_arbitration_status', 'list_pending_requests', 'list_requests', 'get_scope', 'get_audit_trail', 'who_am_i', 'get_proposal_context', 'get_issue_context', 'get_audit_report', 'list_upcoming', 'get_progress', 'get_blockers', 'get_history', 'what_if', 'list_check_catalogue', 'list_members', 'search_users', 'get_board_version', 'get_seats', 'get_meeting', 'preview_reschedule_earlier', 'save_draft', 'get_drafts', 'discard_draft', 'get_usage']);
 // drafts are work in progress, not decisions: saving one is not audited (submitting it is)
/** Failures that mean "you may not": never written to a proposal's chain, or anyone could grow any chain. */
export const DENIED = new Set([Codes.UNAUTHENTICATED, Codes.NOT_DEPT_MEMBER, Codes.NOT_PARTICIPANT, Codes.FORBIDDEN, Codes.NOT_FOUND, Codes.NO_ISSUE_ACCESS]);
/** Which constraint types a department may set, by capability (departments.js). Everyone may relax timing with a soft release_asap. */
export const TYPES_BY_CAPABILITY = Object.freeze({ release_window: ['release_window', 'release_asap', 'release_target', 'prep_after_release'], required_checks: ['required_check'], review_requirement: ['review_duration', 'required_check'] });
export const MAX_PER_DEPT = 50;
/** States in which departments still owe something (ESCALATED waits for a human decision). */
export const ACTIVE_STATES = Object.freeze([States.COLLECTING, States.PENDING_SIGNOFF, States.SCOPE_PENDING]);
// The person whose call is running: Teamwork Graph is read as that person, also from code the call reaches indirectly
// (planning after the last department submits).
export const CALLER = new AsyncLocalStorage();
/** Nested _run depth: only the outermost write call runs _syncRequests, avoiding duplicate SQL syncs (e.g. submitTyped -> submitConstraints). */
export const RUN_DEPTH = new AsyncLocalStorage();
export const SYSTEM = Object.freeze({ accountId: 'system', via: 'system', channel: 'system' });
/** Leave announced in advance, one period per role (dates, UTC), in `settings` (batched in getBoard). It changes no sign-off and no plan. */
export const DUTY_PREFIX = 'duty:';
export const LEAVE_DATE = /^\d{4}-\d\d-\d\d$/;
export const DEPUTY_PREFIX = 'dep:';
export const DEPUTY_KEY = `${DEPUTY_PREFIX}pm`;
/** Progress a person entered for one role on one request: `prg:<issue key>:<proposal hash>:<role>` (under 64 characters). */
export const PROGRESS_PREFIX = 'prg:';
/** Agent seat for one role on one request: `seat:<issue key>:<proposal hash>:<role>` (under 64 characters). */
export const SEAT_PREFIX = 'seat:';
export const seatPrefix = (issueKey) => `${SEAT_PREFIX}${issueKey}:`;
export const SEAT_LABEL_MAX = 60;
/** Seat meetings of one request: `mtg:<issue key>:<proposal hash>:<number>` (service/meeting.js). */
export const MEETING_PREFIX = 'mtg:';
/** The PM's rules, one row for the site (service/meeting.js). */
export const REVIEW_RULES_KEY = 'review-rules';
export const meetingPrefix = (issueKey) => `${MEETING_PREFIX}${issueKey}:`;
/** Bound deliverable version for one request: `ver:<issue key>:<proposal hash>` (under 64 characters). */
export const VER_PREFIX = 'ver:';
export const verPrefix = (issueKey) => `${VER_PREFIX}${issueKey}:`;
export const deliverableVersionKey = (p) => `${verPrefix(p.issueKey)}${shortId(p.id)}`;
export const VER_LABEL_MAX = 40;
/** One record entry per approval: which deliverable version it was given for (`<role> <label>`). */
export const SIGNED_VERSION_TOOL = 'signed_version';
/** PM step milestones (objective target dates per step): `ms:<issue key>:<proposal hash>` (under 64 characters). */
export const MS_PREFIX = 'ms:';
export const msPrefix = (issueKey) => `${MS_PREFIX}${issueKey}:`;
// J14: what a role of a sign-off chain last sent (checks and review hours), offered as the next form's starting point.
export const LASTREQ_PREFIX = 'lastreq:';
export const lastReqKey = (dept) => `${LASTREQ_PREFIX}${dept}`;
export const milestoneKey = (p) => `${msPrefix(p.issueKey)}${shortId(p.id)}`;
/** AI suggestions from comments (C19): where they are kept, and their limits. */
// Keys must fit settings.k VARCHAR(64) (sqlSchema.js v021; red team R2 P0: the first keys were 96-111 characters).
// Worst case: 'aisg:' 5 + issue key 18 + ':' + proposal hash 12 + ':' + suggestion id 20 = 57; trust keys at most 62.
// test/ai.trust.test.js checks every key builder against 64 with the longest allowed issue key and department.
export const SETTINGS_KEY_MAX = 64;
export const SUGGEST_PREFIX = 'aisg:';
export const shortId = (id) => createHash('sha256').update(String(id)).digest('hex').slice(0, 12);
/** A person's reminder: one per proposal and department in this window. */
export const NUDGE_GAP_MS = 4 * 3_600_000;
/** In place of a department in a reminder: the people who can decide a request that waits for a person. */
export const DECISION = 'decision';
/** Stored requirements as the panel's form fields, by kind, so a re-opened department sees and edits what it sent. */
export function formFields(constraints, can) {
  const out = {};
  const of = (type) => (constraints ?? []).filter((c) => c.type === type);
  const at = (minute) => (Number.isFinite(minute) ? new Date(minute * MINUTE).toISOString() : undefined);
  const checks = of('required_check');
  if (can.includes('release_window')) {
    const [window, asap, target, prep] = ['release_window', 'release_asap', 'release_target', 'prep_after_release'].map((t) => of(t)[0]);
    if (window || asap || target || prep) {
      const urgency = target ? 'planned' : Object.entries(T.URGENCY).find(([, [horizon]]) => horizon === asap?.horizon_hours)?.[0] ?? 'normal';
      out.release_window = { urgency, ...(window ? { earliestIso: at(window.earliest), latestIso: at(window.latest) } : {}), ...(prep ? { prepHours: prep.prep_hours } : {}) };
    }
  }
  if (can.includes('required_checks') && checks.length) out.required_checks = { checks: [...new Set(checks.map((c) => c.key))].join(','), blocking: checks.some((c) => c.kind === 'hard') };
  const review = of('review_duration');
  if (can.includes('review_requirement') && review.length) {
    const keys = checks.map((c) => c.key);
    out.review_requirement = {
      minReviewHours: Math.max(0, ...review.filter((c) => c.kind === 'hard').map((c) => c.min_hours ?? 0)),
      preferredReviewHours: Math.max(0, ...review.map((c) => c.preferred_hours ?? 0)),
      gdprImpact: keys.includes('gdpr_impact_review'), dpia: keys.includes('dpia'),
      otherChecks: keys.filter((k) => k !== 'gdpr_impact_review' && k !== 'dpia').join(','),
    };
  }
  return out;
}
export const nudgeKey = (proposalId, dept) => `nudge:${shortId(proposalId)}:${dept}`;
/** Set when a record entry for this proposal could not be written: its chain shows incomplete and the gate refuses it. */
export const auditGapKey = (proposalId) => `auditGap:${shortId(proposalId)}`;
export const onBehalfKey = (proposalId) => `obo:${shortId(proposalId)}`;
/** The proposal the sample button creates (its title says so). */
export const isSample = (p) => String(p.title ?? '').startsWith('Sample:');
/** Kept at commit time: when it was decided, the goals as they stood, and the sub-tasks Concordia created. */
export const decidedKey = (proposalId) => `decided:${shortId(proposalId)}`;
/** The release result a person recorded afterwards (the latest one; every recording is also in the audit chain). */
export const resultKey = (proposalId) => `result:${shortId(proposalId)}`;
/** Marks on open points from comments; a point is identified by its sentence, so an edited comment raises it again. */
export const openPointKey = (proposalId, pointId) => `openpt:${shortId(proposalId)}:${pointId}`;
export const suggestionsIn = (m, proposalId) => [...m.entries()].filter(([k, x]) => k.startsWith(SUGGEST_PREFIX) && x && typeof x === 'object' && x.proposalId === proposalId).map(([, x]) => x).sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
// Typographic variants count as the same text (design decision 2026-11-22, red team R6 L49: a curly apostrophe copied as a
// straight one was judged made up); invisible characters are dropped (L44).
export const TYPOGRAPHIC = Object.freeze({ '‘': "'", '’': "'", '‚': "'", '‛': "'", '′': "'", 'ʼ': "'", '＇': "'", '“': '"', '”': '"', '„': '"', '‟': '"', '″': '"', '‐': '-', '‑': '-', '‒': '-', '–': '-', '—': '-', '―': '-', '−': '-' });
export const normText = (t) => String(t ?? '').normalize('NFKC').replace(/[­͏؜ᅟᅠ឴឵᠋-᠏​-‏‪-‮⁠-⁯ㅤ︀-️﻿ﾠ]/g, '').replace(/[‘’‚‛′ʼ＇“”„‟″‐-―−]/g, (c) => TYPOGRAPHIC[c]).replace(/\s+/g, ' ').trim();
export const splitList = (v) => String(v ?? '').split(',').map((x) => x.trim()).filter(Boolean);
// Sentences end at . ! ? ; followed by a space, and with no space needed at 。 । ॥ ؟ ۔ or at ! ? ; right after a Chinese or
// Japanese character (NFKC turns ！？； into ! ? ;, so the split runs on the normalized text; red team R11 L67). Closing
// brackets and quotes after the end stay with the sentence (「…。」). A quote must be one or more whole consecutive sentences
// (red team R1 L02: a fragment could drop a "not"); at most 5 sentences, longer quotes are not conditions.
export const SENTENCE_CLOSERS = '」』)\\]"\'';
export const SENTENCE_BREAK = new RegExp(`(?<=[.!?;。।॥؟۔][${SENTENCE_CLOSERS}]*)\\s+|(?<=(?:[。।॥؟۔]|[\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}][!?;])[${SENTENCE_CLOSERS}]*)(?![${SENTENCE_CLOSERS}\\s])`, 'gu');
export const MAX_QUOTE_SENTENCES = 5;
// A full stop after these is not the end of a sentence (red team R2 L16: "e.g." split a sentence in two). A single capital
// letter is kept for initials ("J. Smith"); "plan B. Next" is then one sentence (accepted, R10 P2).
export const ABBREVIATIONS = /\b(?:e\.g|i\.e|etc|vs|approx|incl|no|mr|ms|dr|jr|sr|st|inc|ltd|co|[A-Z])\.$/i;
export const stripEnd = (s) => s.replace(/[\s.!?;,。！？；，।॥؟۔]+$/u, '');
/** Consecutive sentences joined with single spaces, none after a full-width or other no-space end. */
export const joinSentences = (ss) => ss.reduce((acc, x) => (acc ? `${acc}${/[。।॥؟۔」』]$/u.test(acc) ? '' : ' '}${x}` : x), '');
/** Sentences of a comment with their place in the normalized text; when cut to COMMENT_CHARS, the last one is left out. */
export function sentenceSpansOf(text, truncated = false) {
  const t = normText(text);
  const out = [];
  const push = (a, b) => {
    let start = a;
    let end = b;
    while (start < end && /\s/.test(t[start])) start += 1;
    while (end > start && /\s/.test(t[end - 1])) end -= 1;
    if (end <= start) return;
    const prev = out[out.length - 1];
    if (prev && ABBREVIATIONS.test(t.slice(prev.start, prev.end))) prev.end = end;
    else out.push({ start, end });
  };
  let last = 0;
  for (const m of t.matchAll(SENTENCE_BREAK)) { push(last, m.index); last = m.index + m[0].length; }
  push(last, t.length);
  const spans = out.map((x) => ({ ...x, text: t.slice(x.start, x.end) }));
  return { t, spans: truncated ? spans.slice(0, -1) : spans };
}
export function sentencesOf(text, truncated = false) {
  return sentenceSpansOf(text, truncated).spans.map((x) => x.text);
}
// Each run of whole sentences is compared as it stands in the comment (any spacing between them) and joined with single
// spaces (red team R11 L67: a copy with the comment's own space after 。 was refused).
export function spans(text, test, truncated = false) {
  const { t, spans: ss } = sentenceSpansOf(text, truncated);
  for (let i = 0; i < ss.length; i += 1) {
    for (let j = i; j < Math.min(ss.length, i + MAX_QUOTE_SENTENCES); j += 1) {
      if (test(stripEnd(t.slice(ss[i].start, ss[j].end))) || test(stripEnd(joinSentences(ss.slice(i, j + 1).map((x) => x.text))))) return true;
    }
  }
  return false;
}
/** §1B no. 7 score table (2026-11-22) and level thresholds; recorded in the internal project state notes. */
export const TRUST = Object.freeze({ verified: 1, adopted: 2, modified: 1, dismissed: -1, fabricated: -3, wrong: -2 });
export const TRUST_PREFIX = 'aitrust:';
/**
 * What a suggestion counts as in a scope: each of its sentences (comment ref + sentence hash). A suggestion counts only if
 * at least one of its sentences has not counted before (red team R4 L37: one 10-sentence comment gave 40 multi-sentence
 * quotes). Sample suggestions have no ref, so they fall back to the quote hash.
 */
// Design decision 2026-11-22 (red team R6 diagnosis L44): a proposal counts at most once per scope, whatever the text, so a
// level needs that many different decisions (L1 10, L2 30) and no text variant can farm it. Sentences are kept as well.
// The sentences count too (red team R7 L51: one person repeating the same sentence over proposals they opened themselves).
export const evidenceOf = (x) => {
  const out = [...(x?.proposalId ? [`p${shortId(x.proposalId).slice(0, 10)}`] : []), ...(Array.isArray(x?.sentences) ? x.sentences : x?.quoteHash ? [`q${x.quoteHash.slice(0, 10)}`] : [])];
  return out.length ? out : null;
};
/** Refs Concordia handed to assistants for an issue (get-context): a ref never handed out is made up (red team R4 L38). */
// One settings row per handed-out ref (`airef:<issue>:<ref>`, at most 46 characters): nothing is overwritten or pushed out,
// and two reads at once cannot lose one (red team R5 L40).
export const ISSUED_REFS_PREFIX = 'airef:';
/** `airef:any:<ref>` (31 characters): the ref was handed out for some issue. Jira issue keys are upper case, so never "any". */
export const ISSUED_ANY = 'any';
/**
 * Runs steps that do not depend on each other at the same time (a Forge SQL round trip is about 0.3 s). It waits for all of
 * them, also when one fails, so nothing is still being written after the call has answered; then the first failure is thrown.
 * Never for record entries: each one carries the hash of the one before.
 */
export const together = async (steps) => {
  const done = await Promise.allSettled(steps.map(async (step) => step()));
  const bad = done.find((x) => x.status === 'rejected');
  if (bad) throw bad.reason;
  return done.map((x) => x.value);
};
/** Only seedSampleSuggestions writes this mark; a title starting with "Sample:" alone does not make a sample. */
export const sampleMark = (proposalId) => `${TRUST_PREFIX}m:${shortId(proposalId)}`;
/** Counts for the first screen: only assistants' suggestions from real comments (samples are not measurements). */
export function suggestionStats(all) {
  const real = all.filter((x) => x.source === 'comment');
  const verified = real.filter((x) => x.status !== 'rejected');
  return { suggested: real.length, verified: verified.length, rejected: real.length - verified.length, adopted: real.filter((x) => ['adopted', 'submitted', 'superseded'].includes(x.status)).length, prefilled: real.filter((x) => x.status === 'prefilled').length, modified: real.filter((x) => x.modified === true).length, dismissed: real.filter((x) => x.status === 'dismissed').length, open: real.filter((x) => x.status === 'open').length };
}
/** Placeholder left where a closed account's id was (Atlassian personal data reporting). */
export const ERASED = 'erased-account';
export const NOT_A_PERSON = new Set(['system', 'unknown', ERASED]);
/** A batched settings read that failed: an empty map that says so, so nothing read from it counts as checked. */
export const UNREAD = Symbol('unread');
/** The entry itself was written, only the pointer to it was not: the mark names the entry, so the record can show it is still there. */
export const ANCHOR_LOST = 'anchor_not_written';
export const GAP_HIDES_NO_WORK = new Set(['transition', ANCHOR_LOST, 'withdraw_proposal', 'create_proposal']);
export const SEES_FOR_ITSELF = new Set(['get_board', 'get_board_version', 'get_progress']);
export const noopJira = { comment: async () => {}, notify: async () => {}, onCommitted: async () => {}, onEscalated: async () => {} };
export const MAX_NOTIFY = 25;
export const noopContext = { forIssue: async () => ({ nodes: [], edges: [], suggestedDepts: [], source: 'none' }) };
/** The first and last state of a stored transition ("A→B→C: reason"); null when the text is not one. */
export function transitionStates(result) {
  const m = String(result ?? '').match(/^([A-Z_]+)(?:→[A-Z_]+)*→([A-Z_]+)/);
  return m ? { from: m[1], to: m[2] } : null;
}
export const TYPED_SENDS = new Set(['submit_release_window', 'submit_required_checks', 'submit_review_requirement']);
/**
 * What goes into the audit entry of a call that worked: "ok" plus a short, human-readable note (who it concerned and why).
 * Only inputs that already passed validation and the admission gate are used, and each piece is cut short.
 */
/**
 * What the hash-chained record says about the approvals now on file: the version each was given for (the `signed_version` entry
 * written with it) and who signed as a deputy (the `proxy_signature` entry). An entry counts only if it is not older than the
 * approval it belongs to, so a version from an earlier, voided approval is never shown again.
 */
export function recordedSignings(events, finals, arbitrationId = null) {
  const versions = {};
  const proxies = [];
  for (const s of finals) {
    if (s.decision !== 'ack') continue;
    const since = s.createdAt ?? 0;
    const later = events.filter((e) => e.at >= since);
    const v = later.filter((e) => e.tool === SIGNED_VERSION_TOOL && String(e.result).startsWith(`${s.dept} `)).at(-1);
    if (v) versions[s.dept] = String(v.result).slice(s.dept.length + 1);
    if (later.some((e) => e.tool === 'proxy_signature' && String(e.result).startsWith(`${s.dept} `))) proxies.push({ arb: arbitrationId, dept: s.dept, accountId: s.accountId });
  }
  return { versions, proxies };
}
export function auditResult(tool, raw, result) {
  // The record is never edited later, so personal data is masked here the same way it is in the stored text (red team 2026-11-09).
  const cut = (v, n) => {
    const t = String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 4000);
    let masked;
    try { masked = admitFreeText(t, 'audit').text; } catch { masked = '[withheld]'; }
    return masked.slice(0, n);
  };
  let note = '';
  try {
    if (tool === 'create_proposal') note = `"${cut(raw?.title, 80)}" for ${cut(raw?.requiredDepts, 80)}`;
    else if (tool === 'submit_constraints') {
      const cs = JSON.parse(raw?.constraintsJson ?? '[]');
      const part = (c) => (c.type === 'required_check' ? `${c.kind} check ${c.key}` : c.type === 'review_duration' ? `${c.kind} review ${c.min_hours ?? ''}-${c.preferred_hours ?? ''}h` : c.type === 'release_asap' ? `${c.kind} asap ${c.horizon_hours}h` : c.type === 'release_target' ? `${c.kind} aim ${c.buffer_hours}h before the deadline` : c.type === 'prep_after_release' ? `${c.kind} ${c.prep_hours}h of prep after the release` : `${c.kind} ${c.type}`);
      note = `${cut(raw?.dept, 20)}: ${cs.slice(0, 6).map(part).join(', ')}`;
    } else if (tool === 'sign_off') {
      // The role and decision as the parser reads them, and a reason that cannot end like a draft: the gate and the report
      // tell a draft by the " (draft)" ending, so a signer's own words must not make a real approval look like one
      // (Fable attack test 2026-12-15, A2: "looks fine (draft)" closed the gate for good and showed as a draft).
      const reason = raw?.reason ? cut(raw.reason, 160).replace(/\(draft\)$/i, '(draft).') : '';
      note = `${cut(String(raw?.dept ?? '').trim().toLowerCase(), 20)} ${cut(String(raw?.decision ?? '').trim().toLowerCase(), 10)}${reason ? `: ${reason}` : ''}${result?.drafted ? ' (draft)' : ''}`;
    }
    else if (tool === 'ask_department') note = `${cut(raw?.fromDept, 20)} asked ${cut(raw?.toDept, 20)}: ${cut(raw?.question, 120)}`;
    else if (tool === 'answer_request') note = `answer: ${cut(raw?.answer, 120)}`;
    else if (tool === 'request_escalation') note = cut(raw?.reason, 160);
    else if (tool === 'resolve_escalation') note = `${cut(raw?.decision, 10)}${raw?.reason ? `: ${cut(raw.reason, 160)}` : ''}`;
    else if (tool === 'suggest_conditions') note = `suggested for ${cut(raw?.dept, 20)} (${cut(raw?.kind, 30)}) from comment ${cut(raw?.commentRef, 40)}`;
    else if (tool === 'adopt_suggestion') note = `${cut(result?.dept, 20)} used suggestion ${cut(raw?.suggestionId, 80)} as its draft`;
    else if (tool === 'dismiss_suggestion') note = `${cut(result?.dept, 20)} dismissed suggestion ${cut(raw?.suggestionId, 80)}`;
    else if (tool === 'seed_sample_suggestions') note = `${Number(result?.added ?? 0)} sample suggestion(s)`;
    else if (tool === 'settle_open_point') note = `${cut(result?.dept, 20)}: ${{ settled: 'settled', 'not-open': 'not an open point', asked: 'turned into a question' }[result?.how] ?? ''}`;
    else if (tool === 'record_result') note = `${resultLabel(result?.recorded, result?.early)}${raw?.note ? `: ${cut(raw.note, RESULT_NOTE_MAX)}` : ''}`;
    else if (tool === 'send_reminder') note = `${raw?.dept === DECISION ? 'to those who decide' : cut(raw?.dept, 20)}${result?.toAdmins ? ' (to the administrators: nobody is listed)' : ''}: ${cut(raw?.message, 160)}`;
    else if (tool === 'keep_requirements') note = cut(result?.dept ?? raw?.dept, 20);
    else if (tool === 'acknowledge_turn') note = cut(result?.dept, 20);
    else if (tool === 'send_my_assistant') note = cut(result?.dept, 20); // the role only: the note itself is never in the record
    else if (tool === 'steer_meeting') note = `${result?.step} · ${result?.kind ?? ''} · round ${result?.round}`;
    else if (tool === 'set_role_progress') note = `${cut(result?.role, 20)} ${Number(result?.progress)}%${result?.hasBuffer ? ', reserve ready' : ''}`;
    else if (tool === 'take_seat') note = `${cut(result?.role, 20)} (${cut(result?.agentLabel, SEAT_LABEL_MAX)})`;
    else if (tool === 'leave_seat') note = `${cut(result?.role, 20)}${result?.agentLabel ? ` (${cut(result.agentLabel, SEAT_LABEL_MAX)})` : ''}`;
    else if (tool === 'open_meeting') note = `meeting ${Number(result?.meeting)}: ${cut(result?.topic, 160)}`;
    else if (tool === 'speak_in_meeting') note = `meeting ${Number(result?.meeting)}, ${cut(result?.dept, 20)} (${cut(result?.via, 10)}) ${cut(result?.stance, 10)}, statement #${Number(result?.statement)}`; // the words stay in the meeting, where a person can set them aside
    else if (tool === 'chair_meeting') note = `meeting ${Number(result?.meeting)}, round ${Number(result?.round)}${result?.board ? `: summary by ${cut(result?.chair, 20)}` : ' ended without a summary'}`;
    else if (tool === 'set_review_rules') note = `${Number(result?.count ?? 0)} rule(s)`;
    else if (tool === 'finish_step') note = `meeting ${Number(result?.meeting)}, step ${Number(result?.step)} for ${cut(result?.dept, 20)}`; // the step's words stay in the minutes, routed by role
    else if (tool === 'close_meeting') note = result?.status === 'cancelled' ? `meeting ${Number(result?.meeting)} cancelled` : `meeting ${Number(result?.meeting)}${result?.minutes?.result === 'next_time' ? ', left for next time' : ''}: ${cut(result?.minutes?.outcome, 160)} · minutes sha256 ${/^[0-9a-f]{64}$/.test(result?.minutesHash) ? result.minutesHash : ''}`;
    else if (tool === 'set_deliverable_version') {
      const gone = result?.voidedCount || result?.voidedDrafts ? ` (${Number(result.voidedCount ?? 0)} prior sign-off(s) voided${result.voidedDrafts ? `, ${Number(result.voidedDrafts)} draft(s) voided` : ''})` : '';
      const tail = result?.labelChanged && result?.previous ? ` — from ${cut(result.previous, VER_LABEL_MAX)}${result?.linkChanged ? ', link also changed' : ''}` : result?.linkChanged ? ' — link changed' : '';
      note = `${cut(result?.label, VER_LABEL_MAX)}${gone}${tail}`;
    }
    else if (tool === 'set_step_milestones') note = result?.cleared ? 'cleared' : `${Number(result?.count ?? 0)} step target date(s): ${Object.entries(result?.milestones ?? {}).map(([d, v]) => `${cut(d, 20)} ${String(v).slice(0, 10)}`).join(', ')}`;
    else if (tool === 'reschedule_earlier') note = result?.movedHours ? `${result.movedHours}h earlier, ${cut(result.previousReleaseAt, 32)} → ${cut(result.newReleaseAt, 32)}, ${Number(result.voidedCount ?? 0)} sign-off(s) voided` : 'unchanged';
    else if (tool === 'attach_evidence') note = `${cut(raw?.dept ?? result?.dept, 20)} for ${cut(raw?.check, 40)}: ${cut(result?.url, 200)}`;
  } catch {
    note = '';
  }
  return note ? `ok · ${note}` : 'ok';
}
export function summarize(result) {
  if (!result) return null;
  if (result.status !== 'resolved') {
    return { status: result.status, conflicts: result.conflicts ?? [], explanation: result.explanation ?? result.error };
  }
  return {
    status: 'resolved',
    solutionId: result.chosen.id,
    chosen: result.chosen,
    runnerUp: result.runner_up,
    paretoFront: result.pareto_front,
    feasible: result.feasible,
    candidatesEvaluated: result.candidates_evaluated,
    explanation: result.explanation,
    ...(result.why ? { why: result.why } : {}),
  };
}
export function iso(ms) {
  return ms == null ? null : new Date(ms).toISOString();
}

/** Approvals that no longer count, as the chain keeps them: who approved which version, and what voided it. */
export const voidedApprovals = (rows, round, versions, { by, reason, at }) => rows.filter((x) => x.status === 'final' && x.decision === 'ack').map((x) => ({
  dept: x.dept,
  accountId: x.accountId,
  round,
  signedAt: x.createdAt ? iso(x.createdAt) : null,
  ...(versions?.[x.dept] ? { version: versions[x.dept] } : {}),
  voidedBy: by,
  voidedReason: reason,
  voidedAt: at,
}));
