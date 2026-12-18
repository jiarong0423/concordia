/** Error codes shared by every Concordia tool (see plan §6.3). */
export const Codes = Object.freeze({
  SCHEMA: 'E_SCHEMA',
  ADMISSION: 'E_ADMISSION',
  FORBIDDEN: 'E_FORBIDDEN',
  UNAUTHENTICATED: 'E_UNAUTHENTICATED',
  NOT_DEPT_MEMBER: 'E_NOT_DEPT_MEMBER',
  NOT_PARTICIPANT: 'E_NOT_PARTICIPANT',
  STATE_INVALID: 'E_STATE_INVALID',
  VERSION_CONFLICT: 'E_VERSION_CONFLICT',
  HARD_CONFLICT: 'E_HARD_CONFLICT',
  ROUND_LIMIT: 'E_ROUND_LIMIT',
  NOT_FOUND: 'E_NOT_FOUND',
  NO_ISSUE_ACCESS: 'E_NO_ISSUE_ACCESS',
  QUOTE_UNVERIFIED: 'E_QUOTE_UNVERIFIED',
  ARBITER: 'E_ARBITER',
  INTERNAL: 'E_INTERNAL',
});

/** What an agent should do next for each code — returned to the LLM. */
const HINTS = {
  E_SCHEMA: 'Fix the input format and retry.',
  E_FORBIDDEN: 'Stop. This needs a particular person in the Concordia panel (the message says who). Tell the user.',
  E_ADMISSION: 'Remove secrets, credentials or instruction-like text from the field, then retry. Do not repeat the refused content.',
  E_UNAUTHENTICATED: 'Stop. The caller identity is unavailable.',
  E_NOT_DEPT_MEMBER: 'Stop and tell the user they lack permission for this department.',
  E_NOT_PARTICIPANT: 'Stop and tell the user they are not part of this proposal.',
  E_STATE_INVALID: 'Call get-status-action to see the current state.',
  E_VERSION_CONFLICT: 'Re-read the status (get-status-action) and decide again with the new version.',
  E_HARD_CONFLICT: 'Explain the conflicting constraints to the user and ask which one to relax.',
  E_ROUND_LIMIT: 'Ask a person to escalate this proposal from the Concordia panel; agents cannot escalate.',
  E_NOT_FOUND: 'Check the proposalId.',
  E_NO_ISSUE_ACCESS: 'Stop. The user\'s own Jira permissions do not allow this on that issue. Tell the user; do not retry with another issue key.',
  E_QUOTE_UNVERIFIED: 'Do not retry with a reworded quote. Read the comments again with get-context-action, copy the sentence exactly with its ref, or tell the user the condition could not be traced to a comment.',
  E_ARBITER: 'Report an internal arbiter error to the user.',
  E_INTERNAL: 'Report an internal error to the user.',
};

export class ConcordiaError extends Error {
  /**
   * @param {string} code one of Codes
   * @param {string} message
   * @param {Record<string, unknown>} [details]
   */
  constructor(code, message, details) {
    super(message);
    this.name = 'ConcordiaError';
    this.code = code;
    this.details = details;
  }
}

/**
 * Convert any thrown value into an agent-friendly response (never leaks internals).
 * Every refusal leaves the app here, so this is where its words become the team's own (`words`: a course team says role).
 */
export function toErrorResponse(err, words = (t) => t) {
  if (err instanceof ConcordiaError) {
    return {
      ok: false,
      error: { code: err.code, message: words(err.message), hint: err.hint ? words(err.hint) : HINTS[err.code] && words(HINTS[err.code]), details: err.details ?? null },
    };
  }
  // The caller only sees "internal error"; the cause must still be findable in the logs (first lines of the stack, no inputs).
  const stack = String(err?.stack ?? err?.message ?? err).split('\n').slice(0, 4).join(' | ').slice(0, 500);
  console.error(`ERROR internal: ${stack}`);
  return { ok: false, error: { code: Codes.INTERNAL, message: 'internal error', hint: HINTS.E_INTERNAL } };
}
