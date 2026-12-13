/**
 * Step 6 of the pipeline: check generated scripts before they are allowed to run.
 *
 *   syntax  – TypeScript parser (no AI)
 *   api     – only an allow-list of framework calls may be used (no AI)
 *   safety  – no shell/file/network access, no secret values, no foreign hosts (no AI)
 *   intent  – assertions still match the original expected results (rules + optional AI review)
 *   traceability – one test, titled with its TC ID, using every selector/value/secret of the plan
 *                  (keeps AI-written code (option C) tied to the verified plan)
 *
 * A script with any error is not approved and goes to human review.
 */
import ts from 'typescript';
import type { CheckFinding, CheckResult, GeneratedScript, TestCase, TestPlan } from '../core/types.js';
import type { Planner } from '../ai/planner.js';

const ALLOWED: Record<GeneratedScript['framework'], { root: RegExp; calls: Set<string> }> = {
  playwright: {
    root: /\bpage\.(\w+)\s*\(/g,
    calls: new Set(['goto', 'locator', 'getByRole', 'getByText', 'getByLabel', 'getByTestId', 'getByPlaceholder', 'waitForURL']),
  },
  cypress: {
    root: /\bcy\.(\w+)\s*\(/g,
    calls: new Set(['visit', 'get', 'contains', 'url', 'location', 'env']),
  },
};

const FORBIDDEN: { pattern: RegExp; message: string }[] = [
  { pattern: /\brequire\s*\(/, message: 'require() is not allowed in generated tests' },
  { pattern: /\bimport\s+.*from\s+['"](?!@playwright\/test['"])/, message: 'Only @playwright/test may be imported' },
  { pattern: /child_process|node:fs|\bfs\.|\bexecSync\b|\bspawn\(/, message: 'Shell or file-system access is not allowed' },
  { pattern: /\beval\s*\(|new\s+Function\s*\(/, message: 'Dynamic code execution is not allowed' },
  { pattern: /\bfetch\s*\(|XMLHttpRequest|\brequest\.(get|post)\b|cy\.request\s*\(/, message: 'Direct network requests are not allowed' },
  { pattern: /page\.evaluate|cy\.exec\s*\(|cy\.task\s*\(|cy\.writeFile|cy\.readFile/, message: 'Running arbitrary code in the browser or on the machine is not allowed' },
  { pattern: /\.(only|skip)\s*\(/, message: '.only / .skip would change which tests run' },
  { pattern: /process\.env\[(?!name\])/, message: 'Environment access must go through the env() helper' },
];

/**
 * The code without comments (TypeScript printer, so strings such as 'http://…' stay intact).
 * Intent and traceability are judged on executable code only: a comment saying
 * "Dashboard heading is visible" must not count as checking it.
 */
export function stripComments(code: string): string {
  const sf = ts.createSourceFile('x.ts', code, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS); // parents set → literals keep their original quotes
  return ts.createPrinter({ removeComments: true }).printFile(sf);
}

function syntaxFindings(code: string): CheckFinding[] {
  const out = ts.transpileModule(code, { reportDiagnostics: true, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } });
  return (out.diagnostics ?? []).map((d) => ({
    severity: 'error' as const,
    check: 'syntax' as const,
    message: ts.flattenDiagnosticMessageText(d.messageText, '\n'),
  }));
}

function apiFindings(script: GeneratedScript): CheckFinding[] {
  const { root, calls } = ALLOWED[script.framework];
  const used = new Set([...script.code.matchAll(root)].map((m) => m[1]));
  return [...used].filter((c) => !calls.has(c)).map((c) => ({ severity: 'error' as const, check: 'api' as const, message: `Framework call "${c}" is not on the allow-list` }));
}

function safetyFindings(script: GeneratedScript, plan: TestPlan, secretValues: string[]): CheckFinding[] {
  const findings: CheckFinding[] = [];
  for (const f of FORBIDDEN) if (f.pattern.test(script.code)) findings.push({ severity: 'error', check: 'safety', message: f.message });

  for (const secret of secretValues) {
    if (secret.length >= 4 && script.code.includes(secret)) findings.push({ severity: 'error', check: 'safety', message: 'A secret value from .env appears in the script' });
  }

  const allowedHost = new URL(plan.base_url).host;
  for (const m of script.code.matchAll(/https?:\/\/[^'"\s)]+/g)) {
    if (new URL(m[0]).host !== allowedHost) findings.push({ severity: 'error', check: 'safety', message: `Script opens a different host: ${m[0]}` });
  }
  if (/#__unresolved__/.test(script.code)) findings.push({ severity: 'error', check: 'safety', message: 'Script contains an unresolved locator' });
  return findings;
}

/** Rule-based intent check: every expected result is asserted, with its original wording. */
function intentFindings(original: GeneratedScript, tc: TestCase, plan: TestPlan): CheckFinding[] {
  const script = { ...original, code: stripComments(original.code) };
  const findings: CheckFinding[] = [];
  const assertionCount = (script.code.match(script.framework === 'playwright' ? /await expect\(/g : /\.should\(/g) ?? []).length;
  if (assertionCount < plan.assertions.length) {
    findings.push({ severity: 'error', check: 'intent', message: `Script has ${assertionCount} assertions but the plan needs ${plan.assertions.length}` });
  }
  tc.expected_results.forEach((exp, i) => {
    const ofThis = plan.assertions.filter((a) => a.expected_result_ref === i);
    if (!ofThis.length) findings.push({ severity: 'error', check: 'intent', message: `Expected result ${i + 1} "${exp}" is not checked` });
    for (const a of ofThis) {
      if (!exp.toLowerCase().includes(a.expected.toLowerCase())) {
        findings.push({ severity: 'error', check: 'intent', message: `Check "${a.expected}" does not come from expected result "${exp}"` });
      }
      const literal = a.expected.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
      const escapedForRegex = a.expected.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
      // the expected value must appear in an assertion statement, not just somewhere in the file
      const assertionLines = script.code
        .split(/;\s*\n|\n(?=\s*(?:await|cy\.))/)
        .filter((st) => (script.framework === 'playwright' ? /expect\(/.test(st) : /\.should\(|cy\.contains\(/.test(st)));
      const inAssertion = assertionLines.some((st) => st.includes(literal) || st.includes(escapedForRegex));
      if (!inAssertion) {
        findings.push({ severity: 'error', check: 'intent', message: `Expected value "${a.expected}" is not checked by any assertion` });
      }
    }
  });
  if (plan.uncertainties.length) {
    findings.push({ severity: 'warning', check: 'intent', message: `Planner flagged ${plan.uncertainties.length} uncertainty(ies): ${plan.uncertainties.join(' | ')}` });
  }
  return findings;
}

/**
 * Traceability and plan conformance. Essential once the AI writes the code (option C):
 * the script must be the plan, not the model's own idea of the test.
 */
function traceabilityFindings(original: GeneratedScript, tc: TestCase, plan: TestPlan): CheckFinding[] {
  const script = { ...original, code: stripComments(original.code) };
  const findings: CheckFinding[] = [];
  const add = (message: string) => findings.push({ severity: 'error', check: 'traceability', message });
  const testCall = script.framework === 'playwright' ? /\btest\s*\(\s*(['"`])(.*?)\1/g : /\bit\s*\(\s*(['"`])(.*?)\1/g;
  const titles = [...script.code.matchAll(testCall)].map((m) => m[2]);
  if (titles.length !== 1) add(`Script must contain exactly one test, found ${titles.length}`);
  else if (!titles[0].startsWith(`${tc.test_case_id}:`)) add(`Test title must start with "${tc.test_case_id}:" (found "${titles[0]}")`);

  const quotedIn = (s: string) => [`'${s}'`, `"${s}"`, `\`${s}\``].some((v) => script.code.includes(v));
  for (const a of plan.actions) {
    if (a.type === 'navigate') {
      if (a.url && !quotedIn(a.url)) add(`Step ${a.step_ref}: URL ${a.url} from the plan is not used`);
      continue;
    }
    if (a.selector && !quotedIn(a.selector)) add(`Step ${a.step_ref}: selector ${a.selector} from the plan is not used`);
    if (a.value?.ref && !quotedIn(a.value.ref)) add(`Step ${a.step_ref}: secret reference ${a.value.ref} is not read through env()`);
    if (a.value?.literal && !quotedIn(a.value.literal)) add(`Step ${a.step_ref}: value "${a.value.literal}" from the plan is not used`);
  }
  if (script.framework === 'cypress' && /Cypress\.env\s*\(/.test(script.code)) add('Cypress.env() was removed in Cypress 15; use cy.env([...])');
  return findings;
}

export interface CheckOptions {
  /** Values of secrets loaded from .env – used to make sure none leaked into the script */
  secretValues?: string[];
  /** If set, the planner's AI review is also run (adds an AI call per script). */
  planner?: Planner;
  aiReview?: boolean;
}

export async function checkScript(script: GeneratedScript, tc: TestCase, plan: TestPlan, options: CheckOptions = {}): Promise<CheckResult> {
  const findings: CheckFinding[] = [
    ...syntaxFindings(script.code),
    ...apiFindings(script),
    ...safetyFindings(script, plan, options.secretValues ?? []),
    ...intentFindings(script, tc, plan),
    ...traceabilityFindings(script, tc, plan),
  ];

  if (options.aiReview && options.planner?.reviewScript && !findings.some((f) => f.severity === 'error')) {
    try {
      const review = await options.planner.reviewScript(tc, script.code);
      if (!review.matches_intent) findings.push({ severity: 'error', check: 'intent', message: `AI review: ${review.notes}` });
      else if (review.notes) findings.push({ severity: 'warning', check: 'intent', message: `AI review: ${review.notes}` });
    } catch (e) {
      findings.push({ severity: 'warning', check: 'intent', message: `AI review unavailable: ${e instanceof Error ? e.message : e}` });
    }
  }
  return { approved: !findings.some((f) => f.severity === 'error'), findings };
}
