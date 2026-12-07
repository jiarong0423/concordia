/**
 * A length of time people read: "about 40 minutes", "about 6 hours", "about 3 days", "about 5 weeks".
 * Never a raw count like "11589.0h" (2026-11-09: a past Jira due date produced that in the plan text).
 */
export function humanDuration(minutes) {
  const m = Math.abs(Number(minutes));
  if (!Number.isFinite(m)) return 'some time';
  if (m < 60) return `about ${Math.max(1, Math.round(m))} minute${Math.round(m) === 1 ? '' : 's'}`;
  const h = m / 60;
  if (h < 36) { const n = Math.round(h); return `about ${n} hour${n === 1 ? '' : 's'}`; }
  const d = h / 24;
  if (d < 21) { const n = Math.round(d); return `about ${n} day${n === 1 ? '' : 's'}`; }
  const w = Math.round(d / 7);
  if (w < 9) return `about ${w} weeks`;
  const mo = Math.round(d / 30);
  return `about ${mo} months`;
}
