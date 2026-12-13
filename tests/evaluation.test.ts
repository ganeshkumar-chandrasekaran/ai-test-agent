/**
 * Unit tests for Phase 3/4 additions: scenarios, multi-page merge, metrics.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyVariants } from '../src/demo/server.js';
import { VARIANTS } from '../src/demo/variants.js';
import { mergeSnapshots } from '../src/ai/explore.js';
import { computeMetrics, countLoc, type TestRecord } from '../src/eval/metrics.js';
import type { PageSnapshot } from '../src/core/types.js';

test('every scenario patch still matches the v1 site files', async () => {
  assert.deepEqual(await verifyVariants(), []);
  for (const v of VARIANTS.filter((x) => x.kind === 'defect')) assert.ok(v.expectFailing.length > 0, `${v.name} has no expected failing test`);
});

test('mergeSnapshots keeps elements from both pages and tags their page', () => {
  const a: PageSnapshot = { url: 'http://x/login.html', title: 'Login', captured_at: '', headings: [{ level: 1, text: 'Login' }], elements: [{ tag: 'button', selector: '#loginBtn', visible: true }] };
  const b: PageSnapshot = { url: 'http://x/dashboard.html', title: 'Dash', captured_at: '', headings: [{ level: 1, text: 'Dashboard' }], elements: [{ tag: 'a', selector: '#logoutLink', visible: true }] };
  const m = mergeSnapshots(a, b);
  assert.deepEqual(m.elements.map((e) => [e.selector, e.page]), [['#loginBtn', '/login.html'], ['#logoutLink', '/dashboard.html']]);
  assert.deepEqual(m.headings.map((h) => h.text), ['Login', 'Dashboard']);
  assert.deepEqual(m.pages, ['http://x/login.html', 'http://x/dashboard.html']);
});

const rec = (p: Partial<TestRecord>): TestRecord => ({ approach: 'agent:rule-based', framework: 'playwright', scenario: 'v1', kind: 'baseline', test_case_id: 'TC_001', requirement_id: 'REQ_001', initial: 'passed', final: 'passed', repair_attempts: 0, repair_applied: false, needs_review: false, duration_ms: 100, ...p });

test('metrics: mutation score, false heals and UI-change pass rates', () => {
  const scenarios = [
    { name: 'v1', kind: 'baseline' as const, description: '', expectFailing: [] },
    { name: 'ui', kind: 'ui-change' as const, description: '', expectFailing: [] },
    { name: 'd1', kind: 'defect' as const, description: '', expectFailing: ['TC_001'] },
    { name: 'd2', kind: 'defect' as const, description: '', expectFailing: ['TC_001'] },
  ];
  const records = [
    rec({}),
    rec({ scenario: 'ui', kind: 'ui-change', initial: 'failed', final: 'passed', repair_attempts: 1, repair_applied: true }),
    rec({ scenario: 'd1', kind: 'defect', initial: 'failed', final: 'failed' }),
    rec({ scenario: 'd2', kind: 'defect', initial: 'failed', final: 'passed', repair_attempts: 1, repair_applied: true }), // hidden defect
  ];
  const [m] = computeMetrics(records, scenarios, [], [], 0);
  assert.equal(m.baseline_pass_rate, 100);
  assert.equal(m.ui_change.pass_rate_initial, 0);
  assert.equal(m.ui_change.pass_rate_final, 100);
  assert.equal(m.defects.mutation_score, 50);
  assert.equal(m.defects.false_heals, 1);
  assert.deepEqual(m.defects.false_heal_scenarios, ['d2']);
});

test('countLoc ignores comments and blank lines', () => {
  assert.equal(countLoc('// a\n\nconst x = 1;\n/* b */\n  y();\n'), 2);
});
