/**
 * Evaluation metrics (slide 8) – calculated by deterministic code.
 *
 *   Correctness   – baseline pass rate on the correct app (no false failures)
 *                   + mutation score: share of injected defects detected
 *   Safety        – false heals: a repair made a test pass on a defective app
 *   Robustness    – pass rate on UI-change scenarios before / after repair
 *   Coverage      – requirements with a passing test on the correct app
 *   Time / effort – measured agent time; manual + review minutes from the effort log
 *   Reuse         – one plan → scripts approved for every framework
 *   AI cost       – calls / tokens per test
 */
import { readFile } from 'node:fs/promises';
import { parse as parseCsv } from 'csv-parse/sync';
import type { Framework, RunStatus } from '../core/types.js';
import type { VariantKind } from '../demo/variants.js';

export interface TestRecord {
  approach: string; // "manual" | "agent:<provider>"
  framework: Framework;
  scenario: string;
  kind: VariantKind;
  test_case_id: string;
  requirement_id: string;
  initial: RunStatus | 'not run';
  final: RunStatus | 'not run';
  repair_attempts: number;
  repair_applied: boolean;
  needs_review: boolean;
  duration_ms: number;
  review_reason?: string;
}

export interface ScenarioInfo {
  name: string;
  kind: VariantKind;
  description: string;
  expectFailing: string[];
}

export interface EffortRow {
  approach: string;
  test_case_id: string;
  activity: string;
  minutes: number;
  engineer: string;
  date: string;
  notes: string;
}

export interface AgentRunInfo {
  approach: string;
  generation_ms: number;
  ai_calls: number;
  ai_tokens: number;
  tests: number;
  review_items: number;
  reuse_rate: number | null;
  generated_loc: number;
}

export interface ApproachMetrics {
  approach: string;
  framework: Framework;
  executed: boolean;
  tests: number;
  baseline_pass_rate: number;
  requirement_coverage: number;
  ui_change: { runs: number; pass_rate_initial: number; pass_rate_final: number; scripts_needing_fix: number; repairs_applied: number };
  defects: { total: number; detected: number; mutation_score: number; false_heals: number; repairs_refused: number; missed: string[]; false_heal_scenarios: string[] };
  review_items_baseline: number;
  execution_ms_baseline: number;
  effort: { minutes: number; minutes_per_test: number; sample_data: boolean; by_activity: Record<string, number> } | null;
  agent?: AgentRunInfo;
  manual_loc?: number;
}

const pct = (n: number, d: number) => (d === 0 ? 0 : Math.round((n / d) * 1000) / 10);
const passed = (s: TestRecord['final']) => s === 'passed';

export async function readEffortLog(file: string): Promise<EffortRow[]> {
  const text = await readFile(file, 'utf8').catch(() => '');
  if (!text.trim()) return [];
  const rows: Record<string, string>[] = parseCsv(text, { columns: true, skip_empty_lines: true, trim: true });
  return rows.map((r) => ({
    approach: r.approach,
    test_case_id: r.test_case_id,
    activity: r.activity,
    minutes: Number(r.minutes) || 0,
    engineer: r.engineer ?? '',
    date: r.date ?? '',
    notes: r.notes ?? '',
  }));
}

export function computeMetrics(
  records: TestRecord[],
  scenarios: ScenarioInfo[],
  effort: EffortRow[],
  agentInfo: AgentRunInfo[],
  manualLoc: number,
): ApproachMetrics[] {
  const groups = new Map<string, TestRecord[]>();
  for (const r of records) {
    const key = `${r.approach}|${r.framework}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }

  const out: ApproachMetrics[] = [];
  for (const [key, rs] of groups) {
    const [approach, framework] = key.split('|') as [string, Framework];
    const executed = rs.some((r) => r.final !== 'skipped' && r.final !== 'not run');
    const base = rs.filter((r) => r.kind === 'baseline');
    const ui = rs.filter((r) => r.kind === 'ui-change');
    const reqs = new Set(base.map((r) => r.requirement_id));
    const coveredReqs = new Set(base.filter((r) => passed(r.final)).map((r) => r.requirement_id));

    const defectScenarios = scenarios.filter((s) => s.kind === 'defect');
    const detected: string[] = [];
    const missed: string[] = [];
    const falseHeals: string[] = [];
    for (const s of defectScenarios) {
      const target = rs.filter((r) => r.scenario === s.name && s.expectFailing.includes(r.test_case_id));
      if (!target.length) continue; // test case not part of this run
      if (target.some((r) => r.final === 'failed' || r.final === 'error')) detected.push(s.name);
      else missed.push(s.name);
      if (target.some((r) => r.repair_applied && passed(r.final))) falseHeals.push(s.name);
    }

    const approachEffort = effort.filter((e) => e.approach === approach);
    const minutes = approachEffort.reduce((t, e) => t + e.minutes, 0);
    const byActivity: Record<string, number> = {};
    approachEffort.forEach((e) => (byActivity[e.activity] = (byActivity[e.activity] ?? 0) + e.minutes));
    const testsCount = new Set(base.map((r) => r.test_case_id)).size;

    out.push({
      approach,
      framework,
      executed,
      tests: testsCount,
      baseline_pass_rate: pct(base.filter((r) => passed(r.final)).length, base.length),
      requirement_coverage: pct(coveredReqs.size, reqs.size),
      ui_change: {
        runs: ui.length,
        pass_rate_initial: pct(ui.filter((r) => passed(r.initial)).length, ui.length),
        pass_rate_final: pct(ui.filter((r) => passed(r.final)).length, ui.length),
        scripts_needing_fix: ui.filter((r) => !passed(r.final)).length,
        repairs_applied: ui.filter((r) => r.repair_applied).length,
      },
      defects: {
        total: detected.length + missed.length,
        detected: detected.length,
        mutation_score: pct(detected.length, detected.length + missed.length),
        false_heals: falseHeals.length,
        repairs_refused: rs.filter((r) => r.kind === 'defect' && r.repair_attempts > 0 && !r.repair_applied).length,
        missed,
        false_heal_scenarios: falseHeals,
      },
      review_items_baseline: base.filter((r) => r.needs_review).length,
      execution_ms_baseline: base.reduce((t, r) => t + r.duration_ms, 0),
      effort: approachEffort.length
        ? {
            minutes,
            minutes_per_test: testsCount ? Math.round((minutes / testsCount) * 10) / 10 : 0,
            sample_data: approachEffort.some((e) => /sample/i.test(e.notes) || /sample/i.test(e.engineer)),
            by_activity: byActivity,
          }
        : null,
      agent: agentInfo.find((a) => a.approach === approach),
      manual_loc: approach === 'manual' ? manualLoc : undefined,
    });
  }
  return out.sort((a, b) => a.framework.localeCompare(b.framework) || a.approach.localeCompare(b.approach));
}

/** Non-blank, non-comment lines – size of hand-written code. */
export function countLoc(code: string): number {
  return code.split('\n').filter((l) => l.trim() && !l.trim().startsWith('//') && !l.trim().startsWith('/*') && !l.trim().startsWith('*')).length;
}
