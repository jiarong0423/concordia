/**
 * Which team the installed app is set up for. The course video team is the default; setting the Forge environment
 * variable CONCORDIA_PROFILE=general sets up the seven general departments instead.
 */
import { COURSE_TEAM_CHECKS, COURSE_TEAM_DEPARTMENTS, createRegistry, DEFAULT_DEPARTMENTS } from './departments.js';
import { DEFAULT_CONFIG } from './service.js';

export const PROFILES = Object.freeze(['course', 'general']);
const DAY_MINUTES = 24 * 60;

export function teamProfile(name) {
  if (name && !PROFILES.includes(name)) console.warn(`WARN unknown CONCORDIA_PROFILE "${name}": using the course team`);
  if (name === 'general') return { name: 'general', departments: DEFAULT_DEPARTMENTS, registry: createRegistry(DEFAULT_DEPARTMENTS), config: {} };
  // Five people sign one after another, so each plan stays open at least a day instead of the 15-minute demo window.
  // chainWindows: with no earlier date asked for, a chain is planned three windows out (J02, 2026-12-04: one day for all
  // five sent a request to "needs a person" while it was still moving). It stays open until the release work has to start.
  // autoCover: while the PM is on announced leave, the PM's deputy takes both PM steps without anyone switching it.
  // `checks` keeps every known key so stored requirements still resolve; `offeredChecks` is what a person or assistant can pick.
  const config = { checks: [...COURSE_TEAM_CHECKS, ...DEFAULT_CONFIG.checks], offeredChecks: COURSE_TEAM_CHECKS.map((c) => c.key), collectMinutes: DAY_MINUTES, signoffMinutes: DAY_MINUTES, chainWindows: 3, autoCover: true, fixedChain: true };
  return { name: 'course', departments: COURSE_TEAM_DEPARTMENTS, registry: createRegistry(COURSE_TEAM_DEPARTMENTS), config };
}
