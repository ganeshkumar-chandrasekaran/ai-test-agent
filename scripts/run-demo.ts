/**
 * End-to-end demo on the synthetic DemoShop site (slides 5–7).
 *
 *   npm run demo                    # rule-based planner, Playwright + Cypress
 *   npm run demo -- --provider anthropic
 *
 * 1. Starts DemoShop v1 and plans/generates tests from Login_TestCases.xlsx.
 * 2. Before running, "deploys" DemoShop v2:
 *      - #loginBtn "Login" became #signInBtn "Sign In"   -> script issue  -> repaired
 *      - empty-field error text changed                  -> possible defect -> human review (not hidden)
 * 3. Runs, repairs (max 2 attempts) and writes the RTM report.
 */
import { startOrConnectDemoServer } from '../src/demo/server.js';
import { runPipeline, type PipelineEvent } from '../src/pipeline.js';
import { loadEnv } from '../src/core/env.js';
import type { Framework } from '../src/core/types.js';
import type { ProviderName } from '../src/ai/provider.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const flag = (n: string) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : undefined);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const ICON = { info: '•', warn: '!', error: '✗', done: '✓' } as const;
const print = (e: PipelineEvent) => console.log(`${ICON[e.level]} [${e.stage}]${e.framework ? ` ${e.framework}` : ''}${e.test_case_id ? ` ${e.test_case_id}` : ''} ${e.message}`);

const server = await startOrConnectDemoServer(4173, 'v1');
console.log(server.reused ? `Using the DemoShop already running at ${server.url} (set to v1)\n` : `DemoShop v1 started at ${server.url}\n`);
try {
  const result = await runPipeline({
    input: flag('input') ?? path.join(root, 'sample-data/testcases/Login_TestCases.xlsx'),
    frameworks: (flag('frameworks')?.split(',') as Framework[]) ?? ['playwright', 'cypress'],
    provider: (flag('provider') ?? loadEnv().values.AI_PROVIDER ?? 'rule-based') as ProviderName,
    generation: (flag('generation') ?? loadEnv().values.GENERATION_MODE ?? 'ai') as 'ai' | 'template',
    onEvent: print,
    beforeRun: async () => {
      if (!args.includes('--no-ui-change')) {
        server.setVersion('v2');
        await new Promise((r) => setTimeout(r, 300)); // let a shared (already running) site switch
        console.log('\n>>> DemoShop v2 deployed: login button is now #signInBtn "Sign In"; empty-field message changed\n');
      }
    },
  });
  console.log(`\nOutput folder: ${result.runDir}`);
  for (const f of result.summary?.frameworks ?? []) {
    console.log(`  ${f.framework.padEnd(10)} pass rate ${f.pass_rate_initial}% → ${f.pass_rate_final}% | repaired ${f.repaired}/${f.eligible_for_repair} | human review ${f.needs_review} | skipped ${f.skipped}`);
  }
  if (result.reportHtml) console.log(`  Report: ${result.reportHtml}`);
} finally {
  await server.close();
}
