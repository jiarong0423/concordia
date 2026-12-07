/**
 * Reads the Gantt SVG the panel drew and reports things that overlap, cross, or leave the frame.
 * Text size is estimated with the same rule the panel uses to place labels (it cannot measure fonts here).
 */
const num = (v, d = 0) => (v === undefined || v === null || v === '' || Number.isNaN(Number(v)) ? d : Number(v));
const styleOf = (n) => Object.fromEntries(String(n.style?.cssText ?? n.attrs.style ?? '').split(';').map((x) => x.split(':').map((y) => y.trim())).filter((x) => x[0]));
export const tw = (t, fs, bold) => Math.ceil([...String(t)].reduce((w, ch) => w + (/[\u2e80-\u9fff\uff00-\uffef✓○◆]/.test(ch) ? fs * 1.05 : fs * (bold ? 0.62 : 0.58)), 0)) + 2;

function walk(n, out) {
  if (n.tag === 'defs' || n.tag === 'title') return;
  out.push(n);
  for (const k of n.kids ?? []) if (k.nodeType === 1) walk(k, out);
}

export function readGantt(svg) {
  const [, , W, H] = svg.attrs.viewBox.split(' ').map(Number);
  const nodes = [];
  walk(svg, nodes);
  const texts = [], bars = [], dots = [], lines = [];
  for (const n of nodes) {
    const a = n.attrs;
    if (n.tag === 'text') {
      const st = styleOf(n), fs = num(String(st['font-size'] ?? '11').replace('px', ''), 11), bold = Boolean(st['font-weight']);
      const text = n.textContent.trim();
      if (!text) continue;
      const w = tw(text, fs, bold), x = num(a.x), y = num(a.y), anchor = a['text-anchor'] ?? 'start';
      const x0 = anchor === 'end' ? x - w : anchor === 'middle' ? x - w / 2 : x;
      texts.push({ text, box: { x0, x1: x0 + w, y0: y - fs * 0.85, y1: y + fs * 0.25 }, halo: (n.className ?? '').includes('halo') || a.class?.includes('halo'), inside: String(st.fill ?? '').includes('on-accent') || a.class === 'inside', glyph: text === '✓' || text === '×' || st.fill === '#fff' });
    } else if (n.tag === 'rect') {
      const x = num(a.x), y = num(a.y), w = num(a.width), h = num(a.height);
      if (w >= W - 1) continue; // row bands
      if (a.fill === 'none') continue; // highlight outline
      bars.push({ box: { x0: x, x1: x + w, y0: y, y1: y + h }, rx: num(a.rx) });
    } else if (n.tag === 'circle') {
      const r = num(a.r);
      dots.push({ box: { x0: num(a.cx) - r, x1: num(a.cx) + r, y0: num(a.cy) - r, y1: num(a.cy) + r } });
    } else if (n.tag === 'polygon') {
      const pts = String(a.points ?? '').split(/[ ,]+/).map(Number);
      if (pts.length >= 8 && !Number.isNaN(pts[0])) { const xs = pts.filter((_, i) => i % 2 === 0), ys = pts.filter((_, i) => i % 2); dots.push({ box: { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) } }); }
    } else if (n.tag === 'line' && a.stroke !== 'var(--rule)') {
      lines.push({ kind: 'line', a: [num(a.x1), num(a.y1)], b: [num(a.x2), num(a.y2)] });
    } else if (n.tag === 'path') {
      const tok = String(a.d).match(/[MHVL]|-?\d+(\.\d+)?/g) ?? []; let i = 0, cx = 0, cy = 0, cmd = '';
      while (i < tok.length) {
        if (/[MHVL]/.test(tok[i])) cmd = tok[i++];
        if (cmd === 'M') { cx = Number(tok[i++]); cy = Number(tok[i++]); } else if (cmd === 'L') { const nx = Number(tok[i++]), ny = Number(tok[i++]); lines.push({ kind: 'path', a: [cx, cy], b: [nx, ny] }); cx = nx; cy = ny; } else if (cmd === 'H') { const nx = Number(tok[i++]); lines.push({ kind: 'path', a: [cx, cy], b: [nx, cy] }); cx = nx; } else if (cmd === 'V') { const ny = Number(tok[i++]); lines.push({ kind: 'path', a: [cx, cy], b: [cx, ny] }); cy = ny; } else break;
      }
    }
  }
  return { W, H, texts, bars, dots, lines };
}

const hit = (a, b) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
const inside = (a, b) => a.x0 >= b.x0 - 0.5 && a.x1 <= b.x1 + 0.5 && a.y0 >= b.y0 - 0.5 && a.y1 <= b.y1 + 0.5;
const segHitsBox = (l, b) => {
  const [x1, y1] = l.a, [x2, y2] = l.b;
  const x0 = Math.min(x1, x2), x3 = Math.max(x1, x2), y0 = Math.min(y1, y2), y3 = Math.max(y1, y2);
  return x0 < b.x1 && x3 > b.x0 && y0 < b.y1 && y3 > b.y0; // lines here are horizontal or vertical
};

/** @returns {string[]} human-readable problems; empty when the drawing is clean */
export function findProblems({ W, H, texts, bars, dots, lines }) {
  const out = [];
  const label = (t) => `"${t.text}"`;
  for (const t of texts) {
    const b = t.box;
    if (b.x0 < -0.5 || b.x1 > W + 0.5 || b.y0 < -0.5 || b.y1 > H + 0.5) out.push(`${label(t)} leaves the frame (${Math.round(b.x0)}..${Math.round(b.x1)} of ${W}, ${Math.round(b.y0)}..${Math.round(b.y1)} of ${H})`);
  }
  for (let i = 0; i < texts.length; i++) for (let j = i + 1; j < texts.length; j++) {
    const a = texts[i], b = texts[j];
    if ((a.inside && !b.inside) || (b.inside && !a.inside)) continue; // a label on a bar and the check mark etc. are checked against bars below
    if (hit(a.box, b.box)) out.push(`${label(a)} overlaps ${label(b)}`);
  }
  for (const t of texts) {
    if (t.glyph) continue;
    if (t.inside) { if (!bars.some((r) => inside(t.box, r.box))) out.push(`${label(t)} is meant to sit inside a bar but is not fully inside one`); continue; }
    for (const r of bars) if (hit(t.box, r.box) && !inside(t.box, r.box)) out.push(`${label(t)} runs over the edge of a bar`);
    for (const r of bars) if (inside(t.box, r.box) && r.box.y1 - r.box.y0 < 22 && !t.inside && t.text.length > 1) out.push(`${label(t)} is drawn on top of a bar`);
    for (const d of dots) if (hit(t.box, d.box)) out.push(`${label(t)} overlaps a marker`);
  }
  for (const t of texts) {
    if (t.halo || t.glyph) continue;
    for (const l of lines) if (segHitsBox(l, t.box)) out.push(`a ${l.kind} cuts through ${label(t)} (no halo)`);
  }
  return [...new Set(out)];
}
