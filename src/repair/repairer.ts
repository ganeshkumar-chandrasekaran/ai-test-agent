/**
 * Step 8 of the pipeline: failure analysis and *controlled* self-healing.
 *
 * Rules (slide 7):
 *  - Only script problems backed by evidence are fixed (a locator that is no
 *    longer on the page, with a matching replacement that IS on the page).
 *  - Assertion failures are never "fixed": they may be real application
 *    defects, so they go to human review.
 *  - Expected results / assertions are never changed by a repair.
 *  - A limited number of attempts (default 2).
 *  - Every attempt is recorded for the report.
 */
import { chromium } from 'playwright-core';
import type { FailureCategory, PageSnapshot, PlanAction, RunResult, TestPlan } from '../core/types.js';
import { snapshotFromPage } from '../core/inspector.js';

export interface Classified {
  category: FailureCategory;
  /** selector the runner was waiting for, if any */
  selector?: string;
  reason: string;
}

/** Decide what kind of failure this is from the runner's error message. */
export function classifyFailure(result: RunResult): Classified {
  const msg = result.error ?? '';
  if (/ERR_CONNECTION_REFUSED|ECONNREFUSED|net::ERR_|Missing environment variable|cy\.visit\(\) failed/i.test(msg)) {
    return { category: 'environment', reason: 'The application or test data was not available' };
  }
  const isAssertion = /expect\(.*\)\.(toBeVisible|toHaveText|toContainText|toHaveURL)|AssertionError|expected .* to (equal|include|be visible)|Timed out .* waiting for expect/i.test(msg);
  // Playwright action:   locator.click: Timeout 4000ms exceeded ... waiting for locator('#loginBtn')
  const pwAction = msg.match(/locator\.(click|fill|selectOption|check|press):.*?(?:\n|.)*?waiting for locator\((['"])(.+?)\2\)/);
  if (pwAction && !isAssertion) return { category: 'locator_not_found', selector: pwAction[3], reason: `Element ${pwAction[3]} was not found for ${pwAction[1]}()` };
  // Cypress action:      Expected to find element: `#loginBtn`, but never found it.
  const cy = msg.match(/Expected to find element: [`'"](.+?)[`'"], but never found it/);
  if (cy && !/cy\.contains|\.should/.test(msg.split('\n')[0] ?? '')) return { category: 'locator_not_found', selector: cy[1], reason: `Element ${cy[1]} was not found` };
  if (isAssertion) return { category: 'assertion_failed', reason: 'The expected result was not met – possible application defect' };
  if (/Timeout|timed out/i.test(msg)) return { category: 'timeout', reason: 'The test timed out' };
  return { category: 'unknown', reason: 'The failure could not be classified' };
}

/** Find the plan action that uses the selector the runner could not find. */
export function findFailedAction(plan: TestPlan, selector: string | undefined): { action: PlanAction; index: number } | undefined {
  if (!selector) return undefined;
  const index = plan.actions.findIndex((a) => a.selector === selector);
  return index >= 0 ? { action: plan.actions[index], index } : undefined;
}

/**
 * Replays the plan's actions *before* the failing one in a fresh browser, then
 * inspects the page. The AI therefore sees the real page state at the moment of
 * failure (e.g. after login), not just the start page – evidence for the repair.
 * Secret values are only typed into the browser; they never reach the model.
 */
export async function inspectBeforeAction(plan: TestPlan, failingIndex: number, env: Record<string, string>): Promise<PageSnapshot> {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    for (const a of plan.actions.slice(0, failingIndex)) {
      const value = a.value?.ref ? env[a.value.ref] ?? '' : a.value?.literal ?? '';
      const loc = a.selector ? page.locator(a.selector) : undefined;
      if (a.type === 'navigate') await page.goto(a.url ?? plan.base_url);
      else if (a.type === 'fill') await loc!.fill(value, { timeout: 4000 });
      else if (a.type === 'click') await loc!.click({ timeout: 4000 });
      else if (a.type === 'select') await loc!.selectOption(value, { timeout: 4000 });
      else if (a.type === 'check') await loc!.check({ timeout: 4000 });
      else if (a.type === 'press') await loc!.press(value || 'Enter', { timeout: 4000 });
    }
    return await snapshotFromPage(page);
  } finally {
    await browser.close();
  }
}
