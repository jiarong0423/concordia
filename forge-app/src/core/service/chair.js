/**
 * The chair of a seat meeting (prototype). One part of ConcordiaService; `this` is the service.
 *
 * Every meeting has one chair, and it is AI: a seat of its own, AI_CHAIR, that belongs to
 * no role and does not go round. The convener calls it up: the Rovo chair agent where the site has Rovo, otherwise their own assistant
 * over MCP, and the rules below hold whichever it is, because the server checks them. It gives no view and no vote. When the convener
 * leaves the kind to it, it proposes before round 1 the kind of meeting and how it ends, for the convener to confirm. After a round it
 * writes one board (blackboard.js), says who has to answer what, marks statements that left the topic, and marks those that give
 * orders to the assistants.
 *
 * What it cannot do:
 * - leave out a statement: a board that does not name each one is refused;
 * - silence anybody: what it takes for an injection is only marked, with the reason. Someone other than the convener (the PM or an
 *   administrator) may then set a marked assistant's statement aside in the panel (steerMeeting), so whoever calls up the chair never
 *   also sets aside what it marked; even then a concern stays open in the minutes. What a person said, or their assistant said on
 *   their note, is never set aside;
 * - approve anything or end the meeting: the last board carries a draft, and a person decides on it in the panel.
 *
 * Nobody plays a seat. Whoever opened the meeting, the PM or an administrator can move on to the next round
 * in the panel without a board, so an absent chair holds up nobody.
 */
import { ConcordiaError, Codes } from '../errors.js';
import * as S from '../schema.js';
import { ROUNDS } from '../seatCards.js';
import { readBoard, checkBoard } from '../blackboard.js';
import { OUTCOME_MAX, DONE_MAX, AI_CHAIR, mustName, standing, roundOf, roundsOver, inSetup, waitingFor } from '../meetingModel.js';
import { asText, flagOn } from './shared.js';
import { defaultDeptName } from '../departments.js';

/** A meeting refusal says what to do next in the meeting, not the request's general next step. */
const READ_AGAIN = 'Read get-meeting-action again and do what its seatNotes say next.';
const stateErr = (message, hint = READ_AGAIN) => Object.assign(new ConcordiaError(Codes.STATE_INVALID, message), { hint });

/** A board is kept in the meeting's own row, so its size is limited as stored (seat.meeting.test.js fills a row completely). */
export const BOARD_BYTES = 2400;
/**
 * An Atlassian account id never stays in what the chair writes, whoever wrote the line. SCOPE: an id like 557058:<uuid> (5 to 7 digits), a uuid, or a run of
 * 24 to 64 hex characters that has a letter and a digit (an old account id, an ObjectId, a hash); read after the text is put in one plain form
 * (NFKC, no soft hyphens or zero-width marks, %3A as ':'), so full-width digits and hidden characters do not hide it. NOT covered: an id written out in
 * words, split by spaces or other letters, or in any other form; a number of 24 digits or fewer than 24 hex characters is left alone.
 */
const ACCOUNT_ID = /(?<![0-9a-f])\d{5,7}:[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}(?![0-9a-f])|(?<![0-9a-f])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![0-9a-f])|(?<![0-9a-f])(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{24,64}(?![0-9a-f])/gi;
export const maskIds = (text) => (typeof text === 'string' ? text.normalize('NFKC').replace(/[\u00AD\u200B-\u200D\u2060\uFEFF]/g, '').replace(/%3a/gi, ':').replace(ACCOUNT_ID, 'a person') : text);

const onBoard = (fn) => {
  try { return fn(); } catch (e) {
    if (e?.board) throw new ConcordiaError(Codes.SCHEMA, e.message);
    throw e;
  }
};

export class Chair {
  chairMeeting(caller, raw) {
    return this._run('chair_meeting', caller, raw, async () => {
      const accountId = this._requireCaller(caller);
      const { proposalId } = S.parseProposalRef(raw);
      const p = await this._load(proposalId);
      const person = caller?.channel === 'ui';
      if (!person && flagOn(raw?.simulate)) throw new ConcordiaError(Codes.SCHEMA, 'nobody plays a role: leave `simulate` out');
      const skip = flagOn(raw?.skip);
      const [admin, mine] = await Promise.all([this._directory.isAdmin?.(accountId), this._freshDeptsOf(accountId)]);
      if (!admin) await this._requireParticipant(p, accountId);
      this._requireOpenRequest(p);
      if (skip && !person) throw new ConcordiaError(Codes.SCHEMA, 'only a person moves on without a board');
      const coordinates = this._policy.coordinators.some((d) => p.requiredDepts.includes(d) && mine.has(d));
      const clean = (text, field) => this._admitLabel(typeof text === 'string' ? maskIds(text.toWellFormed()) : text, field, 1000);
      // Before round 1 the chair proposes, in `outcome`, the kind and how the meeting ends ("Plan: ..." or "Debate: ..."); after it, a board.
      const board = (m) => onBoard(() => readBoard(raw, { roles: (m.roles ?? [...p.requiredDepts, ...this._extraSeats(p)]).filter((x) => x !== m.chair), clean: (text, field) => clean(this._roleWords(p, m)(text), field) })); // ask only this meeting's seats
      const proposed = (m) => {
        const text = this._roleWords(p, m)(asText(raw?.outcome, 'outcome').trim());
        const hit = /^(plan|debate)\s*:\s*(\S[\s\S]*)$/i.exec(text);
        if (!hit) throw new ConcordiaError(Codes.SCHEMA, 'before round 1 the chair proposes in `outcome`: Plan: or Debate:, then what has to be true for the meeting to end');
        if (['agreed', 'disputed', 'open', 'ask', 'marks', 'steps'].some((k) => asText(raw?.[k], k).trim())) throw new ConcordiaError(Codes.SCHEMA, 'before round 1 there is nothing to put on a board: send only `outcome`');
        return { kind: hit[1].toLowerCase(), doneWhen: this._admitLabel(maskIds(hit[2].trim().toWellFormed()), 'outcome', DONE_MAX) };
      };
      const nth = asText(raw?.meeting, 'meeting').trim();
      if (nth && !/^\d{1,4}$/.test(nth)) throw new ConcordiaError(Codes.SCHEMA, '`meeting` is a whole number'); // not "meeting NaN is not open"
      // What the chair's assistant calls itself, as the panel shows it.
      const label = person ? null : (maskIds(asText(raw?.agentLabel, 'agentLabel').trim()).slice(0, 40) || 'AI chair');
      let wrote = null;
      const doc = await this._changeMeeting(p, accountId, nth ? Number(nth) : null, (m) => {
        if (!m.chair) { if (!skip) throw stateErr('this meeting has no chair'); }
        if (person) {
          if (m.openedBy !== accountId && !admin && !coordinates) throw new ConcordiaError(Codes.FORBIDDEN, 'only whoever opened the meeting, the PM or an administrator moves the meeting on in the panel');
          // The chair is AI: a person never writes its board, and only moves the meeting on without one.
          if (!skip) throw new ConcordiaError(Codes.SCHEMA, 'the chair is AI: only its assistant writes the board; in the panel a round ends without one (`skip`)');
          if (inSetup(m)) throw stateErr('before round 1 the chair proposes and the convener starts the meeting', 'Start round 1 in the panel.');
        } else if (m.chair !== AI_CHAIR) throw stateErr('this meeting is from before the fixed AI chair: a person moves it on in the panel', 'Say nothing; a person moves the meeting on.');
        // The convener calls up the chair: only their assistant writes its board.
        else if (m.openedBy !== accountId) throw new ConcordiaError(Codes.FORBIDDEN, 'the convener calls up the AI chair: only their assistant chairs this meeting');
        if (roundsOver(m)) throw stateErr('the rounds are over; a person ends the meeting');
        if (inSetup(m)) {
          if (skip) throw stateErr('the meeting has not started');
          const proposal = proposed(m);
          wrote = { round: 0 };
          return { ...m, chairNote: undefined, proposal: { ...proposal, via: 'assistant', label, by: accountId, at: this._clock() } };
        }
        const round = roundOf(m);
        // People speak first: while a seat in person is still waited for, the chair writes no board and no
        // round ends, unless the convener moves it on, without a board, which goes on without them.
        const owed = () => { const wait = waitingFor(m, this._clock()); if (wait.length && !(person && m.openedBy === accountId)) throw stateErr(`people speak first: round ${round} waits for ${wait.join(', ')} in person; the board comes once they have spoken or the convener goes on`, 'Wait, and read get-meeting-action again later.'); };
        // Two people, or a person and the chair, ending one round at the same moment must not end two.
        const meant = asText(raw?.round, 'round').trim();
        if (person && !meant) throw new ConcordiaError(Codes.SCHEMA, 'say which round ends in `round`, so two people cannot end two rounds at once');
        if (meant && Number(meant) !== round) throw stateErr(`round ${meant} ${Number(meant) < round ? 'is over' : 'has not started'}; the meeting is in round ${round}`);
        wrote = { round };
        if (skip) { owed(); return { ...m, round: round + 1, roundAt: this._clock() }; }
        if (!m.turns.some((t) => (t.round ?? 1) === round)) throw stateErr(`nobody has spoken in round ${round} yet`);
        owed();
        const draft = this._draftFrom(p, raw);
        const written = board(m);
        onBoard(() => checkBoard(written, { must: mustName(m), last: m.turns.length, open: standing(m) }));
        const last = round === ROUNDS.length;
        if (last && !draft) throw new ConcordiaError(Codes.SCHEMA, 'the last board needs `outcome`: the direction in one or two sentences, as a draft for the person who ends the meeting');
        if (!last && draft) throw new ConcordiaError(Codes.SCHEMA, `\`outcome\` and \`steps\` belong on the last board; this is round ${round} of ${ROUNDS.length}`);
        // The chair only marks a statement that steers the assistants; setting it aside is the convener's own step (steerMeeting).
        const { ask, ...points } = written;
        const entry = { round, ...points, ...(last ? { draft } : { ask }), via: 'assistant', label, by: accountId, at: this._clock() };
        const size = Buffer.byteLength(JSON.stringify(entry));
        if (size > BOARD_BYTES) throw new ConcordiaError(Codes.SCHEMA, `the board is too long (${size} of ${BOARD_BYTES}): it is a summary, put points together`);
        return { ...m, chairNote: undefined, round: round + 1, roundAt: this._clock(), boards: [...(m.boards ?? []), entry] };
      });
      if (wrote.round === 0) return { proposalId: p.id, meeting: doc.n, chair: doc.chair, round: 0, board: false, proposal: { kind: doc.proposal.kind, doneWhen: doc.proposal.doneWhen }, next: 'Proposed. The convener confirms it, or changes it, and starts round 1 in the Concordia panel.', note: 'This approves nothing and changes no condition.' };
      return { proposalId: p.id, meeting: doc.n, chair: doc.chair, round: wrote.round, board: !skip, next: roundsOver(doc) ? 'The rounds are over. A person ends the meeting in the Concordia panel.' : `Round ${roundOf(doc)} has begun: ${ROUNDS[roundOf(doc) - 1].name}.`, note: 'This approves nothing and changes no condition.' };
    });
  }

  /**
   * The chair writes for people: a role key inside a line (manager_two) becomes the role's name (Second Manager), whichever chair
   * wrote it (Rovo, MCP or the app's model). Only keys with an underscore are changed, so ordinary words stay as written.
   */
  _roleWords(p, m = null) {
    const keys = [...new Set([...(m?.roles ?? []), ...p.requiredDepts, ...this._extraSeats(p)])].filter((k) => typeof k === 'string' && k.includes('_'));
    if (!keys.length) return (text) => text;
    const nameOf = (r) => this._policy.knownSupply(r)?.label ?? this._reg.get(r)?.name ?? defaultDeptName(r);
    const re = new RegExp(`(?<![A-Za-z0-9_])(${keys.sort((a, b) => b.length - a.length).join('|')})(?![A-Za-z0-9_])`, 'g');
    return (text) => (typeof text === 'string' ? text.replace(re, (k) => nameOf(k)) : text);
  }

  /** `outcome` ("Next time: ..." leaves the topic open) and `steps` (one a line: role | what | day) as a draft. Nothing is decided by it. */
  _draftFrom(p, raw) {
    const later = /^next time\s*[:：]\s*/i;
    const typed = maskIds(this._roleWords(p)(asText(raw?.outcome, 'outcome').trim())), outcome = typed.replace(later, '');
    const lines = maskIds(asText(raw?.steps, 'steps')).split(/\r?\n|\\n/).map((x) => x.replace(/^[-*•]\s*/, '').trim()).filter(Boolean);
    if (!outcome) {
      if (lines.length) throw new ConcordiaError(Codes.SCHEMA, 'steps need an `outcome`');
      return null;
    }
    const nextTime = later.test(typed) && !lines.length; // what is left to do, with who does it, is a direction
    const steps = this._stepsFrom(p, lines.map((x) => { const [owner, what, due] = x.split('|').map((y) => y.trim()); return { owner, what, due }; }));
    return { outcome: this._admitLabel(typeof outcome === 'string' ? outcome.toWellFormed() : outcome, 'outcome', OUTCOME_MAX), nextTime, steps };
  }
}
