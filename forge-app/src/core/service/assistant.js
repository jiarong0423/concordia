/** Assistant seats, and suggestions an assistant quotes from comments with the trust each has earned. One part of ConcordiaService (service.js puts the parts together); `this` is the service. */
import { randomUUID, createHash } from 'node:crypto';
import { noTeamworkGraph, COMMENT_CHARS } from '../../adapters/teamworkGraph.js';
import { detect, redactPii, admitFreeText } from '../admission.js';
import { States, OPEN_STATES } from '../stateMachine.js';
import { ConcordiaError, Codes } from '../errors.js';
import { forgetCallCache } from '../callCache.js';
import { SAMPLE_TRUST, SAMPLE_SUGGESTIONS } from '../sampleData.js';
import * as S from '../schema.js';
import * as T from '../typedActions.js';
import { asText, seatPrefix, shortId, SUGGEST_PREFIX, stripEnd, normText, spans, splitList, flagOn, sentencesOf, TRUST_PREFIX, partyWords, TRUST, evidenceOf, isSample, sampleMark, iso, TYPES_BY_CAPABILITY, suggestionsIn, suggestionStats, ISSUED_REFS_PREFIX, ISSUED_ANY, ERASED, SEAT_PREFIX, SEAT_LABEL_MAX, SYSTEM, together } from './shared.js';

export const MAX_TOTAL_SUGGESTIONS = 80;
export const MAX_SEAT_PRUNE = 50;
export const seatKey = (p, role) => `${seatPrefix(p.issueKey)}${shortId(p.id)}:${role}`;
export const suggestCountKey = (proposalId) => `sgCount:${shortId(proposalId)}`;
/** Kept per issue, so the board reads them in the same statement as the audit anchors (its read budget). */
export const suggestPrefix = (p) => `${SUGGEST_PREFIX}${p.issueKey}:${shortId(p.id)}:`;
export const suggestionKey = (p, suggestionId) => `${suggestPrefix(p)}${suggestionId}`;
export const newSuggestionId = () => `sug_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
// Limits (decided 2026-11-22, C19; red team R3 L31, R4 L34): per department at most 10 waiting from its own assistants and
// 10 from everyone else together (10 per suggester), and 40 refusal records per proposal (room for re-suggesting while keeping one board read small); a quote is
// At least 6 letters or digits in any script, at most 300 characters. The server checks sentence boundaries, so the minimum
// only stops empty quotes: "No pen test." has 9, a short Chinese sentence such as 「需要滲透測試。」 has 6 (red team R9 P2: the
// old 12-character minimum refused whole Chinese sentences, where one character is about one English word).
export const MAX_WAITING_OWN = 10;
export const MAX_WAITING_OUTSIDE = 10;
export const MAX_WAITING_PER_SUGGESTER = 10;
export const MAX_REJECTED = 40;
export const MIN_QUOTE_LETTERS = 6;
export const MAX_QUOTE = 300;
export const COMMENT_REF = /^c-(?:\d{8}|undated)-[0-9a-f]{10}$/;
export const quoteHash = (q) => createHash('sha256').update(stripEnd(normText(q))).digest('hex').slice(0, 32);
/** 'whole' = the quote is whole sentences of the text; 'partial' = it is in the text but cuts a sentence; null = not in it. */
export function sentenceSpan(text, quote, truncated = false) {
  const q = stripEnd(normText(quote));
  if (spans(text, (s) => s === q, truncated)) return 'whole';
  return normText(text).includes(q) ? 'partial' : null;
}
export function sentenceSpanHash(text, hash, truncated = false) {
  return spans(text, (s) => createHash('sha256').update(s).digest('hex').slice(0, 32) === hash, truncated) ? 'whole' : null;
}
/** The fields an AI suggestion may carry, per kind (only what can be checked against the quote). */
export const SUGGEST_FIELDS = Object.freeze({ release_window: ['urgency'], required_checks: ['checks'], review_requirement: ['minReviewHours', 'gdprImpact'] });
export function suggestedFields(kind, raw) {
  const out = {};
  for (const k of SUGGEST_FIELDS[kind] ?? []) if (raw?.[k] !== undefined && raw[k] !== null && raw[k] !== '') out[k] = raw[k];
  return out;
}
// Words that must appear in the quote for each built-in check (same keys as CHECK_LABELS); a custom check needs each word of its key.
export const CHECK_WORDS = Object.freeze({
  key_rotation: /\brotat/i, pen_test: /\bpen(?:etration)?[\s-]*test|\bpentest/i, dependency_scan: /\bdependenc/i,
  secret_leak_check: /\bsecrets?\b|\bleak/i, backup_verification: /\bbackups?\b/i, gdpr_impact_review: /\bgdpr\b|data protection|\bprivacy\b/i,
  dpia: /\bdpia\b|impact assessment|data protection/i, brand_review: /\bbrand\b|\bcopy\b/i, pricing_approval: /\bpric/i,
  launch_announcement: /\bannounc/i, support_readiness: /\bsupport\b|help articles?/i,
  content_review: /\bcross[\s-]*review|\bcontent review/i, final_cut_review: /\bfinal cut\b/i, subtitle_proofread: /\bsubtitles?\b|\bcaptions?\b/i,
});
// A quote with any of these words is left to a person (red team R2 L16: a window of a few words before the condition missed
// "not ... at any point ... a pen test"). Refusing costs nothing but a manual entry; accepting a reversed condition would not.
export const NEGATION = /\b(?:not|no|never|without|skip|skipping|nor|none|neither|cannot|can't|cant|don't|dont|doesn't|doesnt|didn't|won't|wont|isn't|isnt|aren't|arent|needn't|unnecessary|optional|waive|waived|exempt|exempted|drop|dropped|excluded?|except|unless|instead|already|ago|no longer|unneeded|forgo|forgone|cancel(?:l?ed)?|skipped|removed|n\/a|not applicable|out of scope|omit(?:ted)?|defer(?:red)?|postpone(?:d)?|redundant|overkill|off the table|already done|been done|completed|done already|at most|less than|fewer than|up to|if|only if|provided|in case|depending|maybe|might|perhaps|possibly)\b|n't\b|不|沒|没|無須|无须|免|毋須|非必要/i;
export const NUMBER_WORDS = Object.freeze({ one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 });
/**
 * Hour counts a sentence states, only with a unit (red team R2 L16: "24 minutes" counted as 24 hours): "24 hours", "24h",
 * "twenty-four hours", "a day" / "two days" (x 24), "a week" (x 168).
 */
export function hoursIn(q) {
  const out = new Set();
  const words = q.toLowerCase().replace(/-/g, ' ').replace(/(\d+)\s*(h|hrs?)\b/g, '$1 hours').match(/[a-z]+|\d+/g) ?? [];
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i];
    let n = /^\d+$/.test(w) ? Number(w) : NUMBER_WORDS[w];
    if (n === undefined && (w === 'a' || w === 'one') && /^(days?|weeks?)$/.test(words[i + 1] ?? '')) n = 1;
    if (n === undefined) continue;
    if (n >= 20 && n % 10 === 0 && NUMBER_WORDS[words[i + 1]] && NUMBER_WORDS[words[i + 1]] < 10) { n += NUMBER_WORDS[words[i + 1]]; i += 1; }
    const unit = words[i + 1] ?? '';
    if (/^(hours?|hrs?)$/.test(unit)) out.add(n);
    else if (/^days?$/.test(unit)) out.add(n * 24);
    else if (/^weeks?$/.test(unit)) out.add(n * 168);
  }
  return out;
}
/**
 * How well the quote states the condition: a HINT shown to the person, never a reason to refuse (red team R3 diagnosis:
 * word rules cannot prove what a sentence means, and every round found a new way around them). Warnings: a negation or
 * hedge anywhere (not, no, unless, already, at most, 不, 免...), a question, a number of hours not stated with a unit, or
 * condition words not found. Shown on the suggestion card; nothing is ever put into a draft without a person.
 */
export function groundCondition(kind, fields, quote) {
  const q = normText(quote).replace(/[‘’ʼ＇]/g, "'");
  const warnings = [];
  if (NEGATION.test(q)) warnings.push('contains a negation, condition or hedge');
  if (/[?？]/.test(q)) warnings.push('is a question');
  if (kind === 'required_checks') {
    for (const k of splitList(fields.checks)) if (!(CHECK_WORDS[k] ?? new RegExp(k.split('_').filter((w) => w.length >= 3).map((w) => `(?=.*\\b${w})`).join(''), 'i')).test(q)) warnings.push(`does not mention ${k.replaceAll('_', ' ')}`);
  }
  if (kind === 'review_requirement') {
    if (fields.minReviewHours !== undefined && !hoursIn(q).has(Number(fields.minReviewHours))) warnings.push(`does not state ${fields.minReviewHours} hours`);
    if (flagOn(fields.gdprImpact) && !/\bgdpr\b|\bdpia\b|data protection|\bprivacy\b|impact assessment/i.test(q)) warnings.push('does not mention a GDPR impact review');
  }
  if (kind === 'release_window') {
    const u = fields.urgency ?? 'normal';
    const re = u === 'hotfix' ? /\bhotfix|\burgent|\basap\b|\bemergenc|\bimmediately\b/i : u === 'low' ? /\blow priority\b|\bwhenever\b|\blater\b/i : /\brelease|\bship|\blaunch|\bdeploy|\bgo live\b/i;
    if (!re.test(q)) warnings.push(`does not mention ${u} urgency`);
  }
  return { clean: warnings.length === 0, warnings };
}
/**
 * One constraint as comparable text, to tell whether a sent condition is the suggested one. Only the fields that say what
 * the condition is (the submit parser adds defaults such as `weight`, which must not count as a change).
 */
export const CONSTRAINT_ID_FIELDS = Object.freeze(['kind', 'type', 'key', 'min_hours', 'preferred_hours', 'horizon_hours', 'buffer_hours', 'prep_hours', 'earliest', 'latest']);
export const canonConstraint = (c) => JSON.stringify(CONSTRAINT_ID_FIELDS.map((k) => c?.[k] ?? null));
/** Compare-and-set attempts for one record, and how many history lines a record keeps (the panel shows the last one). */
export const TRUST_CAS_TRIES = 8;
export const TRUST_HISTORY = 20;
/**
 * Sentences already counted per scope (11 characters each, ~14 bytes in JSON): 1500 is ~21 KB, well inside settings.v TEXT
 * (65,535 bytes, sqlSchema.js v021); a scope reaching L2 needs 30. TRUST_RECORD_MAX_BYTES is checked before every write and
 * trims the oldest sentences first (red team R5 L41: 2000 longer keys reached 77,629 bytes).
 */
export const TRUST_EVIDENCE_KEPT = 1500;
export const TRUST_RECORD_MAX_BYTES = 60_000;
export const TRUST_PAUSED_FOR_KEPT = 100;
/** Letters and digits of every script, NFKC and lower case: punctuation, spacing and case do not change a sentence's key. */
export const lettersOf = (t) => normText(t).toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '');
 // vowel signs kept (R10 P2: Hindi, Thai)
// By the sentence's text only, not the comment: the same sentence posted again in another comment counts once (red team R5
// L39). 10 hex characters keep a long record small (L41). Every script is kept, vowel signs included (R10 P2: Hindi and Thai), so two different Chinese sentences are two
// keys (red team R9 L60: an ASCII-only key gave every Chinese sentence the same one). Look-alike variants of one sentence
// are different keys; each proposal still counts once and proposals the sender opened earn nothing (L58, accepted P2).
export const sentenceKeys = (quote) => sentencesOf(quote).map((q) => `s${createHash('sha256').update(lettersOf(q)).digest('hex').slice(0, 10)}`);
export const SUGGEST_KINDS = Object.freeze(['release_window', 'required_checks', 'review_requirement']);
export const trustKey = (scope) => `${TRUST_PREFIX}${scope.sample ? `s:${shortId(scope.sample)}:` : ''}${scope.dept}:${scope.kind}`;
// Version of the scoring rules a record was counted under. 2 = design decision "Direction 1" (2026-11-23): −3 only for a
// never-issued ref. A record counted under older rules (development 7.12.0) restarts its score, samples and level; a
// person's off switch, a pause and the history stand (red team R11 L67).
export const TRUST_RULES = 2;
export const trustRecord = (raw) => {
  const base = { score: 0, samples: 0, passed: 0, failed: 0, level: 0, paused: false, off: false, pausedFor: [], history: [], rules: TRUST_RULES };
  if (!raw || typeof raw !== 'object') return base;
  if (raw.rules === TRUST_RULES) return { ...base, ...raw };
  return { ...base, off: raw.off === true, paused: raw.paused === true, pausedFor: Array.isArray(raw.pausedFor) ? raw.pausedFor : [], history: Array.isArray(raw.history) ? raw.history : [], restartedFromRules: raw.rules ?? 1 };
};
export const levelFor = (t) => {
  const rate = t.samples ? t.passed / t.samples : 0;
  if (t.score >= 15 && t.samples >= 30 && rate >= 0.95) return 2;
  if (t.score >= 5 && t.samples >= 10 && rate >= 0.9) return 1;
  return 0;
};

export class Assistant {
  async _issueComments(caller, ctx, { maskPii = true } = {}) {
    if (!caller?.site || !ctx?.issueId || !this._twg.recentComments) return { source: 'unavailable', comments: [] };
    const r = await this._twg.recentComments({ site: caller.site, issueId: ctx.issueId }).catch(() => null);
    if (this._twg !== noTeamworkGraph) console.log(`INFO teamwork graph comments: ${r?.source === 'teamwork-graph' ? r.comments.length : `unavailable: ${r?.note ?? 'no answer'}`}`);
    if (r?.source !== 'teamwork-graph') return { source: 'unavailable', comments: [] };
    const comments = (r.comments ?? [])
      .filter((c) => typeof c?.text === 'string' && typeof c?.ref === 'string' && !detect(c.text).some((x) => x.cls === 'secret' || x.cls === 'injection'))
      .map((c) => (maskPii ? { ...c, text: redactPii(c.text) } : c));
    return { source: 'teamwork-graph', comments };
  }

  /**
   * An assistant (or an MCP client) suggests a department's condition it found in an issue comment. Concordia re-reads
   * the issue's comments as the caller and accepts the suggestion only when (1) the quote is one or more WHOLE sentences of
   * the comment it names, word for word, and (2) the condition is stated in that quote and not negated there (red team
   * R1, 2026-11-22: a fragment of a sentence could turn "do not need a pen test" into "need a pen test"). A suggestion is
   * stored apart from submissions and drafts: it counts for nothing until someone in that department uses it and sends it.
   * Scoring (§1B no. 7) is credited only when a person of that department reviews the suggestion (uses and sends it, or
   * dismisses it), so nobody can raise a department's AI level without that department (red team R1 L01).
   */
  suggestConditions(caller, raw) {
    return this._run('suggest_conditions', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      const input = S.parseDraftRef(raw);
      const p = await this._load(input.proposalId);
      await this._requireParticipant(p, accountId);
      this._requireState(p, States.COLLECTING);
      const dept = typeof raw?.dept === 'string' ? raw.dept.trim().toLowerCase() : '';
      if (!this._reg.has(dept)) throw new ConcordiaError(Codes.SCHEMA, `\`dept\` must be one of ${this._reg.keys.join(', ')}`);
      this._requirePartOf(p, dept);
      if (!this._reg.can(dept, input.kind)) throw new ConcordiaError(Codes.SCHEMA, `${dept} does not set a ${input.kind.replaceAll('_', ' ')}`);
      const commentRef = S.str(raw, 'commentRef', { max: 40, pattern: COMMENT_REF });
      const quote = S.str(raw, 'quote', { max: MAX_QUOTE });
      if ((normText(quote).match(/[\p{L}\p{N}]/gu) ?? []).length < MIN_QUOTE_LETTERS) throw new ConcordiaError(Codes.SCHEMA, `\`quote\` must be a whole sentence from the comment (at least ${MIN_QUOTE_LETTERS} letters or digits)`);
      const fields = suggestedFields(input.kind, raw);
      if (!Object.keys(fields).length) throw new ConcordiaError(Codes.SCHEMA, `give the condition itself (${SUGGEST_FIELDS[input.kind].join(', ')})`);
      const expect = T.buildByKind(input.kind, { ...fields, proposalId: p.id, expectedVersion: 1 }, this._cfg.checks.map((c) => c.key)).constraints; // the condition itself must be valid
      const scope = await this._scopeOf(p, dept, input.kind);
      const trust = await this._trust(scope);
      if (trust.off) throw new ConcordiaError(Codes.STATE_INVALID, `AI suggestions for ${this._scopeName(scope)} are switched off by a person in that department; nothing was suggested`);
      if (trust.paused) throw new ConcordiaError(Codes.STATE_INVALID, `AI suggestions for ${this._scopeName(scope)} are paused after a made-up comment ref (one get-context-action never gave out); someone in that department can turn them back on`);
      if ((trust.pausedFor ?? []).includes(accountId)) throw new ConcordiaError(Codes.STATE_INVALID, `your assistant's suggestions for ${this._scopeName(scope)} are paused after a made-up comment ref (one get-context-action never gave out); someone in that department can turn them back on`);
      const existing = await this._suggestionsOf(p);
      const sgFull = `this proposal already reached ${MAX_TOTAL_SUGGESTIONS} assistant suggestions in total`;
      const counted = existing.filter((x) => x.source !== 'sample').length;
      if (counted >= MAX_TOTAL_SUGGESTIONS) throw new ConcordiaError(Codes.STATE_INVALID, sgFull);
      // Claimed atomically before anything is written; given back on every path that keeps no new record.
      await this._claimSlot(suggestCountKey(p.id), counted, MAX_TOTAL_SUGGESTIONS, accountId, sgFull);
      let kept_ = false;
      const waitKeys = []; // places claimed under the waiting limits, given back once the call ends (the stored records count then)
      let sameKey = null; // the claim on this very sentence: kept while the suggestion is kept
      try {
      const kept = existing.filter((x) => x.status !== 'rejected');
      // Limits on suggestions still waiting for a person, per department and per suggester in that department (red team R3
      // L31: one proposal-wide limit let someone outside a department fill it and block the department's own assistant).
      // The department's own assistants and everyone else have separate room, so outsiders can never block the department
      // (red team R4 L34: two outsiders with 10 each filled one shared pool of 20).
      const own = (await this._deptsOf(accountId)).has(dept);
      const waiting = existing.filter((x) => ['open', 'prefilled', 'adopted'].includes(x.status) && x.dept === dept && Boolean(x.own) === own);
      const deptFull = `${this._reg.get(dept)?.name ?? dept} already has ${own ? MAX_WAITING_OWN : MAX_WAITING_OUTSIDE} suggestions waiting from ${own ? 'its own assistants' : partyWords(this._reg, 'outside the department')}; they must use or dismiss some first`;
      if (waiting.length >= (own ? MAX_WAITING_OWN : MAX_WAITING_OUTSIDE)) throw new ConcordiaError(Codes.STATE_INVALID, deptFull);
      if (waiting.filter((x) => x.by === accountId).length >= MAX_WAITING_PER_SUGGESTER) throw new ConcordiaError(Codes.STATE_INVALID, `you already have ${MAX_WAITING_PER_SUGGESTER} suggestions waiting for ${this._reg.get(dept)?.name ?? dept}`);
      // The same limits claimed atomically, so a burst cannot pass them (red team r4-4 P1-5: 12 or 20 waiting with a cap of 10).
      waitKeys.push(`sgw:${shortId(`${p.id}:${dept}:${own ? 'own' : 'out'}`)}`);
      await this._claimOpenSlot(waitKeys[0], waiting.length, own ? MAX_WAITING_OWN : MAX_WAITING_OUTSIDE, accountId, deptFull).catch((e) => { waitKeys.pop(); throw e; });
      waitKeys.push(`sgw:${shortId(`${p.id}:${dept}:${accountId}`)}`);
      await this._claimOpenSlot(waitKeys[1], waiting.filter((x) => x.by === accountId).length, MAX_WAITING_PER_SUGGESTER, accountId, `you already have ${MAX_WAITING_PER_SUGGESTER} suggestions waiting for ${this._reg.get(dept)?.name ?? dept}`).catch((e) => { waitKeys.pop(); throw e; });
      const base = { proposalId: p.id, dept, kind: input.kind, commentRef, by: accountId, via: caller?.via ?? 'unknown', at: this._clock(), round: p.round ?? 1, source: 'comment' };
      const check = await this._verifyQuote(caller, p, commentRef, quote);
      if (!check.ok) {
        const reason = check.reason;
        if (existing.length - kept.length < MAX_REJECTED) {
          const id = newSuggestionId();
          await this._repo.setSetting(`${suggestPrefix(p)}${id}`, { id, ...base, status: 'rejected', reason }, accountId, this._clock());
          kept_ = true;
        }
        console.warn(`WARN suggestion refused on ${p.id} for ${dept}: ${reason}`);
        // Design decision 2026-11-22 (red team R9 diagnosis, direction 1): −3 only for what can be proved made up, a comment
        // ref Concordia never handed out. A quote that does not match its comment is refused without a score, whatever the
        // script or the kind of difference: deciding "only the formatting differs" has no closed boundary and anyone who can
        // comment can steer it (R3 L28, R7 L50/L54, R8 L56, R9 L59). A refused quote never reaches the department.
        if (reason === 'ref-never-issued') {
          if (own) await this._trustEvent(caller, p, scope, { delta: TRUST.fabricated, why: `comment ref ${commentRef} was never handed out`, checked: 'failed', pause: 'scope' });
          // Someone outside the department: their assistant is paused and the miss is counted apart; the department's own
          // score and level are not touched, so several outside accounts cannot lower it (red team R2 L17).
          else await this._mutateTrust(caller, p, scope, (t) => ({ ...t, outsideFailed: (t.outsideFailed ?? 0) + 1, pausedFor: [...new Set([...(t.pausedFor ?? []), accountId])] }), () => ({ delta: 0, why: `${partyWords(this._reg, 'an assistant outside the department used comment ref')} ${commentRef}, which was never handed out; that assistant is paused` }));
        }
        throw new ConcordiaError(Codes.QUOTE_UNVERIFIED, check.message, { commentRef });
      }
      const grounding = groundCondition(input.kind, fields, quote);
      // Checked first, so a repeat is never confirmed without reading the comment again.
      const qh = quoteHash(quote);
      const same = existing.find((x) => ['open', 'prefilled', 'adopted'].includes(x.status) && x.dept === dept && x.kind === input.kind && x.commentRef === commentRef && x.quoteHash === qh);
      if (same) return { proposalId: p.id, suggestionId: same.id, dept, kind: input.kind, status: same.status, verified: true, duplicate: true };
      // The same sentence for the same department is claimed for the time one call takes, so calls made at the same moment
      // store it once (r5 red team SG-DUP: five parallel calls left four duplicates). Given back only if nothing was kept.
      sameKey = `sgq:${shortId(`${p.id}|${dept}|${input.kind}|${commentRef}|${qh}`)}`;
      await this._claimOnce(sameKey, accountId, 'the same suggestion is being made at this moment; refresh to see it').catch((e) => { sameKey = null; throw e; });
      // Read again under the claim: a call that finished a moment ago may already have stored this very sentence.
      forgetCallCache();
      const sameNow = (await this._suggestionsOf(p)).find((x) => ['open', 'prefilled', 'adopted'].includes(x.status) && x.dept === dept && x.kind === input.kind && x.commentRef === commentRef && x.quoteHash === qh);
      if (sameNow) return { proposalId: p.id, suggestionId: sameNow.id, dept, kind: input.kind, status: sameNow.status, verified: true, duplicate: true };
      const id = newSuggestionId();
      const shown = admitFreeText(normText(quote), 'quote').text; // personal data masked; the raw sentence is not kept (red team R1 L14)
      const rec = { id, ...base, own, status: 'open', fields, expect, quote: shown, quoteHash: qh, sentences: sentenceKeys(quote), commentAt: check.at, warnings: grounding.warnings };
      await this._repo.setSetting(`${suggestPrefix(p)}${id}`, rec, accountId, this._clock());
      kept_ = true;
      // Safety net for the race the claims leave: count again now that this one is stored and take it back when over a
      // waiting limit (red team r4-4 P1-5). A taken-back record is removed, so it neither waits nor counts in the total.
      forgetCallCache();
      const nowWaiting = (await this._suggestionsOf(p)).filter((x) => ['open', 'prefilled', 'adopted'].includes(x.status) && x.dept === dept && Boolean(x.own) === own);
      if (nowWaiting.length > (own ? MAX_WAITING_OWN : MAX_WAITING_OUTSIDE) || nowWaiting.filter((x) => x.by === accountId).length > MAX_WAITING_PER_SUGGESTER) {
        await this._repo.setSetting(`${suggestPrefix(p)}${id}`, null, accountId, this._clock()).then(() => { kept_ = false; }, (e) => console.error(`ERROR over-limit suggestion ${id} could not be taken back: ${e?.message ?? e}`));
        throw new ConcordiaError(Codes.STATE_INVALID, deptFull);
      }
      // L1 and up: the suggestion goes straight into that department's draft; a person there still checks it and sends it.
      // Only the department's own assistant may fill its draft (red team R2 L17); others' suggestions wait for a person there.
      // A suggestion with a warning (negation, question, words not found) always waits for a person.
      // Design decision 2026-11-22 (red team R6 diagnosis): nothing is put into a draft automatically at any level; L1 shows the
      // suggestion first with one-click use, L2 adds "Use all". Every draft is made by a person pressing a button.
      return { proposalId: p.id, suggestionId: id, dept, kind: input.kind, status: 'open', verified: true, level: `L${trust.level}`, ...(grounding.warnings.length ? { warnings: grounding.warnings } : {}), note: `Shown to ${this._reg.get(dept)?.name ?? dept} ${partyWords(this._reg, 'in the Concordia panel. It counts only if someone in that department uses it and sends it.')}` };
      } finally {
        if (!kept_) await this._releaseSlot(suggestCountKey(p.id), accountId);
        for (const k of waitKeys) await this._releaseSlot(k, accountId);
        if (sameKey && !kept_) await this._releaseSlot(sameKey, accountId);
        if (sameKey) this._endClaimOnce(sameKey);
      }
    });
  }

  /** Someone in the suggestion's department turns it into their own draft (never another department's). */
  adoptSuggestion(caller, raw) {
    return this._run('adopt_suggestion', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      const { p, rec } = await this._openSuggestion(raw);
      this._requireState(p, States.COLLECTING);
      return this._adoptOne(caller, accountId, p, rec);
    });
  }

  /**
   * L2 only: someone in a department uses every open suggestion for it at once (they still send the draft themselves).
   * Each suggestion's own scope must be at L2; Legal never gets there (its ceiling is L1).
   */
  adoptAllSuggestions(caller, raw) {
    return this._run('adopt_all_suggestions', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      const { proposalId } = S.parseProposalRef(raw);
      const p = await this._load(proposalId);
      this._requireState(p, States.COLLECTING);
      const mine = await this._deptsOf(accountId);
      const want = raw?.dept ? [asText(raw.dept, 'dept').trim().toLowerCase()] : [...mine];
      const open = (await this._suggestionsOf(p)).filter((x) => x.status === 'open' && want.includes(x.dept) && mine.has(x.dept));
      if (!open.length) throw new ConcordiaError(Codes.NOT_FOUND, 'no open suggestion for your department on this proposal');
      for (const x of open) {
        const scope = await this._scopeOf(p, x.dept, x.kind);
        const t = await this._trust(scope);
        if (t.level < 2) throw new ConcordiaError(Codes.FORBIDDEN, `"Use all" needs AI level L2 for ${this._scopeName(scope)} (now L${t.level}); use the suggestions one by one`);
      }
      const used = [];
      let skipped = 0;
      for (const x of open) {
        try { used.push(await this._adoptOne(caller, accountId, p, x)); } catch (e) { if (e?.code !== Codes.STATE_INVALID) throw e; skipped += 1; } // a second timing or review suggestion for a draft already filled
      }
      return { proposalId: p.id, adopted: used.length, skipped, note: partyWords(this._reg, 'Every suggestion is now your department\'s draft. Check it and send it; nothing is sent yet.') };
    });
  }

  async _adoptOne(caller, accountId, p, rec) {
    const dept = await this._actingDept(accountId, rec.dept, (d) => this._reg.can(d, rec.kind), 'use this suggestion');
    const scope = await this._scopeOf(p, dept, rec.kind);
    const t = await this._trust(scope);
    if (t.off || t.paused) throw new ConcordiaError(Codes.STATE_INVALID, `AI suggestions for ${this._scopeName(scope)} are ${t.off ? 'switched off' : 'paused'}; turn them back on first`);
    if (rec.source === 'comment') {
      const check = await this._verifyQuote(caller, p, rec.commentRef, null, { hash: rec.quoteHash, mayBeUnavailable: true });
      if (!check.ok) {
        await this._moveSuggestion(p, rec.id, ['open'], { status: 'stale', reason: check.reason }, accountId);
        throw new ConcordiaError(Codes.QUOTE_UNVERIFIED, 'The comment this suggestion quotes has changed or is gone, so it was set aside.', { commentRef: rec.commentRef });
      }
    }
    const prior = await this._repo.getDraft(p.id, dept, rec.kind);
    let fields = { ...rec.fields };
    if (prior && rec.kind === 'required_checks') {
      fields = { ...prior.fields, ...fields, checks: [...new Set([...splitList(prior.fields.checks), ...splitList(rec.fields.checks)])].join(',') };
    } else if (prior) {
      throw new ConcordiaError(Codes.STATE_INVALID, `${this._reg.get(dept)?.name ?? dept} already keeps a ${rec.kind.replaceAll('_', ' ')} draft; send or discard it first`);
    }
    const from = rec.source === 'sample' ? 'From the sample sentence' : `From a comment${rec.commentAt ? ` on ${rec.commentAt}` : ''}`;
    fields.rationale = `${from}: "${rec.quote}"`.slice(0, 1000);
    T.buildByKind(rec.kind, { ...fields, proposalId: p.id, expectedVersion: 1 }, this._cfg.checks.map((c) => c.key));
    if (!(await this._moveSuggestion(p, rec.id, ['open'], { status: 'adopted', adoptedBy: accountId, adoptedAt: this._clock() }, accountId))) throw new ConcordiaError(Codes.STATE_INVALID, 'this suggestion was already handled');
    try {
      await this._repo.upsertDraft({ proposalId: p.id, dept, kind: rec.kind, fields, updatedBy: accountId, updatedAt: this._clock() });
    } catch (e) {
      // The draft was not written: the suggestion goes back to open, so it can be used again (r5 fault team adopt: it stayed
      // "adopted" with no draft and could not be used again).
      await this._moveSuggestion(p, rec.id, ['adopted'], { status: 'open', adoptedBy: null, adoptedAt: null }, accountId).catch((e2) => console.error(`ERROR suggestion ${rec.id} could not be put back after a failed draft write: ${e2?.message ?? e2}`));
      throw e;
    }
    return { proposalId: p.id, suggestionId: rec.id, dept, kind: rec.kind, adopted: true, level: `L${t.level}`, note: partyWords(this._reg, 'It is now your department\'s draft. Check it and send it from the form; nothing is sent yet. It is scored when it is sent.') };
  }

  /** Someone in the suggestion's department says it does not apply (+1 for the verified quote, −1 for not using it). */
  dismissSuggestion(caller, raw) {
    return this._run('dismiss_suggestion', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      const { p, rec } = await this._openSuggestion(raw);
      const dept = await this._actingDept(accountId, rec.dept, (d) => this._reg.can(d, rec.kind), 'dismiss this suggestion');
      if (!(await this._moveSuggestion(p, rec.id, ['open'], { status: 'dismissed', dismissedBy: accountId, dismissedAt: this._clock() }, accountId))) throw new ConcordiaError(Codes.STATE_INVALID, 'this suggestion was already handled');
      let t;
      try {
        // Suggestions from outside the department never move its record, either way (red team R4 L35: outsiders' suggestions,
        // dismissed, lowered the department's level). They are counted apart.
        t = rec.own === false
          ? await this._mutateTrust(caller, p, await this._scopeOf(p, dept, rec.kind), (x) => ({ ...x, outsideDismissed: (x.outsideDismissed ?? 0) + 1 }), () => ({ delta: 0, why: partyWords(this._reg, 'a person did not use a suggestion from outside the department (not scored)') }))
          : await this._trustEvent(caller, p, await this._scopeOf(p, dept, rec.kind), { delta: TRUST.verified + TRUST.dismissed, why: 'quote verified (+1); a person did not use it (−1)', checked: 'failed', evidence: evidenceOf(rec) });
      } catch (e) {
        await this._moveSuggestion(p, rec.id, ['dismissed'], { status: 'open', dismissedBy: null, dismissedAt: null }, accountId); // not scored: undo, so it can be dismissed again
        throw e;
      }
      return { proposalId: p.id, suggestionId: rec.id, dept, dismissed: true, level: `L${t.level}` };
    });
  }

  /**
   * The sample (no Rovo needed): three suggestions taken from built-in sample comments, marked as samples so they are
   * never mistaken for an assistant's work and never counted in the measurements. Each sample proposal gets its own
   * starting records (so a second sample shows the same moves), and only this call marks a proposal as a sample: a title
   * alone does not (red team R1 L06). Only the administrator who opened the sample proposal, once.
   */
  seedSampleSuggestions(caller, raw) {
    return this._run('seed_sample_suggestions', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      const { proposalId } = S.parseProposalRef(raw);
      const p = await this._load(proposalId);
      if (!(await this._directory.isAdmin?.(accountId)) || p.createdBy !== accountId) throw new ConcordiaError(Codes.FORBIDDEN, 'only the administrator who opened the sample can add its example suggestions');
      if (!isSample(p)) throw new ConcordiaError(Codes.STATE_INVALID, 'example suggestions are only for the sample proposal');
      this._requireState(p, States.COLLECTING);
      const existing = await this._suggestionsOf(p);
      if (existing.some((x) => x.source === 'sample')) return { proposalId: p.id, added: 0 };
      if (existing.length || (await this._repo.listConstraints(p.id)).length) throw new ConcordiaError(Codes.STATE_INVALID, 'example suggestions only go on a fresh sample proposal');
      await this._repo.setSetting(sampleMark(p.id), { proposalId: p.id, at: this._clock() }, accountId, this._clock());
      const writes = []; // separate settings that do not depend on each other
      for (const [k, v] of Object.entries(SAMPLE_TRUST)) {
        const [dept, kind] = k.split(':');
        if (!this._reg.has(dept)) continue; // the other team profile's record
        writes.push(() => this._repo.setSetting(trustKey({ dept, kind, sample: p.id }), { ...v, rules: TRUST_RULES, history: [{ at: iso(this._clock()), delta: 0, why: 'sample starting record (not measured)', score: v.score, level: v.level }] }, accountId, this._clock()));
      }
      let added = 0;
      const seededAt = this._clock(); // one moment for all three, so their places follow the department order
      for (const s0 of SAMPLE_SUGGESTIONS) {
        if (!p.requiredDepts.includes(s0.dept) || !this._reg.can(s0.dept, s0.kind)) continue;
        const id = newSuggestionId();
        const expect = T.buildByKind(s0.kind, { ...s0.fields, proposalId: p.id, expectedVersion: 1 }, this._cfg.checks.map((c) => c.key)).constraints;
        writes.push(() => this._repo.setSetting(`${suggestPrefix(p)}${id}`, { id, proposalId: p.id, dept: s0.dept, kind: s0.kind, fields: s0.fields, expect, quote: s0.quote, commentRef: 'sample', commentAt: null, by: accountId, via: 'sample', at: seededAt, round: p.round ?? 1, source: 'sample', status: 'open' }, accountId, this._clock()));
        added += 1;
      }
      await together(writes);
      return { proposalId: p.id, added };
    });
  }

  /**
   * Turn AI suggestions for one department and kind of condition on or off (someone in that department, or an
   * administrator). Turning them on also lifts a pause that a made-up quote caused; the level stays where it is (L0).
   */
  setAiSuggestions(caller, raw) {
    return this._run('set_ai_suggestions', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      const { proposalId } = S.parseProposalRef(raw);
      const p = await this._load(proposalId);
      const kind = S.parseDraftRef({ ...raw, proposalId }).kind;
      const dept = typeof raw?.dept === 'string' ? raw.dept.trim().toLowerCase() : '';
      if (!this._reg.has(dept) || !p.requiredDepts.includes(dept)) throw new ConcordiaError(Codes.SCHEMA, '`dept` must be a department of this proposal');
      if (!(await this._deptsOf(accountId)).has(dept) && !(await this._directory.isAdmin?.(accountId))) throw new ConcordiaError(Codes.NOT_DEPT_MEMBER, `only ${this._reg.get(dept)?.name ?? dept} or an administrator can switch its AI suggestions`);
      const on = flagOn(raw?.enabled);
      const scope = await this._scopeOf(p, dept, kind);
      const t = await this._mutateTrust(caller, p, scope, (cur) => ({ ...cur, off: !on, paused: on ? false : cur.paused, pausedFor: on ? [] : cur.pausedFor, level: on ? cur.level : 0 }), (cur) => ({ delta: 0, why: on ? `AI suggestions turned on${cur.paused || cur.pausedFor?.length ? ' (pause lifted)' : ''}` : 'AI suggestions turned off' }));
      return { proposalId: p.id, dept, kind, enabled: on, level: `L${t.level}` };
    });
  }

  /** Scores count per site, department and kind of condition; a marked sample proposal keeps its own, never-measured scores. */
  async _scopeOf(p, dept, kind, preloaded = null) {
    const marked = preloaded ? preloaded.has(sampleMark(p.id)) : Boolean(await this._repo.getSetting(sampleMark(p.id)).catch(() => null));
    return { dept, kind, sample: marked ? p.id : null };
  }

  _scopeName(scope) {
    return `${this._reg.get(scope.dept)?.name ?? scope.dept} ${scope.kind.replaceAll('_', ' ')}`;
  }

  async _trust(scope) {
    const raw = await this._repo.getSetting(trustKey(scope)).catch(() => null);
    return trustRecord(raw);
  }

  /**
   * Read-modify-write of one scope's record with compare-and-set, retried: two calls at the same moment can no longer
   * lose a −3 or a pause (red team R1 L03). Writes the change to the proposal's audit trail.
   */
  async _mutateTrust(caller, p, scope, change, describe) {
    const key = trustKey(scope);
    // Calls in this function instance queue per record (red team R2 L18: 25 at once exhausted the retries); compare-and-set
    // with a short random back-off still guards against other instances.
    this._trustLocks ??= new Map();
    const prev = this._trustLocks.get(key) ?? Promise.resolve();
    let release;
    const mine = new Promise((r) => { release = r; });
    const chain = prev.then(() => mine);
    this._trustLocks.set(key, chain);
    await prev;
    forgetCallCache(); // the record may have been changed by the call queued before this one
    try {
      return await this._mutateTrustOnce(caller, p, scope, key, change, describe);
    } finally {
      release();
      if (this._trustLocks.get(key) === chain) this._trustLocks.delete(key);
    }
  }

  async _mutateTrustOnce(caller, p, scope, key, change, describe) {
    for (let attempt = 0; attempt < TRUST_CAS_TRIES; attempt += 1) {
      if (attempt) await new Promise((r) => setTimeout(r, 5 + Math.floor(Math.random() * 20 * attempt)));
      const raw = await this._repo.getSettingRaw(key);
      const cur = trustRecord(raw === null ? null : JSON.parse(raw));
      const next = change(cur);
      if (next === null) return cur; // nothing to record (evidence already counted)
      const { delta, why } = describe(cur);
      const entry = { at: iso(this._clock()), delta, why, score: next.score, level: next.level };
      const saved = { ...next, pausedFor: (next.pausedFor ?? []).slice(-TRUST_PAUSED_FOR_KEPT), history: [...(cur.history ?? []), entry].slice(-TRUST_HISTORY) };
      while (Buffer.byteLength(JSON.stringify(saved)) > TRUST_RECORD_MAX_BYTES && (saved.credited?.length ?? 0) > 0) saved.credited = saved.credited.slice(Math.ceil(saved.credited.length / 4));
      if (await this._repo.casSetting(key, raw, saved, caller?.accountId ?? 'system', this._clock())) {
        const lvl = cur.level === next.level ? `L${next.level}` : `L${cur.level}→L${next.level}`;
        await this._audit(p.id, caller, 'ai_score', `${scope.sample ? 'sample ' : ''}${scope.dept}/${scope.kind} ${delta > 0 ? '+' : ''}${delta} (${why}) · score ${next.score} · ${lvl} · used ${next.passed}/${next.samples}${next.paused ? ' · paused' : ''}${next.pausedFor?.length ? ` · ${next.pausedFor.length} assistant(s) paused` : ''}${next.off ? ' · off' : ''}`, null);
        return saved;
      }
    }
    throw new ConcordiaError(Codes.INTERNAL, 'the AI record changed too often at once; try again');
  }

  /**
   * One scored event (§1B no. 7): the score moves, then the level is recomputed. A made-up quote from the department's own
   * assistant pauses the scope and drops it to L0 at once; one from someone outside the department pauses that person's
   * assistant only (so nobody outside can switch a department's AI off; red team R1 L04) and costs the scope its −3.
   * Otherwise a level falls at once when the record no longer supports it and rises one step at a time. Legal (a department
   * a person must confirm) never goes above L1.
   */
  async _trustEvent(caller, p, scope, { delta, why, checked = null, pause = null, count = 1, evidence = null }) {
    const cap = this._reg.humanConfirm(scope.dept) ? 1 : 2;
    let counted = false; // false when the evidence had already counted and nothing was recorded
    const out = await this._mutateTrust(caller, p, scope, (t) => {
      // The same sentence of the same comment counts once in a scope, however often it is suggested and sent (red team R3
      // L29: one person repeating one sentence reached L2).
      const credited = new Set(t.credited ?? []);
      if (evidence && evidence.some((e) => credited.has(e))) return null; // this proposal (or sentence) already counted
      const next = { ...t, score: t.score + delta, pausedFor: [...(t.pausedFor ?? [])], ...(evidence ? { credited: [...credited, ...evidence.filter((e) => !credited.has(e))].slice(-TRUST_EVIDENCE_KEPT) } : {}) };
      if (checked) { next.samples += count; if (checked === 'passed') next.passed += count; else next.failed += count; }
      if (pause === 'scope') { next.paused = true; next.level = 0; counted = true; return next; }
      if (pause && !next.pausedFor.includes(pause)) next.pausedFor.push(pause);
      const target = next.paused || next.off ? 0 : Math.min(levelFor(next), cap);
      next.level = target < t.level ? target : Math.min(t.level + 1, target);
      counted = true;
      return next;
    }, () => ({ delta, why }));
    return { ...out, counted };
  }

  /**
   * After a department sends its conditions (any submit path): each suggestion it used (or had pre-filled under development 7.12.0) is scored by how
   * much of it was sent: all of it +1 +2, part of it +1 +1, none of it +1 −1 (red team R1 L09). A condition from a
   * suggestion that the department replaces in the same round, before any re-plan, was wrong: −2 (L10).
   */
  async _scoreSubmission(caller, p, dept, constraints) {
    const all = await this._suggestionsOf(p);
    const sent = new Set(constraints.map(canonConstraint));
    const sentTypes = new Set(constraints.map((c) => c.type));
    const by = caller?.accountId ?? 'system';
    // One person's send is at most ONE scored event per scope (red team R3 L29/G5: fifteen suggestions sent at once had
    // added fifteen samples). The first suggestion with a sentence not counted before is scored; the others are closed.
    // A kind of condition that this send does not contain is not judged (L32: departments with two kinds send them apart).
    const scored = new Set();
    const wrongOnce = new Set();
    for (const x of all.filter((y) => y.dept === dept && Array.isArray(y.expect))) {
      const kindTypes = TYPES_BY_CAPABILITY[x.kind] ?? [];
      if (!kindTypes.some((tp) => sentTypes.has(tp))) continue;
      const want = x.expect.map(canonConstraint);
      const keptCount = want.filter((c) => sent.has(c)).length;
      const scope = await this._scopeOf(p, dept, x.kind);
      const key = trustKey(scope);
      if (x.status === 'adopted' || x.status === 'prefilled') {
        const how = keptCount === want.length ? 'all' : keptCount > 0 ? 'part' : 'none';
        if (!(await this._moveSuggestion(p, x.id, ['adopted', 'prefilled'], { status: 'submitted', modified: how !== 'all', submittedRound: p.round ?? 1, ...(scored.has(key) ? { duplicate: true } : {}) }, by))) continue;
        if (scored.has(key) || x.own === false) continue; // outside suggestions never move the department's record (L35)
        // A proposal the sender opened themselves earns nothing: one person cannot open proposals and send their own
        // assistant's suggestions to raise the level alone (red team R8 R8A-2; text variants made each look new).
        if (p.createdBy && p.createdBy === by && !scope.sample) continue; // (sample records are never measurements)
        const delta = TRUST.verified + (how === 'all' ? TRUST.adopted : how === 'part' ? TRUST.modified : TRUST.dismissed);
        // Marked as scored only when the event counted: a suggestion whose sentence counted before leaves room for the next
        // one in this send (red team R11 L67: an old sentence first made a new one in the same send count for nothing).
        if ((await this._trustEvent(caller, p, scope, { delta, why: how === 'all' ? 'sent as suggested (+1 +2)' : how === 'part' ? 'sent after a change (+1 +1)' : 'replaced before sending (+1 −1)', checked: how === 'none' ? 'failed' : 'passed', evidence: evidenceOf(x) })).counted) scored.add(key);
      } else if (x.status === 'submitted' && !x.modified && !x.duplicate && (x.submittedRound ?? 1) === (p.round ?? 1) && keptCount < want.length) {
        if (!(await this._moveSuggestion(p, x.id, ['submitted'], { status: 'superseded' }, by))) continue;
        if (x.own === false || wrongOnce.has(key)) continue; // once per scope per send (red team R4 A: ten −2 from one send)
        wrongOnce.add(key);
        // ...and once per proposal (red team R7 L53)
        await this._trustEvent(caller, p, scope, { delta: TRUST.wrong, why: partyWords(this._reg, 'the department replaced the condition taken from the suggestion in the same round (−2)'), evidence: [`w${shortId(p.id).slice(0, 10)}`] });
      }
    }
  }

  /**
   * Moves one suggestion from one of `from` to a new state with compare-and-set: of two calls at the same moment only one
   * wins, so a suggestion is never used, dismissed or scored twice (red team R2 L18). Returns the new record or null.
   */
  async _moveSuggestion(p, id, from, patch, by) {
    const key = `${suggestPrefix(p)}${id}`;
    for (let attempt = 0; attempt < TRUST_CAS_TRIES; attempt += 1) {
      const raw = await this._repo.getSettingRaw(key);
      if (raw === null) return null;
      const cur = JSON.parse(raw);
      if (!from.includes(cur.status)) return null;
      const next = { ...cur, ...patch };
      if (await this._repo.casSetting(key, raw, next, by, this._clock())) return next;
    }
    return null;
  }

  async _openSuggestion(raw) {
    const { proposalId } = S.parseProposalRef(raw);
    const suggestionId = S.str(raw, 'suggestionId', { max: 20, pattern: /^sug_[0-9a-f]{16}$/ });
    const p = await this._load(proposalId);
    const rec = await this._repo.getSetting(`${suggestPrefix(p)}${suggestionId}`);
    if (!rec || rec.proposalId !== p.id) throw new ConcordiaError(Codes.NOT_FOUND, 'no such suggestion on this proposal');
    if (rec.status !== 'open') throw new ConcordiaError(Codes.STATE_INVALID, `this suggestion is already ${rec.status}`);
    return { p, rec };
  }

  async _suggestionsOf(p) {
    const m = await this._repo.listSettingsPrefix(suggestPrefix(p)).catch(() => new Map());
    return suggestionsIn(m, p.id);
  }

  /** The AI level and record of each department of this proposal, for the kind of condition it sets. */
  async _trustView(p, preloaded = null) {
    const out = [];
    for (const d of p.requiredDepts) {
      for (const kind of this._reg.get(d)?.can ?? []) {
        if (!SUGGEST_KINDS.includes(kind)) continue;
        const scope = await this._scopeOf(p, d, kind, preloaded);
        const t = preloaded ? trustRecord(preloaded.get(trustKey(scope)) ?? null) : await this._trust(scope);
        out.push({ dept: d, kind, sample: Boolean(scope.sample), level: `L${t.level}`, cap: this._reg.humanConfirm(d) ? 'L1' : 'L2', score: t.score, samples: t.samples, passRate: t.samples ? Math.round((t.passed / t.samples) * 1000) / 10 : null, outside: { failed: t.outsideFailed ?? 0, dismissed: t.outsideDismissed ?? 0 }, paused: Boolean(t.paused), pausedAssistants: (t.pausedFor ?? []).length, off: Boolean(t.off), last: t.history?.at(-1) ?? null });
      }
    }
    return out;
  }

  /** What the panel and the progress view show: open suggestions (hidden while that scope is off or paused) and the counts. */
  async _suggestionView(p, preloaded = null, viewer = null) {
    const all = preloaded ? suggestionsIn(preloaded, p.id) : await this._suggestionsOf(p);
    // The quoted sentence comes from a comment the suggester could read; others may not be allowed to (restricted comment
    // visibility). It is shown only to the department it is for, the suggester and administrators (red team R7 L55).
    const mayRead = (x) => !viewer || viewer.admin || viewer.depts.has(x.dept) || x.by === viewer.accountId || x.source === 'sample';
    const trust = await this._trustView(p, preloaded);
    const blocked = new Set(trust.filter((t) => t.off || t.paused).map((t) => `${t.dept}:${t.kind}`));
    // Each suggestion keeps one place in the order they were made, whatever is later used, dismissed or hidden: the panel
    // letters them by it. A quote refused when it arrived was never shown, so it takes no place.
    const places = new Map(all.filter((x) => x.status !== 'rejected')
      .sort((a, b) => (a.at ?? 0) - (b.at ?? 0) || this._reg.keys.indexOf(a.dept) - this._reg.keys.indexOf(b.dept) || String(a.id).localeCompare(String(b.id)))
      .map((x, i) => [x.id, i]));
    const open = all.filter((x) => x.status === 'open' && !blocked.has(`${x.dept}:${x.kind}`)).map((x) => ({ suggestionId: x.id, place: places.get(x.id), dept: x.dept, kind: x.kind, fields: x.fields, quote: mayRead(x) ? x.quote : null, ...(mayRead(x) ? {} : { quoteHidden: true }), commentAt: x.commentAt ?? null, source: x.source, at: iso(x.at), warnings: x.warnings ?? [] }));
    return { suggestions: open, aiSuggestions: suggestionStats(all), aiTrust: trust };
  }

  /**
   * Re-reads the issue's comments as the caller and checks that the quote is one or more whole sentences, word for word,
   * of the comment named by `ref` (after the same Unicode and whitespace normalisation the comment text had). With `hash`
   * instead of a quote it checks the same against a stored hash (the raw quote is not kept). Reasons:
   * comment-changed (a ref handed out earlier and gone now), comment-changed (a comment of that day
   * exists but its text changed), comments-unavailable, unverifiable (the comment was cut to the length Concordia reads),
   * partial-sentence, quote-mismatch (not word for word; refused without a score, R9 direction 1), ref-never-issued (made up). `mayBeUnavailable`: when comments cannot be read at all, an earlier check stands.
   */
  async _verifyQuote(caller, p, ref, quote, { hash = null, mayBeUnavailable = false } = {}) {
    let comments;
    try {
      const ctx = await this._context.forIssue(p.issueKey, { departments: this._reg.keys });
      comments = await this._issueComments(caller, ctx, { maskPii: false });
    } catch {
      comments = { source: 'unavailable', comments: [] };
    }
    if (comments.source !== 'teamwork-graph') {
      return mayBeUnavailable ? { ok: true, at: null } : { ok: false, reason: 'comments-unavailable', message: 'The issue\'s comments could not be read to check the quote, so nothing was suggested.' };
    }
    const c = comments.comments.find((x) => x.ref === ref);
    if (!c) {
      // A ref Concordia handed out earlier and that is gone now: the comment was edited or removed, refused without a score
      // (red team R3 L28). A ref Concordia never handed out for this issue was made up (red team R4 L38).
      // Only a ref positively known as never handed out is made up; if the record cannot be read, no one is blamed (L40).
      let issued = null;
      if (!hash) { try { issued = Boolean(await this._repo.getSetting(`${ISSUED_REFS_PREFIX}${p.issueKey}:${ref}`)); } catch { issued = null; } }
      if (issued === false) {
        // Handed out, but for another issue: an honest mix-up in a chat about several issues, refused without a score (L62).
        let elsewhere = null;
        try { elsewhere = Boolean(await this._repo.getSetting(`${ISSUED_REFS_PREFIX}${ISSUED_ANY}:${ref}`)); } catch { elsewhere = null; }
        if (elsewhere !== false) return { ok: false, reason: 'ref-other-issue', message: `Comment ref ${ref} belongs to another issue's comments. Read this issue's comments with get-context-action and quote from those.` };
      }
      if (issued === false) return { ok: false, reason: 'ref-never-issued', message: `Comment ref ${ref} was never given out by get-context-action for any issue. Use only refs it returns.` };
      return { ok: false, reason: 'comment-changed', message: `No comment with ref ${ref} that you can see on this issue (it may have been edited or removed). Read the comments again with get-context-action.` };
    }
    let span = hash ? sentenceSpanHash(c.text, hash, c.truncated) : sentenceSpan(c.text, quote, c.truncated);
    // Assistants read comments with personal data masked, so a quote (or the hash of one kept with a suggestion) may be of
    // the masked text. Try that too, for both the quote check and the hash check when a person adopts the suggestion.
    if (span !== 'whole') {
      const masked = redactPii(c.text);
      if (masked !== c.text) {
        const maskedSpan = hash ? sentenceSpanHash(masked, hash, c.truncated) : sentenceSpan(masked, quote, c.truncated);
        if (maskedSpan === 'whole' || (span === null && maskedSpan === 'partial')) span = maskedSpan;
      }
    }
    if (span === 'whole') return { ok: true, at: c.at ?? null };
    if (hash) return { ok: false, reason: 'comment-changed', message: 'That comment has changed since it was read.' };
    if (span === 'partial') return { ok: false, reason: 'partial-sentence', message: 'Quote whole sentences: the quote is only part of a sentence in that comment.' };
    if (c.truncated) return { ok: false, reason: 'unverifiable', message: `That comment is longer than the ${COMMENT_CHARS} characters Concordia reads, so this quote cannot be checked.` };
    return { ok: false, reason: 'quote-mismatch', message: 'The quote does not appear word for word in that comment. Copy the sentence exactly, or do not suggest it.' };
  }

  /** Validate a seat role for a proposal: a required department, or `author_fa` when `peer_fa` participates (never external `video_editor`). */
  _seatRoleFor(p, raw) {
    const role = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (!role) throw new ConcordiaError(Codes.SCHEMA, '`dept` is required');
    if (this._policy.knownSupply(role)?.agentSeat === false) throw new ConcordiaError(Codes.FORBIDDEN, 'external video editors do not have an agent seat');
    if (p.requiredDepts.includes(role)) return role;
    const row = this._policy.supply(role);
    if (row?.agentSeat && row.keepers.some((k) => p.requiredDepts.includes(k))) return role;
    throw new ConcordiaError(Codes.SCHEMA, `${role} does not have a seat on this proposal`);
  }

  async _syncSeatState(p, dept, state, extra = null) {
    try {
      const key = seatKey(p, dept);
      const cur = await this._repo.getSetting(key);
      if (!cur || cur.proposalId !== p.id || cur.accountId === ERASED) return;
      const now = this._clock();
      const next = { ...cur, state, ...(extra ?? {}), lastActivityAt: now };
      if (state === 'seated') { next.verified = false; next.evidenceCount = 0; }
      await this._repo.setSetting(key, next, cur.accountId ?? 'system', now);
      this._boardCache?.clear();
    } catch (e) {
      console.error(`ERROR seat state sync failed for ${p.id}/${dept}: ${e?.message ?? e}`);
    }
  }

  async _resetSeatsOnSendBack(p) {
    try {
      const now = this._clock();
      const prefix = seatPrefix(p.issueKey);
      const rows = this._repo.listSettingsPrefix ? await this._repo.listSettingsPrefix(prefix) : new Map();
      for (const [key, cur] of rows.entries()) {
        if (!key.startsWith(prefix) || cur?.proposalId !== p.id || cur.accountId === ERASED) continue;
        if (cur.state === 'done' || cur.state === 'draft_ready') {
          await this._repo.setSetting(key, { ...cur, state: 'seated', verified: false, evidenceCount: 0, lastActivityAt: now }, cur.accountId ?? 'system', now);
        }
      }
      this._boardCache?.clear();
    } catch (e) {
      console.error(`ERROR seat reset on send-back failed for ${p.id}: ${e?.message ?? e}`);
    }
  }

  /** When PM cover starts or ends, vacate any PM agent seat held by the previous person (single batched prefix scan, no N+1). */
  async _vacateStalePmSeats(covering) {
    try {
      const now = this._clock();
      const rows = this._repo.listSettingsPrefix ? await this._repo.listSettingsPrefix(SEAT_PREFIX) : new Map();
      if (!rows.size) return;
      const openById = new Map((await this._repo.listProposalsByState(OPEN_STATES)).map((p) => [p.id, p]));
      // Seats of a request that has closed mean nothing any more: they are removed here (at most MAX_SEAT_PRUNE per run), so the
      // seat rows every board read scans stay bounded by the open requests.
      let pruned = 0;
      const closedChecked = new Map();
      for (const [key, cur] of rows.entries()) {
        if (!key.startsWith(SEAT_PREFIX) || !cur?.proposalId || openById.has(cur.proposalId) || pruned >= MAX_SEAT_PRUNE) continue;
        if (!closedChecked.has(cur.proposalId)) closedChecked.set(cur.proposalId, await this._repo.getProposal(cur.proposalId).catch(() => null));
        const gone = closedChecked.get(cur.proposalId);
        if (gone && ![States.COMMITTED, States.REJECTED].includes(gone.state)) continue;
        await this._repo.setSetting(key, null, 'system', now);
        pruned += 1;
      }
      if (pruned) this._boardCache?.clear();
      if (pruned >= MAX_SEAT_PRUNE) console.error(`ERROR seat cleanup stopped at ${MAX_SEAT_PRUNE} rows; the rest is removed on the next run`);
      // One membership lookup per person, however many seats they hold.
      const memberOf = new Map();
      const rolesOf = async (id) => { if (!memberOf.has(id)) memberOf.set(id, await this._directory.deptsOf(id)); return memberOf.get(id); };
      for (const [key, cur] of rows.entries()) {
        if (!key.startsWith(SEAT_PREFIX) || !cur?.proposalId || !this._policy.coordinators.includes(cur.role)) continue;
        const p = openById.get(cur.proposalId);
        if (!p || !cur.accountId) continue;
        const cover = covering.get(cur.role);
        const stillActive = cur.accountId !== ERASED && (cover
          ? cur.accountId === cover.accountId
          : (await rolesOf(cur.accountId)).has(cur.role));
        if (stillActive) continue;
        await this._repo.setSetting(key, null, 'system', now);
        const safeLbl = (() => { try { return admitFreeText(String(cur.agentLabel ?? 'agent'), 'audit').text.slice(0, SEAT_LABEL_MAX); } catch { return 'agent'; } })();
        await this._audit(p.id, SYSTEM, 'agent_seat_vacated', `${cur.role} (${safeLbl}): holder changed`, p.version);
        this._boardCache?.clear();
      }
    } catch (e) {
      console.error(`ERROR vacating stale PM seats failed: ${e?.message ?? e}`);
    }
  }

  /** Seat the caller's agent on one role of an open proposal. Only a holder of that role (including the active PM deputy) may take the seat. */
  takeSeat(caller, raw) {
    return this._run('take_seat', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      const { proposalId } = S.parseProposalRef(raw);
      const p = await this._load(proposalId);
      await this._requireIssue(accountId, p.issueKey);
      if (!OPEN_STATES.includes(p.state)) throw new ConcordiaError(Codes.STATE_INVALID, 'cannot seat an agent on a closed proposal');
      const role = this._seatRoleFor(p, raw?.dept ?? raw?.role);
      const row = this._policy.knownSupply(role);
      if (row) {
        const mine = await this._freshDeptsOf(accountId);
        if (!row.keepers.some((k) => mine.has(k)) && !(await this._directory.isAdmin?.(accountId))) {
          throw new ConcordiaError(Codes.FORBIDDEN, 'only the instructor role or an administrator can seat an agent here');
        }
      } else {
        await this._requireDept(accountId, role);
      }
      const rawLabel = this._admitLabel(raw?.agentLabel, 'agentLabel', SEAT_LABEL_MAX);
      const key = seatKey(p, role);
      // Read raw and written with a compare-and-set: of two members seating at once, one is told it is taken (red team r4-4 P1-3).
      const existingRaw = await this._repo.getSettingRaw(key);
      const existing = existingRaw === null ? null : JSON.parse(existingRaw);
      if (existing?.proposalId === p.id && existing.accountId && existing.accountId !== accountId && existing.accountId !== ERASED) {
        throw new ConcordiaError(Codes.STATE_INVALID, 'another member already has an agent seated on this role; vacate it first');
      }
      let state = 'seated';
      if (p.state === States.PENDING_SIGNOFF && p.requiredDepts.includes(role)) {
        const arb = await this._repo.getLatestArbitration(p.id);
        if (arb) {
          const signoffs = await this._repo.listSignoffs(arb.id);
          if (signoffs.some((x) => x.dept === role && x.status === 'final' && x.decision === 'ack')) state = 'done';
          else if (signoffs.some((x) => x.dept === role && x.status === 'draft')) state = 'draft_ready';
        }
      }
      const now = this._clock();
      const seatId = `seat_${shortId(`${p.id}:${role}`)}`;
      const entry = { seatId, proposalId: p.id, role, accountId, agentLabel: rawLabel, state, seatedAt: now, lastActivityAt: now };
      if (!(await this._repo.casSetting(key, existingRaw, entry, accountId, now))) throw new ConcordiaError(Codes.STATE_INVALID, 'the seat changed at the same moment; refresh and try again');
      this._boardCache?.clear();
      return { seatId, proposalId: p.id, dept: role, role, agentLabel: rawLabel, state, seatedAt: iso(now), lastActivityAt: iso(now) };
    });
  }

  /** Vacate an agent seat on an open proposal. Callable by the seated holder, a member of the role, or an administrator. */
  leaveSeat(caller, raw) {
    return this._run('leave_seat', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      const { proposalId } = S.parseProposalRef(raw);
      const p = await this._load(proposalId);
      await this._requireIssue(accountId, p.issueKey);
      if (!OPEN_STATES.includes(p.state)) throw new ConcordiaError(Codes.STATE_INVALID, 'cannot change seats on a closed proposal');
      const role = this._seatRoleFor(p, raw?.dept ?? raw?.role);
      const key = seatKey(p, role);
      const curRaw = await this._repo.getSettingRaw(key);
      const cur = curRaw === null ? null : JSON.parse(curRaw);
      if (!cur || cur.proposalId !== p.id) return { proposalId: p.id, dept: role, role, vacated: false };
      const isAdmin = Boolean(await this._directory.isAdmin?.(accountId));
      const mine = await this._freshDeptsOf(accountId);
      const keptBy = this._policy.knownSupply(role)?.keepers;
      const holdsRole = keptBy ? keptBy.some((k) => mine.has(k)) : mine.has(role);
      if (cur.accountId !== accountId && !holdsRole && !isAdmin) {
        throw new ConcordiaError(Codes.FORBIDDEN, 'only the seated holder, a member of this role, or an administrator can vacate this seat');
      }
      const now = this._clock();
      if (!(await this._repo.casSetting(key, curRaw, null, accountId, now))) throw new ConcordiaError(Codes.STATE_INVALID, 'the seat changed at the same moment; refresh and try again');
      this._boardCache?.clear();
      return { proposalId: p.id, dept: role, role, agentLabel: cur.agentLabel ?? null, vacated: true };
    });
  }

  /** Read all active seated agents on a proposal (read-only; skips erased accounts; same viewer gate as get-status). */
  getSeats(caller, raw) {
    return this._run('get_seats', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      const { proposalId } = S.parseProposalRef(raw);
      const p = await this._load(proposalId);
      await this._requireViewer(p, accountId);
      const prefix = seatPrefix(p.issueKey);
      const rows = this._repo.listSettingsPrefix ? await this._repo.listSettingsPrefix(prefix) : new Map();
      const found = [];
      for (const [k, v] of rows.entries()) {
        if (!k.startsWith(prefix) || v?.proposalId !== p.id || !v.role || v.accountId === ERASED) continue;
        found.push(v);
      }
      const [names, asked] = await Promise.all([
        this._names(found.map((x) => x.accountId).filter(Boolean)),
        found.some((x) => x.verified) ? this._repo.listRequests({ proposalId: p.id, status: 'OPEN', kind: 'clarify' }) : [],
      ]);
      return {
        proposalId: p.id,
        seats: found.map((v) => ({
          seatId: v.seatId,
          dept: v.role,
          role: v.role,
          holder: v.accountId === ERASED ? 'Former user' : v.accountId ? (names[v.accountId] ?? v.accountId) : null,
          agentLabel: v.agentLabel,
          state: v.state,
          verified: Boolean(v.verified) && !asked.some((r) => r.toDept === v.role),
          evidenceCount: Number(v.evidenceCount ?? 0),
          seatedAt: v.seatedAt ? iso(v.seatedAt) : null,
          lastActivityAt: v.lastActivityAt ? iso(v.lastActivityAt) : null,
        })),
      };
    });
  }
}
