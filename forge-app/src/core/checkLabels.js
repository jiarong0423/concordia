/**
 * Plain names for the built-in release checks. The key stays the stored value; people see the name.
 * Shared by the backend (Jira sub-task titles) and the panel. A key without a name is shown with its underscores as spaces.
 */
export const CHECK_LABELS = Object.freeze({
  key_rotation: 'Key rotation',
  gdpr_impact_review: 'GDPR impact review',
  dpia: 'Data protection impact assessment (DPIA)',
  pen_test: 'Penetration test',
  backup_verification: 'Backup verification',
  dependency_scan: 'Dependency scan',
  secret_leak_check: 'Secret leak check',
  brand_review: 'Brand and copy review',
  pricing_approval: 'Pricing approval',
  launch_announcement: 'Launch announcement ready',
  support_readiness: 'Support readiness (help articles and team briefing)',
  content_review: 'Content cross-review',
  final_cut_review: 'Final cut review',
  subtitle_proofread: 'Subtitle proofreading by a person',
  review_note: 'Review evidence',
});

export function checkName(key) {
  if (typeof key !== 'string' || !key) return String(key ?? '');
  if (Object.prototype.hasOwnProperty.call(CHECK_LABELS, key)) return CHECK_LABELS[key];
  const words = key.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}
