/** Words that point an issue to a department. Fixed rules, no model: the same text gives the same answer. */
export const ISSUE_RULES = [
  { dept: 'security', re: /\b(security|vuln\w*|cve-?\d*|auth\w*|encrypt\w*|crypto|key|keys|token|secret|pentest|pen-test|tls|ssl|cert\w*)\b/i },
  { dept: 'legal', re: /\b(gdpr|privacy|pii|dpia|legal|contract|licen[cs]e|terms|compliance|dpa|consent)\b/i },
  { dept: 'marketing', re: /\b(launch|campaign|pricing|announce\w*|press|release[- ]notes|webinar|brand)\b/i },
  { dept: 'support', re: /\b(customer\w*|outage|incident|support|sla|escalat\w*)\b/i },
  { dept: 'qa', re: /\b(regression|qa|test\w*|flaky|coverage)\b/i },
  { dept: 'peer_fa', re: /\b(cross[- ]?review|peer|instructor|script|content[- ]?review)\b|交叉審|老師|腳本|稿件/i },
  { dept: 'pm_review', re: /\b(pm|draft[- ]?review|schedule|publish|release[- ]?window|buffer)\b|審稿|排程|上架|存檔/i },
  { dept: 'pm_final', re: /\b(final[- ]?cut|subtitle\w*|srt|caption\w*|editor|editing)\b|剪輯|成片|字幕/i },
  { dept: 'director', re: /\b(director|release[- ]?sign[- ]?off)\b|總監|主管一/i },
  { dept: 'manager_two', re: /\b(second[- ]?manager|double[- ]?review|manager[- ]?two)\b|主管二|複審/i },
];

/** Departments that the issue's type, priority, fix version and parent point to. */
export function noteFieldHints(f, note, clean) {
  if (/^(bug|defect)$/i.test(f.issuetype?.name ?? '')) { note('qa', 'issue type is Bug'); note('engineering', 'issue type is Bug'); }
  if (/^(story|task|epic|improvement|new feature)$/i.test(f.issuetype?.name ?? '')) note('engineering', `issue type is ${clean(f.issuetype.name)}`);
  if (/^(highest|high|blocker|critical)$/i.test(f.priority?.name ?? '')) note('support', `priority is ${clean(f.priority.name)}`);
  if ((f.fixVersions ?? []).length) note('product', `has fix version "${clean(f.fixVersions[0].name)}"`);
  if (f.parent?.key) note('product', `belongs to parent ${f.parent.key}`);
}
