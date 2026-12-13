/**
 * Step 4 of the pipeline (AI involved): turn the common JSON test case + real
 * page details into one framework-neutral TestPlan.
 *
 * Two planners implement the same interface:
 *   - LlmPlanner       : uses the shared AI service (Claude / OpenAI-compatible / local Ollama)
 *   - RuleBasedPlanner : deterministic keyword + DOM matching, no model call.
 *                        Used offline, in unit tests, and as the evaluation baseline.
 *
 * Whatever planner is used, verifyPlan() checks the result before any script is
 * generated: observed locators only, no invented credentials, every expected
 * result preserved.
 */
import { z } from 'zod';
import { TestPlanSchema, type Framework, type PageElement, type PageSnapshot, type PlanAction, type PlanAssertion, type TestCase, type TestPlan } from '../core/types.js';
import { snapshotForPrompt } from '../core/inspector.js';
import { extractJson, type AiProvider } from './provider.js';
import { codegenSystemPrompt, codegenUserPrompt, extractCode } from '../generate/aiCodegen.js';
import { concepts, isCheckable, isClickable, isSelect, isTextInput, ordinalIn, quoted, rankElements } from './matching.js';

export interface RepairContext {
  testCase: TestCase;
  plan: TestPlan;
  failedAction: PlanAction;
  errorMessage: string;
  /** Page state captured just before the failing action */
  snapshot: PageSnapshot;
}

export interface RepairSuggestion {
  is_script_issue: boolean;
  new_selector?: string;
  confidence: number;
  rationale: string;
}

export interface IntentReview {
  matches_intent: boolean;
  notes: string;
}

/** Input for step 5 when the AI model writes the script (option C). */
export interface ScriptRequest {
  testCase: TestCase;
  plan: TestPlan;
  framework: Framework;
  /** Inspected page details, when available (not when plans are re-used) */
  snapshot?: PageSnapshot;
  /** Set on the feedback retry: the rejected code and why step 6 rejected it */
  previousCode?: string;
  findings?: string[];
}

export interface Planner {
  readonly name: string;
  plan(tc: TestCase, snapshot: PageSnapshot): Promise<TestPlan>;
  suggestRepair(ctx: RepairContext): Promise<RepairSuggestion>;
  /** Optional AI check that a generated script still tests the original expected behaviour. */
  reviewScript?(tc: TestCase, code: string): Promise<IntentReview>;
  /** Step 5, option C: the AI model writes the whole test file. Absent for the rule-based planner. */
  generateScript?(req: ScriptRequest): Promise<string>;
}

/* ================================================================== */
/* Plan verification (applies to every planner)                         */
/* ================================================================== */

export interface PlanVerification {
  plan: TestPlan;
  problems: string[];
  needsReview: boolean;
}

export function verifyPlan(tc: TestCase, snapshot: PageSnapshot, raw: unknown): PlanVerification {
  const problems: string[] = [];
  const parsed = TestPlanSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Plan does not match schema: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  }
  const plan = structuredClone(parsed.data);

  // IDs must be preserved exactly
  if (plan.test_case_id !== tc.test_case_id || plan.requirement_id !== tc.requirement_id) {
    problems.push('Plan changed the test case or requirement ID; original IDs restored');
    plan.test_case_id = tc.test_case_id;
    plan.requirement_id = tc.requirement_id;
  }

  const observedSelectors = new Set(snapshot.elements.map((e) => e.selector));
  const allowedRefs = new Set(Object.values(tc.test_data));
  const stepText = tc.steps.join(' \n ');

  for (const a of plan.actions) {
    if (a.type === 'navigate') {
      a.url ??= tc.application_url;
      if (new URL(a.url, tc.application_url).host !== new URL(tc.application_url).host) {
        problems.push(`Action for step ${a.step_ref} navigates to another host (${a.url})`);
      }
      continue;
    }
    if (!a.selector) {
      problems.push(`Action for step ${a.step_ref} has no selector`);
      continue;
    }
    a.observed = observedSelectors.has(a.selector);
    if (!a.observed) problems.push(`Selector ${a.selector} (step ${a.step_ref}) was not observed on the inspected page`);
    if (a.value?.ref && !allowedRefs.has(a.value.ref)) {
      problems.push(`Step ${a.step_ref} uses credential reference ${a.value.ref} that is not in the test data (invented)`);
    }
    if (a.value?.literal !== undefined && !stepText.includes(a.value.literal)) {
      problems.push(`Step ${a.step_ref} uses literal "${a.value.literal}" that does not appear in the test steps`);
    }
  }

  // Every expected result must be covered, and its wording must come from the test case
  tc.expected_results.forEach((exp, idx) => {
    const covering = plan.assertions.filter((as) => as.expected_result_ref === idx);
    if (covering.length === 0) problems.push(`Expected result ${idx + 1} "${exp}" has no assertion`);
    for (const as of covering) {
      if (!exp.toLowerCase().includes(as.expected.toLowerCase())) {
        problems.push(`Assertion "${as.expected}" is not taken from expected result "${exp}"`);
      }
    }
  });
  for (const as of plan.assertions) {
    if (as.selector) as.observed = observedSelectors.has(as.selector);
    if (as.type === 'heading_visible') as.observed = snapshot.headings.some((h) => h.text === as.expected);
  }

  if (plan.actions[0]?.type !== 'navigate') problems.push('Plan does not start by opening the application URL');

  return { plan, problems, needsReview: problems.length > 0 || plan.uncertainties.length > 0 };
}

/* ================================================================== */
/* Rule-based planner (no AI)                                           */
/* ================================================================== */

const NAV = /^(open|go to|navigate|visit|launch|load|browse)/i;
const FILL = /^(enter|type|fill|input|provide|write|key in)/i;
const CLICK = /^(click|press|tap|submit|hit)/i;
const SELECT = /^(select|choose|pick)/i;
const CHECK = /^(check|tick|enable)/i;

export class RuleBasedPlanner implements Planner {
  readonly name = 'rule-based';

  async plan(tc: TestCase, snapshot: PageSnapshot): Promise<TestPlan> {
    const actions: PlanAction[] = [];
    const uncertainties: string[] = [];
    const els = snapshot.elements;

    const pick = (phrase: string, filter: (e: PageElement) => boolean, step: number, ordinal?: number): PageElement | undefined => {
      const ranked = rankElements(phrase, els, filter);
      if (ranked.length === 0) {
        uncertainties.push(`Step ${step}: no element matches "${phrase}"`);
        return undefined;
      }
      const top = ranked.filter((r) => r.score === ranked[0].score);
      if (top.length > 1) {
        if (ordinal === undefined) uncertainties.push(`Step ${step}: ${top.length} elements match "${phrase}"; the first one was used`);
        const idx = ordinal === undefined ? 0 : ordinal < 0 ? top.length - 1 : Math.min(ordinal, top.length - 1);
        return top[idx].element;
      }
      return ranked[0].element;
    };

    tc.steps.forEach((step, i) => {
      const n = i + 1;
      const lits = quoted(step);
      const withoutQuotes = step.replace(/["“'][^"”']*["”']/g, ' ');
      const target = withoutQuotes.split(/\b(?:for the|for|without|on the|from the)\b/i)[0];

      if (NAV.test(step)) {
        actions.push({ step_ref: n, type: 'navigate', url: tc.application_url, observed: true, description: step });
      } else if (FILL.test(step)) {
        const key = Object.keys(tc.test_data).find((k) => concepts(withoutQuotes).has([...concepts(k)][0] ?? k));
        const value = lits[0] !== undefined ? { literal: lits[0] } : key ? { ref: tc.test_data[key] } : undefined;
        if (!value) uncertainties.push(`Step ${n}: no value found (add a quoted value or a test data reference)`);
        const el = pick(withoutQuotes, isTextInput, n);
        actions.push({ step_ref: n, type: 'fill', selector: el?.selector, value: value ?? { literal: '' }, observed: !!el, description: step });
      } else if (CLICK.test(step)) {
        const el = pick(target, isClickable, n, ordinalIn(step));
        actions.push({ step_ref: n, type: 'click', selector: el?.selector, observed: !!el, description: step });
      } else if (SELECT.test(step)) {
        const el = pick(withoutQuotes, isSelect, n);
        actions.push({ step_ref: n, type: 'select', selector: el?.selector, value: { literal: lits[0] ?? '' }, observed: !!el, description: step });
      } else if (CHECK.test(step)) {
        const el = pick(withoutQuotes, isCheckable, n);
        actions.push({ step_ref: n, type: 'check', selector: el?.selector, observed: !!el, description: step });
      } else {
        uncertainties.push(`Step ${n}: "${step}" could not be mapped to a browser action`);
      }
    });

    const assertions: PlanAssertion[] = tc.expected_results.map((exp, idx) => this.assertionFor(exp, idx, snapshot, uncertainties));

    return TestPlanSchema.parse({
      test_case_id: tc.test_case_id,
      requirement_id: tc.requirement_id,
      title: tc.title,
      base_url: tc.application_url,
      actions: actions.map((a) => (a.selector === undefined && a.type !== 'navigate' ? { ...a, selector: '#__unresolved__' } : a)),
      assertions,
      uncertainties,
      planner: this.name,
    });
  }

  private assertionFor(exp: string, idx: number, snapshot: PageSnapshot, uncertainties: string[]): PlanAssertion {
    const heading = exp.match(/^(?:the\s+)?["“]?(.+?)["”]?\s+(?:heading|title|page heading)\s+(?:is\s+)?(?:visible|displayed|shown|appears)/i) ?? exp.match(/heading\s+["“](.+?)["”]/i);
    if (heading) return { expected_result_ref: idx, type: 'heading_visible', expected: heading[1].trim(), observed: false, description: exp };

    const url = exp.match(/url\s+(?:contains|includes|is)\s+["“](.+?)["”]/i);
    if (url) return { expected_result_ref: idx, type: 'url_contains', expected: url[1], observed: false, description: exp };

    const lit = quoted(exp)[0];
    if (lit) {
      const subject = exp.split(/["“]/)[0].replace(/\b(shows?|displays?|contains?|reads?|is|are|has|equals?)\b/gi, ' ');
      const ranked = rankElements(subject, snapshot.elements, (e) => !isTextInput(e) && !isClickable(e));
      if (ranked[0] && ranked[0].score >= 0.5) {
        return { expected_result_ref: idx, type: 'element_text', expected: lit, selector: ranked[0].element.selector, observed: true, description: exp };
      }
      return { expected_result_ref: idx, type: 'text_visible', expected: lit, observed: false, description: exp };
    }
    uncertainties.push(`Expected result ${idx + 1} "${exp}" has no quoted text or heading; a human should confirm the check`);
    return { expected_result_ref: idx, type: 'text_visible', expected: exp, observed: false, description: exp };
  }

  async suggestRepair(ctx: RepairContext): Promise<RepairSuggestion> {
    const { failedAction, snapshot } = ctx;
    const old = failedAction.selector ?? '';
    const filter = failedAction.type === 'fill' ? isTextInput : failedAction.type === 'select' ? isSelect : failedAction.type === 'check' ? isCheckable : isClickable;
    const phrase = (failedAction.description ?? '').replace(/["“'][^"”']*["”']/g, ' ').split(/\b(?:for the|for|without|on the)\b/i)[0];
    const ranked = rankElements(`${phrase} ${old}`, snapshot.elements, filter).filter((r) => r.element.selector !== old);
    if (!ranked.length) {
      return { is_script_issue: false, confidence: 0, rationale: `No element on the page matches "${phrase.trim()}"; this may be an application defect` };
    }
    const best = ranked[0];
    const tie = ranked.filter((r) => r.score === best.score).length > 1;
    return {
      is_script_issue: true,
      new_selector: best.element.selector,
      confidence: Math.min(0.95, best.score * (tie ? 0.5 : 1)),
      rationale: `"${old}" is no longer on the page. ${best.element.selector} (${best.element.text ?? best.element.label ?? best.element.tag}) has the same role and matches the step "${failedAction.description}"${tie ? ' (several candidates)' : ''}.`,
    };
  }
}

/* ================================================================== */
/* LLM planner                                                          */
/* ================================================================== */

const PLAN_SYSTEM = `You convert a manual web test case into a browser execution plan.
Rules:
- Use ONLY selectors listed under "Elements". Never invent selectors.
- Never invent credentials or test data. For secret values use {"ref": "<ENV_NAME>"} with a name from test_data. For literal values use {"literal": "..."} only when the literal is quoted in the step text.
- Start with a "navigate" action to the application URL.
- Every expected result must have at least one assertion. The "expected" text of an assertion must be copied from the expected result wording. Never weaken or change the expected result.
- If a target of an assertion is not on the inspected page (e.g. it appears after login), still create the assertion, set "observed": false, and do not invent a selector; prefer heading_visible / text_visible.
- Put anything you are unsure about in "uncertainties".
- Reply with ONE JSON object and nothing else.

JSON shape:
{"test_case_id":string,"requirement_id":string,"title":string,"base_url":string,
 "actions":[{"step_ref":number,"type":"navigate|fill|click|select|check|press","url"?:string,"selector"?:string,"value"?:{"ref":string}|{"literal":string},"description":string}],
 "assertions":[{"expected_result_ref":number(0-based),"type":"heading_visible|text_visible|element_text|url_contains|element_visible","expected":string,"selector"?:string,"description":string}],
 "uncertainties":[string]}`;

const REPAIR_SYSTEM = `A generated UI test failed. Decide whether the failure is caused by the SCRIPT (e.g. a changed locator) or could be a real APPLICATION defect.
Rules:
- Only propose a selector that appears in the current Elements list.
- Never change what is being asserted. Only fix the failing action's locator.
- If the element the step needs is missing or the behaviour differs from the expected result, set is_script_issue=false.
Reply with ONE JSON object: {"is_script_issue":boolean,"new_selector"?:string,"confidence":number 0..1,"rationale":string}`;

const REVIEW_SYSTEM = `You review an automated UI test. Check that it verifies exactly the expected results of the manual test case (not a weaker or different check) and follows the steps.
Reply with ONE JSON object: {"matches_intent":boolean,"notes":string}`;

const RepairSchema = z.object({ is_script_issue: z.boolean(), new_selector: z.string().optional(), confidence: z.number().min(0).max(1), rationale: z.string() });
const ReviewSchema = z.object({ matches_intent: z.boolean(), notes: z.string() });

/** Only the fields the model needs. Secret values never exist here – only reference names. */
function testCaseForPrompt(tc: TestCase) {
  const { source: _s, schema_version: _v, ...rest } = tc;
  return rest;
}

export class LlmPlanner implements Planner {
  readonly name: string;
  constructor(private readonly ai: AiProvider) {
    this.name = `${ai.name}:${ai.model}`;
  }

  private async ask<T>(system: string, user: string, schema: z.ZodType<T>, purpose: string): Promise<T> {
    let lastError = '';
    for (let attempt = 1; attempt <= 2; attempt++) {
      const prompt = attempt === 1 ? user : `${user}\n\nYour previous reply was invalid: ${lastError}\nReturn corrected JSON only.`;
      const res = await this.ai.complete({ system, user: prompt, purpose: `${purpose}#${attempt}`, maxTokens: 2500 });
      try {
        return schema.parse(extractJson(res.text));
      } catch (e) {
        lastError = e instanceof Error ? e.message.slice(0, 500) : String(e);
      }
    }
    throw new Error(`AI returned invalid JSON twice for ${purpose}: ${lastError}`);
  }

  async plan(tc: TestCase, snapshot: PageSnapshot): Promise<TestPlan> {
    const user = `Test case (common JSON):\n${JSON.stringify(testCaseForPrompt(tc), null, 2)}\n\nInspected page:\n${snapshotForPrompt(snapshot)}`;
    const plan = await this.ask(PLAN_SYSTEM, user, TestPlanSchema, `plan:${tc.test_case_id}`);
    return { ...plan, planner: this.name };
  }

  async suggestRepair(ctx: RepairContext): Promise<RepairSuggestion> {
    const user = [
      `Test case: ${ctx.testCase.test_case_id} – ${ctx.testCase.title}`,
      `Expected results: ${JSON.stringify(ctx.testCase.expected_results)}`,
      `Failing action: ${JSON.stringify(ctx.failedAction)}`,
      `Error: ${ctx.errorMessage.slice(0, 1500)}`,
      `Current page (state just before the failing action):\n${snapshotForPrompt(ctx.snapshot)}`,
    ].join('\n\n');
    return this.ask(REPAIR_SYSTEM, user, RepairSchema, `repair:${ctx.testCase.test_case_id}`);
  }

  /** Step 5, option C: the model writes the complete test file for one framework. */
  async generateScript(req: ScriptRequest): Promise<string> {
    const res = await this.ai.complete({
      system: codegenSystemPrompt(req.framework),
      user: codegenUserPrompt(req),
      purpose: `generate:${req.testCase.test_case_id}:${req.framework}${req.previousCode ? ':retry' : ''}`,
      maxTokens: 3000,
    });
    return extractCode(res.text);
  }

  async reviewScript(tc: TestCase, code: string): Promise<IntentReview> {
    const user = `Manual test case:\n${JSON.stringify(testCaseForPrompt(tc), null, 2)}\n\nGenerated script:\n${code}`;
    return this.ask(REVIEW_SYSTEM, user, ReviewSchema, `review:${tc.test_case_id}`);
  }
}
