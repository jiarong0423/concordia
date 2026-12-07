/**
 * A time people read in Jira comments, sub-task titles and notifications: "2026-11-09 21:00 UTC".
 * Absolute (the text is read later) and in UTC (readers sit in different time zones), without ISO's T, seconds and Z.
 */
export function humanUtc(ms) {
  const d = new Date(ms);
  if (!Number.isFinite(d.getTime())) return String(ms);
  const s = d.toISOString();
  return `${s.slice(0, 10)} ${s.slice(11, 16)} UTC`;
}
