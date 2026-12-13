/**
 * End-to-end check of option C with a simulated model (real browser, no API key):
 *   AI writes a script → step 6 rejects attempt 1 → feedback retry → approved
 *   → site gets a UI change → run fails → repair swaps the selector inside the AI code → passes.
 * Run: npm run test:e2e   (needs: npm run setup:browsers)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startDemoServer } from '../../src/demo/server.js';
import { runPipeline } from '../../src/pipeline.js';
import { RuleBasedPlanner, type Planner, type ScriptRequest } from '../../src/ai/planner.js';
import { extractCode } from '../../src/generate/aiCodegen.js';
import { AI_STYLE_TC001 } from '../ai-generation.test.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('AI-written script: feedback retry, then repair after a UI change', { timeout: 180000 }, async () => {
  const rules = new RuleBasedPlanner();
  const requests: ScriptRequest[] = [];
  const simulatedModel: Planner = {
    name: 'simulated-model',
    plan: (tc, snap) => rules.plan(tc, snap),
    suggestRepair: (ctx) => rules.suggestRepair(ctx),
    reviewScript: async () => ({ matches_intent: true, notes: '' }),
    async generateScript(req) {
      requests.push(req);
      const good = extractCode(AI_STYLE_TC001);
      // attempt 1: the "model" checks the Login button instead of the Dashboard heading
      return req.previousCode ? good : good.replace("page.getByRole('heading', { name: 'Dashboard', exact: true })", 'loginButton');
    },
  };

  const site = await startDemoServer(4173, 'v1');
  try {
    const r = await runPipeline({
      input: path.join(root, 'sample-data/testcases/Login_TestCases.xlsx'),
      only: ['TC_001'],
      frameworks: ['playwright'],
      planner: simulatedModel,
      generation: 'ai',
      runLabel: 'e2e-ai-generation',
      beforeRun: () => site.setVersion('ui-login-renamed'),
    });
    const o = r.outcomes[0];
    assert.equal(requests.length, 2, 'one feedback retry');
    assert.match(requests[1].findings!.join(' '), /does not come from expected result|Expected value "Dashboard"/);
    assert.equal(o.generated_by, 'ai');
    assert.equal(o.generation_attempts, 2);
    assert.equal(o.check.approved, true);
    assert.equal(o.initial?.status, 'failed');
    assert.equal(o.repairs[0].new_selector, '#signInBtn');
    assert.equal(o.final?.status, 'passed');
    const repaired = await readFile(path.join(r.runDir, '04-scripts/playwright/TC_001.repaired.spec.ts'), 'utf8');
    assert.match(repaired, /const loginButton = page\.locator\('#signInBtn'\);/, 'AI code kept, only the selector swapped');
  } finally {
    await site.close();
  }
});
