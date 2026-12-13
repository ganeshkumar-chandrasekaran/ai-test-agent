/**
 * Multi-page planning (completes the prototype's known limitation).
 *
 * The start page alone does not show elements that appear only after
 * navigation (e.g. the Logout link after login). Exploration loop:
 *
 *   1. plan with everything observed so far
 *   2. find the first action whose locator was NOT observed
 *   3. replay the (observed) actions before it in a real browser
 *   4. inspect the page reached, merge it into the snapshot, plan again
 *
 * Stops when every action is observed, nothing new is found, or after maxPages.
 * The browser replay uses secrets from .env locally; the model only ever sees
 * element lists.
 */
import type { PageSnapshot, TestCase, TestPlan } from '../core/types.js';
import { inspectBeforeAction } from '../repair/repairer.js';
import { verifyPlan, type Planner, type PlanVerification } from './planner.js';

/** Union of several page snapshots; each element remembers the page it came from. */
export function mergeSnapshots(base: PageSnapshot, extra: PageSnapshot): PageSnapshot {
  const pagePath = (u: string) => {
    try {
      return new URL(u).pathname;
    } catch {
      return u;
    }
  };
  const tag = (s: PageSnapshot) => s.elements.map((e) => ({ ...e, page: e.page ?? pagePath(s.url) }));
  const seen = new Set<string>();
  const elements = [...tag(base), ...tag(extra)].filter((e) => {
    const key = `${e.page}|${e.selector}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const headings = [...base.headings, ...extra.headings].filter((h, i, all) => all.findIndex((x) => x.text === h.text && x.level === h.level) === i);
  return { url: base.url, title: base.title, captured_at: new Date().toISOString(), elements, headings, pages: [...new Set([...(base.pages ?? [base.url]), extra.url])] };
}

export interface ExploredPlan extends PlanVerification {
  snapshot: PageSnapshot;
  pagesInspected: string[];
}

export async function planWithExploration(
  tc: TestCase,
  start: PageSnapshot,
  planner: Planner,
  env: Record<string, string>,
  maxPages = 3,
): Promise<ExploredPlan> {
  let snapshot = start;
  let v: PlanVerification = verifyPlan(tc, snapshot, await planner.plan(tc, snapshot));

  for (let round = 1; round < maxPages; round++) {
    const idx = v.plan.actions.findIndex((a) => a.type !== 'navigate' && !a.observed);
    if (idx <= 0) break;
    let next: PageSnapshot;
    try {
      next = await inspectBeforeAction(v.plan, idx, env);
    } catch {
      break; // earlier steps could not be replayed – leave it to human review
    }
    const before = new Set(snapshot.elements.map((e) => e.selector));
    if (next.elements.every((e) => before.has(e.selector))) break; // nothing new found
    snapshot = mergeSnapshots(snapshot, next);
    v = verifyPlan(tc, snapshot, await planner.plan(tc, snapshot));
  }
  return { ...v, snapshot, pagesInspected: snapshot.pages ?? [snapshot.url] };
}

export type { TestPlan };
