/**
 * The Concordia arbiter: a pure, deterministic JavaScript solver that runs on any Node.js runtime
 * (the Forge runtime included). It is the only arbiter in the app. An earlier Rust/WebAssembly
 * version was never wired in and is kept, unused, under docs/archive/deadcode_20261103.
 */

import { checkName } from '../core/checkLabels.js';
import { humanDuration } from '../core/humanDuration.js';
import { defaultDeptName, PREP_AFTER_RELEASE_KEY } from '../core/departments.js';

const MINUTES_PER_DAY = 24 * 60;

function round4(x) {
  return Math.round(x * 10000) / 10000;
}


/** Department keys as the names people read (`dept_names` carries departments added to the registry). */
const namer = (input) => (d) => input.dept_names?.[d] ?? defaultDeptName(d);

/**
 * D1: explain a refusal. Finds the smallest group of departments whose hard conditions cannot be met together (checking
 * every subset; at most 7 departments, so at most 127 checks over the same candidate list), then, for each department in
 * that group, the smallest change to its own hard condition that would make a plan possible, cheapest first.
 */
function diagnose(candidates, submissions, satisfiesHard, { now = null, checkHours = 0, deadlineOf = () => NaN, nameOf = (d) => d } = {}) {
  const subs = [...submissions].sort((a, b) => a.dept.localeCompare(b.dept));
  const fits = (group) => candidates.some((c) => group.every((s) => satisfiesHard(c, s)));
  let core = subs;
  for (let size = 2; size <= subs.length && core === subs; size++) {
    const pick = (start, acc) => {
      if (acc.length === size) return fits(acc) ? null : acc;
      for (let i = start; i < subs.length; i++) { const r = pick(i + 1, [...acc, subs[i]]); if (r) return r; }
      return null;
    };
    core = pick(0, []) ?? subs;
  }
  const fmt = (m) => new Date(m * 60000).toISOString().slice(0, 16) + 'Z';
  const relaxations = [];
  for (const s of core) {
    const others = core.filter((x) => x !== s);
    const room = candidates.filter((c) => others.every((o) => satisfiesHard(c, o)));
    if (!room.length) continue;
    for (const k of (s.constraints || []).filter((x) => x.kind === 'hard')) {
      if (k.type === 'release_window') {
        const late = Math.min(...room.filter((c) => c.release_at > k.latest).map((c) => c.release_at - k.latest));
        const early = Math.min(...room.filter((c) => c.release_at < k.earliest).map((c) => k.earliest - c.release_at));
        if (Number.isFinite(late)) relaxations.push({ dept: s.dept, cost_hours: late / 60, text: `${nameOf(s.dept)} accepts a release up to ${(late / 60).toFixed(0)} h later (until ${fmt(k.latest + late)})` });
        if (Number.isFinite(early)) relaxations.push({ dept: s.dept, cost_hours: early / 60, text: `${nameOf(s.dept)} accepts a release up to ${(early / 60).toFixed(0)} h earlier (from ${fmt(k.earliest - early)})` });
      } else if (k.type === 'review_duration') {
        // The longest whole-hour review that still fits a release slot the other departments accept, not the longest of
        // the offered review lengths (Candidate Review Duration Optimization: the hint said "4 h instead of 8 h" while 5 h fitted).
        const slack = now == null ? -Infinity : Math.max(...room.map((c) => Math.floor((c.release_at - now) / 60 - checkHours)));
        const best = Math.min((k.min_hours || 0) - 1, Math.max(slack, ...room.map((c) => c.review_hours)));
        if (best >= 1 && best < (k.min_hours || 0)) relaxations.push({ dept: s.dept, cost_hours: (k.min_hours || 0) - best, text: `${nameOf(s.dept)} accepts a ${best} h review instead of ${k.min_hours} h` });
      }
    }
  }
  for (const s of core) {
    const room = candidates.filter((c) => core.filter((x) => x !== s).every((o) => satisfiesHard(c, o)));
    const deadline = deadlineOf(s);
    for (const k of (s.constraints || []).filter((x) => x.kind === 'hard' && x.type === 'prep_after_release')) {
      if (!room.length || !Number.isFinite(deadline)) continue;
      const best = Math.floor((deadline - Math.min(...room.map((c) => c.release_at))) / 60);
      if (best >= 1 && best < k.prep_hours) relaxations.push({ dept: s.dept, cost_hours: k.prep_hours - best, text: `${nameOf(s.dept)} accepts ${best} h of preparation after the release instead of ${k.prep_hours} h` });
    }
  }
  relaxations.sort((a, b) => a.cost_hours - b.cost_hours || a.dept.localeCompare(b.dept));
  return { core: core.map((s) => s.dept), relaxations: relaxations.slice(0, 3).map((r) => ({ ...r, cost_hours: Math.round(r.cost_hours * 10) / 10 })) };
}

/**
 * arbitrate takes the team's word turner. It is applied to this file's own fixed words only, never to a whole result, so
 * names stay as written. advance takes none: it returns codes and the reason a person typed when sending back.
 */
export class JsArbiter {
  async arbitrate(input, partyWords = (text) => text) {
    if (!input.proposal_id || !input.proposal_id.trim()) {
      return { status: 'invalid', error: 'proposal_id is empty' };
    }
    if (!input.slots || input.slots.length === 0) {
      return { status: 'invalid', error: 'slots is empty' };
    }
    if (!input.review_options_hours || input.review_options_hours.length === 0) {
      return { status: 'invalid', error: 'review_options_hours is empty' };
    }
    if (!input.submissions || input.submissions.length === 0) {
      return { status: 'invalid', error: partyWords('no department submissions') };
    }
    const nameOf = namer(input);
    const named = (list, joiner = ', ') => list.map(nameOf).join(joiner);

    // 1. Required checks
    const checkCatalogue = new Map((input.checks || []).map((c) => [c.key, c.duration_hours]));
    const requiredChecks = new Map(); // key -> Set(depts)
    for (const sub of input.submissions) {
      for (const c of sub.constraints || []) {
        if (c.type === 'required_check') {
          if (!requiredChecks.has(c.key)) requiredChecks.set(c.key, new Set());
          requiredChecks.get(c.key).add(sub.dept);
        }
      }
    }

    const unknown = [];
    for (const [k, owners] of requiredChecks.entries()) {
      if (!checkCatalogue.has(k)) {
        unknown.push({
          depts: Array.from(owners),
          reason: `required check \`${k}\` is not in the check catalogue`,
        });
      }
    }
    if (unknown.length > 0) {
      return {
        status: 'conflict',
        proposal_id: input.proposal_id,
        version: input.version,
        conflicts: unknown,
        explanation: unknown.map((u) => u.reason).join('; '),
      };
    }

    const checkKeys = Array.from(requiredChecks.keys()).sort();
    const checkHours = checkKeys.reduce((sum, k) => sum + checkCatalogue.get(k), 0);

    const deptPrep = new Map();
    for (const sub of input.submissions) {
      for (const k of (sub.constraints || []).filter((x) => x.type === 'prep_after_release')) {
        deptPrep.set(sub.dept, Math.max(deptPrep.get(sub.dept) || 0, k.prep_hours ?? k.prepHours ?? 0));
      }
    }

    // 2. Candidates
    const slots = [...new Set(input.slots)].sort((a, b) => a - b);
    const reviews = [...new Set(input.review_options_hours)].sort((a, b) => a - b);
    const candidates = [];
    const signoffWindow = Math.max(input.signoff_minutes ?? 0, input.min_signoff_window ?? 0, input.min_signoff_minutes ?? 0);

    for (let si = 0; si < slots.length; si++) {
      const slot = slots[si];
      for (let ri = 0; ri < reviews.length; ri++) {
        const review = reviews[ri];
        const lead = review + checkHours;
        // the work starts only after the departments' sign-off window (signoff_minutes), and only in the future
        if (input.now + signoffWindow + lead * 60 > slot) continue;
        candidates.push({
          // The release time is part of the id: a re-plan that lands in the same slot index at another time must not
          // accept approvals given for the old time (red team 2026-11-09).
          id: `s${String(si).padStart(3, '0')}-r${ri}-${Number(slot).toString(36)}`,
          release_at: slot,
          review_hours: review,
          checks: checkKeys,
          lead_hours: lead,
          ...(deptPrep.get(PREP_AFTER_RELEASE_KEY) ? { prep_hours: deptPrep.get(PREP_AFTER_RELEASE_KEY) } : {}),
        });
      }
    }

    if (candidates.length === 0) {
      const owners = new Set();
      for (const s of requiredChecks.values()) for (const d of s) owners.add(d);
      return {
        status: 'conflict',
        proposal_id: input.proposal_id,
        version: input.version,
        conflicts: [
          {
            depts: Array.from(owners),
            reason: `no release slot leaves enough lead time: at least ${reviews[0] || 0}h review + ${checkHours}h checks needed`,
          },
        ],
        explanation: 'No release slot satisfies physical lead-time constraints.',
      };
    }

    // 3. Hard filter
    // A department's deadline: its own latest release time if it gave one, otherwise the Jira due date. Preparation after
    // the release (prep_after_release) and the aim of a deadline-planned release (release_target) count back from it.
    const jiraBy = Math.min(...(input.context_constraints || []).filter((k) => k.type === 'release_by').map((k) => k.latest_minute));
    const deadlineOf = (sub) => {
      const own = (sub.constraints || []).filter((k) => k.kind === 'hard' && k.type === 'release_window' && Number.isFinite(k.latest)).map((k) => k.latest);
      return own.length ? Math.min(...own) : jiraBy;
    };
    const satisfiesHard = (cand, sub) => {
      for (const k of sub.constraints || []) {
        if (k.kind !== 'hard') continue;
        if (k.type === 'prep_after_release') {
          const d = deadlineOf(sub);
          if (Number.isFinite(d) && cand.release_at > d - k.prep_hours * 60) return false;
        } else if (k.type === 'release_window') {
          if (cand.release_at < k.earliest || cand.release_at > k.latest) return false;
        } else if (k.type === 'review_duration') {
          if (cand.review_hours < (k.min_hours || 0)) return false;
        }
      }
      return true;
    };

    const hardFeasible = candidates.filter((c) => input.submissions.every((s) => satisfiesHard(c, s)));

    // 3b. Shared department capacity across the site's other decisions. A department with a capacity of N can work on at
    // most N releases at once; another proposal's plan (pending or committed) holds each of its departments for that
    // plan's lead time before its release. Off unless capacities are configured, so a single decision behaves as before.
    const capacity = input.capacity || {};
    const busy = input.busy || [];
    const ownDepts = [...new Set(input.submissions.map((s) => s.dept))];
    const blockersOf = (c) => {
      const from = c.release_at - c.lead_hours * 60;
      const out = [];
      for (const d of ownDepts) {
        const cap = capacity[d];
        if (!cap) continue;
        const to = c.release_at + (deptPrep.get(d) || 0) * 60;
        const hits = busy.filter((b) => b.dept === d && b.from < to && b.to > from);
        // Capacity counts releases, i.e. proposals: two proposals on the same issue are two releases (2026-11-09: counting by
        // issue let one department be booked twice at once).
        const uniqueHits = new Set(hits.map((b) => b.proposal_id ?? b.issue_key)).size;
        if (uniqueHits >= cap) out.push({ dept: d, by: hits });
      }
      return out;
    };
    const capped = busy.length > 0 && Object.keys(capacity).length > 0;
    const feasible = capped ? hardFeasible.filter((c) => blockersOf(c).length === 0) : hardFeasible;
    // One phrase per blocking issue: "REL-1 holds engineering, legal, security until 2026-11-03T02:00Z".
    // Other releases are not named: the person reading this may not be allowed to see those issues (Access Control & Data Minimization). Each one is
    // "another release", with the departments it holds and until when.
    const busyLine = (bl) => {
      const byIssue = new Map();
      for (const x of bl) for (const b of x.by) {
        const e = byIssue.get(b.issue_key) ?? { depts: new Set(), to: 0 };
        e.depts.add(x.dept);
        e.to = Math.max(e.to, b.to);
        byIssue.set(b.issue_key, e);
      }
      return [...byIssue.values()].sort((a, b) => a.to - b.to).map((e) => `another release holds ${named([...e.depts].sort())} until ${new Date(e.to * 60000).toISOString().slice(0, 16)}Z`).join('; ');
    };
    if (capped && hardFeasible.length > 0 && feasible.length === 0) {
      const bl = blockersOf(hardFeasible[0]);
      // The first time every department is free again, if the latest dates allowed it (Capacity-Aware Relaxation Search: hints must respect shared capacity).
      const latestOk = (c) => input.submissions.every((s) => (s.constraints || []).every((k) => k.kind !== 'hard' || (k.type === 'release_window' ? c.release_at >= k.earliest : k.type !== 'review_duration' || c.review_hours >= (k.min_hours || 0))));
      const free = candidates.find((c) => latestOk(c) && blockersOf(c).length === 0);
      const tight = input.submissions.filter((s) => (s.constraints || []).some((k) => k.kind === 'hard' && k.type === 'release_window' && free && free.release_at > k.latest)).map((s) => s.dept);
      return {
        relaxations: free ? [{ dept: tight[0] ?? null, cost_hours: null, text: `${partyWords('every department is free for a release at')} ${new Date(free.release_at * 60000).toISOString().slice(0, 16)}Z${tight.length ? `, if ${named(tight, ' and ')} can accept that date` : ''}` }] : [],
        status: 'conflict',
        proposal_id: input.proposal_id,
        version: input.version,
        conflicts: bl.map((x) => { const n = new Set(x.by.map((b) => b.issue_key)).size; return { depts: [x.dept], reason: `${nameOf(x.dept)} has no free capacity before the hard deadline: busy with ${n === 1 ? 'another release' : `${n} other releases`}`, busy_with: n }; }),
        explanation: `No plan fits: ${busyLine(bl)}.`,
      };
    }
    if (feasible.length === 0) {
      const d = diagnose(candidates, input.submissions, satisfiesHard, { now: input.now + signoffWindow, checkHours, deadlineOf, nameOf });
      return {
        status: 'conflict',
        proposal_id: input.proposal_id,
        version: input.version,
        conflicts: [
          {
            depts: d.core,
            reason: d.core.length < input.submissions.length
              ? `The hard conditions of ${named(d.core, ' and ')} ${partyWords('cannot all be met at once; the other departments are not part of the conflict.')}`
              : partyWords('Combined hard constraints of all departments leave no feasible slot.'),
          },
        ],
        relaxations: d.relaxations,
        explanation: `No plan satisfies every hard constraint. ${d.core.length === 1 ? `The conditions of ${named(d.core)} cannot all be met at once.` : `The conflict is between ${named(d.core)}.`}${d.relaxations.length ? ` Smallest change that would work: ${d.relaxations[0].text}.` : ''}`,
      };
    }

    // 4. Score
    const depts = new Set(input.submissions.map((s) => s.dept));
    // Facts from Jira (e.g. the issue's due date) count as one extra voice. They are not a department: nobody signs for it,
    // and without context constraints nothing below changes.
    const ctxVoice = 'jira_issue';
    const ctxList = (input.context_constraints || []).filter((k) => k.type === 'release_by');
    const voices = new Set(depts);
    if (ctxList.length) voices.add(ctxVoice);
    const ctxWeight = ctxList.reduce((a, k) => a + (k.weight || 1), 0);
    const scored = feasible.map((c) => {
      const penalties = {};
      for (const sub of input.submissions) {
        let num = 0;
        let den = 0;
        for (const k of (sub.constraints || []).filter((x) => x.kind === 'soft')) {
          const w = k.weight || 1;
          let p = 0;
          if (k.type === 'release_asap') {
            p = (c.release_at - input.now) / ((k.horizon_hours || 48) * 60);
          } else if (k.type === 'release_target') {
            // Aim for the deadline minus the buffer: a week either side costs the full penalty. Without any deadline it
            // falls back to "soon" over three days.
            const d = deadlineOf(sub);
            const target = Number.isFinite(d) ? Math.max(input.now, d - (k.buffer_hours ?? 48) * 60) : input.now;
            p = Math.abs(c.release_at - target) / (Number.isFinite(d) ? 7 * MINUTES_PER_DAY : 72 * 60);
          } else if (k.type === 'review_duration') {
            if (c.review_hours >= (k.preferred_hours || 0)) p = 0;
            else p = (k.preferred_hours - c.review_hours) / k.preferred_hours;
          } else if (k.type === 'release_window') {
            const dist = c.release_at < k.earliest ? k.earliest - c.release_at : (c.release_at > k.latest ? c.release_at - k.latest : 0);
            p = dist / MINUTES_PER_DAY;
          }
          num += w * Math.min(Math.max(p, 0), 1);
          den += w;
        }
        penalties[sub.dept] = den > 0 ? num / den : 0;
      }

      if (ctxList.length) {
        // Soft: releasing after the date costs up to a full day's worth per day late; releasing early costs nothing.
        const late = Math.max(...ctxList.map((k) => Math.max(0, c.release_at - k.latest_minute) / MINUTES_PER_DAY));
        penalties[ctxVoice] = Math.min(late, 1);
      }
      let totalNum = 0;
      let totalDen = 0;
      for (const d of voices) {
        const w = d === ctxVoice ? ctxWeight : (input.org_weights && input.org_weights[d]) || 1;
        totalNum += w * penalties[d];
        totalDen += w;
      }
      const total = totalDen > 0 ? totalNum / totalDen : 0;
      const max = Math.max(...Object.values(penalties));

      return {
        candidate: c,
        penalties,
        total,
        max,
      };
    });

    // 5. Pareto Front
    const dominates = (a, b) => {
      let strictly = false;
      for (const d of voices) {
        if (a.penalties[d] > b.penalties[d]) return false;
        if (a.penalties[d] < b.penalties[d]) strictly = true;
      }
      return strictly;
    };

    const front = scored.filter((a) => !scored.some((b) => dominates(b, a)));
    front.sort((a, b) => {
      if (a.total !== b.total) return a.total - b.total;
      if (a.max !== b.max) return a.max - b.max;
      return a.candidate.id.localeCompare(b.candidate.id);
    });

    const chosen = front[0];
    const runnerUp = front[1] || null;

    const toPublic = (sc) => {
      const pen = {};
      for (const [k, v] of Object.entries(sc.penalties)) pen[k] = round4(v);
      return {
        ...sc.candidate,
        penalties: pen,
        total: round4(sc.total),
      };
    };

    // Why not earlier: the earliest slot that met every hard condition but was taken by other decisions.
    // The blocked slot right before the chosen one names the decision that actually pushed this plan to where it is.
    // Only when capacity is really what kept it later: the chosen plan is the earliest that fits. A plan aimed at the
    // deadline (or later by preference) was not pushed by anyone (Accurate Displacement Explanation: "Not earlier because ..." was suppressed when unprompted).
    const earliestFit = Math.min(...feasible.map((c) => c.release_at));
    const displacedBy = capped && chosen.candidate.release_at === earliestFit ? hardFeasible.filter((c) => c.release_at < chosen.candidate.release_at).map((c) => ({ c, bl: blockersOf(c) })).filter((x) => x.bl.length > 0).at(-1) ?? null : null;
    const capacityNote = displacedBy ? ` Not earlier because ${busyLine(displacedBy.bl)}.` : '';
    // A department planning toward the deadline but no deadline anywhere: say so instead of silently planning ASAP (Unbounded Horizon Fallback Notice).
    const aimless = input.submissions.filter((sub) => (sub.constraints || []).some((k) => k.type === 'release_target') && !Number.isFinite(deadlineOf(sub))).map((sub) => sub.dept);
    const aimNote = aimless.length ? ` ${named(aimless)} asked to plan toward the deadline, but there is no deadline (no latest date, no Jira due date and no goal target date), so it is planned as soon as possible.` : '';
    // The release time is absolute: the text is also posted to Jira and read later (Audit Record Immutability: "release in 9.0h" was repeated
    // in the commit comment hours afterwards).
    // Plain words for the people reading it (panel and Jira comment): no candidate ids, check keys or penalty scores;
    // those stay in the structured result (chosen.id, chosen.checks, chosen.total).
    const when = new Date(chosen.candidate.release_at * 60000).toISOString();
    const checkText = chosen.candidate.checks.length ? ` and these checks: ${chosen.candidate.checks.map(checkName).join(', ')}` : ', no extra checks';
    // A Jira due date that had already passed is not a deadline any more (the service sends it as deadline_passed): say so.
    const passed = (input.context_constraints || []).filter((k) => k.type === 'deadline_passed' && /^\d{4}-\d\d-\d\d$/.test(k.date ?? ''));
    const passedNote = passed.length ? ` The Jira ${passed[0].from ?? 'due date'} (${passed[0].date}) has already passed, so the plan does not aim at it; set a new due date in Jira if there is one.` : '';
    // Teamwork Graph: a deadline taken from the goal the work supports is named as that goal's target date.
    const ctxName = (k) => (k.source === 'goal' ? `the target date of the goal "${String(k.goal ?? 'linked goal').slice(0, 120)}"` : `the Jira ${k.from}`);
    const STATE_WORDS = { AT_RISK: 'at risk', OFF_TRACK: 'off track' };
    const goalRisk = (input.context_constraints || []).find((k) => k.type === 'goal_status' && STATE_WORDS[k.state]);
    const riskNote = goalRisk ? ` The goal "${String(goalRisk.goal ?? '').slice(0, 120)}" is reported ${STATE_WORDS[goalRisk.state]} in Atlassian Goals.` : '';
    const goalAim = passed.length && ctxList.some((k) => k.source === 'goal');
    const passedText = goalAim ? ` The Jira ${passed[0].from ?? 'due date'} (${passed[0].date}) has already passed, so the plan aims at the goal's target date instead.` : passedNote;
    const explanation = `Release ${when.slice(0, 10)} ${when.slice(11, 16)} UTC (${humanDuration(chosen.candidate.release_at - input.now)} after planning), with a ${chosen.candidate.review_hours}h review${checkText}. ${partyWords("It meets every department's hard conditions and fits their preferences best.")}${ctxList.length ? ` ${ctxList.map((k) => (chosen.candidate.release_at <= k.latest_minute ? `Meets ${ctxName(k)}` : `${humanDuration(chosen.candidate.release_at - k.latest_minute)} after ${ctxName(k)}`) + ` (${k.date})`).join('; ')}.` : ''}${capacityNote}${aimNote}${passedText}${riskNote}`;

    // Why this time and not another, in facts only (audit 2026-12-01, B5): either nothing earlier meets every hard
    // condition (then say what work has to fit before it), or an earlier time does and lost on whose preferences.
    const whyThisTime = () => {
      const c = chosen.candidate;
      const earliest = scored.filter((x) => x.candidate.release_at === earliestFit).sort((a, b) => a.total - b.total || a.candidate.id.localeCompare(b.candidate.id))[0];
      if (c.release_at > earliestFit) {
        const worse = Object.keys(earliest.penalties).filter((d) => earliest.penalties[d] > (chosen.penalties[d] ?? 0)).map((d) => (d === ctxVoice ? 'the deadline' : nameOf(d))).sort();
        const at = new Date(earliestFit * 60000).toISOString();
        return `Not the earliest possible: ${at.slice(0, 10)} ${at.slice(11, 16)} UTC also meets every hard condition, but ${worse.length ? `suits ${worse.join(' and ')} less` : 'scores worse overall'}.`;
      }
      // The latest earlier time with a long enough review: if a department's dates or preparation rule it out, that is the
      // reason, not the work that has to fit.
      const longEnough = (x) => input.submissions.every((s) => (s.constraints || []).every((k) => k.kind !== 'hard' || k.type !== 'review_duration' || x.review_hours >= (k.min_hours || 0)));
      const before = candidates.filter((x) => x.release_at < c.release_at && longEnough(x)).sort((a, b) => b.release_at - a.release_at)[0];
      const barred = before ? input.submissions.filter((s) => !satisfiesHard(before, s)).map((s) => s.dept).sort() : [];
      if (barred.length) return `Earliest time that meets every hard condition: earlier times break the dates or preparation time of ${named(barred, ' and ')}.`;
      if (before) return 'Earliest time that meets every hard condition; earlier times are held by other releases.';
      const reviewBy = input.submissions.filter((s) => (s.constraints || []).some((k) => k.kind === 'hard' && k.type === 'review_duration' && (k.min_hours || 0) > 0)).map((s) => s.dept).sort();
      const parts = [
        ...(c.review_hours > 0 ? [`${c.review_hours}h review${reviewBy.length ? ` (${named(reviewBy)})` : ''}`] : []),
        ...c.checks.map((k) => `${checkName(k)} ${checkCatalogue.get(k)}h (${named([...requiredChecks.get(k)].sort())})`),
      ];
      return `Earliest time that meets every hard condition${parts.length ? `. Work that has to fit first: ${parts.join(' + ')}` : ''}.`;
    };

    return {
      status: 'resolved',
      why: whyThisTime(),
      proposal_id: input.proposal_id,
      version: input.version,
      chosen: toPublic(chosen),
      pareto_front: front.map((s) => s.candidate.id),
      runner_up: runnerUp ? toPublic(runnerUp) : null,
      candidates_evaluated: slots.length * reviews.length,
      feasible: feasible.length,
      ...(displacedBy ? { displaced_by: displacedBy.bl.map((x) => ({ dept: x.dept, releases: new Set(x.by.map((b) => b.issue_key)).size })) } : {}),
      explanation,
    };
  }

  async advance(input) {
    const arb = await this.arbitrate(input.arbitration);
    if (arb.status !== 'resolved') {
      return { stage: 'blocked', arbitration: arb };
    }
    const chosen = arb.chosen;
    const required = new Set(input.arbitration.submissions.map((s) => s.dept));
    const signoffs = input.signoffs || [];

    const currentSigs = signoffs.filter((s) => s.solution_id === chosen.id && required.has(s.dept));

    const rejection = currentSigs.find((s) => s.decision === 'reject');
    if (rejection) {
      return { stage: 'rejected', solution_id: chosen.id, by: rejection.dept, reason: rejection.reason || '' };
    }

    const approvals = {};
    for (const s of currentSigs) {
      if (s.decision === 'ack') {
        approvals[s.dept] = s.account_id;
      }
    }

    const missing = Array.from(required).filter((d) => !approvals[d]);
    if (missing.length > 0) {
      return {
        stage: 'awaiting_signoffs',
        solution_id: chosen.id,
        acked: Object.keys(approvals),
        missing,
        arbitration: arb,
      };
    }

    return {
      stage: 'ready_to_commit',
      plan: {
        proposal_id: input.arbitration.proposal_id,
        version: input.arbitration.version,
        solution_id: chosen.id,
        release_at: chosen.release_at,
        review_hours: chosen.review_hours,
        checks: chosen.checks,
        lead_hours: chosen.lead_hours, // review + checks: how long the plan holds its departments before the release
        ...(chosen.prep_hours ? { prep_hours: chosen.prep_hours } : {}),
        approvals,
      },
    };
  }
}
