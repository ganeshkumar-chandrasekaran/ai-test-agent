/**
 * Unit tests – run with `npm test` (no browser, no AI key needed).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { importTestCases, parseTestData, splitList } from '../src/core/validator.js';
import { mapHeader } from '../src/core/importer.js';
import { RuleBasedPlanner, LlmPlanner, verifyPlan } from '../src/ai/planner.js';
import type { AiProvider } from '../src/ai/provider.js';
import { generatePlaywright, generateCypress } from '../src/generate/adapters.js';
import { checkScript } from '../src/check/scriptChecker.js';
import { classifyFailure } from '../src/repair/repairer.js';
import type { PageSnapshot, TestCase } from '../src/core/types.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sample = (f: string) => path.join(root, 'sample-data/testcases', f);

const loginSnapshot = (buttonId = 'loginBtn', buttonText = 'Login'): PageSnapshot => ({
  url: 'http://localhost:4173/login.html',
  title: 'DemoShop – Login',
  captured_at: '2026-12-05T00:00:00Z',
  headings: [{ level: 1, text: 'Login' }],
  elements: [
    { tag: 'input', id: 'username', type: 'text', role: 'textbox', label: 'Username', placeholder: 'Enter username', visible: true, selector: '#username' },
    { tag: 'input', id: 'password', type: 'password', role: 'textbox', label: 'Password', placeholder: 'Enter password', visible: true, selector: '#password' },
    { tag: 'button', id: buttonId, type: 'submit', role: 'button', text: buttonText, visible: true, selector: `#${buttonId}` },
    { tag: 'div', id: 'loginError', role: 'alert', visible: true, selector: '#loginError' },
  ],
});

async function tc001(): Promise<TestCase> {
  const r = await importTestCases(sample('Login_TestCases.xlsx'));
  return r.validCases.find((c) => c.test_case_id === 'TC_001')!;
}

/* ---------------- Phase 1: import + validation ---------------- */

test('splitList handles numbered multi-line and single-line lists', () => {
  assert.deepEqual(splitList('1. Open page\n2. Click Login'), ['Open page', 'Click Login']);
  assert.deepEqual(splitList('1. Open page 2. Click Login'), ['Open page', 'Click Login']);
});

test('test data must be environment references, literal secrets are rejected', () => {
  assert.deepEqual(parseTestData('username=DEMO_USERNAME; password: ${DEMO_PASSWORD}').data, { username: 'DEMO_USERNAME', password: 'DEMO_PASSWORD' });
  const bad = parseTestData('password=Demo@123');
  assert.equal(Object.keys(bad.data).length, 0);
  assert.match(bad.problems[0], /literal secret/);
});

test('header aliases map to canonical columns', () => {
  assert.equal(mapHeader('TC ID'), 'test_case_id');
  assert.equal(mapHeader('Req ID'), 'requirement_id');
  assert.equal(mapHeader('Expected Outcome'), 'expected_results');
});

test('Excel and CSV sample files produce the same common JSON', async () => {
  const xlsx = await importTestCases(sample('Login_TestCases.xlsx'));
  const csv = await importTestCases(sample('DemoShop_TestCases.csv'));
  assert.equal(xlsx.validCases.length, 6);
  assert.equal(xlsx.issues.length, 0);
  const strip = (c: TestCase) => ({ ...c, source: undefined });
  assert.deepEqual(csv.validCases.map(strip), xlsx.validCases.map(strip));
});

test('invalid file: errors reject rows, warnings keep them', async () => {
  const r = await importTestCases(sample('Invalid_TestCases.csv'));
  assert.deepEqual(r.validCases.map((c) => c.test_case_id), ['TC_101', 'LOGIN-7']);
  const msgs = r.issues.map((i) => `${i.severity}:${i.field}`);
  for (const expected of ['error:test_case_id', 'error:expected_results', 'error:test_data', 'error:application_url', 'warning:Owner', 'warning:priority', 'warning:steps']) {
    assert.ok(msgs.includes(expected), `missing ${expected}`);
  }
});

/* ---------------- Phase 2: planning, generation, checks ---------------- */

test('rule-based planner maps steps to observed elements (slide 5)', async () => {
  const tc = await tc001();
  const plan = await new RuleBasedPlanner().plan(tc, loginSnapshot());
  assert.deepEqual(plan.actions.map((a) => [a.type, a.selector ?? a.url]), [
    ['navigate', 'http://localhost:4173/login.html'],
    ['fill', '#username'],
    ['fill', '#password'],
    ['click', '#loginBtn'],
  ]);
  assert.equal(plan.actions[1].value?.ref, 'DEMO_USERNAME');
  assert.deepEqual(plan.assertions.map((a) => [a.type, a.expected]), [['heading_visible', 'Dashboard']]);
  assert.equal(verifyPlan(tc, loginSnapshot(), plan).problems.length, 0);
});

test('LLM planner: output is schema-checked and invented data is caught', async () => {
  const tc = await tc001();
  const replies = [
    'Sure! ```json\n{"oops": true}\n```', // invalid -> retried
    JSON.stringify({
      test_case_id: 'TC_001', requirement_id: 'REQ_001', title: tc.title, base_url: tc.application_url,
      actions: [
        { step_ref: 1, type: 'navigate', url: tc.application_url },
        { step_ref: 2, type: 'fill', selector: '#username', value: { ref: 'DEMO_USERNAME' } },
        { step_ref: 3, type: 'fill', selector: '#password', value: { ref: 'ADMIN_PASSWORD' } }, // invented ref
        { step_ref: 4, type: 'click', selector: '#submit' }, // invented selector
      ],
      assertions: [{ expected_result_ref: 0, type: 'heading_visible', expected: 'Dashboard' }],
      uncertainties: [],
    }),
  ];
  const fake: AiProvider = { name: 'fake', model: 'test', complete: async () => ({ text: replies.shift()!, inputTokens: 10, outputTokens: 10 }) };
  const plan = await new LlmPlanner(fake).plan(tc, loginSnapshot());
  const v = verifyPlan(tc, loginSnapshot(), plan);
  assert.ok(v.needsReview);
  assert.ok(v.problems.some((p) => p.includes('ADMIN_PASSWORD')));
  assert.ok(v.problems.some((p) => p.includes('#submit')));
});

test('generated scripts keep IDs and never contain secret values (slide 6)', async () => {
  const tc = await tc001();
  const plan = await new RuleBasedPlanner().plan(tc, loginSnapshot());
  const pw = generatePlaywright(tc, plan);
  const cy = generateCypress(tc, plan);
  assert.match(pw.code, /await page\.locator\('#loginBtn'\)\.click\(\);/);
  assert.match(pw.code, /getByRole\('heading', \{ name: 'Dashboard', exact: true \}\)\)\.toBeVisible\(\)/);
  assert.match(cy.code, /cy\.get\('#loginBtn'\)\.click\(\);/);
  for (const s of [pw, cy]) {
    const r = await checkScript(s, tc, plan, { secretValues: ['Demo@123', 'demo_user'] });
    assert.ok(r.approved, JSON.stringify(r.findings));
  }
});

test('checker rejects a script that checks the Login button instead of the Dashboard (slide 6)', async () => {
  const tc = await tc001();
  const plan = await new RuleBasedPlanner().plan(tc, loginSnapshot());
  const weakPlan = { ...plan, assertions: [{ expected_result_ref: 0, type: 'element_visible' as const, expected: 'Login', selector: '#loginBtn', observed: true }] };
  const r = await checkScript(generatePlaywright(tc, weakPlan), tc, weakPlan);
  assert.equal(r.approved, false);
  assert.ok(r.findings.some((f) => f.check === 'intent'));
});

test('checker rejects unsafe code and leaked secrets', async () => {
  const tc = await tc001();
  const plan = await new RuleBasedPlanner().plan(tc, loginSnapshot());
  const s = generatePlaywright(tc, plan);
  s.code = s.code.replace("env('DEMO_PASSWORD')", "'Demo@123'") + "\nrequire('child_process').execSync('rm -rf /');\n";
  const r = await checkScript(s, tc, plan, { secretValues: ['Demo@123'] });
  assert.equal(r.approved, false);
  assert.ok(r.findings.filter((f) => f.check === 'safety').length >= 2);
});

/* ---------------- Phase 2: failure analysis + repair (slide 7) ---------------- */

test('failure classification separates locator problems from possible defects', () => {
  const locator = classifyFailure({ framework: 'playwright', test_case_id: 'TC_001', status: 'failed', duration_ms: 1, evidence: [], error: "TimeoutError: locator.click: Timeout 4000ms exceeded.\nCall log:\n  - waiting for locator('#loginBtn')" });
  assert.equal(locator.category, 'locator_not_found');
  assert.equal(locator.selector, '#loginBtn');
  const defect = classifyFailure({ framework: 'playwright', test_case_id: 'TC_001', status: 'failed', duration_ms: 1, evidence: [], error: "Error: expect(locator).toHaveText(expected) failed\nLocator: locator('#loginError')" });
  assert.equal(defect.category, 'assertion_failed');
  const cy = classifyFailure({ framework: 'cypress', test_case_id: 'TC_001', status: 'failed', duration_ms: 1, evidence: [], error: 'AssertionError: Timed out retrying after 4000ms: Expected to find element: `#loginBtn`, but never found it.' });
  assert.equal(cy.category, 'locator_not_found');
});

test('rule-based repair maps "Click Login" to the renamed Sign In button', async () => {
  const tc = await tc001();
  const plan = await new RuleBasedPlanner().plan(tc, loginSnapshot());
  const s = await new RuleBasedPlanner().suggestRepair({
    testCase: tc,
    plan,
    failedAction: plan.actions[3],
    errorMessage: "waiting for locator('#loginBtn')",
    snapshot: loginSnapshot('signInBtn', 'Sign In'),
  });
  assert.equal(s.is_script_issue, true);
  assert.equal(s.new_selector, '#signInBtn');
  assert.ok(s.confidence >= 0.5);
});
