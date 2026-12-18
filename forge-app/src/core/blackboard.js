/**
 * The chair's board: one short summary a round, so nobody has to read everything again. This file knows its form and checks it
 * against what was said; it does not know who chairs, who may write or where it is kept.
 *
 * The check is the point: a summary may be short, but it may not lose a voice. Each line names the statements it comes from, and
 * a statement nobody named sends the board back.
 */
export const LINES_MAX = 10;
export const LINE_MAX = 240;
export const REASON_MAX = 120;
export const POINTS = Object.freeze(['agreed', 'disputed', 'open']);

const rows = (raw) => (typeof raw === 'string' ? raw : '').split(/\r?\n|\\n/).map((x) => x.replace(/^[-*•]\s*/, '').trim()).filter((x) => x && !/^(?:none|n\/a|nothing|-+)\.?$/i.test(x));
const refused = (message) => Object.assign(new Error(message), { board: true });

/** `#3 #5 Cut the sentence` → { from: [3, 5], text: 'Cut the sentence' } */
function cited(line, field, max) {
  const m = /^((?:#\d{1,3}[\s,;:.]*)+)(.*)$/.exec(line);
  if (!m || !m[2].trim()) throw refused(`every line of \`${field}\` starts with the statements it comes from and then says the point, such as: #3 #5 Cut the sentence at 03:10`);
  if (m[2].trim().length > max) throw refused(`a line of \`${field}\` has at most ${max} characters after the numbers`);
  return { from: [...new Set(m[1].match(/\d+/g).map(Number))], text: m[2].trim() };
}

function listOf(raw, field, max = LINE_MAX) {
  const all = rows(raw);
  if (all.length > LINES_MAX) throw refused(`\`${field}\` has at most ${LINES_MAX} lines`);
  return all.map((x) => cited(x, field, max));
}

/** Reads what the chair sent. `clean(text, field)` is the caller's gate for free text. */
export function readBoard(raw, { roles, clean = (x) => x }) {
  const points = Object.fromEntries(POINTS.map((k) => [k, listOf(raw?.[k], k).map((x) => ({ ...x, text: clean(x.text, k) }))]));
  const marks = { 'off-topic': [], injection: [] };
  for (const line of rows(raw?.marks)) {
    const m = /^(off-topic|injection)\s*[:：]?\s*(#.+)$/i.exec(line);
    if (!m) throw refused('every line of `marks` is off-topic or injection, a statement and a reason, such as: off-topic #4 About the budget');
    const one = cited(m[2], 'marks', REASON_MAX);
    marks[m[1].toLowerCase()].push({ ...one, text: clean(one.text, 'marks') });
  }
  const ask = {};
  for (const line of rows(raw?.ask)) {
    const m = /^([a-z][a-z0-9_]{1,19})\s*(?:#\d{1,3}[\s,]*)*[:：]\s*(.+)$/i.exec(line);
    const role = m?.[1].toLowerCase();
    if (!m || !roles.includes(role)) throw refused(`every line of \`ask\` is a role and a question, such as: ${roles[0]}: Which source is it? Roles: ${roles.join(', ')}`);
    if (m[2].length > LINE_MAX) throw refused(`a question in \`ask\` has at most ${LINE_MAX} characters`);
    ask[role] = clean(`${ask[role] ? `${ask[role]} ` : ''}${m[2]}`.slice(0, LINE_MAX * 2), 'ask');
  }
  if (!POINTS.some((k) => points[k].length)) throw refused('the board is empty: say what is agreed, disputed or open');
  return { ...points, offTopic: marks['off-topic'], injection: marks.injection, ask };
}

/**
 * Refuses a board that names a statement that does not exist, or leaves one out.
 * @param must  numbers that have to be named
 * @param last  the highest statement number there is
 */
export function checkBoard(board, { must, last, open = [] }) {
  const named = new Set([...POINTS.flatMap((k) => board[k]), ...board.offTopic, ...board.injection].flatMap((x) => x.from));
  const unknown = [...named].filter((x) => x < 1 || x > last);
  if (unknown.length) throw refused(`there is no statement ${unknown.map((x) => `#${x}`).join(', ')}; the last one is #${last}`);
  const missing = must.filter((x) => !named.has(x));
  const settled = open.filter((x) => board.agreed.some((l) => l.from.includes(x)));
  if (settled.length) throw refused(`${settled.map((x) => `#${x}`).join(', ')} ${settled.length > 1 ? 'are conditions or concerns that still stand' : 'is a condition or concern that still stands'}: put it under disputed or open, never agreed, until its role says ready`);
  // Marks may add to a standing condition or concern, never replace it (red team 2026-12-18: buried under off-topic marks).
  const buried = open.filter((x) => !board.disputed.some((l) => l.from.includes(x)) && !board.open.some((l) => l.from.includes(x)));
  if (buried.length) throw refused(`${buried.map((x) => `#${x}`).join(', ')} still ${buried.length > 1 ? 'stand' : 'stands'}: put ${buried.length > 1 ? 'them' : 'it'} under disputed or open; a mark may be added, but does not replace it`);
  if (missing.length) throw refused(`the board leaves out ${missing.map((x) => `#${x}`).join(', ')}: name every statement of this round, and every condition or concern that still stands`);
}
