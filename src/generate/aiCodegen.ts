/**
 * Step 5, option C: the AI model writes the test script.
 *
 * The model receives the verified plan (step 4), the original test case and
 * the inspected elements, and writes ONE complete test file for the chosen
 * framework. It is told the exact rules that step 6 enforces, so most scripts
 * pass on the first try; when one does not, it gets one retry with the
 * checker's findings.
 *
 * Contract between this prompt and the rest of the pipeline:
 *  - actions use the plan's selectors literally   → step 6 can verify them, step 8 can repair them
 *  - the test title starts with the test-case ID   → the runner and the RTM can trace it
 *  - secrets only through env('<REF>')             → no secret ever appears in code
 */
import type { Framework, TestCase, TestPlan } from '../core/types.js';
import { snapshotForPrompt } from '../core/inspector.js';
import type { ScriptRequest } from '../ai/planner.js';

const COMMON_RULES = `Rules (an automatic checker enforces all of them; a script that breaks one is rejected):
1. Implement exactly the plan's actions and assertions, in the same order. Do not add, remove, merge or weaken any step or check. Do not invent waits, retries or extra navigation.
2. For every non-navigate action, find the element with EXACTLY the plan's selector string, unchanged.
3. Every assertion must use the plan's "expected" text exactly as given.
4. Values with "ref" are secrets: read them only through the env('<REF>') helper shown below. Never write a secret value, never log it. Values with "literal" are written as string literals.
5. Put a comment "// Step <step_ref>: <step text>" above each action and "// Expected <n>: <expected result text>" above each assertion (n = expected_result_ref + 1).
6. Do not open any other website, make network requests, read or write files, run shell commands or run code inside the page.
7. Reply with the complete file in ONE \`\`\`typescript code block and nothing else.`;

const PLAYWRIGHT_RULES = `Framework: Playwright Test (TypeScript).
- The only import is: import { test, expect } from '@playwright/test';
- Define exactly this helper and use it for every "ref" value:
  function env(name: string): string { const value = process.env[name]; if (!value) throw new Error(\`Missing environment variable \${name} (see .env)\`); return value; }
- One test, titled exactly '<test_case_id>: <title>', with { tag: ['@<requirement_id>'] }.
- Actions: navigate → await page.goto(url); fill → await page.locator('<selector>').fill(value); click → await page.locator('<selector>').click(); select → await page.locator('<selector>').selectOption(value); check → await page.locator('<selector>').check(); press → await page.locator('<selector>').press(value).
- Assertions (each starts with "await expect("): heading_visible → page.getByRole('heading', { name: '<expected>', exact: true }) toBeVisible(); text_visible → page.getByText('<expected>', { exact: true }) toBeVisible(); element_text → page.locator('<selector>') toHaveText('<expected>'); element_visible → page.locator('<selector>') toBeVisible(); url_contains → expect(page).toHaveURL(new RegExp('<escaped expected>')).
- Allowed page methods: goto, locator, getByRole, getByText, getByLabel, getByTestId, getByPlaceholder, waitForURL. No page.evaluate, no .only/.skip.`;

const CYPRESS_RULES = `Framework: Cypress 15+ (TypeScript).
- Start the file with: /// <reference types="cypress" /> and export {};
- Cypress.env() no longer exists. If any action has a "ref", wrap the steps in:
  cy.env(['<REF1>', '<REF2>'], { log: false }).then((secrets) => { const env = (name: string): string => { const value = secrets[name]; if (!value) throw new Error(\`Missing environment variable \${name} (see .env)\`); return String(value); }; ... });
- describe('<requirement_id>', () => { it('<test_case_id>: <title>', () => { ... }); });
- Actions: navigate → cy.visit(url); fill → cy.get('<selector>').clear().type(value, { log: false } for refs); click → cy.get('<selector>').click(); select → cy.get('<selector>').select(value); check → cy.get('<selector>').check().
- Assertions (each ends with .should(...)): heading_visible → cy.contains('h1, h2, h3, h4, h5, h6, [role="heading"]', /^\\s*<expected>\\s*$/).should('be.visible'); text_visible → cy.contains('<expected>').should('be.visible'); element_text → cy.get('<selector>').should(($el) => expect($el.text().replace(/\\s+/g, ' ').trim()).to.equal('<expected>')); element_visible → cy.get('<selector>').should('be.visible'); url_contains → cy.url().should('include', '<expected>').
- Allowed cy commands: visit, get, contains, url, location, env. No cy.request, cy.exec, cy.task, cy.intercept, cy.wrap, files, .only/.skip.`;

export function codegenSystemPrompt(framework: Framework): string {
  return `You write one automated end-to-end UI test file from a verified test plan.\n\n${COMMON_RULES}\n\n${framework === 'playwright' ? PLAYWRIGHT_RULES : CYPRESS_RULES}`;
}

/** Only what the model needs; secrets exist only as reference names. */
function caseForPrompt(tc: TestCase) {
  return { requirement_id: tc.requirement_id, test_case_id: tc.test_case_id, title: tc.title, steps: tc.steps, expected_results: tc.expected_results, test_data: tc.test_data };
}

function planForPrompt(plan: TestPlan) {
  const { planner: _p, uncertainties: _u, ...rest } = plan;
  return rest;
}

export function codegenUserPrompt(req: ScriptRequest): string {
  const parts = [
    `Framework: ${req.framework}`,
    `Test case:\n${JSON.stringify(caseForPrompt(req.testCase), null, 2)}`,
    `Verified plan (implement exactly this):\n${JSON.stringify(planForPrompt(req.plan), null, 2)}`,
  ];
  if (req.snapshot) parts.push(`Inspected page (for context only; use the plan's selectors):\n${snapshotForPrompt(req.snapshot)}`);
  if (req.previousCode && req.findings?.length) {
    parts.push(`Your previous file was REJECTED by the checker:\n${req.findings.map((f) => `- ${f}`).join('\n')}\n\nPrevious file:\n\`\`\`typescript\n${req.previousCode}\n\`\`\`\nFix every finding and return the complete corrected file.`);
  }
  return parts.join('\n\n');
}

/** Takes the code out of a model reply (one fenced block, or the bare reply). */
export function extractCode(text: string): string {
  const fences = [...text.matchAll(/```(?:typescript|ts|javascript|js)?\s*\n([\s\S]*?)```/g)].map((m) => m[1]);
  const code = (fences.sort((a, b) => b.length - a.length)[0] ?? text).trim();
  if (!/\b(test|it)\s*\(/.test(code)) throw new Error('AI reply contains no test');
  return code + '\n';
}

/**
 * Step 8 on AI-written code: swap the broken selector for the repaired one in
 * the existing file (no new AI call). Returns null when the old selector is not
 * written literally, so the caller can fall back to regenerating.
 */
export function replaceSelector(code: string, oldSelector: string, newSelector: string): string | null {
  const variants = [`'${oldSelector}'`, `"${oldSelector}"`, `\`${oldSelector}\``];
  let changed = code;
  for (const v of variants) changed = changed.split(v).join(v.at(0)! + newSelector + v.at(-1)!);
  return changed === code ? null : changed;
}
