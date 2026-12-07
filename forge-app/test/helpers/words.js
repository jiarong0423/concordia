/**
 * Counts the English words a person sees on the panel before opening anything, from the fake DOM.
 * Not counted: closed folds (their summary line is), hidden sections, text for screen readers only, SVG tooltips,
 * dates and times (<time>, and the ticking "due in" mark's number), numbers, month names, and what is marked
 * data-wc="skip" (titles, people's names, issue keys, the product name). Counted: department names, placeholders of
 * empty fields and the chosen option of a list.
 */
const MONTHS = /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)$/;
export const tokens = (text) => String(text).split(/[\s·:,;()|/→—–]+/).map((t) => t.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '')).filter((t) => /[A-Za-z]/.test(t) && !/^\d/.test(t) && !MONTHS.test(t));

export function visibleWords(root, { stop = () => false } = {}) {
  const out = [];
  const walk = (n) => {
    if (n.nodeType === 3 || n.text !== undefined) { out.push(...tokens(n.text)); return; }
    if (n.hidden === true || n.attrs?.hidden !== undefined || stop(n)) return;
    const cls = `${n.className ?? ''} ${n.attrs?.class ?? ''}`;
    if (/\bsr-only\b/.test(cls) || n.attrs?.['data-wc'] === 'skip' || n.tag === 'time' || n.tag === 'title') return;
    if (n.tag === 'input' || n.tag === 'textarea') { if (!n.value && n.attrs.placeholder) out.push(...tokens(n.attrs.placeholder)); return; }
    if (n.tag === 'select') {
      const options = n.kids.filter((k) => k.tag === 'option');
      const chosen = options.find((o) => o.selected) ?? options[0];
      if (chosen) out.push(...tokens(chosen.textContent));
      return;
    }
    const closed = n.tag === 'details' && n.attrs.open === undefined && n.open !== true;
    for (const k of n.kids ?? []) if (!closed || k.tag === 'summary') walk(k);
  };
  walk(root);
  return out;
}
