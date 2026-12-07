/**
 * Business checks (2026-11-09): Marketing, Product and Support can require their own launch checks — brand review,
 * pricing approval, launch announcement, support readiness — not only set a release window. The plan makes room for
 * them and the follow-up tasks name them in plain words, owned by the department that asked.
 */
import assert from 'node:assert/strict';
import { ConcordiaService, DEFAULT_CONFIG } from '../src/core/service.js';
import { MemoryRepo } from '../src/adapters/memoryRepo.js';
import { JsArbiter } from '../src/adapters/jsArbiter.js';
import { DEFAULT_DEPARTMENTS } from '../src/core/departments.js';
import { CHECK_LABELS } from '../src/core/checkLabels.js';

const C = (a) => JSON.stringify(a);
const BUSINESS = ['brand_review', 'pricing_approval', 'launch_announcement', 'support_readiness'];

// 1. the catalogue has the business checks, each with a plain name
const keys = DEFAULT_CONFIG.checks.map((c) => c.key);
for (const k of BUSINESS) {
  assert.ok(keys.includes(k), `${k} in the catalogue`);
  assert.ok(CHECK_LABELS[k] && !CHECK_LABELS[k].includes('_'), `${k} has a plain name`);
}
console.log('  ok 1 business checks are in the catalogue with plain names');

// 2. Marketing, Product and Support may require checks (and still set a window)
for (const d of ['marketing', 'product', 'support']) {
  const can = DEFAULT_DEPARTMENTS.find((x) => x.key === d).can;
  assert.ok(can.includes('required_checks') && can.includes('release_window'), `${d}: ${can}`);
}
console.log('  ok 2 Marketing, Product and Support can require checks');

// 3. a marketing launch: Marketing requires brand review + announcement, Support readiness; the plan includes them
const service = new ConcordiaService({
  repo: new MemoryRepo(),
  directory: { deptsOf: async () => new Set(['marketing', 'support', 'legal']), isDecider: async () => true, isAdmin: async () => false },
  arbiter: new JsArbiter(),
  clock: () => Date.parse('2026-11-09T08:00:00Z'),
});
const me = { accountId: 'mia', via: 'test' };
const p = await service.createProposal(me, { issueKey: 'MKT-7', title: 'Spring pricing launch', requiredDepts: 'marketing,support,legal' });
await service.submitConstraints(me, { proposalId: p.proposalId, dept: 'marketing', expectedVersion: 1, constraintsJson: C([{ kind: 'hard', type: 'required_check', key: 'brand_review' }, { kind: 'hard', type: 'required_check', key: 'launch_announcement' }]) });
await service.submitConstraints(me, { proposalId: p.proposalId, dept: 'support', expectedVersion: 2, constraintsJson: C([{ kind: 'hard', type: 'required_check', key: 'support_readiness' }]) });
const r = await service.submitConstraints(me, { proposalId: p.proposalId, dept: 'legal', expectedVersion: 3, constraintsJson: C([{ kind: 'hard', type: 'review_duration', min_hours: 24, preferred_hours: 24 }]) });
assert.equal(r.arbitration?.status, 'resolved', JSON.stringify(r.arbitration));
const chosen = r.arbitration.checks ?? r.arbitration.chosen?.checks;
for (const k of ['brand_review', 'launch_announcement', 'support_readiness']) assert.ok(chosen.includes(k), `plan includes ${k}: ${chosen}`);
assert.match(r.arbitration.explanation, /Brand and copy review/, 'the explanation names the check in plain words');
console.log('  ok 3 a marketing launch plans time for brand review, announcement and support readiness');

console.log('PASS business.checks.test.js');
