/**
 * Slide 10 – Phase 3 "Testing & evaluation": agent vs manual automation.
 *
 *   npm run evaluate
 *   npm run evaluate -- --providers rule-based,anthropic --frameworks playwright,cypress
 *   npm run evaluate -- --scenarios v1,ui-login-renamed,defect-cart-not-updated
 *   npm run evaluate -- --providers anthropic --generation template   (AI plans, templates write code)
 *
 * For every scenario (correct app, UI changes, injected defects):
 *   - Agent: plans once on the correct app (v1), then runs + repairs the same
 *     scripts against each scenario (plans are re-used → fair, no re-planning cost).
 *   - Manual: runs the hand-written baseline scripts in evaluation/manual-baseline.
 * Then computes the slide-8 metrics and writes evaluation/results/<timestamp>/.
 */
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startDemoServer, verifyVariants } from '../src/demo/server.js';
import { VARIANTS } from '../src/demo/variants.js';
import { runPipeline } from '../src/pipeline.js';
import { runScripts, cypressAvailable } from '../src/run/runner.js';
import { loadEnv } from '../src/core/env.js';
import { importTestCases } from '../src/core/validator.js';
import type { Framework, GeneratedScript, TestPlan } from '../src/core/types.js';
import type { ProviderName } from '../src/ai/provider.js';
import { computeMetrics, countLoc, readEffortLog, type AgentRunInfo, type ScenarioInfo, type TestRecord } from '../src/eval/metrics.js';
import { renderHtml, renderMarkdown } from '../src/eval/render.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (n: string) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : undefined);

const input = path.resolve(flag('input') ?? path.join(root, 'sample-data/testcases/Evaluation_TestCases.xlsx'));
const providers = (flag('providers') ?? 'rule-based').split(',') as ProviderName[];
const frameworks = (flag('frameworks') ?? 'playwright,cypress').split(',') as Framework[];
const wanted = flag('scenarios')?.split(',');
const generation = (flag('generation') ?? 'ai') as 'ai' | 'template';
const scenarios: ScenarioInfo[] = VARIANTS.filter((v) => v.name !== 'v2' && (!wanted || wanted.includes(v.name))).map(({ name, kind, description, expectFailing }) => ({ name, kind, description, expectFailing }));
if (!scenarios.some((s) => s.kind === 'baseline')) scenarios.unshift({ name: 'v1', kind: 'baseline', description: 'Original, correct application', expectFailing: [] });

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const outDir = path.join(root, 'evaluation', 'results', stamp);
const runsDir = path.join(outDir, 'runs');
const log = (s: string) => console.log(s);

async function loadManual(fw: Framework): Promise<GeneratedScript[]> {
  const dir = path.join(root, 'evaluation', 'manual-baseline', fw);
  const files = (await readdir(dir).catch(() => [])).filter((f) => /\.(spec|cy)\.ts$/.test(f));
  return Promise.all(
    files.map(async (f) => ({ framework: fw, test_case_id: f.split('.')[0], requirement_id: '', fileName: f, code: await readFile(path.join(dir, f), 'utf8') })),
  );
}

async function main() {
  const problems = await verifyVariants();
  if (problems.length) throw new Error(`Scenario patches do not match the site files:\n${problems.join('\n')}`);
  await mkdir(runsDir, { recursive: true });

  const env = loadEnv();
  const cases = (await importTestCases(input)).validCases;
  const reqOf = new Map(cases.map((c) => [c.test_case_id, c.requirement_id]));
  const notes: string[] = [];
  if (frameworks.includes('cypress') && !cypressAvailable()) notes.push('Cypress is not installed, so Cypress scripts were generated and checked but not executed. Run `npm run setup:cypress` to include them.');

  const site = await startDemoServer(4173, 'v1');
  const records: TestRecord[] = [];
  const agentInfo: AgentRunInfo[] = [];

  try {
    /* ----------------------------- Agent ----------------------------- */
    for (const provider of providers) {
      // the rule-based planner cannot write code, so it always uses templates
      const gen = provider === 'rule-based' ? 'template' : generation;
      const approach = `agent:${provider}${gen === 'ai' ? '+ai-code' : ''}`;
      log(`\n=== ${approach} ===`);
      let plans: Map<string, TestPlan> | undefined;
      for (const s of scenarios) {
        site.setVersion('v1'); // planning (if any) always sees the correct app
        const t0 = Date.now();
        const r = await runPipeline({
          input,
          frameworks,
          provider,
          generation: gen,
          plans,
          outputDir: runsDir,
          runLabel: `${provider}-${s.name}`,
          beforeRun: () => site.setVersion(s.name),
        });
        if (!plans) {
          plans = r.plans;
          const st = r.summary?.stage_times_ms ?? {};
          const allApproved = cases.filter((c) => frameworks.every((fw) => r.outcomes.find((o) => o.test_case_id === c.test_case_id && o.framework === fw)?.check.approved));
          const scriptFiles = await readdir(path.join(r.runDir, '04-scripts', frameworks[0])).catch(() => [] as string[]);
          let loc = 0;
          for (const f of scriptFiles.filter((f) => !f.includes('.repaired.'))) loc += countLoc(await readFile(path.join(r.runDir, '04-scripts', frameworks[0], f), 'utf8'));
          agentInfo.push({
            approach,
            generation_ms: (st.import ?? 0) + (st.inspect ?? 0) + (st.plan ?? 0) + (st.generate ?? 0) + (st.check ?? 0),
            ai_calls: r.summary?.ai.calls ?? 0,
            ai_tokens: (r.summary?.ai.input_tokens ?? 0) + (r.summary?.ai.output_tokens ?? 0),
            tests: cases.length,
            review_items: r.outcomes.filter((o) => o.needs_human_review).length,
            reuse_rate: cases.length ? Math.round((allApproved.length / cases.length) * 1000) / 10 : null,
            generated_loc: loc,
          });
        }
        for (const o of r.outcomes) {
          records.push({
            approach,
            framework: o.framework,
            scenario: s.name,
            kind: s.kind,
            test_case_id: o.test_case_id,
            requirement_id: o.requirement_id,
            initial: o.initial?.status ?? 'not run',
            final: o.final?.status ?? 'not run',
            repair_attempts: o.repairs.length,
            repair_applied: o.repairs.some((x) => x.result_status !== undefined),
            needs_review: o.needs_human_review,
            duration_ms: o.final?.duration_ms ?? 0,
            review_reason: o.review_reason,
          });
        }
        const pw = r.outcomes.filter((o) => o.framework === 'playwright');
        log(`  ${s.name.padEnd(34)} ${pw.filter((o) => o.final?.status === 'passed').length}/${pw.length} pass (playwright)  ${((Date.now() - t0) / 1000).toFixed(1)}s`);
      }
    }

    /* ----------------------------- Manual ---------------------------- */
    log('\n=== manual baseline ===');
    for (const fw of frameworks) {
      const scripts = (await loadManual(fw)).filter((s) => reqOf.has(s.test_case_id));
      if (!scripts.length) continue;
      for (const s of scenarios) {
        site.setVersion(s.name);
        const results = await runScripts(fw, scripts, { workDir: path.join(runsDir, `manual-${fw}-${s.name}`), env: env.values });
        for (const res of results) {
          records.push({
            approach: 'manual',
            framework: fw,
            scenario: s.name,
            kind: s.kind,
            test_case_id: res.test_case_id,
            requirement_id: reqOf.get(res.test_case_id) ?? '',
            initial: res.status,
            final: res.status,
            repair_attempts: 0,
            repair_applied: false,
            needs_review: false,
            duration_ms: res.duration_ms,
          });
        }
        if (fw === 'playwright') log(`  ${s.name.padEnd(34)} ${results.filter((x) => x.status === 'passed').length}/${results.length} pass (playwright)`);
      }
    }
  } finally {
    await site.close();
  }

  /* ----------------------------- Metrics ---------------------------- */
  const manualLoc = (await loadManual('playwright')).filter((s) => reqOf.has(s.test_case_id)).reduce((t, s) => t + countLoc(s.code), 0);
  const effort = await readEffortLog(path.join(root, 'evaluation', 'effort-log.csv'));
  const metrics = computeMetrics(records, scenarios, effort, agentInfo, manualLoc);
  const meta = {
    generated_at: new Date().toISOString(),
    input_file: path.basename(input),
    frameworks,
    providers,
    sample_effort: effort.some((e) => /sample/i.test(e.notes) || /sample/i.test(e.engineer)),
    notes,
  };
  const md = renderMarkdown(meta, metrics, scenarios, records);

  await writeFile(path.join(outDir, 'records.json'), JSON.stringify(records, null, 2));
  const cols = ['approach', 'framework', 'scenario', 'kind', 'test_case_id', 'requirement_id', 'initial', 'final', 'repair_attempts', 'repair_applied', 'needs_review', 'duration_ms', 'review_reason'] as const;
  const csv = (v: unknown) => (/[",\n]/.test(String(v ?? '')) ? `"${String(v).replace(/"/g, '""')}"` : String(v ?? ''));
  await writeFile(path.join(outDir, 'records.csv'), [cols.join(','), ...records.map((r) => cols.map((c) => csv(r[c])).join(','))].join('\n') + '\n');
  await writeFile(path.join(outDir, 'metrics.json'), JSON.stringify({ meta, scenarios, metrics }, null, 2));
  await writeFile(path.join(outDir, 'summary.md'), md);
  await writeFile(path.join(outDir, 'evaluation.html'), renderHtml(meta, metrics, scenarios, records, md));

  log(`\n${md.split('## Table 3')[0].split('## Table 2')[1] ?? ''}`);
  log(`Results: ${outDir}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.stack : e);
  process.exit(1);
});
