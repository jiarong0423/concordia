import { ConcordiaError, Codes } from './errors.js';

export const States = Object.freeze({
  COLLECTING: 'COLLECTING',
  ARBITRATED: 'ARBITRATED',
  PENDING_SIGNOFF: 'PENDING_SIGNOFF',
  COMMITTED: 'COMMITTED',
  REJECTED: 'REJECTED',
  ESCALATED: 'ESCALATED',
  SCOPE_PENDING: 'SCOPE_PENDING',
});

/** Allowed transitions — mirrors the state diagram in plan §5. */
const TRANSITIONS = Object.freeze({
  COLLECTING: ['ARBITRATED', 'REJECTED', 'ESCALATED', 'SCOPE_PENDING'],
  SCOPE_PENDING: ['COLLECTING', 'ESCALATED'],
  ARBITRATED: ['PENDING_SIGNOFF'],
  PENDING_SIGNOFF: ['COMMITTED', 'COLLECTING', 'ESCALATED', 'REJECTED'], // REJECTED here only by a withdrawal
  ESCALATED: ['COMMITTED', 'REJECTED', 'COLLECTING'], // COLLECTING: a person re-opens it so departments can change conditions
  COMMITTED: [],
  REJECTED: [],
});

export const OPEN_STATES = Object.freeze(['COLLECTING', 'PENDING_SIGNOFF', 'ESCALATED', 'SCOPE_PENDING']);

export function canTransition(from, to) {
  return (TRANSITIONS[from] ?? []).includes(to);
}

export function assertTransition(from, to) {
  if (!canTransition(from, to)) {
    throw new ConcordiaError(Codes.STATE_INVALID, `transition ${from} → ${to} is not allowed`, { from, to });
  }
}
