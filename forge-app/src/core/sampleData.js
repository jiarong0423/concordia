/** Example content of the sample request: written here, not read from any issue. */

export const SAMPLE_OPEN_POINTS = Object.freeze([
  { dept: 'legal', quote: 'Legal has not decided whether the new data export needs a DPIA.' },
  { dept: 'director', quote: 'The Director has not decided where this video sits in the unit order.' },
]);

/** The sample proposal's example suggestions: their "comments" are written here, not read from the issue. */
export const SAMPLE_SUGGESTIONS = Object.freeze([
  { dept: 'legal', kind: 'review_requirement', fields: { minReviewHours: 24, gdprImpact: false, dpia: true }, quote: 'Legal needs at least 24 hours to review the DPIA before anything goes live.' },
  { dept: 'security', kind: 'required_checks', fields: { checks: 'key_rotation,pen_test' }, quote: 'Security will sign once the keys are rotated and the pen test is done.' },
  { dept: 'engineering', kind: 'release_window', fields: { urgency: 'normal' }, quote: 'Engineering can ship in the normal release train.' },
  { dept: 'peer_fa', kind: 'required_checks', fields: { checks: 'content_review' }, quote: 'Peer instructor must finish content review before the draft goes to the editor.' },
  { dept: 'pm_final', kind: 'required_checks', fields: { checks: 'final_cut_review,subtitle_proofread' }, quote: 'The final cut and its subtitles are checked by a person before this video goes out.' },
  { dept: 'director', kind: 'review_requirement', fields: { minReviewHours: 4, preferredReviewHours: 6 }, quote: 'Director needs at least 4 hours to review the final cut before release.' },
]);

/** The sample's starting records, chosen so a site admin walking the sample sees levels move in a few clicks (never counted as measurements). */
export const SAMPLE_TRUST = Object.freeze({
  'legal:review_requirement': { score: 4, samples: 10, passed: 9, failed: 1, level: 0 },
  'security:required_checks': { score: 14, samples: 29, passed: 28, failed: 1, level: 1 },
  'engineering:release_window': { score: 3, samples: 6, passed: 5, failed: 1, level: 0 },
  'pm_final:required_checks': { score: 14, samples: 29, passed: 28, failed: 1, level: 1 },
});
