/**
 * Common data model for the AI-Driven Desktop Agent.
 *
 * Every stage of the pipeline reads and writes these shapes, so they are
 * defined once with zod (runtime validation) and the TypeScript types are
 * derived from the schemas (compile-time safety).
 *
 *   Excel/CSV row ──► RawTestCaseRow ──► TestCase (common JSON)
 *                                            │
 *                       PageSnapshot ◄───────┤  (DOM inspection)
 *                                            ▼
 *                                       TestPlan (AI / rule-based)
 *                                            │
 *                         Playwright / Cypress adapters ─► GeneratedScript
 *                                            │
 *                                       RunResult ─► RepairRecord ─► RTM report
 */
import { z } from 'zod';

/* ------------------------------------------------------------------ */
/* 1. Common JSON test case (framework-neutral test intent)            */
/* ------------------------------------------------------------------ */

/** Credentials and secrets are never stored as values, only as env-variable references. */
export const ENV_REF_PATTERN = /^[A-Z][A-Z0-9_]{2,}$/;

export const TestCaseSchema = z.object({
  schema_version: z.literal('1.0'),
  requirement_id: z.string().min(1),
  test_case_id: z.string().min(1),
  title: z.string().min(1),
  application_url: z.string().url(),
  priority: z.enum(['High', 'Medium', 'Low']).default('Medium'),
  preconditions: z.array(z.string()),
  /** key -> ENV variable reference, e.g. { username: "DEMO_USERNAME" } */
  test_data: z.record(z.string(), z.string().regex(ENV_REF_PATTERN)),
  steps: z.array(z.string().min(1)).min(1),
  expected_results: z.array(z.string().min(1)).min(1),
  tags: z.array(z.string()),
  source: z.object({
    file: z.string(),
    sheet: z.string().optional(),
    row: z.number().int().positive(),
  }),
});
export type TestCase = z.infer<typeof TestCaseSchema>;

/* ------------------------------------------------------------------ */
/* 2. Validation                                                        */
/* ------------------------------------------------------------------ */

export type IssueSeverity = 'error' | 'warning';

export interface ValidationIssue {
  severity: IssueSeverity;
  row: number;
  test_case_id?: string;
  field: string;
  message: string;
}

export interface ImportResult {
  file: string;
  sheet?: string;
  totalRows: number;
  validCases: TestCase[];
  issues: ValidationIssue[];
}

/* ------------------------------------------------------------------ */
/* 3. DOM inspection                                                    */
/* ------------------------------------------------------------------ */

export const PageElementSchema = z.object({
  tag: z.string(),
  id: z.string().optional(),
  name: z.string().optional(),
  type: z.string().optional(),
  role: z.string().optional(),
  text: z.string().optional(),
  label: z.string().optional(),
  placeholder: z.string().optional(),
  testId: z.string().optional(),
  visible: z.boolean(),
  /** Most stable selector the inspector could build (data-testid > id > name > role). */
  selector: z.string(),
  /** Page path the element was found on (set when several pages were inspected) */
  page: z.string().optional(),
});
export type PageElement = z.infer<typeof PageElementSchema>;

export interface PageSnapshot {
  url: string;
  title: string;
  captured_at: string;
  elements: PageElement[];
  headings: { level: number; text: string }[];
  /** All page URLs merged into this snapshot (multi-page planning) */
  pages?: string[];
}

/* ------------------------------------------------------------------ */
/* 4. Test plan (output of AI planning, input of framework adapters)   */
/* ------------------------------------------------------------------ */

export const ValueSchema = z
  .object({
    ref: z.string().regex(ENV_REF_PATTERN).optional(),
    literal: z.string().optional(),
  })
  .refine((v) => (v.ref === undefined) !== (v.literal === undefined), {
    message: 'value must have exactly one of ref or literal',
  });

export const ActionSchema = z.object({
  step_ref: z.number().int().nonnegative(),
  type: z.enum(['navigate', 'fill', 'click', 'select', 'check', 'press']),
  url: z.string().optional(),
  selector: z.string().optional(),
  value: ValueSchema.optional(),
  /** true when the selector was seen in the inspected DOM */
  observed: z.boolean().default(false),
  description: z.string().optional(),
});
export type PlanAction = z.infer<typeof ActionSchema>;

export const AssertionSchema = z.object({
  expected_result_ref: z.number().int().nonnegative(),
  type: z.enum(['heading_visible', 'text_visible', 'element_text', 'url_contains', 'element_visible']),
  /** heading name / visible text / url fragment / expected element text */
  expected: z.string().min(1),
  selector: z.string().optional(),
  observed: z.boolean().default(false),
  description: z.string().optional(),
});
export type PlanAssertion = z.infer<typeof AssertionSchema>;

export const TestPlanSchema = z.object({
  test_case_id: z.string(),
  requirement_id: z.string(),
  title: z.string(),
  base_url: z.string().url(),
  actions: z.array(ActionSchema).min(1),
  assertions: z.array(AssertionSchema).min(1),
  uncertainties: z.array(z.string()).default([]),
  planner: z.string().default('unknown'),
});
export type TestPlan = z.infer<typeof TestPlanSchema>;

/* ------------------------------------------------------------------ */
/* 5. Generation, checks, execution, repair                            */
/* ------------------------------------------------------------------ */

export type Framework = 'playwright' | 'cypress';

/** Who wrote the script code in step 5 */
export type GenerationMode = 'ai' | 'template';

export interface GeneratedScript {
  framework: Framework;
  test_case_id: string;
  requirement_id: string;
  fileName: string;
  code: string;
  /** 'ai' = written by the AI model (option C), 'template' = fixed adapter templates */
  generated_by?: GenerationMode;
  /** number of AI generation attempts (1 = first try approved, 2 = needed the feedback retry) */
  generation_attempts?: number;
}

export interface CheckFinding {
  severity: IssueSeverity;
  check: 'syntax' | 'api' | 'safety' | 'intent' | 'traceability';
  message: string;
}

export interface CheckResult {
  approved: boolean;
  findings: CheckFinding[];
}

export type RunStatus = 'passed' | 'failed' | 'skipped' | 'error';

export interface RunResult {
  framework: Framework;
  test_case_id: string;
  status: RunStatus;
  duration_ms: number;
  error?: string;
  evidence: string[];
}

export type FailureCategory = 'locator_not_found' | 'assertion_failed' | 'timeout' | 'environment' | 'unknown';

export interface RepairAttempt {
  attempt: number;
  category: FailureCategory;
  old_selector?: string;
  new_selector?: string;
  rationale: string;
  confidence: number;
  result_status?: RunStatus;
}

export interface TestOutcome {
  requirement_id: string;
  test_case_id: string;
  title: string;
  framework: Framework;
  script_path: string;
  check: CheckResult;
  generated_by: GenerationMode;
  generation_attempts: number;
  initial: RunResult | null;
  final: RunResult | null;
  repairs: RepairAttempt[];
  needs_human_review: boolean;
  review_reason?: string;
}
