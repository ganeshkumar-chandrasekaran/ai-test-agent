/**
 * Option C (AI writes the scripts) – unit tests with a simulated model. No browser, no API key.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { importTestCases } from '../src/core/validator.js';
import { LlmPlanner, RuleBasedPlanner } from '../src/ai/planner.js';
import type { AiProvider, CompletionRequest } from '../src/ai/provider.js';
import { checkScript } from '../src/check/scriptChecker.js';
import { codegenSystemPrompt, codegenUserPrompt, extractCode, replaceSelector } from '../src/generate/aiCodegen.js';
import type { GeneratedScript, PageSnapshot, TestCase } from '../src/core/types.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const snap: PageSnapshot = {
  url: 'http://localhost:4173/login.html', title: 'Login', captured_at: '', headings: [{ level: 1, text: 'Login' }],
  elements: [
    { tag: 'input', id: 'username', type: 'text', role: 'textbox', label: 'Username', visible: true, selector: '#username' },
    { tag: 'input', id: 'password', type: 'password', role: 'textbox', label: 'Password', visible: true, selector: '#password' },
    { tag: 'button', id: 'loginBtn', type: 'submit', role: 'button', text: 'Login', visible: true, selector: '#loginBtn' },
  ],
};
const tc001 = async (): Promise<TestCase> => (await importTestCases(path.join(root, 'sample-data/testcases/Login_TestCases.xlsx'))).validCases[0];

/** What a model following the prompt would plausibly return (different style from the templates). */
export const AI_STYLE_TC001 = `Here is the test:
\`\`\`typescript
import { test, expect } from '@playwright/test';

function env(name: string): string { const value = process.env[name]; if (!value) throw new Error(\`Missing environment variable \${name} (see .env)\`); return value; }

test('TC_001: Valid user can log in', { tag: ['@REQ_001'] }, async ({ page }) => {
  const username = page.locator('#username');
  const password = page.locator('#password');
  const loginButton = page.locator('#loginBtn');

  // Step 1: Open the login page
  await page.goto('http://localhost:4173/login.html');
  // Step 2: Enter username
  await username.fill(env('DEMO_USERNAME'));
  // Step 3: Enter password
  await password.fill(env('DEMO_PASSWORD'));
  // Step 4: Click Login
  await loginButton.click();

  // Expected 1: Dashboard heading is visible
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
});
\`\`\``;

test('prompts carry the plan, the rules, and only secret NAMES', async () => {
  const tc = await tc001();
  const plan = await new RuleBasedPlanner().plan(tc, snap);
  const user = codegenUserPrompt({ testCase: tc, plan, framework: 'playwright', snapshot: snap });
  assert.match(user, /"selector": "#loginBtn"/);
  assert.match(user, /DEMO_PASSWORD/);
  assert.doesNotMatch(user, /Demo@123/);
  assert.match(codegenSystemPrompt('playwright'), /EXACTLY the plan's selector/);
  assert.match(codegenSystemPrompt('cypress'), /cy\.env/);
});

test('LlmPlanner.generateScript extracts the code block and logs the purpose', async () => {
  const tc = await tc001();
  const plan = await new RuleBasedPlanner().plan(tc, snap);
  const calls: CompletionRequest[] = [];
  const fake: AiProvider = { name: 'fake', model: 'm', complete: async (req) => (calls.push(req), { text: AI_STYLE_TC001, inputTokens: 1, outputTokens: 1 }) };
  const code = await new LlmPlanner(fake).generateScript({ testCase: tc, plan, framework: 'playwright', snapshot: snap });
  assert.ok(code.startsWith("import { test, expect } from '@playwright/test';"));
  assert.equal(calls[0].purpose, 'generate:TC_001:playwright');
});

test('an AI-written script that follows the plan is approved by step 6', async () => {
  const tc = await tc001();
  const plan = await new RuleBasedPlanner().plan(tc, snap);
  const script: GeneratedScript = { framework: 'playwright', test_case_id: 'TC_001', requirement_id: 'REQ_001', fileName: 'TC_001.spec.ts', code: extractCode(AI_STYLE_TC001), generated_by: 'ai' };
  const r = await checkScript(script, tc, plan, { secretValues: ['Demo@123'] });
  assert.ok(r.approved, JSON.stringify(r.findings));
});

test('step 6 rejects AI code that drifts from the plan', async () => {
  const tc = await tc001();
  const plan = await new RuleBasedPlanner().plan(tc, snap);
  const drift = extractCode(AI_STYLE_TC001)
    .replace("page.locator('#loginBtn')", "page.getByRole('button', { name: 'Login' })") // own locator instead of the plan's
    .replace("'TC_001: Valid user can log in'", "'Login works'"); // lost its TC ID
  const r = await checkScript({ framework: 'playwright', test_case_id: 'TC_001', requirement_id: 'REQ_001', fileName: 'x', code: drift, generated_by: 'ai' }, tc, plan);
  assert.equal(r.approved, false);
  const msgs = r.findings.map((f) => f.message).join(' | ');
  assert.match(msgs, /selector #loginBtn from the plan is not used/);
  assert.match(msgs, /Test title must start with "TC_001:"/);
});

test('repair swaps the broken selector inside AI-written code', () => {
  const code = extractCode(AI_STYLE_TC001);
  const fixed = replaceSelector(code, '#loginBtn', '#signInBtn')!;
  assert.match(fixed, /page\.locator\('#signInBtn'\)/);
  assert.doesNotMatch(fixed, /#loginBtn/);
  assert.equal(replaceSelector(code, '#notThere', '#x'), null);
});

test('comment stripping keeps string literals exactly as written', async () => {
  const { stripComments } = await import('../src/check/scriptChecker.js');
  const out = stripComments(`// Expected: Dashboard\nawait page.locator('[data-testid="add-to-cart-1"]').click();\nawait page.goto('http://localhost:4173/a');`);
  assert.match(out, /'\[data-testid="add-to-cart-1"\]'/);
  assert.match(out, /'http:\/\/localhost:4173\/a'/);
  assert.doesNotMatch(out, /Dashboard/);
});
