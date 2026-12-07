/**
 * Points a comment raises and leaves open: a sentence that names a department and is a question or says the matter is
 * not decided (2026-12-01). Fixed wording rules, no model, so it can be wrong both ways: it is shown as the person's own
 * sentence for a person to read, and nothing counts or changes because of it.
 */
import { deptHintsFromText } from '../adapters/issueContext.js';

export const MAX_OPEN_POINTS = 5;

const QUESTION = /[?？]\s*["'”’」』)）]*$/;
const UNDECIDED = /\b(?:tbd|tbc|undecided|unresolved|unclear|open question|(?:not|never)(?: yet| been)? (?:decided|confirmed|agreed|settled|sure)|(?:has|have)(?: not|n't)(?: yet)? (?:decided|confirmed|agreed)|(?:to be|needs? to be) (?:decided|confirmed|determined|agreed)|still (?:open|waiting|unclear|pending|need(?:s|ing)?)|pending (?:decision|confirmation|approval|sign[- ]?off|review))\b/i;
const UNDECIDED_ZH = /待(?:定|確認|决定|決定|討論|讨论|回覆|回复)|尚未|(?:還沒|还没|未)(?:定|確認|确认|決定|决定|回覆|回复|結論|结论)|不確定|不确定/;

export const isOpenSentence = (s) => QUESTION.test(s) || UNDECIDED.test(s) || UNDECIDED_ZH.test(s);

/** The department a sentence is about: one it names, otherwise one its subject words point to. */
export function departmentOf(sentence, departments) {
  const low = sentence.toLowerCase();
  const named = departments
    .map((d) => {
      const at = [d.key, d.name].filter(Boolean).map((w) => low.search(new RegExp(`(?<![a-z])${String(w).toLowerCase().replace(/[^a-z0-9 ]/g, '.')}(?![a-z])`))).concat(d.nameZh ? [sentence.indexOf(d.nameZh)] : []).filter((i) => i >= 0);
      return at.length ? { key: d.key, at: Math.min(...at) } : null;
    })
    .filter(Boolean)
    .sort((a, b) => a.at - b.at)[0];
  if (named) return named.key;
  const known = new Set(departments.map((d) => d.key));
  return deptHintsFromText(sentence).find((h) => known.has(h.dept))?.dept ?? null;
}

/**
 * @param {{ ref:string, at:?string, sentences:string[] }[]} comments  newest first or not; sentences already split
 * @param {{ key:string, name:string, nameZh?:string }[]} departments
 */
export function findOpenPoints(comments, departments) {
  const out = [];
  const seen = new Set();
  const newestFirst = [...comments].sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')));
  for (const c of newestFirst) {
    for (const raw of c.sentences ?? []) {
      const quote = String(raw).trim();
      if (quote.length < 8 || quote.length > 300 || !isOpenSentence(quote)) continue;
      const dept = departmentOf(quote, departments);
      const same = quote.toLowerCase().replace(/\s+/g, ' ');
      if (!dept || seen.has(same)) continue;
      seen.add(same);
      out.push({ dept, quote, commentRef: c.ref, commentAt: c.at ?? null });
      if (out.length >= MAX_OPEN_POINTS) return out;
    }
  }
  return out;
}
