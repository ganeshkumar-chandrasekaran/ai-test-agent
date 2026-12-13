/**
 * Command-line interface (the desktop app uses the same pipeline).
 *
 *   npm run agent -- import  <file.xlsx|csv> [--sheet Name]
 *   npm run agent -- author  <config.json> --request "what to test" [--provider …] [--out file.xlsx] [--run]
 *   npm run agent -- inspect <url>
 *   npm run agent -- run     <file.xlsx|csv> [--frameworks playwright,cypress] [--provider rule-based|anthropic|openai|ollama]
 *                                            [--only TC_001,TC_002] [--max-repairs 2] [--generation ai|template]
 *                                            [--ai-review|--no-ai-review] [--stop-after import|inspect|plan|generate]
 */
import { importTestCases } from './core/validator.js';
import { inspectPage, snapshotForPrompt } from './core/inspector.js';
import { loadEnv } from './core/env.js';
import { runPipeline, type PipelineEvent } from './pipeline.js';
import { loadAppConfig } from './author/config.js';
import { authorTestCases } from './author/author.js';
import { createProviderFromEnv, UsageLog, withUsageLog } from './ai/provider.js';
import type { Framework, GenerationMode } from './core/types.js';
import type { ProviderName } from './ai/provider.js';

const args = process.argv.slice(2);
const [command, target] = args;
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i > -1 ? args[i + 1] : undefined;
};
const has = (name: string) => args.includes(`--${name}`);

const ICON: Record<PipelineEvent['level'], string> = { info: '•', warn: '!', error: '✗', done: '✓' };
const printEvent = (e: PipelineEvent) => {
  const who = [e.framework, e.test_case_id].filter(Boolean).join(' ');
  console.log(`${ICON[e.level]} [${e.stage}]${who ? ` ${who}` : ''} ${e.message}`);
};

function usage(): never {
  console.log(`Usage:
  agent import  <file.xlsx|csv> [--sheet Name]
  agent author  <config.json> --request "what to test" [--provider anthropic|openai|ollama|rule-based] [--out file.xlsx] [--run]
  agent inspect <url>
  agent run     <file.xlsx|csv> [--frameworks playwright,cypress] [--provider rule-based|anthropic|openai|ollama]
                [--only TC_001,TC_002] [--max-repairs 2] [--generation ai|template] [--ai-review|--no-ai-review]
                [--stop-after import|inspect|plan|generate]`);
  process.exit(1);
}

async function main() {
  if (!command || !target) usage();

  if (command === 'import') {
    const r = await importTestCases(target, { sheet: flag('sheet') });
    console.log(`${r.totalRows} rows, ${r.validCases.length} valid`);
    for (const i of r.issues) console.log(`  ${i.severity.toUpperCase().padEnd(7)} row ${i.row} ${i.test_case_id ?? ''} ${i.field}: ${i.message}`);
    console.log(JSON.stringify(r.validCases, null, 2));
    process.exit(r.issues.some((i) => i.severity === 'error') ? 2 : 0);
  }

  if (command === 'author') {
    // Step 0: npm run agent -- author <config.json> --request "what to test" [--provider anthropic] [--out file.xlsx] [--run]
    const env = loadEnv();
    const request = flag('request') ?? '';
    if (!request) {
      console.error('Give what you want to test with --request "…"');
      process.exit(1);
    }
    const loaded = await loadAppConfig(target);
    loaded.warnings.forEach((w) => console.log(`! [config] ${w}`));
    if (loaded.envWritten.length) console.log(`• [config] Written to .env: ${loaded.envWritten.join(', ')}`);
    const providerName = (flag('provider') ?? env.values.AI_PROVIDER ?? 'rule-based') as ProviderName;
    const usage = new UsageLog();
    const provider = createProviderFromEnv(providerName, { ...process.env, ...loadEnv().values });
    const r = await authorTestCases({
      loaded,
      request,
      ai: provider ? withUsageLog(provider, usage) : null,
      outFile: flag('out'),
      onEvent: (level, m) => console.log(`${ICON[level]} [author] ${m}`),
    });
    for (const c of r.cases) console.log(`  ${c.test_case_id}  ${c.title}${c.review_notes ? `  (note: ${c.review_notes})` : ''}`);
    if (r.problems.length) r.problems.forEach((p) => console.log(`  ! ${p}`));
    console.log(`\nExcel: ${r.excelPath}\nReview it, then run: npm run agent -- run "${r.excelPath}"`);
    if (has('run') && !r.problems.length) {
      console.log('\n--run: starting steps 1–9 on the generated Excel\n');
      const res = await runPipeline({ input: r.excelPath, provider: providerName, generation: (env.values.GENERATION_MODE ?? 'ai') as GenerationMode, onEvent: printEvent });
      console.log(`\nReport: ${res.reportHtml}`);
    }
    return;
  }

  if (command === 'inspect') {
    console.log(snapshotForPrompt(await inspectPage(target)));
    return;
  }

  if (command === 'run') {
    const env = loadEnv();
    const result = await runPipeline({
      input: target,
      sheet: flag('sheet'),
      frameworks: (flag('frameworks')?.split(',') as Framework[]) ?? ['playwright', 'cypress'],
      provider: (flag('provider') ?? env.values.AI_PROVIDER ?? 'rule-based') as ProviderName,
      only: flag('only')?.split(','),
      maxRepairAttempts: flag('max-repairs') ? Number(flag('max-repairs')) : undefined,
      aiReview: has('ai-review') ? true : has('no-ai-review') ? false : undefined,
      generation: (flag('generation') ?? env.values.GENERATION_MODE ?? 'ai') as GenerationMode,
      stopAfter: flag('stop-after') as 'import' | 'inspect' | 'plan' | 'generate' | undefined,
      onEvent: printEvent,
    });
    console.log(`\nOutput folder: ${result.runDir}`);
    if (result.summary) {
      for (const f of result.summary.frameworks) {
        console.log(`  ${f.framework.padEnd(10)} pass rate ${f.pass_rate_initial}% → ${f.pass_rate_final}% after repair | repaired ${f.repaired}/${f.eligible_for_repair} | review ${f.needs_review} | skipped ${f.skipped}`);
      }
      console.log(`  Report: ${result.reportHtml}`);
    }
    return;
  }
  usage();
}

main().catch((e) => {
  console.error(e instanceof Error ? e.stack : e);
  process.exit(1);
});
