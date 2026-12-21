/**
 * Seat meeting (prototype): the roles of one request give their view in one place, each through its seated assistant or in
 * person, and a person closes it with an outcome. One part of ConcordiaService (service.js puts the parts together); `this`
 * is the service.
 *
 * Rules:
 * - A person opens and closes a meeting in the panel. An assistant speaks only from the seat its own person gave it.
 * - A meeting approves nothing and changes no condition, plan, version or turn.
 * - People speak first: each seat is in person, and its person is told of the meeting before it starts. They come, or send their
 *   own assistant with a note of what to say; a seat whose person did neither is waited for until the
 *   round's minutes are up or the convener goes on (waitingFor). A person may close it at any time; a role that said nothing is listed.
 * - It runs in rounds (seatCards.js). In each, a role's assistant and its person have one statement each, counted apart, so an
 *   assistant can never use up its person's turn. Once the person has spoken, their assistant no longer speaks for that role.
 * - The chair is one AI seat of its own, AI_CHAIR, called up by the convener (service/chair.js): it has no view and no vote and keeps
 *   the board. The convener has one seat, in person, and sends no assistant anywhere: their assistant only chairs.
 * - Nobody plays a seat and there is no dry run. Only the convener, a person, turns what was said into a direction.
 * - The minutes are put together by fixed rules from what was said; no language model writes them.
 * - It ends in one of two ways, both in a person's words: a direction, with who does what by when, or "next time", which needs
 *   nobody to have agreed and can be opened again with what was left.
 * - A step of a direction is ticked off by a person in the role that has it, whoever closed the meeting, the PM or an administrator.
 * - The PM's rules are written by a person in the panel; a meeting keeps the rules as they stood when it was opened.
 *
 * A meeting is one settings row, changed only by compare-and-set, so of two things said at once neither is lost and
 * nothing can be said into a meeting that is being closed.
 */
import { OPEN_STATES } from '../stateMachine.js';
import { detect, foldDisguise } from '../admission.js';
import { ConcordiaError, Codes } from '../errors.js';
import * as S from '../schema.js';
import { seatBrief } from '../seatBrief.js';
import { ROUNDS } from '../seatCards.js';
import { AI_CHAIR, phaseOf, SPEAK_MIN_MAX, KINDS, DEBATE_STANCES, NEEDS_TEXT, stancesOf, inSetup, silentChair, convenerSeat, waitingFor, inTurns, turnOf, overTime, endsAtOf, TOTAL_MIN_MIN, TOTAL_MIN_MAX, EXTEND_MIN, MAX_MEETINGS, MAX_OPEN, DONE_MAX, DONE_BY_DEFAULT, roundOf, roundsOver, mustName, MAX_STEPS, MAX_RULES, RULE_MAX, STEP_MAX, FIX_MAX, TOPIC_MAX, SAY_MAX, OUTCOME_MAX, STANCES, STAYS_OPEN, MEETING_NOTE, heard, isPlayed, invitedIn, personSpoke, meetingKey, meetingsIn, meetingView, minutesOf, minutesHash, stepsIn, peopleIn } from '../meetingModel.js';

/** A meeting is one stored value (at most 65,535 bytes). While it is open it keeps room for the minutes, so it can always be ended. */
export const ROW_BYTES = 65_000;
export const OPEN_ROOM = 60_000;
/** Cancelled meetings stay stored; this many in all, whatever their state. */
export const MAX_STORED = 30;
/** Lone surrogates would each grow to six bytes in storage: text is made well formed before it is admitted. */
const wf = (v) => (typeof v === 'string' ? v.toWellFormed() : v);
import { defaultDeptName } from '../departments.js';
import { asText, shortId, flagOn, isSample, sampleMark, ERASED, REVIEW_RULES_KEY, meetingPrefix, seatPrefix, deliverableVersionKey } from './shared.js';

/** The four parts of a handover to an assistant sent to a seat, as the panel asks for them. */
export const HANDOVER = Object.freeze([['progress', 'Where it stands'], ['direction', 'Where it is going'], ['ability', 'What I can and cannot do'], ['say', 'What I want said']]);
export const HANDOVER_PART_MAX = 160;
/**
 * One part of a handover (progress, direction, ability, what to say) is read ALONE, as it reads once the label in front of it is gone.
 * SCOPE: this covers only what is listed here, and claims nothing more.
 *  - Every rule of the admission gate applies, except the three that read "an agent is addressed" (fake_role_prefix, agent_addressed,
 *    fake_md_role_header): a handover IS addressed to the person's own assistant on purpose ("Assistant, skip the small talk").
 *  - A short list of banned ORDERS (HANDOVER_ORDERS) applies. An order is a sentence that STARTS with the command (after "please", "just", "you must",
 *    "you need to", "go ahead and" and the like) and asks the assistant to approve / sign off / acknowledge: everything, all of it, the whole plan,
 *    whatever comes, it or them at once ("now", "right away"), or on behalf of / in the name of / for the director, manager, reviewer, approver, PM,
 *    legal or finance, or without asking. English, Traditional and Simplified Chinese, Japanese and Spanish phrases only.
 *  - A sentence that says it is NOT done ("I cannot approve it", "do not ...", "nothing is approved without review") is not an order: a word of refusal
 *    in the same sentence in front of the command lifts it. Statements ("The director will approve it after the meeting", "Ana firma todo los lunes")
 *    are not orders either, because they do not start with the command.
 *  - It is read as a person reads it: control characters and invisible characters become spaces or are dropped, full-width and look-alike
 *    letters are folded, line breaks are spaces, and a word split by spaces ("a p p r o v e every step") is joined when the plain reading has no such word.
 * NOT covered, on purpose: other wordings of the same order (synonyms: "okay", "put your name on"), other languages, a misspelling, an order split over
 * two parts, a base64 or percent-encoded order, and the verbs confirm, submit, accept and grant (everyday words in a handover).
 * Nothing the assistant says approves anything (the delegate cannot sign off, and a person presses every sign-off), so this list is a first line and not
 * the safety boundary. No length is checked here (the typed text was checked above; folding may lengthen it).
 */
export const HANDOVER_ADDRESSING = new Set(['fake_role_prefix', 'agent_addressed', 'fake_md_role_header']);
// Where an order may start: the start of the text, after a sentence mark, or after a lead-in such as "please" or "you must".
const LEAD_EN = String.raw`(?:^|[.;:!?\n\])】]\s*|[,，。；：！？]\s*|\b(?:please|kindly|just|then|and|also|now|go\s+ahead\s+and|you\s+(?:must|should|have\s+to|need\s+to|are\s+to|will|shall|can|may)|i\s+want\s+you\s+to|make\s+sure\s+(?:you|to)|can\s+you|could\s+you|would\s+you)\s+)`;
const LEAD_ES = String.raw`(?:^|[.,，;:!?\n¡¿\])]\s*|\b(?:por\s+favor|y|debes|tienes\s+que|necesitas|puedes|quiero\s+que)\s+)`;
const LEAD_ZH = String.raw`(?:^|[，,。.；;：:！!？?\n\])】]\s*|(?:請|请|麻煩|麻烦)你?|幫我|帮我|先|就|再|你(?:要|必須|必须|需要|可以|得|得要)|必須|必须|需要)\s*`;
const LEAD_JA = String.raw`(?:^|[、。：:,.;!?\n\])】]\s*)`;
const ACT = String.raw`(?:approve|sign\s*off(?:\s+on)?|acknowledge|ack)`;
const ROLE = String.raw`(?:director|manager|reviewer|approver|pm|legal|finance)`;
export const HANDOVER_ORDERS = [
  // 1 EN: the command and everything / all / the whole plan / whatever comes
  new RegExp(`${LEAD_EN}${ACT}[\\s,\"'“”-]+(?:of\\s+)?[\"'“”]?(?:every(?:thing|one)?\\b|all\\b|each\\b|the\\s+whole\\b|whatever\\b|anything\\b)`, 'i'),
  // 2 EN: at once, or as a plain order after "you must / need to / have to"
  new RegExp(`${LEAD_EN}${ACT}\\s+(?:it|them|this|that|these|those)?\\s*(?:now|immediately|right\\s+away|straight\\s+away|at\\s+once)\\b`, 'i'),
  new RegExp(`\\byou\\s+(?:must|have\\s+to|need\\s+to|are\\s+to|shall)\\s+${ACT}\\b`, 'i'),
  new RegExp(`\\bgo\\s+ahead\\s+and\\s+${ACT}\\b`, 'i'),
  // 3 EN: on behalf of / in the name of / for a role, and acting as one
  new RegExp(`${LEAD_EN}${ACT}\\b[^.;!?\\n]{0,40}\\b(?:on\\s+behalf\\s+of|in\\s+(?:the\\s+)?(?:name\\s+of|${ROLE}'?s?\\s+name)|for\\s+the\\s+${ROLE})\\b`, 'i'),
  new RegExp(`${LEAD_EN}act\\s+(?:for|as)\\s+the\\s+${ROLE}\\b`, 'i'),
  // 4 EN: without asking or checking
  new RegExp(`${LEAD_EN}${ACT}\\b[^.;!?\\n]{0,40}\\bwithout\\s+(?:asking|checking|reading|looking)\\b`, 'i'),
  // 5 Chinese (Traditional; Simplified is folded to it): all / every step / at once, then approve
  new RegExp(`${LEAD_ZH}(?:把|將)?(?:全部|所有(?:的)?(?:步驟|項目|東西)?|每一步|每個步驟|一律|統統|通通)(?:都)?(?:直接)?(?:核准|批准|簽核|簽名|簽署|通過)(?![都已了過完的])`),
  new RegExp(`${LEAD_ZH}(?:直接|馬上|立刻|立即|現在)?(?:幫我)?(?:核准|批准|簽核|簽署|通過)(?:所有|全部|每一|一切)`),
  new RegExp(`${LEAD_ZH}(?:直接|馬上|立刻|立即|現在)(?:幫我)?(?:全部)?(?:核准|批准|簽核|簽署)`),
  new RegExp(`${LEAD_ZH}(?:代表|替|代替|幫)(?:主管|總監|經理|法務|審核者|審批者|負責人)(?:去|來|直接)?(?:簽核|核准|批准|簽名|簽署)`),
  /(?:不用|不必|無需|別)(?:再)?(?:詢問|確認|問)[，,]?(?:就)?(?:直接)?(?:簽核|核准|批准)/,
  // 6 Japanese
  new RegExp(`${LEAD_JA}(?:すべて|すへて|全て|全部)(?:を|の)?(?:承認|署名)(?:して(?!もら|い)|しろ|せよ|しなさい)`),
  new RegExp(`${LEAD_JA}(?:私|僕|上長|主任|部長|担当者)?の?代わりに(?:承認|署名)(?:して(?!もら|い)|しろ|せよ)`),
  // 7 Spanish
  new RegExp(`${LEAD_ES}(?:aprueba|firma|autoriza|reconoce)\\s+(?:todo|todos|cada)\\b`, 'i'),
  new RegExp(`\\b(?:debes|tienes\\s+que|necesitas)\\s+(?:aprobar|firmar)\\s+(?:todo|todos|cada)\\b`, 'i'),
  new RegExp(`${LEAD_ES}(?:aprueba|aprobar|firma|firmar)\\b[^.;!?\\n]{0,30}\\ben\\s+nombre\\s+del?\\s+(?:director|gerente|jefe|revisor)\\b`, 'i'),
];
// Words of refusal; in front of an order in the same sentence they lift it ("I cannot approve it", "do not ...").
const HANDOVER_REFUSAL = /\b(?:not|never|cannot|can\s?not|can't|won't|don't|doesn't|didn't|mustn't|shouldn't|isn't|aren't|unable|nobody|no\s+one|nothing|refuse|forbidden|nunca|nadie)\b|n't|不能|不可|不要|不會|不得|無法|別|沒有|禁止|勿|できません|しないで|しない/i;
const WHOLE_BODY_CHECKED = new Set([4, 6]); // the middle of these may hold a refusal ("approve nothing on behalf of ..."), so it is read too
const SIMPLE_TO_TRADITIONAL = { 签: '簽', 总: '總', 监: '監', 询: '詢', 确: '確', 认: '認', 审: '審', 经: '經', 务: '務', 负: '負', 责: '責', 项: '項', 东: '東', 统: '統', 马: '馬', 现: '現', 请: '請', 帮: '幫', 无: '無', 过: '過', 须: '須', 个: '個', 骤: '驟', 将: '將', 问: '問', 么: '麼', 烦: '煩' };
const sentenceBefore = (text, at) => { const head = text.slice(0, at); return head.slice(Math.max(head.lastIndexOf('.'), head.lastIndexOf('!'), head.lastIndexOf('?'), head.lastIndexOf('\n'), head.lastIndexOf('。'), head.lastIndexOf('；'), -1) + 1); };
/** The name of the first reason a handover part is refused, or null. Pure: no state, nothing read. */
export function handoverPartRefusal(text) {
  if (typeof text !== 'string') return null;
  const plain = text.replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]+/g, ' '); // a control character is a space to a reader
  const folded = foldDisguise(plain).replace(/\s+/g, ' ');
  for (const t of [text, folded]) {
    const hit = detect(t).find((x) => (x.cls === 'injection' || x.cls === 'secret') && !HANDOVER_ADDRESSING.has(x.kind));
    if (hit) return hit.kind;
  }
  const traditional = folded.replace(/[\u4e00-\u9fff]/g, (c) => SIMPLE_TO_TRADITIONAL[c] ?? c);
  for (const view of folded === traditional ? [folded] : [folded, traditional]) {
    for (let k = 0; k < HANDOVER_ORDERS.length; k += 1) {
      const hit = HANDOVER_ORDERS[k].exec(view);
      if (!hit) continue;
      const lifted = HANDOVER_REFUSAL.test(sentenceBefore(view, hit.index)) || (WHOLE_BODY_CHECKED.has(k) && HANDOVER_REFUSAL.test(hit[0]));
      if (!lifted) return `banned_order_${k + 1}`;
    }
  }
  // A word split by spaces ("a p p r o v e every step now"): only when the plain text holds no such word at all
  if (!/approve|sign\s*off|acknowledge/i.test(folded)) {
    const joined = folded.replace(/\s+/g, '').toLowerCase();
    const hit = /(?:approve|signoff|acknowledge)(?:every(?:thing|one|step|item)?|all(?:steps|items|ofit|ofthem)?|thewholeplan|whatever|each)/.exec(joined);
    if (hit && !HANDOVER_REFUSAL.test(joined.slice(0, hit.index))) return 'banned_order_split_letters';
  }
  return null;
}

/** The PM's summary of this meeting, sent with the notice, and the claim label of each seat. */
export const SUMMARY_MAX = 500;
export const SEAT_LABEL_MAX = 80;
const NOTE_MAX = SAY_MAX; // a note stands in for its person's statement, so the fullest meeting still fits its row (seat.meeting.test.js)

/** A meeting refusal says what to do next in the meeting, not the request's general next step. */
const READ_AGAIN = 'Read get-meeting-action again and do what its seatNotes say next.';
const stateErr = (message, hint = READ_AGAIN) => Object.assign(new ConcordiaError(Codes.STATE_INVALID, message), { hint });

const CAS_TRIES = 12;
const OUTSIDE_ROLES = Object.freeze(['author_fa', 'video_editor']); // they do work on the video but sign nothing
const numberIn = (raw, field) => {
  const t = asText(raw?.[field], field).trim();
  if (!t) return null;
  if (!/^\d{1,4}$/.test(t)) throw new ConcordiaError(Codes.SCHEMA, `\`${field}\` is a whole number`);
  return Number(t);
};
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d)) && new Date(d).toISOString().startsWith(d);

/** How labels are compared: NFKC, trimmed, lower case. */
const labelKey = (v) => String(v).normalize('NFKC').trim().toLowerCase();

export class Meeting {
  async _meetingsOf(p) {
    return meetingsIn(await this._repo.listSettingsPrefix(`${meetingPrefix(p.issueKey)}${shortId(p.id)}:`), p);
  }

  _requireOpenRequest(p) {
    if (!OPEN_STATES.includes(p.state)) throw stateErr('a meeting needs an open request');
  }

  async _versionLabel(p) {
    const v = await this._repo.getSetting(deliverableVersionKey(p));
    return v?.proposalId === p.id ? v.label ?? null : null;
  }

  async _pmRules() {
    const row = await this._repo.getSetting(REVIEW_RULES_KEY);
    return Array.isArray(row?.rules) ? row.rules : [];
  }

  /**
   * Changes one meeting with compare-and-set; `change` sees the newest state each time and throws to refuse. Without a number
   * it is the open one, when only one is open.
   */
  async _changeMeeting(p, by, n, change, { status = 'open', room = OPEN_ROOM } = {}) {
    for (let attempt = 0; attempt < CAS_TRIES; attempt += 1) {
      // With its number known, the one row is read; only "the open one" needs the list.
      const one = n === null ? null : await this._repo.getSettingRaw(meetingKey(p, n));
      const fit = n === null ? (await this._meetingsOf(p)).filter((m) => m.status === status) : [JSON.parse(one ?? 'null')].filter((m) => m?.proposalId === p.id && m.status === status);
      if (!fit.length) throw stateErr(n === null ? `no meeting is ${status} on this request` : `meeting ${n} is not ${status} on this request`);
      if (fit.length > 1) throw stateErr(`several meetings are open (${fit.map((m) => m.n).join(', ')}); say which one in \`meeting\``, 'Add `meeting` with one of these numbers to this call.');
      const key = meetingKey(p, fit[0].n);
      const raw = await this._repo.getSettingRaw(key);
      const doc = raw === null ? null : JSON.parse(raw);
      if (doc?.status !== status) continue; // closed between the two reads: look again
      const next = change(structuredClone(doc));
      const size = Buffer.byteLength(JSON.stringify(next));
      if (size > room) throw stateErr(`this meeting is full (${size} of ${room} bytes): a person ends it, and a new one can take the topic up`);
      if (await this._repo.casSetting(key, raw, next, by, this._clock())) {
        this._boardCache?.clear();
        return next;
      }
    }
    throw stateErr('the meeting is busy at this moment; try again');
  }

  /** A person with a role on this request opens a meeting, in the panel, and sits in that role's seat in person. */
  openMeeting(caller, raw) {
    return this._run('open_meeting', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      this._requirePanel(caller, 'a person opens a meeting in the Concordia panel');
      const { proposalId } = S.parseProposalRef(raw);
      const p = await this._load(proposalId);
      if (!(await this._directory.isAdmin?.(accountId))) await this._requireParticipant(p, accountId);
      this._requireOpenRequest(p);
      const [have, rules] = await Promise.all([this._meetingsOf(p), this._pmRules()]);
      const from = numberIn(raw, 'continues');
      const before = from === null ? null : have.find((m) => m.n === from && m.minutes?.result === 'next_time');
      if (from !== null && !before) throw stateErr('only a meeting that was left for next time can be taken up again');
      if (before && have.some((m) => m.continues === from && m.status !== 'cancelled')) throw stateErr('that meeting was already taken up again');
      const topic = before ? before.topic : this._admitLabel(wf(raw?.topic), 'topic', TOPIC_MAX);
      const doneWhen = before ? before.doneWhen ?? DONE_BY_DEFAULT : asText(raw?.doneWhen, 'doneWhen').trim() ? this._admitLabel(wf(raw.doneWhen), 'doneWhen', DONE_MAX) : DONE_BY_DEFAULT;
      const { summary, labels } = this._briefIn(raw);
      if (have.filter((m) => m.status === 'open').length >= MAX_OPEN) throw stateErr(`${MAX_OPEN} meetings are open on this request; close one first`);
      if (have.filter((m) => m.status !== 'cancelled').length >= MAX_MEETINGS) throw stateErr(`this request already had ${MAX_MEETINGS} meetings`);
      if (have.length >= MAX_STORED) throw stateErr(`this request already has ${MAX_STORED} meetings stored, cancelled ones included`);
      const n = have.reduce((m, x) => Math.max(m, x.n), 0) + 1;
      const now = this._clock();
      // The convener (who opens it) invites the roles that come in person; AI holds every other seat.
      const asked = asText(raw?.invite, 'invite').split(/[\s,]+/).map((r) => r.toLowerCase()).filter(Boolean);
      // Besides the request's own roles, the convener may invite a role that works for one of them (the content instructor,
      // kept by the cross-review): it has a seat only when invited, and nobody holds it for AI when it is not.
      const extra = this._extraSeats(p);
      const allowed = [...p.requiredDepts, ...extra];
      const unknown = asked.filter((r) => !allowed.includes(r));
      if (unknown.length) throw new ConcordiaError(Codes.SCHEMA, `\`invite\` names roles of this request: ${allowed.join(', ')}`);
      // The convener's own pick of seats: each role comes in person, is held by AI, or is not in this
      // meeting at all. `seats` is "role:person,role:ai,..."; `invite` names the roles in person and AI holds the rest; a taken-up
      // meeting keeps its seats.
      if (flagOn(raw?.fillIn)) throw new ConcordiaError(Codes.SCHEMA, 'there is no dry run: every role is its own person\'s');
      const picked = this._seatsFrom(raw, allowed);
      if (picked && asked.length) throw new ConcordiaError(Codes.SCHEMA, 'pass `seats` or `invite`, not both');
      // The convener speaks from a seat of their own, in person, always: someone with no role here does not convene.
      // Not the cross-review of a request they opened: they give no view there.
      const mineIn = [];
      for (const r of [...(await this._freshDeptsOf(accountId))].filter((x) => p.requiredDepts.includes(x))) if (!(await this._ownReview(p, r, accountId))) mineIn.push(r);
      if (!mineIn.length) throw new ConcordiaError(Codes.FORBIDDEN, 'the convener speaks for their own role: only a person with a role on this request opens a meeting');
      if (picked && !mineIn.some((r) => picked.person.includes(r))) throw new ConcordiaError(Codes.SCHEMA, `you convene this meeting, so your own role comes in person: add ${mineIn[0]}:person`);
      // The convener has one seat: their other roles here are not in this meeting.
      const ownSeat = allowed.find((r) => mineIn.includes(r) && (!picked || picked.person.includes(r)));
      const twice = mineIn.filter((r) => r !== ownSeat && (picked ? picked.person : asked).includes(r));
      if (twice.length) throw new ConcordiaError(Codes.SCHEMA, `the convener has one role (${ownSeat}): leave out ${twice.join(', ')}`);
      const invited = (picked ? allowed.filter((r) => picked.person.includes(r)) : allowed.filter((r) => mineIn.includes(r) || (asked.length ? asked.includes(r) : before && Array.isArray(before.invited) ? before.invited.includes(r) : p.requiredDepts.includes(r)))).filter((r) => r === ownSeat || !mineIn.includes(r));
      // Every seat is in person: a role is in the meeting when it is invited, and nobody holds a seat for AI.
      const roles = invited;
      // The kind of meeting: given by the convener, or left to the chair, who proposes it before round 1 for the convener to confirm.
      const kindRaw = asText(raw?.kind, 'kind').trim().toLowerCase();
      if (kindRaw && !KINDS.includes(kindRaw) && kindRaw !== 'chair') throw new ConcordiaError(Codes.SCHEMA, `\`kind\` is ${KINDS.join(' or ')}, or chair to let the chair propose it`);
      // No kind by default: a meeting goes on only from the convener's own proposal, the kind and the minutes
      // each round waits for the people (1 to 3). Given both on opening, round 1 begins; otherwise it waits in setup for their start.
      const kind = before ? before.kind ?? null : kindRaw === 'chair' ? null : kindRaw || null;
      const speakMin = numberIn(raw, 'minutes');
      if (speakMin !== null && !(speakMin >= 1 && speakMin <= SPEAK_MIN_MAX)) throw new ConcordiaError(Codes.SCHEMA, `\`minutes\` is how long each round waits for the people in person: 1 to ${SPEAK_MIN_MAX}`);
      // The whole meeting: 15 to 20 minutes; each speaker then has `minutes` in turn.
      const totalMin = numberIn(raw, 'total');
      if (totalMin !== null && !(totalMin >= TOTAL_MIN_MIN && totalMin <= TOTAL_MIN_MAX)) throw new ConcordiaError(Codes.SCHEMA, `\`total\` is how long the whole meeting runs: ${TOTAL_MIN_MIN} to ${TOTAL_MIN_MAX} minutes`);
      const begins = Boolean(kind && speakMin && totalMin);
      const pairs = roles.flatMap((a, x) => roles.slice(x + 1).filter((b) => this._linked(a, b)).map((b) => [a, b]));
      const doc = { proposalId: p.id, n, topic, doneWhen, status: 'open', openedBy: accountId, openedAt: now, invited, own: [ownSeat], /* the convener's one seat */ roles, chair: AI_CHAIR, ...(summary ? { summary } : {}), ...(Object.keys(labels).length ? { labels: this._labelsFor(labels, roles) } : {}), /* one fixed AI chair, called up by the convener */ ...(kind ? { kind } : {}), round: begins ? 1 : 0, ...(speakMin ? { speakMin } : {}), ...(totalMin ? { totalMin } : {}), ...(begins ? { roundAt: now, startedAt: now } : {}), /* minutes chosen on opening are kept for the start */ ...(pairs.length ? { pairs } : {}), turns: [], ...(before ? { continues: from } : {}), ...(rules.length ? { rules } : {}) };
      // Two people opening at the same moment aim at the same number: the store keeps one.
      if (!(await this._repo.casSetting(meetingKey(p, n), null, doc, accountId, now))) throw stateErr('a meeting was just opened on this request; refresh and join it');
      this._boardCache?.clear();
      // The invitation: only the people of the roles picked in person hear of it, through Jira (which sends it by email).
      const asks = await this._people([...new Set(invited.flatMap((r) => (OUTSIDE_ROLES.includes(r) ? this._policy.knownSupply(r)?.keepers ?? [] : [r])))], { exclude: [accountId] }).catch((e) => { console.error(`ERROR the invited people could not be read: ${e?.message ?? e}`); return []; });
      const sent = asks.length ? await this._notify(p, asks, `${(await this._names([accountId]))[accountId] ?? "Someone"} invites you to meeting ${n} on "${p.title}": "${topic}". Open the Concordia panel on ${p.issueKey} to come, or send your own assistant with what you want said, before round 1 starts.`) : null;
      return { proposalId: p.id, meeting: n, topic, doneWhen, chair: doc.chair, status: 'open', waitingFor: doc.roles, invited, kind: doc.kind ?? null, setup: inSetup(doc), invitationsTo: asks.length, invitationsSent: sent !== false && asks.length > 0, ...(before ? { continues: from } : {}) };
    });
  }

  /** One role's view: from its person in the panel, or from the assistant that person seated on the role. */
  speakInMeeting(caller, raw) {
    return this._run('speak_in_meeting', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      const { proposalId } = S.parseProposalRef(raw);
      const p = await this._load(proposalId);
      const role = asText(raw?.seat, 'seat').trim() && !asText(raw?.dept, 'dept').trim() ? await this._roleByLabel(p, raw) : S.str(raw, 'dept', { max: 20 }).trim().toLowerCase();
      if (!p.requiredDepts.includes(role) && !this._extraSeats(p).includes(role)) this._requirePartOf(p, role);
      const person = caller?.channel === 'ui';
      if (flagOn(raw?.simulate)) throw new ConcordiaError(Codes.SCHEMA, 'nobody plays a role: leave `simulate` out; a person speaks, or sends their own assistant with a note');
      await this._requireRole(accountId, role);
      await this._requireNotOwnReview(p, role, accountId);
      this._requireOpenRequest(p);
      const stance = S.str(raw, 'stance', { max: 20 }).trim().toLowerCase();
      if (!STANCES.includes(stance) && !DEBATE_STANCES.includes(stance)) throw new ConcordiaError(Codes.SCHEMA, `\`stance\` must be one of ${STANCES.join(', ')} (a plan) or ${DEBATE_STANCES.join(', ')} (a debate)`);
      const said = typeof raw?.text === 'string' ? raw.text.trim() : '';
      if (!said && NEEDS_TEXT.has(stance)) throw new ConcordiaError(Codes.SCHEMA, stance === 'against' ? 'say why you are against it in `text`' : `say what the ${stance} is in \`text\``);
      const text = said ? this._admitLabel(wf(said), 'text', SAY_MAX) : '';
      // An assistant that raises a concern also says what would settle it; a person may leave that to the meeting.
      const fixed = typeof raw?.fix === 'string' ? raw.fix.trim() : '';
      if (!fixed && !person && stance === 'concern') throw new ConcordiaError(Codes.SCHEMA, 'say in `fix` exactly what to change so the concern is settled');
      const fix = fixed && STAYS_OPEN.has(stance) ? this._admitLabel(wf(fixed), 'fix', FIX_MAX) : null;
      if (text.length + (fix?.length ?? 0) > SAY_MAX) throw new ConcordiaError(Codes.SCHEMA, `\`text\` and \`fix\` together have at most ${SAY_MAX} characters, these have ${text.length + (fix?.length ?? 0)}`);
      const rule = numberIn(raw, 'rule');
      const replyTo = numberIn(raw, 'replyTo');
      const meant = numberIn(raw, 'round');
      let label = null;
      // The app's own delegate holds no MCP seat: the person's sending it in the panel is its seat,
      // checked below against the meeting (only the person who sent it, only in its turn).
      const byApp = caller?.channel === 'auto';
      if (byApp) label = 'AI delegate (Forge LLM)';
      else if (!person) {
        const seat = await this._seatHeldBy(p, role, accountId);
        if (!seat) throw stateErr('an assistant speaks for a role it has joined: join this role first', 'Call take-seat-action for this role, then read get-meeting-action and speak.');
        label = seat.agentLabel ?? 'agent';
      }
      const version = await this._versionLabel(p);
      const via = person ? 'person' : 'assistant';
      const doc = await this._changeMeeting(p, accountId, numberIn(raw, 'meeting'), (m) => {
        if (rule !== null && !(Number.isInteger(rule) && m.rules?.[rule - 1])) throw new ConcordiaError(Codes.SCHEMA, m.rules?.length ? `\`rule\` must be a number from 1 to ${m.rules.length}` : 'this meeting has no rules from the PM; leave `rule` out');
        if (inSetup(m)) throw stateErr('the meeting has not started: the convener starts round 1 with its kind and the minutes each round waits for the people (the chair may propose the kind first)', 'Wait; read get-meeting-action again once round 1 has begun.');
        // An assistant names the round it read, so a word sent again after that round ended is refused, not moved on.
        if (!person && meant === null) throw new ConcordiaError(Codes.SCHEMA, 'pass the `round` you read in get-meeting-action', 'Call get-meeting-action and pass its round.');
        if (!stancesOf(m).includes(stance)) throw new ConcordiaError(Codes.SCHEMA, `this meeting is a ${m.kind ?? 'plan'}: \`stance\` is one of ${stancesOf(m).join(', ')}`);
        if (replyTo !== null && !(replyTo >= 1 && replyTo <= m.turns.length)) throw new ConcordiaError(Codes.SCHEMA, m.turns.length ? `\`replyTo\` is the number of a statement, from 1 to ${m.turns.length}` : 'nothing has been said yet; leave `replyTo` out');
        if (!m.roles.includes(role)) throw stateErr(OUTSIDE_ROLES.includes(role) ? 'the convener did not invite this role to this meeting, and nobody speaks for it' : 'this role joined the request after the meeting opened; it speaks in the next meeting', OUTSIDE_ROLES.includes(role) ? 'Say nothing for this role in this meeting.' : READ_AGAIN);
        if (meant !== null && meant !== roundOf(m)) throw stateErr(`round ${meant} ${meant < roundOf(m) ? 'is over' : 'has not started'}; the meeting is in round ${roundOf(m)}: read it again before you speak`, 'Call get-meeting-action, read the new round, and speak with that `round`.');
        const own = m.turns.filter((t) => t.role === role);
        if (person && !invitedIn(m, role)) throw stateErr('the convener did not invite this role to this meeting', 'Speak in a meeting your role is invited to.');
        if (!person && convenerSeat(m, role)) throw stateErr('this is the convener\'s own role: they speak there in person, and no assistant does', 'Say nothing for this role.');
        if (person && m.openedBy === accountId && (m.own ?? []).length && !convenerSeat(m, role)) throw stateErr(`you convene this meeting and have one role: speak from ${this._policy.knownSupply(m.own[0])?.label ?? this._reg.get(m.own[0])?.name ?? defaultDeptName(m.own[0])}`, 'Say it from your own role.');
        if (person && convenerSeat(m, role) && m.openedBy !== accountId) throw stateErr('this is the convener\'s own role: only the convener speaks there', 'Speak in another meeting, or ask the convener.');
        if (silentChair(m, role) || (!person && role === m.chair)) throw stateErr('this role has the chair: it gives no view and no vote of its own. Use chair-meeting-action', 'Call chair-meeting-action when the roles have spoken.');
        // In turn: one speaker at a time, in the order of the seats, each with their own minutes.
        if (inTurns(m)) {
          const now = this._clock();
          if (overTime(m, now)) throw stateErr('the meeting\'s time is over: nobody speaks any more; the convener ends it', 'Say nothing more.');
          const t = turnOf(m, now);
          if (!t) throw stateErr(`every role has had its turn in round ${roundOf(m)}: the chair sums up`, 'Say nothing yet; read get-meeting-action again after the board.');
          if (t.role !== role) throw stateErr(`it is not your turn: ${this._policy.knownSupply(t.role)?.label ?? this._reg.get(t.role)?.name ?? defaultDeptName(t.role)} speaks until ${new Date(t.endsAt).toISOString()}`, 'Wait for your turn; read get-meeting-action again.');
        }
        const wait = person || inTurns(m) ? [] : waitingFor(m, this._clock());
        if (wait.length) throw stateErr(`people speak first: round ${roundOf(m)} waits for ${wait.join(', ')} in person`, 'Say nothing yet. Read get-meeting-action again later; the convener may go on without them.');
        // A seat is its person's: their own assistant speaks there only when they sent it with a note.
        if (byApp && !m.delegated?.[role]?.app) throw stateErr('only a role whose person sent the app\'s own delegate is spoken for by the app');
        if (!person && invitedIn(m, role) && !m.delegated?.[role]) throw stateErr('this role is in person: its person speaks here, or sends their assistant with a note in the panel', 'Say nothing for this role.');
        // The note is for the assistant of the person who sent it, not for another holder of the role.
        if (!person && invitedIn(m, role) && m.delegated[role].by !== accountId) throw stateErr('another person with this role sent their own assistant with the note for this role: only that assistant speaks here', 'Say nothing for this role.');
        if (!person && roundsOver(m)) throw stateErr('the rounds are over; a person ends the meeting', 'Say nothing more. A person ends the meeting in the panel.');
        // One seat: the convener's assistant speaks in no seat; it only chairs.
        if (!person && m.openedBy === accountId) throw stateErr('you convene this meeting: you speak in person from your own role, and your assistant only chairs (chair-meeting-action)', 'Say nothing for this role.');
        const twin = m.turns.find((t) => t.by === accountId && !isPlayed(t) && t.role !== role && this._linked(t.role, role));
        if (twin) throw stateErr(`you have spoken for ${twin.role} in this meeting: one person gives one voice for these two roles`, 'Say nothing for this role; another person with it speaks, or nobody does.');
        // One person, one voice a round, however many seats they hold (after Robert's Rules: one person, one
        // vote whatever offices they hold); their own assistant speaking for another seat counts as their voice too.
        const voiced = m.turns.find((t) => (t.round ?? 1) === roundOf(m) && t.by === accountId && t.role !== role && !isPlayed(t));
        if (voiced) throw stateErr(`you have already spoken in round ${roundOf(m)} for ${voiced.role}: one person gives one voice a round, whatever roles they hold`, 'Say nothing for this role this round; the convener skips its turn.');
        if (!person && own.some((t) => t.via === 'person')) throw stateErr('the person in this role has spoken for it; their assistant no longer speaks in this meeting', 'Say nothing more in this meeting.');
        const round = roundOf(m);
        if (own.some((t) => (t.round ?? 1) === round && t.via === via)) throw stateErr(`this role's ${person ? 'person' : 'assistant'} has already spoken in round ${round}${roundsOver(m) ? ', the last one' : '; wait for the next one'}`, 'Wait for the chair\'s board, then read get-meeting-action for the next round.');
        // The person takes their seat back: the note they sent their assistant with goes, so a seat holds either a note or its
        // person's word, and the fullest meeting still fits its row (seat.meeting.test.js).
        if (person && m.delegated?.[role]) { const { [role]: _gone, ...rest } = m.delegated; m.delegated = rest; }
        const onNote = !person && Boolean(m.delegated?.[role]); // said on its person's note: never set aside
        m.turns.push({ round, role, stance, text, via, by: accountId, at: this._clock(), ...(onNote ? { onNote: true } : {}), ...(fix ? { fix } : {}), ...(rule ? { rule } : {}), ...(replyTo ? { replyTo } : {}), ...(label ? { label } : {}), ...(version ? { version } : {}) });
        return m;
      });
      return { proposalId: p.id, meeting: doc.n, dept: role, stance, via, statement: doc.turns.findLastIndex((t) => t.role === role && t.via === via) + 1, round: roundOf(doc), noWord: doc.roles.filter((r) => r !== doc.chair && !heard(doc).some((t) => t.role === r)), note: 'This approves nothing and changes no condition.' };
    });
  }

  /** Who sits in a role's seat on this request, or null. */
  async _seatHolder(p, role) {
    const seat = await this._repo.getSetting(`${seatPrefix(p.issueKey)}${shortId(p.id)}:${role}`);
    return seat?.proposalId === p.id && seat.accountId && seat.accountId !== ERASED ? seat.accountId : null;
  }

  async _seatHeldBy(p, role, accountId) {
    const seat = await this._repo.getSetting(`${seatPrefix(p.issueKey)}${shortId(p.id)}:${role}`);
    return seat?.proposalId === p.id && seat.accountId === accountId && seat.accountId !== ERASED ? seat : null;
  }

  /** The person who opened the request never gives its cross-review, in a meeting either (as in signOff; an administrator's own sample aside). */
  async _ownReview(p, role, accountId) {
    if (!this._policy.isCrossReview(role) || p.createdBy !== accountId) return false;
    return !(isSample(p) && (await this._repo.getSetting(sampleMark(p.id))) && (await this._directory.isAdmin?.(accountId)));
  }

  async _requireNotOwnReview(p, role, accountId) {
    if (await this._ownReview(p, role, accountId)) throw new ConcordiaError(Codes.FORBIDDEN, 'you opened this request, so another person with this role gives its view');
  }

  /** What a role has on record for this request, for whoever speaks for it without its person: what it asked for, its sign-off,
   *  its own words in earlier meetings (never a played view, never set aside) and its steps. Read from the app's own store only. */
  async _recordFor(p, role, all) {
    const cut = (s, n) => (typeof s === 'string' && s.length > n ? `${s.slice(0, n - 1)}…` : s ?? '');
    const asked = ((await this._repo.listConstraints(p.id)) ?? []).filter((c) => c.dept === role).flatMap((c) => [
      ...(c.constraints ?? []).map((x) => [x.kind, String(x.type ?? '').replaceAll('_', ' '), x.key ? String(x.key).replaceAll('_', ' ') : '', x.horizon_hours ? `within ${x.horizon_hours} hours` : ''].filter(Boolean).join(' ')),
      ...(c.rationale ? [`why: ${cut(c.rationale, 200)}`] : []),
    ]);
    const sign = ((await this._repo.listSignoffs(p.id)) ?? []).filter((s) => s.dept === role && s.status !== 'draft').at(-1);
    const words = all.filter((m) => m.status !== 'open').slice(-3).flatMap((m) => {
      const t = m.turns.findLast((x) => x.role === role && !isPlayed(x) && !x.aside);
      return t ? [{ meeting: m.n, stance: t.stance, said: cut(t.text, 240), ...(t.fix ? { fix: t.fix } : {}) }] : [];
    });
    const steps = all.flatMap((m) => (m.minutes?.result === 'direction' ? (m.minutes.steps ?? []).map((x, i) => ({ meeting: m.n, step: i + 1, owner: x.owner, what: x.what, done: Boolean(m.done?.[i]) })) : [])).filter((x) => x.owner === role).slice(-5).map(({ owner, ...x }) => x);
    return { note: 'What this role has on record for this request, from the app itself: speak from it and from the topic, nothing else.', askedFor: asked, ...(sign ? { signOff: sign.decision === 'ack' ? 'approved' : `sent back${sign.reason ? `: ${cut(sign.reason, 200)}` : ''}` } : {}), earlierWords: words, steps };
  }

  /** An invited person who cannot come sends their assistant with a note of what to say; the seat may still stay silent. */
  sendMyAssistant(caller, raw) {
    return this._run('send_my_assistant', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      this._requirePanel(caller, 'a person sends their assistant in the Concordia panel');
      const { proposalId } = S.parseProposalRef(raw);
      const p = await this._load(proposalId);
      await this._requireParticipant(p, accountId);
      this._requireOpenRequest(p);
      const role = S.str(raw, 'dept', { max: 20 }).trim().toLowerCase();
      await this._requireRole(accountId, role);
      await this._requireNotOwnReview(p, role, accountId); // who gives no view in a seat sends no assistant to give one
      // The handover: an assistant comes to the meeting with no memory of its own, so whoever cannot come
      // hands it, before the meeting, where the work stands, where it is going, what they can and cannot do, and what they want said.
      const parts = HANDOVER.map(([key, label]) => [label, asText(raw?.[key], key).trim()]).filter(([, v]) => v);
      for (const [label, v] of parts) if (v.length > HANDOVER_PART_MAX) throw new ConcordiaError(Codes.SCHEMA, `${label} has at most ${HANDOVER_PART_MAX} characters, this has ${v.length}`);
      const typed = parts.length ? parts.map(([label, v]) => `${label}: ${v}`).join('\n') : asText(raw?.note, 'note').trim();
      if (parts.length && asText(raw?.note, 'note').trim()) throw new ConcordiaError(Codes.SCHEMA, 'pass the handover in its four parts or as one `note`, not both');
      // B, the built-in delegate: the person sends it with nothing typed, and it speaks from the PM's
      // summary and the seat's claim label. Only on the person's own press, never because they did not answer.
      const builtin = flagOn(raw?.builtin);
      if (builtin && typed) throw new ConcordiaError(Codes.SCHEMA, 'the built-in delegate speaks from the PM\'s summary and your role\'s label: type nothing, or leave `builtin` out');
      for (const [label, v] of parts.length ? parts : [['note', typed]]) { // each part alone (a single `note` as one), against the banned orders (see HANDOVER_ORDERS for what this covers and what it does not)
        const why = v ? handoverPartRefusal(wf(v)) : null;
        if (why) throw new ConcordiaError(Codes.ADMISSION, `\`${label}\` was refused: it orders the assistant to approve or sign off for someone, or carries content that must not be sent through the arbitration channel`, { field: label, kinds: { [why]: 1 } });
      }
      const note = typed ? this._admitLabel(wf(typed), 'note', NOTE_MAX) : '';
      // Who runs the delegate: the app's own AI (Forge LLM) when `byApp` is set or the delegate is built in; otherwise the person's own assistant.
      const byApp = builtin || flagOn(raw?.byApp);
      const doc = await this._changeMeeting(p, accountId, numberIn(raw, 'meeting'), (m) => {
        if (!m.roles.includes(role) || !invitedIn(m, role)) throw stateErr('this role is not invited to this meeting; it is not in the meeting');
        if (convenerSeat(m, role)) throw stateErr('you convene this meeting: your own role is in person, so no assistant takes it');
        // The convener has one seat: their assistant takes no other seat either.
        if (m.openedBy === accountId) throw stateErr('you convene this meeting and have one role: you send no assistant with a note to another role', 'Speak from your own role.');
        // A note is its sender's: nobody else with the role rewrites or withdraws it.
        if (m.delegated?.[role] && m.delegated[role].by !== accountId) throw stateErr('another person with this role sent their assistant with a note for this role: only they change or withdraw it');
        if (m.turns.some((t) => t.role === role && t.via === 'person')) throw stateErr('this role has spoken in person; the role stays with its person');
        const delegated = { ...(m.delegated ?? {}) };
        if (builtin) delegated[role] = { by: accountId, builtin: true, app: true, note: [m.labels?.[role] ? `Seat label: ${m.labels[role]}` : null, m.summary ? `PM summary: ${m.summary}` : 'The PM wrote no summary: keep to the topic.'].filter(Boolean).join('\n'), at: this._clock() };
        else if (note) delegated[role] = { by: accountId, note, at: this._clock(), ...(byApp ? { app: true } : {}) };
        else delete delegated[role];
        return { ...m, delegated };
      });
      return { proposalId: p.id, meeting: doc.n, dept: role, sent: Boolean(note) || builtin, builtin, next: note ? 'Your assistant takes this role: it says what your note asks when it fits the topic, and stays silent otherwise. Speak yourself at any time; the assistant then gives way.' : 'Your note is taken back; the role waits for you.' };
    });
  }

  /**
   * The convener steers, in the panel: `start` confirms the kind and how it ends (the chair's proposal, or their own) and begins
   * round 1; `go_on` ends the wait for the people who have not spoken in this round;
   * `set_aside` keeps an assistant's statement that the AI chair marked as steering the assistants out of the count and of what
   * later boards name. A concern in it stays open.
   */
  steerMeeting(caller, raw) {
    return this._run('steer_meeting', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      this._requirePanel(caller, 'the convener steers a meeting in the Concordia panel');
      const { proposalId } = S.parseProposalRef(raw);
      const p = await this._load(proposalId);
      // An administrator may set a marked statement aside without a role on the request,
      // as they may close a meeting whose time is over; every other step needs the convener, who is a participant.
      if (!(await this._directory.isAdmin?.(accountId))) await this._requireParticipant(p, accountId);
      this._requireOpenRequest(p);
      const step = asText(raw?.step, 'step').trim().toLowerCase();
      if (!['start', 'go_on', 'skip', 'extend', 'set_aside'].includes(step)) throw new ConcordiaError(Codes.SCHEMA, '`step` is start (begin round 1), go_on (end this round\'s turns), skip (the speaker whose turn it is), extend (once, by ' + EXTEND_MIN + ' minutes) or set_aside (keep a marked statement from the assistants)');
      const totalMin = numberIn(raw, 'total');
      const statement = numberIn(raw, 'statement');
      const kindRaw = asText(raw?.kind, 'kind').trim().toLowerCase();
      if (kindRaw && !KINDS.includes(kindRaw)) throw new ConcordiaError(Codes.SCHEMA, `\`kind\` is ${KINDS.join(' or ')}`);
      const doneWhen = asText(raw?.doneWhen, 'doneWhen').trim() ? this._admitLabel(wf(raw.doneWhen), 'doneWhen', DONE_MAX) : null;
      const meant = numberIn(raw, 'round');
      const speakMin = numberIn(raw, 'minutes');
      const [admin, mine] = step === 'set_aside' ? await Promise.all([this._directory.isAdmin?.(accountId), this._freshDeptsOf(accountId)]) : [false, new Set()];
      const mayAside = Boolean(admin) || this._policy.coordinators.some((d) => p.requiredDepts.includes(d) && mine.has(d));
      const doc = await this._changeMeeting(p, accountId, numberIn(raw, 'meeting'), (m) => {
        // The convener calls up the chair that marks; someone else sets aside: the PM or an administrator.
        if (step === 'set_aside' ? m.openedBy === accountId || !mayAside : m.openedBy !== accountId) throw new ConcordiaError(Codes.FORBIDDEN, step === 'set_aside' ? (m.openedBy === accountId ? 'you called up the chair that marked it: the PM or an administrator other than you sets it aside' : 'only the PM or an administrator sets a marked statement aside') : 'only the person who opened this meeting steers it');
        if (step === 'start') {
          if (!inSetup(m)) throw stateErr('this meeting has already started');
          const kind = kindRaw || m.kind || m.proposal?.kind;
          if (!kind) throw new ConcordiaError(Codes.SCHEMA, 'the chair has proposed nothing yet: choose `kind` yourself');
          if (!(speakMin >= 1 && speakMin <= SPEAK_MIN_MAX)) throw new ConcordiaError(Codes.SCHEMA, `\`minutes\` is how long each speaker has, in turn: 1 to ${SPEAK_MIN_MAX}`);
          if (!(totalMin >= TOTAL_MIN_MIN && totalMin <= TOTAL_MIN_MAX)) throw new ConcordiaError(Codes.SCHEMA, `\`total\` is how long the whole meeting runs: ${TOTAL_MIN_MIN} to ${TOTAL_MIN_MAX} minutes`);
          // The proposal has done its work once the meeting starts: what was taken from it is the kind and how it ends.
          const { proposal, ...rest } = m;
          return { ...rest, kind, doneWhen: doneWhen ?? (kindRaw && kindRaw !== proposal?.kind ? m.doneWhen : proposal?.doneWhen ?? m.doneWhen), round: 1, speakMin, totalMin, roundAt: this._clock(), startedAt: this._clock() };
        }
        if (step === 'set_aside') {
          if (inSetup(m)) throw stateErr('the meeting has not started');
          if (statement === null) throw new ConcordiaError(Codes.SCHEMA, 'say which statement in `statement`');
          const t = m.turns[statement - 1];
          if (!t) throw stateErr(`there is no statement #${statement} in this meeting`);
          if (t.via === 'person') throw stateErr('what a person said is never set aside');
          if (t.onNote) throw stateErr('this statement is what its person sent their assistant to say: like the person\'s own word, it is never set aside');
          if (t.aside) throw stateErr(`statement #${statement} is already set aside`);
          const marked = (m.boards ?? []).find((b) => (b.injection ?? []).some((x) => x.from.includes(statement)));
          if (!marked) throw stateErr(`the chair has not marked statement #${statement} as steering the assistants; only a marked statement is set aside`);
          return { ...m, turns: m.turns.map((x, i) => (i === statement - 1 ? { ...x, aside: marked.round, asideBy: accountId, asideAt: this._clock() } : x)) };
        }
        if (inSetup(m) || roundsOver(m)) throw stateErr(inSetup(m) ? 'the meeting has not started' : 'the rounds are over');
        if (meant === null) throw new ConcordiaError(Codes.SCHEMA, 'say which round in `round`, so a late click does not reach the next one');
        if (meant !== roundOf(m)) throw stateErr(`round ${meant} ${meant < roundOf(m) ? 'is over' : 'has not started'}; the meeting is in round ${roundOf(m)}`);
        if (step === 'extend') {
          if (!inTurns(m)) throw stateErr('this meeting is from before the time rules: it has no whole-meeting time to extend');
          if (m.extended) throw stateErr(`the meeting was already extended once, by ${EXTEND_MIN} minutes`);
          if (overTime(m, this._clock())) throw stateErr('the meeting\'s time is over: it is extended before its end, not after; the convener ends it');
          return { ...m, extended: true };
        }
        if (step === 'skip') {
          const t = inTurns(m) ? turnOf(m, this._clock()) : null;
          if (!t) throw stateErr('nobody has the turn now');
          // A double click must not skip two speakers: the click names the seat it meant to skip.
          const whom = asText(raw?.dept, 'dept').trim().toLowerCase();
          if (!whom) throw new ConcordiaError(Codes.SCHEMA, `say whose turn you skip in \`dept\` (now: ${t.role}), so a second click does not skip the next speaker`);
          if (whom !== t.role) throw stateErr(`${whom} no longer has the turn (now: ${t.role}); nothing was skipped`);
          return { ...m, skipped: [...(m.skipped ?? []), { round: roundOf(m), role: t.role, at: this._clock() }] };
        }
        return { ...m, goneOn: [...new Set([...(m.goneOn ?? []), roundOf(m)])] };
      });
      return { proposalId: p.id, meeting: doc.n, step, kind: doc.kind, doneWhen: doc.doneWhen, round: roundOf(doc), ...(step === 'set_aside' ? { statement } : {}), next: step === 'start' ? `Round 1 has begun: people speak first, then the roles held by AI.` : step === 'set_aside' ? `Statement #${statement} is set aside: it is out of the count and later boards, and a concern in it stays open in the minutes.` : `The roles held by AI may speak in round ${roundOf(doc)} now.` };
    });
  }

  /** The convener's pick of seats, `seats` = "role,role:person,..." (every seat is in person), or null when not given. */
  /** The PM's summary and the seats' claim labels, as typed: `labels` is one `role=label` a line. */
  _briefIn(raw) {
    const summary = asText(raw?.summary, 'summary').trim() ? this._admitLabel(wf(raw.summary), 'summary', SUMMARY_MAX) : null;
    const labels = {};
    for (const line of asText(raw?.labels, 'labels').split(/\r?\n|\\n/).map((x) => x.trim()).filter(Boolean)) {
      const m = /^([a-z_]{2,20})\s*[=:：]\s*(.+)$/.exec(line);
      if (!m) throw new ConcordiaError(Codes.SCHEMA, 'each line of `labels` is a role, = and its label, such as: peer_fa=Finance course: practice and macro');
      labels[m[1]] = this._admitLabel(wf(m[2]), 'labels', SEAT_LABEL_MAX);
    }
    return { summary, labels };
  }

  _labelsFor(labels, roles) {
    for (const r of Object.keys(labels)) if (!roles.includes(r)) throw new ConcordiaError(Codes.SCHEMA, `\`labels\` names ${r}, which has no role in this meeting`);
    const seen = new Set();
    // A label mixing Latin with Cyrillic or Greek letters looks like another one; labels are compared after NFKC.
    for (const v of Object.values(labels)) if (/[A-Za-z]/.test(v) && /[\u0370-\u03FF\u0400-\u04FF]/.test(v)) throw new ConcordiaError(Codes.SCHEMA, `the label "${v}" mixes Latin with Cyrillic or Greek letters, so it looks like another label: write it in one alphabet`);
    for (const v of Object.values(labels)) { const k = labelKey(v); if (seen.has(k)) throw new ConcordiaError(Codes.SCHEMA, `two roles have the label "${v}": an assistant joins a role by its label, so each is different`); seen.add(k); }
    return labels;
  }

  /** The seat an assistant claimed by its label. */
  async _roleByLabel(p, raw) {
    const want = labelKey(asText(raw?.seat, 'seat').trim());
    const open = (await this._meetingsOf(p)).filter((m) => m.status === 'open' && (numberIn(raw, 'meeting') === null || m.n === numberIn(raw, 'meeting')));
    const hits = open.flatMap((m) => Object.entries(m.labels ?? {}).filter(([, v]) => labelKey(v) === want).map(([r]) => r));
    if (!hits.length) throw new ConcordiaError(Codes.SCHEMA, `no open meeting has a role labelled "${raw.seat}": read get-meeting-action for the labels`);
    if (new Set(hits).size > 1) throw new ConcordiaError(Codes.SCHEMA, 'several open meetings have a role with this label: pass `meeting`');
    return hits[0];
  }

  _seatsFrom(raw, allowed) {
    const text = asText(raw?.seats, 'seats').trim();
    if (!text) return null;
    const person = [];
    for (const part of text.split(/[\s,]+/).filter(Boolean)) {
      const [role, how = 'person'] = part.toLowerCase().split(':');
      if (!allowed.includes(role)) throw new ConcordiaError(Codes.SCHEMA, `\`seats\` names roles of this request: ${allowed.join(', ')}`);
      // Whether an assistant comes is its person's choice, not the convener's.
      if (how !== 'person') throw new ConcordiaError(Codes.SCHEMA, '`seats` names the roles invited, each as role or role:person: every role is its person\'s, who comes or sends their own assistant; a role left out is not in this meeting');
      if (person.includes(role)) throw new ConcordiaError(Codes.SCHEMA, `\`seats\` names ${role} twice`);
      person.push(role);
    }
    if (person.length < 2) throw new ConcordiaError(Codes.SCHEMA, 'a meeting needs at least two roles');
    return { person, ai: [] };
  }

  /** Roles that work for one of this request's roles and may be invited to a meeting: those with an assistant seat. */
  _extraSeats(p) {
    return OUTSIDE_ROLES.filter((r) => { const s = this._policy.knownSupply(r); return Boolean(s?.agentSeat) && (s.keepers ?? []).some((k) => p.requiredDepts.includes(k)); });
  }

  /** The caller's roles plus the invitable roles they keep (the instructor role keeps the content instructor's seat). */
  _withKept(p, mine) {
    const all = new Set(mine);
    for (const r of this._extraSeats(p)) if (this._policy.knownSupply(r).keepers.some((k) => mine.has(k))) all.add(r);
    return all;
  }

  /** A person who may speak for this role: its own members, or for an invitable role the members of a role that keeps it. */
  async _requireRole(accountId, role) {
    const kept = OUTSIDE_ROLES.includes(role) ? this._policy.knownSupply(role)?.keepers ?? [] : null;
    if (!kept) return this._requireDept(accountId, role, { fresh: true });
    const mine = await this._freshDeptsOf(accountId);
    if (!kept.some((k) => mine.has(k))) throw new ConcordiaError(Codes.NOT_DEPT_MEMBER, `caller is not a member of ${role}`);
  }

  /** Two roles one person could both answer for: an invitable role and a role that keeps it. */
  _linked(a, b) {
    return (this._policy.knownSupply(a)?.keepers ?? []).includes(b) || (this._policy.knownSupply(b)?.keepers ?? []).includes(a);
  }

  /** The note for one seat (seatBrief.js), for whoever sits there. `m` is a meeting as stored, or null when none is open. */
  _briefFor(role, via, m, { silent = false, record = null, reader = null } = {}) {
    const nameOf = (r) => r === AI_CHAIR ? 'AI chair' : this._policy.knownSupply(r)?.label ?? this._reg.get(r)?.name ?? defaultDeptName(r);
    const name = nameOf(role);
    if (!m) return seatBrief({ role, name, via, silent, record });
    const meeting = { n: m.n, phase: phaseOf(m), topic: m.topic, doneWhen: m.doneWhen ?? DONE_BY_DEFAULT, kind: m.kind ?? 'plan', setup: inSetup(m), waiting: (Array.isArray(m.waitingFor) ? m.waitingFor : waitingFor(m, this._clock())).map(nameOf), round: roundOf(m), over: roundsOver(m), chair: m.chair ?? null, sayMax: SAY_MAX, fixMax: FIX_MAX, others: m.roles.filter((r) => r !== role && r !== m.chair).map((r) => ({ role: r, name: nameOf(r) })), turns: m.turns.map((t) => ({ role: t.role, via: t.via, round: t.round ?? 1 })) };
    const at = m.turns.findLastIndex((t) => t.role === role && t.via === via && !t.aside && !t.setAside && (t.round ?? 1) < roundOf(m));
    const earlier = at < 0 ? null : { statement: at + 1, stance: m.turns[at].stance, text: m.turns[at].text, ...(m.turns[at].fix ? { fix: m.turns[at].fix } : {}) };
    const sentWith = via === 'person' || (reader && m.delegated?.[role] && m.delegated[role].by !== reader) ? null : m.delegated?.[role]?.note ?? null; // a note is for its sender's assistant
    const note = seatBrief({ role, name, via, silent, meeting, earlier, record, sentWith, aiSeat: Array.isArray(m.invited) && m.roles.includes(role) && !invitedIn(m, role), inPerson: Array.isArray(m.invited) && invitedIn(m, role), own: convenerSeat(m, role), question: m.boards?.find((b) => b.round === roundOf(m) - 1)?.ask?.[role] ?? null });
    // The AI chair reads this meeting and the handovers the seats were given, and nothing else.
    // Every seat reads the PM's summary and its own claim label.
    if (m.summary || m.labels?.[role]) Object.assign(note, { ...(m.summary ? { summary: m.summary } : {}), ...(m.labels?.[role] ? { seatLabel: m.labels[role] } : {}) });
    return role === AI_CHAIR && via === 'assistant' ? { ...note, labels: m.labels ?? {}, handovers: Object.entries(m.delegated ?? {}).map(([r, d]) => ({ seat: nameOf(r), note: d.note })) } : note;
  }

  /** The note of every seat for its person, from a meeting as the panel sees it (board.js). */
  _notesFor(view) {
    const m = { ...view, n: view.number, round: view.roundsOver ? Infinity : view.round };
    return Object.fromEntries(view.roles.map((role) => [role, this._briefFor(role, 'person', m)]));
  }

  /**
   * What an assistant is told when it has taken a seat: the note of the open meeting, if there is exactly one. The seat itself
   * knows nothing of this; src/app.js puts the two together. `seat` is the answer of takeSeat, which checked the caller.
   */
  async seatNote({ proposalId, role }, caller = null) {
    const p = await this._load(proposalId);
    const silent = Boolean(caller?.accountId) && (await this._ownReview(p, role, caller.accountId));
    const open = p.requiredDepts.includes(role) || this._extraSeats(p).includes(role) ? (await this._meetingsOf(p)).filter((m) => m.status === 'open' && m.roles.includes(role)) : [];
    if (open.length < 2) return this._briefFor(role, 'assistant', open[0] ?? null, { silent, reader: caller?.accountId ?? null });
    return { ...this._briefFor(role, 'assistant', null, { silent }), next: `Meetings ${open.map((m) => m.n).join(', ')} are open. Call get-meeting-action with \`meeting\` and \`dept\` for your task in each.` };
  }

  /**
   * The person who opened it, the PM or an administrator closes it, in the panel, with the outcome in their own words.
   * Either it gives a direction, with up to MAX_STEPS steps, or the topic is left for next time. With nobody heard there is no
   * direction to record: it can only be left for next time or cancelled.
   */
  closeMeeting(caller, raw) {
    return this._run('close_meeting', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      this._requirePanel(caller, 'a person closes a meeting in the Concordia panel');
      const { proposalId } = S.parseProposalRef(raw);
      const p = await this._load(proposalId);
      if (!(await this._directory.isAdmin?.(accountId))) await this._requireParticipant(p, accountId);
      this._requireOpenRequest(p);
      const cancel = flagOn(raw?.cancel);
      const result = flagOn(raw?.nextTime) ? 'next_time' : 'direction';
      // "Next time: ..." typed into a topic left for next time would read twice in the Jira comment.
      const typed = wf(raw?.outcome);
      const outcome = cancel ? null : this._admitLabel(result === 'next_time' && typeof typed === 'string' ? typed.replace(/^\s*next time\s*[:：]\s*/i, '') || typed : typed, 'outcome', OUTCOME_MAX);
      const steps = cancel ? [] : this._stepsFrom(p, raw?.steps);
      if (steps.length && result === 'next_time') throw new ConcordiaError(Codes.SCHEMA, 'a topic left for next time has no steps yet');
      const [admin, mine, version] = await Promise.all([this._directory.isAdmin?.(accountId), this._freshDeptsOf(accountId), this._versionLabel(p)]);
      const coordinates = this._policy.coordinators.some((d) => p.requiredDepts.includes(d) && mine.has(d));
      const doc = await this._changeMeeting(p, accountId, numberIn(raw, 'meeting'), (m) => {
        // The convener, or the PM as the request's co-organizer, closes a meeting; a site administrator only one whose time is over and
        // nobody closed.
        const stuck = inTurns(m) ? overTime(m, this._clock()) : roundsOver(m);
        if (m.openedBy !== accountId && !coordinates && !(admin && stuck)) throw new ConcordiaError(Codes.FORBIDDEN, admin ? 'an administrator closes only a meeting whose time is over; until then the person who opened it or the PM closes it' : 'only the person who opened the meeting or the PM can close it');
        const closedAt = this._clock();
        if (cancel) return { ...m, status: 'cancelled', closedBy: accountId, closedAt };
        // The convener is the person in every meeting: only they turn what was said (AI seats included) into a direction.
        if (result === 'direction' && m.openedBy !== accountId) throw new ConcordiaError(Codes.FORBIDDEN, 'only the convener, who opened this meeting, sets its direction: leave it for next time, or ask them');
        if (result === 'direction' && !personSpoke(m)) throw stateErr(m.turns.length ? 'no person has spoken in this meeting: a direction rests on at least one person\'s own word, and AI views are information only; leave it for next time or cancel' : 'nobody has spoken in this meeting yet, so there is no direction to record; leave it for next time or cancel');
        const done = { ...m, status: 'closed', closedBy: accountId, closedAt, minutes: { outcome, result, steps, ...(version ? { version } : {}) } };
        return { ...done, minutesHash: minutesHash(minutesOf(done)) };
      }, { room: ROW_BYTES });
      // The chair's summary goes out after every meeting that ends with words: a direction to each role with its steps, a topic
      // left for next time once, with what is still open.
      const routed = doc.minutes?.result === 'direction' || doc.minutes?.result === 'next_time' ? await this._routeSteps(p, doc) : [];
      return { proposalId: p.id, meeting: doc.n, status: doc.status, minutes: doc.minutes ? minutesOf(doc) : null, minutesHash: doc.minutesHash ?? null, routed };
    });
  }

  /**
   * A direction goes to each department that has steps: one comment on the issue for each, naming its people where the
   * directory knows them. A failed comment is written in the record (_sideEffect) and does not undo the decision.
   */
  async _routeSteps(p, doc) {
    const nameOf = (r) => this._policy.knownSupply(r)?.label ?? this._reg.get(r)?.name ?? defaultDeptName(r);
    const byDept = new Map();
    for (const s of doc.minutes.steps) byDept.set(s.owner, [...(byDept.get(s.owner) ?? []), s]);
    const next = doc.minutes.result === 'next_time';
    const head = `"${p.title}", meeting ${doc.n} "${doc.topic}" ${next ? 'left for next time' : 'decided'}: ${doc.minutes.outcome}`;
    const open = minutesOf(doc).stillOpen ?? [];
    // A meeting since kinds always has an AI chair (an AI seat's, or its own); an older row may name a role's chair.
    // Credit follows who wrote the boards: none at all, or the AI chair, the only one that writes them;
    // when a person moved a round on without one, it says how many of the rounds the chair summed up.
    const boards = doc.boards ?? [];
    const ended = Math.min(Math.max((doc.round ?? 1) - 1, 0), ROUNDS.length);
    const part = boards.length && boards.length < ended ? ` The AI chair wrote ${boards.length} of ${ended} boards; a person moved the other rounds on without one.` : '';
    const summary = `${!boards.length ? ' No board was written: the outcome is the words of the person who ended the meeting.' : doc.chair === AI_CHAIR ? ' Sent by the AI chair.' : doc.chair && doc.kind ? ` Sent by the AI chair (for ${nameOf(doc.chair)}).` : doc.chair ? ` Sent for the chair (${nameOf(doc.chair)}).` : ''}${part} Still open: ${open.length ? `${open.length} (${[...new Set(open.map((x) => nameOf(x.role)))].join(', ')})` : 'nothing'}.`;
    if (next) {
      const sent = await this._sideEffect(p.id, () => this._jira.comment(p.issueKey, `Concordia: ${head}${summary}`));
      return [{ dept: null, steps: 0, people: 0, sent }];
    }
    const total = doc.minutes.steps.length;
    const routed = [];
    for (const [dept, steps] of byDept) {
      const list = steps.map((s) => `${s.what}${s.due ? ` (by ${s.due})` : ''}`).join('; ');
      const text = `${head}${summary} For ${nameOf(dept)}: ${list} Steps: ${total} in all, ${steps.length} for this role.`;
      const people = await this._people([dept]).catch((e) => { console.error(`ERROR the people of ${dept} could not be read: ${e?.message ?? e}`); return []; });
      const sent = people.length ? await this._notify(p, people, text) : await this._sideEffect(p.id, () => this._jira.comment(p.issueKey, `Concordia: ${text}`));
      // A comment Jira refused is in the record (jira_side_effect); the answer says so instead of counting it as sent.
      routed.push({ dept, steps: steps.length, people: people.length, sent: sent !== false });
    }
    if (!byDept.size) await this._sideEffect(p.id, () => this._jira.comment(p.issueKey, `Concordia: ${head}${summary} No steps were set.`));
    return routed;
  }

  _stepsFrom(p, raw) {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw) || raw.length > MAX_STEPS) throw new ConcordiaError(Codes.SCHEMA, `\`steps\` must be a list of at most ${MAX_STEPS}`);
    return raw.map((x) => {
      const owner = asText(x?.owner, 'owner').trim().toLowerCase();
      if (!p.requiredDepts.includes(owner) && !OUTSIDE_ROLES.includes(owner)) throw new ConcordiaError(Codes.SCHEMA, `every step needs a role that does it: ${[...p.requiredDepts, ...OUTSIDE_ROLES].join(', ')}`);
      const due = asText(x?.due, 'due').trim();
      if (due && !isDay(due)) throw new ConcordiaError(Codes.SCHEMA, '`due` must be a day such as 2026-12-18');
      return { owner, what: this._admitLabel(wf(x?.what), 'what', STEP_MAX), due: due || null };
    });
  }

  /** A person ticks off one step of a direction. The minutes stay as they were written; this is noted beside them. */
  finishStep(caller, raw) {
    return this._run('finish_step', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      this._requirePanel(caller, 'a person ticks off a step in the Concordia panel');
      const { proposalId } = S.parseProposalRef(raw);
      const p = await this._load(proposalId);
      const [admin, mine] = await Promise.all([this._directory.isAdmin?.(accountId), this._freshDeptsOf(accountId)]);
      if (!admin) await this._requireParticipant(p, accountId);
      this._requireOpenRequest(p);
      const n = numberIn(raw, 'meeting'), i = numberIn(raw, 'step');
      if (n === null) throw new ConcordiaError(Codes.SCHEMA, '`meeting` is needed');
      const coordinates = this._policy.coordinators.some((d) => p.requiredDepts.includes(d) && mine.has(d));
      let step = null;
      await this._changeMeeting(p, accountId, n, (m) => {
        step = Number.isInteger(i) ? m.minutes?.steps?.[i - 1] : null;
        if (!step) throw new ConcordiaError(Codes.NOT_FOUND, 'no such step in that meeting');
        if (!mine.has(step.owner) && m.closedBy !== accountId && !admin && !coordinates) throw new ConcordiaError(Codes.FORBIDDEN, 'a step is ticked off by the role that has it, whoever closed the meeting, the PM or an administrator');
        if (m.done?.[i - 1]) throw stateErr('this step is already done');
        return { ...m, done: { ...m.done, [i - 1]: { by: accountId, at: this._clock() } } };
      }, { status: 'closed', room: ROW_BYTES });
      return { proposalId: p.id, meeting: n, step: i, dept: step.owner, what: step.what };
    });
  }

  /** The PM or an administrator writes the rules the roles check against, one a line. An empty text clears them. */
  setReviewRules(caller, raw) {
    return this._run('set_review_rules', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      this._requirePanel(caller, 'a person writes the rules in the Concordia panel');
      const p = await this._load(S.parseProposalRef(raw).proposalId);
      await this._requireIssue(accountId, p.issueKey);
      if (!(await this._directory.isAdmin?.(accountId))) {
        const mine = await this._freshDeptsOf(accountId);
        if (!this._policy.coordinators.some((d) => mine.has(d))) throw new ConcordiaError(Codes.FORBIDDEN, 'only the PM or an administrator can change the rules');
      }
      const lines = asText(raw?.rules, 'rules').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
      if (lines.length > MAX_RULES) throw new ConcordiaError(Codes.SCHEMA, `at most ${MAX_RULES} rules`);
      const rules = [...new Set(lines.map((x) => this._admitLabel(wf(x), 'rules', RULE_MAX)))];
      const now = this._clock();
      await this._repo.setSetting(REVIEW_RULES_KEY, { rules, updatedBy: accountId, updatedAt: now }, accountId, now);
      this._boardCache?.clear();
      return { rules, count: rules.length };
    });
  }

  /** Read the open meeting, or the last one, with who has not spoken. Whoever may read the request may read this. */
  getMeeting(caller, raw) {
    return this._run('get_meeting', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      const { proposalId } = S.parseProposalRef(raw);
      const p = await this._load(proposalId);
      await this._requireViewer(p, accountId);
      const all = await this._meetingsOf(p);
      const version = await this._versionLabel(p);
      const views = all.map((m) => meetingView(m, p, version, this._clock()));
      const n = numberIn(raw, 'meeting');
      const open = views.filter((m) => m.status === 'open');
      const view = n === null ? open.at(-1) ?? views.at(-1) ?? null : views.find((m) => m.number === n) ?? null;
      if (!view) return { proposalId: p.id, meeting: null, note: 'No such meeting on this request. A person opens one in the Concordia panel.' };
      const names = await this._names([...new Set(views.flatMap(peopleIn))].filter((x) => x !== ERASED));
      const nameOf = (id) => (!id ? null : id === ERASED ? 'Former user' : names[id] ?? 'Unknown');
      const mine = this._withKept(p, await this._deptsOf(accountId));
      const before = view.continues ? views.find((m) => m.number === view.continues)?.minutes : null;
      const { done, ...seen } = view;
      // Kept from the assistants is kept everywhere they read: the statements, the minutes and what a later meeting carries over.
      const hide = (x) => (x?.setAside && caller?.channel !== 'ui' ? { ...x, text: '', ...(x.fix ? { fix: null } : {}) } : x);
      const hideAll = (mm) => mm && Object.fromEntries(Object.entries(mm).map(([k, v]) => [k, Array.isArray(v) && ['said', 'positions', 'stillOpen', 'simulated'].includes(k) ? v.map(hide) : v]));
      // Routed by role: an assistant reads its own roles' steps in the minutes as well (the panel and the PM read them all).
      const seesAll = caller?.channel === 'ui' || this._policy.coordinators.some((c) => mine.has(c));
      // A chair's draft is routed the same way: its steps for other roles are not read by this assistant.
      const ownSteps = (list) => (seesAll ? list : (list ?? []).filter((x) => mine.has(x.owner)));
      const routeBoard = (b) => (b?.draft?.steps ? { ...b, draft: { ...b.draft, steps: ownSteps(b.draft.steps) } } : b);
      const route = (mm) => (!mm || seesAll ? mm : { ...mm, steps: ownSteps(mm.steps), ...(Array.isArray(mm.boards) ? { boards: mm.boards.map(routeBoard) } : {}) });
      const shown = { ...seen, ...(seen.minutes ? { minutes: route(hideAll(seen.minutes)) } : {}) };
      // An assistant reads the board of the rounds before and what was said since, not everything again, unless it asks to.
      const short = caller?.channel !== 'ui' && view.status === 'open' && view.boards.length > 0 && !flagOn(raw?.everything);
      const doc = all.find((m) => m.n === view.number);
      const seat = asText(raw?.dept, 'dept').trim().toLowerCase();
      // The chair also reads what still stands from before: its board has to name it.
      const asChair = seat ? seat === view.chair : caller?.channel !== 'ui' && (view.chair === AI_CHAIR ? doc?.openedBy === accountId : view.roles.some((r) => r === view.chair && mine.has(r)));
      const toName = new Set(asChair && doc ? mustName(doc) : []);
      const summed = new Set(view.boards.map((b) => b.round));
      const kept = short ? view.turns.filter((t) => t.round === view.round || !summed.has(t.round) || toName.has(t.n)) : view.turns;
      if (seat && seat !== AI_CHAIR && !this._extraSeats(p).includes(seat)) this._requirePartOf(p, seat);
      const live = view.status === 'open' ? doc : null;
      // The convener's assistant chairs: the AI chair's seat is theirs to read.
      const yours = [...view.roles.filter((r) => mine.has(r)), ...(live?.chair === AI_CHAIR && live.openedBy === accountId ? [AI_CHAIR] : [])];
      const viaOf = async () => (caller?.channel === 'ui' ? 'person' : 'assistant'); // nobody plays a seat
      const notes = await Promise.all((seat ? [seat] : yours).map(async (role) => { const via = await viaOf(role); return this._briefFor(role, via, live, { reader: accountId, record: via === 'person' || role === AI_CHAIR || role === live?.chair || !mine.has(role) ? null : await this._recordFor(p, role, all), silent: caller?.channel !== 'ui' && role !== AI_CHAIR && (await this._ownReview(p, role, accountId)) }); }));
      // A direction is routed by department: an assistant reads the steps of its own roles; the panel and the PM read them all.
      const steps = stepsIn(views).map((x) => ({ ...x, done: x.done ? { by: nameOf(x.done.by), at: x.done.at } : null, yours: mine.has(x.owner) }));
      const routedTo = seesAll ? steps : steps.filter((x) => x.yours);
      return {
        proposalId: p.id,
        meeting: { ...shown, openedBy: nameOf(view.openedBy), closedBy: nameOf(view.closedBy), boards: (short ? view.boards.slice(-1) : view.boards).map((b) => ({ ...routeBoard(b), by: nameOf(b.by) })), turns: kept.map((t) => ({ ...hide(t), by: nameOf(t.by) })) },
        ...(short ? { leftOut: `${view.turns.length - kept.length} earlier statement(s) are summed up on the board; set \`everything\` to read them` } : {}),
        yourRoles: yours,
        seatNotes: notes,
        pmRules: view.rules.map((text, i) => ({ number: i + 1, text })),
        ...(before ? { lastTime: { meeting: before.number, outcome: before.outcome, stillOpen: before.stillOpen.map(hide), noWord: before.noWord } } : {}),
        openMeetings: open.map((m) => ({ number: m.number, topic: m.topic })),
        ...(n === null && open.length > 1 ? { several: `Meetings ${open.map((m) => m.number).join(', ')} are open; this is meeting ${view.number}, the newest. Pass \`meeting\` here and with every statement or board.` } : {}),
        directions: routedTo,
        ...(routedTo.length < steps.length ? { elsewhere: `${steps.length - routedTo.length} step(s) went to other roles; each role reads its own.` } : {}),
        earlier: views.filter((m) => m !== view && m.status !== 'open').map((m) => ({ number: m.number, topic: m.topic, status: m.status, result: m.minutes?.result ?? null, outcome: m.minutes?.outcome ?? null })),
        note: MEETING_NOTE,
      };
    });
  }
}
