/**
 * Orchestrates the full workflow (slide 4). The desktop application – not the
 * AI – controls every step:
 *
 *  1 Import (Excel/CSV)   2 Validate + common JSON   3 Inspect DOM   4 AI plan
 *  5 Generate scripts     6 Check scripts            7 Run           8 Analyse + repair
 *  9 Report (RTM)
 *
 * Every stage writes its artefacts to output/run-<timestamp>/ so a run can be
 * reviewed afterwards.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { CheckResult, Framework, GeneratedScript, GenerationMode, ImportResult, PageSnapshot, RepairAttempt, RunResult, TestCase, TestOutcome, TestPlan } from './core/types.js';
import { importTestCases } from './core/validator.js';
import { inspectPages } from './core/inspector.js';
import { loadEnv, PROJECT_ROOT, secretValuesFor } from './core/env.js';
import { createProviderFromEnv, UsageLog, withUsageLog, type ProviderName } from './ai/provider.js';
import { LlmPlanner, RuleBasedPlanner, type Planner, type RepairSuggestion } from './ai/planner.js';
import { planWithExploration } from './ai/explore.js';
import { generateScript } from './generate/adapters.js';
import { replaceSelector } from './generate/aiCodegen.js';
import { checkScript } from './check/scriptChecker.js';
import { runScripts } from './run/runner.js';
import { classifyFailure, findFailedAction, inspectBeforeAction } from './repair/repairer.js';
import { writeReports, type RunSummary } from './report/reporter.js';

export type Stage = 'import' | 'inspect' | 'plan' | 'generate' | 'check' | 'run' | 'repair' | 'report';

export interface PipelineEvent {
  stage: Stage;
  level: 'info' | 'warn' | 'error' | 'done';
  message: string;
  test_case_id?: string;
  framework?: Framework;
}

export interface PipelineOptions {
  input: string;
  sheet?: string;
  frameworks?: Framework[];
  provider?: ProviderName;
  outputDir?: string;
  maxRepairAttempts?: number;
  /** Minimum confidence for applying a repair suggestion */
  minRepairConfidence?: number;
  /** Extra AI call per script to confirm it still tests the expected behaviour (default: on when the AI writes the code) */
  aiReview?: boolean;
  /**
   * Step 5 – who writes the script code.
   *   'ai'       (option C, default) the AI model writes each file from the verified plan
   *   'template' fixed adapter templates
   * Without an AI model (provider rule-based) templates are used and a warning is shown.
   */
  generation?: GenerationMode;
  /** AI generation attempts per script (1st try + feedback retries), default 2 */
  maxGenerationAttempts?: number;
  /** Use this planner instead of building one from `provider` (tests, experiments) */
  planner?: Planner;
  /** Only process these test case IDs */
  only?: string[];
  stopAfter?: 'import' | 'inspect' | 'plan' | 'generate';
  onEvent?: (e: PipelineEvent) => void;
  /** Called after scripts are generated and before they run (used by the demo to deploy UI v2). */
  beforeRun?: () => Promise<void> | void;
  /** Re-use existing plans (skips inspection + planning for these test cases, e.g. across evaluation scenarios) */
  plans?: Map<string, TestPlan>;
  /** Suffix for the run folder name */
  runLabel?: string;
  /** Pages to inspect per test case when locators are missing on the start page (default 3, 1 = start page only) */
  maxPagesPerTest?: number;
}

export interface PipelineResult {
  runDir: string;
  importResult: ImportResult;
  plans: Map<string, TestPlan>;
  outcomes: TestOutcome[];
  summary?: RunSummary;
  reportHtml?: string;
}

const slug = (s: string) => s.replace(/^https?:\/\//, '').replace(/[^a-z0-9]+/gi, '_').replace(/^_|_$/g, '');
const json = (v: unknown) => JSON.stringify(v, null, 2);

export async function runPipeline(opts: PipelineOptions): Promise<PipelineResult> {
  const frameworks = opts.frameworks ?? ['playwright', 'cypress'];
  const providerName = opts.provider ?? 'rule-based';
  const maxAttempts = opts.maxRepairAttempts ?? 2;
  const minConfidence = opts.minRepairConfidence ?? 0.5;
  const emit = (e: PipelineEvent) => opts.onEvent?.(e);
  const timings: Record<string, number> = {};
  const time = async <T>(stage: string, fn: () => Promise<T>): Promise<T> => {
    const t0 = Date.now();
    try {
      return await fn();
    } finally {
      timings[stage] = (timings[stage] ?? 0) + (Date.now() - t0);
    }
  };

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const runDir = path.resolve(opts.outputDir ?? path.join(PROJECT_ROOT, 'output'), `run-${stamp}${opts.runLabel ? `-${opts.runLabel}` : ''}`);
  const dirs = {
    import: path.join(runDir, '01-import'),
    inspect: path.join(runDir, '02-inspect'),
    plan: path.join(runDir, '03-plan'),
    scripts: path.join(runDir, '04-scripts'),
    run: path.join(runDir, '05-run'),
    report: path.join(runDir, 'report'),
  };
  for (const d of Object.values(dirs)) await mkdir(d, { recursive: true });

  const env = loadEnv();
  if (env.usedExample) emit({ stage: 'import', level: 'warn', message: 'No .env found – using .env.example (demo values)' });

  /* ---------------- 1+2 Import, validate, common JSON (no AI) ---------------- */
  const importResult = await time('import', () => importTestCases(opts.input, { sheet: opts.sheet }));
  let cases = importResult.validCases;
  if (opts.only?.length) cases = cases.filter((c) => opts.only!.includes(c.test_case_id));
  const errors = importResult.issues.filter((i) => i.severity === 'error').length;
  const warnings = importResult.issues.length - errors;
  emit({ stage: 'import', level: errors ? 'warn' : 'done', message: `${importResult.totalRows} rows read, ${importResult.validCases.length} valid, ${errors} errors, ${warnings} warnings` });
  for (const i of importResult.issues) emit({ stage: 'import', level: i.severity === 'error' ? 'error' : 'warn', test_case_id: i.test_case_id, message: `Row ${i.row} ${i.field}: ${i.message}` });

  await writeFile(path.join(dirs.import, 'validation-report.json'), json({ file: importResult.file, totalRows: importResult.totalRows, valid: importResult.validCases.length, issues: importResult.issues }));
  await mkdir(path.join(dirs.import, 'testcases'), { recursive: true });
  for (const tc of importResult.validCases) await writeFile(path.join(dirs.import, 'testcases', `${tc.test_case_id}.json`), json(tc));

  // Missing secrets are an environment problem; detect early
  const missingRefs = [...new Set(cases.flatMap((c) => Object.values(c.test_data)))].filter((r) => !env.values[r]);
  if (missingRefs.length) emit({ stage: 'import', level: 'warn', message: `Missing values in .env for: ${missingRefs.join(', ')}` });

  const result: PipelineResult = { runDir, importResult, plans: new Map(), outcomes: [] };
  if (opts.stopAfter === 'import' || cases.length === 0) return result;

  /* ---------------- 3 Inspect pages (no AI) ---------------- */
  let snapshots = new Map<string, PageSnapshot>();
  const toPlan = cases.filter((c) => !opts.plans?.has(c.test_case_id));
  try {
    if (toPlan.length) snapshots = await time('inspect', () => inspectPages(toPlan.map((c) => c.application_url)));
  } catch (e) {
    emit({ stage: 'inspect', level: 'error', message: `Page inspection failed: ${e instanceof Error ? e.message.split('\n')[0] : e}` });
    return result;
  }
  for (const [url, snap] of snapshots) {
    await writeFile(path.join(dirs.inspect, `${slug(url)}.json`), json(snap));
    emit({ stage: 'inspect', level: 'done', message: `${url}: ${snap.elements.length} elements, ${snap.headings.length} headings` });
  }
  if (opts.stopAfter === 'inspect') return result;

  /* ---------------- 4 Plan (AI or rule-based) ---------------- */
  const usage = new UsageLog();
  const provider = opts.planner ? null : createProviderFromEnv(providerName, { ...process.env, ...env.values });
  const planner: Planner = opts.planner ?? (provider ? new LlmPlanner(withUsageLog(provider, usage)) : new RuleBasedPlanner());
  emit({ stage: 'plan', level: 'info', message: `Planner: ${planner.name}` });

  const reviewReasons = new Map<string, string[]>();
  const addReview = (id: string, reason: string) => reviewReasons.set(id, [...(reviewReasons.get(id) ?? []), reason]);
  const plannedCases: TestCase[] = [];
  const caseSnapshots = new Map<string, PageSnapshot>();

  for (const tc of cases) {
    const reused = opts.plans?.get(tc.test_case_id);
    if (reused) {
      result.plans.set(tc.test_case_id, reused);
      plannedCases.push(tc);
      await writeFile(path.join(dirs.plan, `${tc.test_case_id}.plan.json`), json({ ...reused, reused: true }));
      continue;
    }
    const snap = snapshots.get(tc.application_url)!;
    try {
      const v = await time('plan', () => planWithExploration(tc, snap, planner, env.values, opts.maxPagesPerTest ?? 3));
      result.plans.set(tc.test_case_id, v.plan);
      caseSnapshots.set(tc.test_case_id, v.snapshot);
      plannedCases.push(tc);
      await writeFile(path.join(dirs.plan, `${tc.test_case_id}.plan.json`), json({ ...v.plan, pages_inspected: v.pagesInspected, verification_problems: v.problems }));
      v.problems.forEach((p) => addReview(tc.test_case_id, p));
      v.plan.uncertainties.forEach((u) => addReview(tc.test_case_id, u));
      const pages = v.pagesInspected.length > 1 ? `, ${v.pagesInspected.length} pages inspected` : '';
      emit({ stage: 'plan', level: v.needsReview ? 'warn' : 'done', test_case_id: tc.test_case_id, message: `${v.plan.actions.length} actions, ${v.plan.assertions.length} assertions${pages}${v.needsReview ? ` – review: ${[...v.problems, ...v.plan.uncertainties].join('; ')}` : ''}` });
    } catch (e) {
      addReview(tc.test_case_id, `Planning failed: ${e instanceof Error ? e.message : e}`);
      emit({ stage: 'plan', level: 'error', test_case_id: tc.test_case_id, message: `Planning failed: ${e instanceof Error ? e.message : e}` });
    }
  }
  if (opts.stopAfter === 'plan') return result;

  /* ---------------- 5+6 Generate and check ---------------- */
  const wantAi = (opts.generation ?? 'ai') === 'ai';
  const generation: GenerationMode = wantAi && planner.generateScript ? 'ai' : 'template';
  if (wantAi && !planner.generateScript) {
    emit({ stage: 'generate', level: 'warn', message: 'AI code generation needs an AI model (provider anthropic, openai or ollama); using templates for this run' });
  }
  const aiReview = opts.aiReview ?? generation === 'ai';
  const maxGen = Math.max(1, opts.maxGenerationAttempts ?? 2);
  emit({ stage: 'generate', level: 'info', message: `Script generation: ${generation === 'ai' ? `AI model writes the code (${planner.name}), up to ${maxGen} attempts` : 'templates'}; AI review ${aiReview ? 'on' : 'off'}` });

  /**
   * Step 5 + 6 for one script. With AI generation: the model writes the file, step 6 checks it,
   * and a rejected file goes back to the model once with the checker's findings.
   */
  const produceScript = async (fw: Framework, tc: TestCase, plan: TestPlan): Promise<{ script: GeneratedScript; check: CheckResult }> => {
    const secrets = secretValuesFor(Object.values(tc.test_data), env.values);
    if (generation === 'template') {
      const script = await time('generate', async () => generateScript(fw, tc, plan));
      const check = await time('check', () => checkScript(script, tc, plan, { secretValues: secrets, planner, aiReview }));
      return { script, check };
    }
    const fileName = `${tc.test_case_id}.${fw === 'playwright' ? 'spec' : 'cy'}.ts`;
    let previous: string | undefined;
    let findings: string[] | undefined;
    let last: { script: GeneratedScript; check: CheckResult } | undefined;
    for (let attempt = 1; attempt <= maxGen; attempt++) {
      let code: string;
      try {
        code = await time('generate', () =>
          planner.generateScript!({ testCase: tc, plan, framework: fw, snapshot: caseSnapshots.get(tc.test_case_id), previousCode: previous, findings }),
        );
      } catch (e) {
        const message = `AI generation failed: ${e instanceof Error ? e.message : e}`;
        last = {
          script: { framework: fw, test_case_id: tc.test_case_id, requirement_id: tc.requirement_id, fileName, code: previous ?? `// ${message}\n`, generated_by: 'ai', generation_attempts: attempt },
          check: { approved: false, findings: [{ severity: 'error', check: 'syntax', message }] },
        };
        emit({ stage: 'generate', level: 'warn', framework: fw, test_case_id: tc.test_case_id, message });
        continue;
      }
      const script: GeneratedScript = { framework: fw, test_case_id: tc.test_case_id, requirement_id: tc.requirement_id, fileName, code, generated_by: 'ai', generation_attempts: attempt };
      const check = await time('check', () => checkScript(script, tc, plan, { secretValues: secrets, planner, aiReview }));
      last = { script, check };
      if (check.approved) break;
      previous = code;
      findings = check.findings.filter((f) => f.severity === 'error').map((f) => `[${f.check}] ${f.message}`);
      if (attempt < maxGen) emit({ stage: 'check', level: 'warn', framework: fw, test_case_id: tc.test_case_id, message: `AI script rejected (attempt ${attempt}); returned to the model with ${findings.length} finding(s)` });
      // keep the rejected attempt for review
      await writeFile(path.join(dirs.scripts, fw, fileName.replace(/(\.(spec|cy)\.ts)$/, `.attempt${attempt}.rejected$1`)), code);
    }
    return last!;
  };

  const scripts = new Map<string, GeneratedScript>(); // key fw:tc
  const checks = new Map<string, CheckResult>();
  for (const fw of frameworks) {
    await mkdir(path.join(dirs.scripts, fw), { recursive: true });
    for (const tc of plannedCases) {
      const plan = result.plans.get(tc.test_case_id)!;
      const { script, check } = await produceScript(fw, tc, plan);
      scripts.set(`${fw}:${tc.test_case_id}`, script);
      checks.set(`${fw}:${tc.test_case_id}`, check);
      await writeFile(path.join(dirs.scripts, fw, script.fileName), script.code);
      const errs = check.findings.filter((f) => f.severity === 'error');
      const by = script.generated_by === 'ai' ? ` (AI-written, attempt ${script.generation_attempts})` : '';
      emit({ stage: 'check', level: check.approved ? 'done' : 'error', framework: fw, test_case_id: tc.test_case_id, message: check.approved ? `${script.fileName} approved${by}` : `${script.fileName} rejected${by}: ${errs.map((f) => f.message).join('; ')}` });
    }
  }
  await writeFile(path.join(dirs.scripts, 'check-results.json'), json(Object.fromEntries(checks)));
  if (opts.stopAfter === 'generate') return result;

  await opts.beforeRun?.();

  /* ---------------- 7 Run (native runners, no AI) ---------------- */
  const suggestionCache = new Map<string, { suggestion: RepairSuggestion; snapshot: PageSnapshot }>();

  for (const fw of frameworks) {
    const approved = plannedCases.filter((tc) => checks.get(`${fw}:${tc.test_case_id}`)?.approved).map((tc) => scripts.get(`${fw}:${tc.test_case_id}`)!);
    emit({ stage: 'run', level: 'info', framework: fw, message: `Running ${approved.length} ${fw} script(s)` });
    const initial = await time(`run:${fw}`, () => runScripts(fw, approved, { workDir: path.join(dirs.run, fw, 'initial'), env: env.values }));
    for (const r of initial) {
      emit({ stage: 'run', level: r.status === 'passed' ? 'done' : r.status === 'skipped' ? 'warn' : 'error', framework: fw, test_case_id: r.test_case_id, message: `${r.status} (${r.duration_ms} ms)${r.error && r.status !== 'passed' ? ` – ${r.error.split('\n')[0]}` : ''}` });
    }

    /* ---------------- 8 Analyse + controlled repair ---------------- */
    for (const tc of plannedCases) {
      const key = `${fw}:${tc.test_case_id}`;
      const check = checks.get(key)!;
      const first = initial.find((r) => r.test_case_id === tc.test_case_id) ?? null;
      const outcome: TestOutcome = {
        requirement_id: tc.requirement_id,
        test_case_id: tc.test_case_id,
        title: tc.title,
        framework: fw,
        script_path: path.relative(runDir, path.join(dirs.scripts, fw, scripts.get(key)!.fileName)),
        check,
        generated_by: scripts.get(key)!.generated_by ?? 'template',
        generation_attempts: scripts.get(key)!.generation_attempts ?? 0,
        initial: first,
        final: first,
        repairs: [],
        needs_human_review: false,
      };
      if (!check.approved) addReview(tc.test_case_id, `${fw} script rejected by checks`);

      let plan = result.plans.get(tc.test_case_id)!;
      const originalAssertions = structuredClone(plan.assertions);
      let current: RunResult | null = first;
      let stopReason: string | undefined;

      for (let attempt = 1; current && current.status === 'failed' && attempt <= maxAttempts; attempt++) {
        const cls = classifyFailure(current);
        if (cls.category !== 'locator_not_found') {
          stopReason = `${cls.reason} (${cls.category}) – not auto-repaired`;
          break;
        }
        const failed = findFailedAction(plan, cls.selector);
        if (!failed) {
          stopReason = `Failing locator ${cls.selector} is not part of the plan`;
          break;
        }
        emit({ stage: 'repair', level: 'info', framework: fw, test_case_id: tc.test_case_id, message: `Attempt ${attempt}: ${cls.reason}` });

        const cacheKey = `${tc.test_case_id}:${cls.selector}`;
        let cached = suggestionCache.get(cacheKey);
        if (!cached) {
          const snapshot = await time('repair', () => inspectBeforeAction(plan, failed.index, env.values));
          const suggestion = await time('repair', () => planner.suggestRepair({ testCase: tc, plan, failedAction: failed.action, errorMessage: current!.error ?? '', snapshot }));
          cached = { suggestion, snapshot };
          suggestionCache.set(cacheKey, cached);
        }
        const { suggestion, snapshot } = cached;
        const record: RepairAttempt = { attempt, category: cls.category, old_selector: cls.selector, new_selector: suggestion.new_selector, rationale: suggestion.rationale, confidence: suggestion.confidence };
        outcome.repairs.push(record);

        const onPage = snapshot.elements.some((e) => e.selector === suggestion.new_selector && e.visible);
        if (!suggestion.is_script_issue || !suggestion.new_selector || suggestion.new_selector === cls.selector || !onPage || suggestion.confidence < minConfidence) {
          stopReason = !suggestion.is_script_issue
            ? `Analysis: not a script issue – ${suggestion.rationale}`
            : !onPage
              ? `Suggested locator ${suggestion.new_selector ?? '(none)'} is not on the page – rejected`
              : `Repair confidence ${suggestion.confidence.toFixed(2)} below ${minConfidence}`;
          break;
        }

        // Apply the fix to the action only; assertions must stay identical
        const repaired: TestPlan = structuredClone(plan);
        repaired.actions[failed.index] = { ...repaired.actions[failed.index], selector: suggestion.new_selector, observed: true };
        if (!isDeepStrictEqual(repaired.assertions, originalAssertions)) {
          stopReason = 'Repair would change an expected result – rejected';
          break;
        }
        // Template scripts are regenerated from the repaired plan. AI-written scripts keep their code:
        // only the broken selector is swapped (no new AI call); if it is not written literally, the AI rewrites the file.
        const prev = scripts.get(key)!;
        let script: GeneratedScript;
        if (prev.generated_by === 'ai') {
          const swapped = replaceSelector(prev.code, cls.selector!, suggestion.new_selector);
          script = swapped ? { ...prev, code: swapped } : (await produceScript(fw, tc, repaired)).script;
        } else {
          script = generateScript(fw, tc, repaired);
        }
        const recheck = await checkScript(script, tc, repaired, { secretValues: secretValuesFor(Object.values(tc.test_data), env.values) });
        if (!recheck.approved) {
          stopReason = `Repaired script failed checks: ${recheck.findings.map((f) => f.message).join('; ')}`;
          break;
        }
        const rerun = await time('repair', () => runScripts(fw, [script], { workDir: path.join(dirs.run, fw, `repair-${tc.test_case_id}-${attempt}`), env: env.values }));
        current = rerun[0];
        record.result_status = current.status;
        emit({ stage: 'repair', level: current.status === 'passed' ? 'done' : 'warn', framework: fw, test_case_id: tc.test_case_id, message: `${cls.selector} → ${suggestion.new_selector}: ${current.status}` });

        plan = repaired;
        scripts.set(key, script);
        await writeFile(path.join(dirs.scripts, fw, script.fileName.replace(/(\.(spec|cy)\.ts)$/, '.repaired$1')), script.code);
        await writeFile(path.join(dirs.plan, `${tc.test_case_id}.${fw}.repaired.plan.json`), json(repaired));
      }

      outcome.final = current;
      if (current && current.status !== 'passed' && current.status !== 'skipped') {
        stopReason ??= `Still failing after ${outcome.repairs.length} repair attempt(s)`;
      }
      if (stopReason) addReview(tc.test_case_id, `${fw}: ${stopReason}`);
      const reasons = (reviewReasons.get(tc.test_case_id) ?? []).filter((r) => !/^(playwright|cypress):/.test(r) || r.startsWith(`${fw}:`));
      outcome.needs_human_review = reasons.length > 0 || !check.approved;
      outcome.review_reason = reasons.join(' | ') || undefined;
      if (stopReason) emit({ stage: 'repair', level: 'warn', framework: fw, test_case_id: tc.test_case_id, message: `Human review: ${stopReason}` });
      result.outcomes.push(outcome);
    }
  }

  /* ---------------- 9 Report ---------------- */
  const report = await writeReports({
    runDir,
    reportDir: dirs.report,
    importResult,
    cases: plannedCases,
    outcomes: result.outcomes,
    usage,
    planner: planner.name,
    timings,
    frameworks,
    generation,
  });
  result.summary = report.summary;
  result.reportHtml = report.htmlPath;
  emit({ stage: 'report', level: 'done', message: `Report: ${report.htmlPath}` });
  return result;
}
