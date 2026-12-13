/**
 * Step 9 of the pipeline: requirement traceability matrix (RTM) + metrics.
 *
 *   REQ_001 -> TC_001 -> script -> initial result -> repairs -> final result
 *
 * Metrics are calculated by normal code (not AI), matching slide 8:
 * pass rate before/after repair, repair success, coverage, traceability,
 * time per stage and AI usage per test.
 */
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Framework, GenerationMode, ImportResult, TestCase, TestOutcome } from '../core/types.js';
import type { UsageLog } from '../ai/provider.js';

export interface FrameworkMetrics {
  framework: Framework;
  total: number;
  executed: number;
  passed_initial: number;
  passed_final: number;
  pass_rate_initial: number;
  pass_rate_final: number;
  eligible_for_repair: number;
  repaired: number;
  repair_success_rate: number;
  needs_review: number;
  skipped: number;
  run_time_ms: number;
}

export interface RunSummary {
  generated_at: string;
  input_file: string;
  planner: string;
  generation_mode: GenerationMode;
  rows_read: number;
  valid_test_cases: number;
  validation_errors: number;
  validation_warnings: number;
  requirements_total: number;
  requirements_covered_passing: number;
  requirement_coverage: number;
  traceability_complete: number;
  frameworks: FrameworkMetrics[];
  ai: { calls: number; input_tokens: number; output_tokens: number; latency_ms: number; calls_per_test: number; estimated_cost_usd: number | null };
  stage_times_ms: Record<string, number>;
}

export interface ReportInput {
  runDir: string;
  reportDir: string;
  importResult: ImportResult;
  cases: TestCase[];
  outcomes: TestOutcome[];
  usage: UsageLog;
  planner: string;
  timings: Record<string, number>;
  frameworks: Framework[];
  generation: GenerationMode;
}

const pct = (n: number, d: number) => (d === 0 ? 0 : Math.round((n / d) * 1000) / 10);
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const csv = (v: unknown) => {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function summarise(input: ReportInput): RunSummary {
  const { importResult, cases, outcomes, usage } = input;
  const frameworks = input.frameworks.map((fw): FrameworkMetrics => {
    const os = outcomes.filter((o) => o.framework === fw);
    const executed = os.filter((o) => o.initial && o.initial.status !== 'skipped');
    const eligible = os.filter((o) => o.repairs.length > 0);
    const repaired = eligible.filter((o) => o.final?.status === 'passed');
    return {
      framework: fw,
      total: os.length,
      executed: executed.length,
      passed_initial: executed.filter((o) => o.initial?.status === 'passed').length,
      passed_final: executed.filter((o) => o.final?.status === 'passed').length,
      pass_rate_initial: pct(executed.filter((o) => o.initial?.status === 'passed').length, executed.length),
      pass_rate_final: pct(executed.filter((o) => o.final?.status === 'passed').length, executed.length),
      eligible_for_repair: eligible.length,
      repaired: repaired.length,
      repair_success_rate: pct(repaired.length, eligible.length),
      needs_review: os.filter((o) => o.needs_human_review).length,
      skipped: os.filter((o) => o.initial?.status === 'skipped').length,
      run_time_ms: input.timings[`run:${fw}`] ?? 0,
    };
  });

  const reqs = new Set(importResult.validCases.map((c) => c.requirement_id));
  const coveredReqs = new Set(outcomes.filter((o) => o.final?.status === 'passed').map((o) => o.requirement_id));
  const traced = outcomes.filter((o) => o.requirement_id && o.test_case_id && o.script_path && o.final).length;
  const t = usage.totals();
  const inCost = Number(process.env.AI_COST_PER_1K_INPUT_TOKENS);
  const outCost = Number(process.env.AI_COST_PER_1K_OUTPUT_TOKENS);
  const cost = Number.isFinite(inCost) && Number.isFinite(outCost) && (inCost || outCost) ? (t.inputTokens / 1000) * inCost + (t.outputTokens / 1000) * outCost : null;

  return {
    generated_at: new Date().toISOString(),
    input_file: path.basename(importResult.file),
    planner: input.planner,
    generation_mode: input.generation,
    rows_read: importResult.totalRows,
    valid_test_cases: importResult.validCases.length,
    validation_errors: importResult.issues.filter((i) => i.severity === 'error').length,
    validation_warnings: importResult.issues.filter((i) => i.severity === 'warning').length,
    requirements_total: reqs.size,
    requirements_covered_passing: coveredReqs.size,
    requirement_coverage: pct(coveredReqs.size, reqs.size),
    traceability_complete: pct(traced, outcomes.length),
    frameworks,
    ai: {
      calls: t.calls,
      input_tokens: t.inputTokens,
      output_tokens: t.outputTokens,
      latency_ms: t.latencyMs,
      calls_per_test: cases.length ? Math.round((t.calls / cases.length) * 100) / 100 : 0,
      estimated_cost_usd: cost === null ? null : Math.round(cost * 10000) / 10000,
    },
    stage_times_ms: input.timings,
  };
}

function statusBadge(s: string | undefined) {
  const cls = s === 'passed' ? 'ok' : s === 'skipped' ? 'skip' : s ? 'bad' : 'skip';
  return `<span class="badge ${cls}">${esc(s ?? 'not run')}</span>`;
}

function renderHtml(summary: RunSummary, input: ReportInput): string {
  const rows = input.outcomes
    .slice()
    .sort((a, b) => a.requirement_id.localeCompare(b.requirement_id) || a.test_case_id.localeCompare(b.test_case_id) || a.framework.localeCompare(b.framework))
    .map((o) => {
      const repairs = o.repairs.length
        ? o.repairs.map((r) => `#${r.attempt} <code>${esc(r.old_selector)}</code> → <code>${esc(r.new_selector ?? '–')}</code> (conf ${r.confidence.toFixed(2)}, ${esc(r.result_status ?? 'not applied')})<br><small>${esc(r.rationale)}</small>`).join('<br>')
        : '–';
      const err = o.final && o.final.status !== 'passed' && o.final.error ? `<details><summary>error</summary><pre>${esc(o.final.error.slice(0, 1500))}</pre></details>` : '';
      return `<tr>
        <td>${esc(o.requirement_id)}</td><td>${esc(o.test_case_id)}<br><small>${esc(o.title)}</small></td><td>${esc(o.framework)}</td>
        <td><code>${esc(o.script_path)}</code><br><small>${o.generated_by === 'ai' ? `AI-written (attempt ${o.generation_attempts})` : 'template'}</small><br>${o.check.approved ? '<span class="badge ok">checks ok</span>' : '<span class="badge bad">rejected</span>'}</td>
        <td>${statusBadge(o.initial?.status)}</td><td>${repairs}</td><td>${statusBadge(o.final?.status)}${err}</td>
        <td>${o.final?.duration_ms ?? 0} ms</td>
        <td>${o.needs_human_review ? `<span class="badge warn">review</span><br><small>${esc(o.review_reason)}</small>` : '–'}</td></tr>`;
    })
    .join('\n');

  const fwCards = summary.frameworks
    .map(
      (f) => `<div class="card"><h3>${esc(f.framework)}</h3>
      <div class="kv"><span>Pass rate before repair</span><b>${f.pass_rate_initial}%</b></div>
      <div class="kv"><span>Pass rate after repair</span><b>${f.pass_rate_final}%</b></div>
      <div class="kv"><span>Repairs successful</span><b>${f.repaired}/${f.eligible_for_repair}</b></div>
      <div class="kv"><span>Needs human review</span><b>${f.needs_review}</b></div>
      <div class="kv"><span>Executed / skipped</span><b>${f.executed} / ${f.skipped}</b></div></div>`,
    )
    .join('');

  const issues = input.importResult.issues
    .map((i) => `<tr><td>${i.row}</td><td>${esc(i.test_case_id ?? '')}</td><td><span class="badge ${i.severity === 'error' ? 'bad' : 'warn'}">${i.severity}</span></td><td>${esc(i.field)}</td><td>${esc(i.message)}</td></tr>`)
    .join('');

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>AI Test Agent – Run report</title>
<style>
body{font-family:system-ui,-apple-system,Segoe UI,sans-serif;margin:0;background:#f5f6f8;color:#1b2230}
header{background:#1f3a5f;color:#fff;padding:20px 32px}header h1{margin:0;font-size:22px}header p{margin:4px 0 0;opacity:.85}
main{padding:24px 32px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:16px;margin-bottom:24px}
.card{background:#fff;border-radius:8px;padding:16px;box-shadow:0 1px 3px rgba(0,0,0,.08)}.card h3{margin:0 0 8px;font-size:15px;text-transform:capitalize}
.kv{display:flex;justify-content:space-between;padding:3px 0;font-size:14px}.big{font-size:28px;font-weight:700}
table{width:100%;border-collapse:collapse;background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,.08);font-size:13px;margin-bottom:24px}
th,td{padding:8px 10px;border-bottom:1px solid #eceef2;text-align:left;vertical-align:top}th{background:#eef1f6}
.badge{display:inline-block;padding:2px 8px;border-radius:10px;font-size:12px;font-weight:600}.ok{background:#dcf5e3;color:#14602f}
.bad{background:#fde2e1;color:#912018}.warn{background:#fff1d6;color:#7a4b00}.skip{background:#eceef2;color:#4a5263}
code{font-size:12px}pre{white-space:pre-wrap;font-size:11px;max-width:420px}h2{font-size:17px}small{color:#5b6475}
</style></head><body>
<header><h1>AI Test Agent – Run report</h1><p>${esc(summary.input_file)} · planner: ${esc(summary.planner)} · scripts written by: ${summary.generation_mode === 'ai' ? 'AI model' : 'templates'} · ${esc(summary.generated_at)}</p></header>
<main>
<div class="grid">
  <div class="card"><h3>Test cases</h3><div class="big">${summary.valid_test_cases}/${summary.rows_read}</div><small>valid rows (${summary.validation_errors} errors, ${summary.validation_warnings} warnings)</small></div>
  <div class="card"><h3>Requirement coverage</h3><div class="big">${summary.requirement_coverage}%</div><small>${summary.requirements_covered_passing} of ${summary.requirements_total} requirements have a passing test</small></div>
  <div class="card"><h3>Traceability</h3><div class="big">${summary.traceability_complete}%</div><small>REQ → TC → script → result links complete</small></div>
  <div class="card"><h3>AI usage</h3><div class="big">${summary.ai.calls}</div><small>calls · ${summary.ai.input_tokens + summary.ai.output_tokens} tokens · ${summary.ai.calls_per_test} calls/test${summary.ai.estimated_cost_usd !== null ? ` · ~$${summary.ai.estimated_cost_usd}` : ''}</small></div>
  ${fwCards}
</div>
<h2>Requirement traceability matrix</h2>
<table><thead><tr><th>Requirement</th><th>Test case</th><th>Framework</th><th>Script</th><th>Initial</th><th>Repair history</th><th>Final</th><th>Duration</th><th>Review</th></tr></thead><tbody>${rows || '<tr><td colspan="9">No tests were run</td></tr>'}</tbody></table>
<h2>Import validation</h2>
<table><thead><tr><th>Row</th><th>Test case</th><th>Severity</th><th>Field</th><th>Message</th></tr></thead><tbody>${issues || '<tr><td colspan="5">No issues</td></tr>'}</tbody></table>
<h2>Stage times</h2>
<table><tbody>${Object.entries(summary.stage_times_ms).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${v} ms</td></tr>`).join('')}</tbody></table>
<p><small>Metrics are calculated by deterministic code. This is a prototype run on the supplied sample data.</small></p>
</main></body></html>`;
}

export async function writeReports(input: ReportInput): Promise<{ summary: RunSummary; htmlPath: string }> {
  const summary = summarise(input);
  const rtm = input.outcomes.map((o) => ({
    requirement_id: o.requirement_id,
    test_case_id: o.test_case_id,
    title: o.title,
    framework: o.framework,
    script: o.script_path,
    generated_by: o.generated_by,
    generation_attempts: o.generation_attempts,
    checks_approved: o.check.approved,
    initial_status: o.initial?.status ?? 'not run',
    repair_attempts: o.repairs.length,
    repairs: o.repairs,
    final_status: o.final?.status ?? 'not run',
    duration_ms: o.final?.duration_ms ?? 0,
    evidence: o.final?.evidence ?? [],
    needs_human_review: o.needs_human_review,
    review_reason: o.review_reason ?? '',
  }));
  await writeFile(path.join(input.reportDir, 'summary.json'), JSON.stringify(summary, null, 2));
  await writeFile(path.join(input.reportDir, 'rtm.json'), JSON.stringify(rtm, null, 2));
  const cols = ['requirement_id', 'test_case_id', 'title', 'framework', 'script', 'generated_by', 'generation_attempts', 'checks_approved', 'initial_status', 'repair_attempts', 'final_status', 'duration_ms', 'needs_human_review', 'review_reason'] as const;
  await writeFile(path.join(input.reportDir, 'rtm.csv'), [cols.join(','), ...rtm.map((r) => cols.map((c) => csv(r[c])).join(','))].join('\n') + '\n');
  await writeFile(path.join(input.reportDir, 'ai-usage.json'), JSON.stringify(input.usage.entries, null, 2));
  const htmlPath = path.join(input.reportDir, 'report.html');
  await writeFile(htmlPath, renderHtml(summary, input));
  return { summary, htmlPath };
}
