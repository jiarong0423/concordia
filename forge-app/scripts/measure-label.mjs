/**
 * How scripts/measure-sql-per-call.mjs labels a run (red-team round 2, 2026-12-06).
 *
 * Statement counts repeat exactly only when every statement waits long enough for concurrent reads to settle in the same
 * order. That held on every repeat at --latency 300, which all the evidence files use; on one tree three runs at --latency 1
 * counted 806 to 808 statements, and runs with no latency 794 to 798. So the first output line says "reproducible" from
 * REPRODUCIBLE_FROM_MS up and says "do not quote these totals" below it. The rule has its own file so that test/callCache.test.js
 * (C11) can check it without a 60-second measurement. Nothing here runs anything: importing this file has no side effect.
 */
export const REPRODUCIBLE_FROM_MS = 300;

/** The label for the first output line of a run that waited `latency` milliseconds before each statement. */
export function reproducibleNote(latency) {
  const ms = Number(latency);
  if (ms >= REPRODUCIBLE_FROM_MS) return `--latency ${ms}: reproducible`;
  if (ms > 0) return `--latency ${ms}: below ${REPRODUCIBLE_FROM_MS} ms, statement order still varies by a few statements per run, do not quote these totals`;
  return 'no latency: statement order varies by a few statements per run, do not quote these totals';
}
