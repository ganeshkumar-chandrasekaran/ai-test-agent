/**
 * Renders evaluation results as Markdown (to paste into the dissertation) and HTML (charts).
 */
import type { ApproachMetrics, ScenarioInfo, TestRecord } from './metrics.js';

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const label = (m: ApproachMetrics) => (m.approach === 'manual' ? 'Manual automation' : `Agent (${m.approach.replace('agent:', '')})`);
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

export interface EvalMeta {
  generated_at: string;
  input_file: string;
  frameworks: string[];
  providers: string[];
  sample_effort: boolean;
  notes: string[];
}

function scenarioMatrix(records: TestRecord[], scenarios: ScenarioInfo[], metrics: ApproachMetrics[]) {
  return scenarios.map((s) => {
    const cells = metrics.map((m) => {
      const rs = records.filter((r) => r.scenario === s.name && r.approach === m.approach && r.framework === m.framework);
      if (!m.executed || !rs.length) return '–';
      const pass = rs.filter((r) => r.final === 'passed').length;
      if (s.kind === 'defect') {
        const target = rs.filter((r) => s.expectFailing.includes(r.test_case_id));
        const caught = target.some((r) => r.final === 'failed' || r.final === 'error');
        const healed = target.some((r) => r.repair_applied && r.final === 'passed');
        return `${caught ? 'detected' : 'MISSED'}${healed ? ' (false heal!)' : ''}`;
      }
      const repaired = rs.filter((r) => r.repair_applied && r.final === 'passed').length;
      return `${pass}/${rs.length} pass${repaired ? ` (${repaired} repaired)` : ''}`;
    });
    return { s, cells };
  });
}

export function renderMarkdown(meta: EvalMeta, metrics: ApproachMetrics[], scenarios: ScenarioInfo[], records: TestRecord[]): string {
  const ex = metrics.filter((m) => m.executed);
  const L: string[] = [];
  L.push(`# Evaluation results`, '', `Generated ${meta.generated_at} · input \`${meta.input_file}\` · frameworks: ${meta.frameworks.join(', ')} · agent planners: ${meta.providers.join(', ')}`, '');
  if (meta.sample_effort) L.push('> **Effort figures use SAMPLE rows from `evaluation/effort-log.csv`. Replace them with measured minutes before quoting them.**', '');
  meta.notes.forEach((n) => L.push(`> ${n}`));
  if (meta.notes.length) L.push('');

  L.push('## Table 1 – Scenarios', '', '| Scenario | Type | Description | Tests that must fail |', '|---|---|---|---|');
  scenarios.forEach((s) => L.push(`| ${s.name} | ${s.kind} | ${s.description} | ${s.expectFailing.join(', ') || '–'} |`));

  L.push('', '## Table 2 – Correctness, robustness and coverage', '');
  L.push('| Approach | Framework | Pass rate (correct app) | Requirement coverage | UI-change pass rate (before → after repair) | Defects detected (mutation score) | False heals | Repairs refused on defects | Review items |');
  L.push('|---|---|---|---|---|---|---|---|---|');
  ex.forEach((m) =>
    L.push(`| ${label(m)} | ${m.framework} | ${m.baseline_pass_rate}% | ${m.requirement_coverage}% | ${m.ui_change.pass_rate_initial}% → ${m.ui_change.pass_rate_final}% | ${m.defects.detected}/${m.defects.total} (${m.defects.mutation_score}%) | ${m.defects.false_heals} | ${m.approach === 'manual' ? '–' : m.defects.repairs_refused} | ${m.review_items_baseline} |`),
  );

  L.push('', '## Table 3 – Time, effort and AI cost', '');
  L.push('| Approach | Framework | Effort (min, from log) | Min per test | Scripts needing manual fix after UI changes | Generation time (agent) | Execution time (correct app) | AI calls / tokens per test | Code written by hand (LOC) |');
  L.push('|---|---|---|---|---|---|---|---|---|');
  ex.forEach((m) =>
    L.push(
      `| ${label(m)} | ${m.framework} | ${m.effort ? `${m.effort.minutes}${m.effort.sample_data ? ' (SAMPLE)' : ''}` : 'not logged'} | ${m.effort?.minutes_per_test ?? '–'} | ${m.ui_change.scripts_needing_fix} | ${m.agent ? secs(m.agent.generation_ms) : '–'} | ${secs(m.execution_ms_baseline)} | ${m.agent ? `${(m.agent.ai_calls / Math.max(1, m.agent.tests)).toFixed(2)} / ${Math.round(m.agent.ai_tokens / Math.max(1, m.agent.tests))}` : '–'} | ${m.manual_loc ?? 0} |`,
    ),
  );

  L.push('', '## Table 4 – Results per scenario', '');
  L.push(`| Scenario | Type | ${ex.map((m) => `${label(m)} · ${m.framework}`).join(' | ')} |`);
  L.push(`|---|---|${ex.map(() => '---').join('|')}|`);
  scenarioMatrix(records, scenarios, ex).forEach(({ s, cells }) => L.push(`| ${s.name} | ${s.kind} | ${cells.join(' | ')} |`));

  const agentReuse = ex.find((m) => m.agent?.reuse_rate !== null && m.agent?.reuse_rate !== undefined)?.agent?.reuse_rate;
  if (agentReuse !== undefined) L.push('', `Cross-framework reuse: ${agentReuse}% of test cases produced approved scripts for every selected framework from one common plan.`);

  const notRun = metrics.filter((m) => !m.executed);
  if (notRun.length) L.push('', `Not executed in this run (runner not installed): ${notRun.map((m) => `${label(m)} · ${m.framework}`).join(', ')}.`);

  L.push('', '## How to read these numbers', '',
    '- **Pass rate (correct app)**: share of tests that pass on the unchanged application. Below 100% means false failures.',
    '- **UI-change pass rate**: tests run against versions whose markup changed but whose behaviour is still correct. The agent may repair locators; manual scripts are not changed.',
    '- **Mutation score**: share of injected application defects that make at least one of the expected tests fail. Higher is better.',
    '- **False heals**: defects where an automatic repair made a test pass and so hid the defect. This must be 0.',
    '- **Repairs refused on defects**: failures on defective versions where the agent analysed a repair but rejected it for lack of evidence (correct behaviour).',
    '- **Effort**: minutes recorded in `evaluation/effort-log.csv` (writing/debugging/fixing for manual; preparing Excel and reviewing for the agent).',
  );
  return L.join('\n') + '\n';
}

/* ------------------------------ HTML + charts ------------------------------ */

interface Bar {
  group: string;
  series: string;
  value: number;
  slot: number;
  tip: string;
}

function barChart(title: string, subtitle: string, bars: Bar[], seriesNames: string[]): string {
  const groups = [...new Set(bars.map((b) => b.group))];
  const W = 640;
  const left = 190;
  const right = 56;
  const barH = 14;
  const gap = 2;
  const groupGap = 18;
  const plotW = W - left - right;
  const perGroup = seriesNames.length * (barH + gap) - gap;
  const H = groups.length * (perGroup + groupGap) + 30;
  const x = (v: number) => (v / 100) * plotW;
  let y = 8;
  const parts: string[] = [];
  for (const t of [0, 50, 100]) {
    parts.push(`<line x1="${left + x(t)}" x2="${left + x(t)}" y1="0" y2="${H - 22}" class="grid"/><text x="${left + x(t)}" y="${H - 6}" class="tick" text-anchor="middle">${t}%</text>`);
  }
  for (const g of groups) {
    parts.push(`<text x="${left - 10}" y="${y + perGroup / 2 + 4}" class="glabel" text-anchor="end">${esc(g)}</text>`);
    seriesNames.forEach((sName, i) => {
      const b = bars.find((bb) => bb.group === g && bb.series === sName);
      const by = y + i * (barH + gap);
      if (b) {
        const w = Math.max(2, x(b.value));
        parts.push(
          `<g class="mark"><title>${esc(b.tip)}</title><rect x="${left}" y="${by - 1}" width="${plotW}" height="${barH + 2}" fill="transparent"/>` +
            `<path d="M${left},${by} h${w - 4} a4,4 0 0 1 4,4 v${barH - 8} a4,4 0 0 1 -4,4 h-${w - 4} z" fill="var(--series-${b.slot})"/>` +
            `<text x="${left + w + 6}" y="${by + barH - 3}" class="val">${b.value}%</text></g>`,
        );
      }
    });
    y += perGroup + groupGap;
  }
  const legend = seriesNames.map((s, i) => `<span class="lg"><i style="background:var(--series-${i + 1})"></i>${esc(s)}</span>`).join('');
  return `<figure class="chart"><figcaption><b>${esc(title)}</b><span>${esc(subtitle)}</span></figcaption><div class="legend">${legend}</div>
<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}">${parts.join('')}</svg></figure>`;
}

export function renderHtml(meta: EvalMeta, metrics: ApproachMetrics[], scenarios: ScenarioInfo[], records: TestRecord[], markdown: string): string {
  const ex = metrics.filter((m) => m.executed);
  const seriesNames = [...new Set(ex.map((m) => `${label(m)} · ${m.framework}`))].slice(0, 3);
  const slotOf = (name: string) => seriesNames.indexOf(name) + 1;
  const mk = (group: string, value: (m: ApproachMetrics) => number, tip: (m: ApproachMetrics) => string): Bar[] =>
    ex
      .filter((m) => seriesNames.includes(`${label(m)} · ${m.framework}`))
      .map((m) => ({ group, series: `${label(m)} · ${m.framework}`, value: value(m), slot: slotOf(`${label(m)} · ${m.framework}`), tip: `${label(m)} · ${m.framework}: ${tip(m)}` }));

  const bars = [
    ...mk('Correct app – pass rate', (m) => m.baseline_pass_rate, (m) => `${m.baseline_pass_rate}% of tests pass`),
    ...mk('UI change – before repair', (m) => m.ui_change.pass_rate_initial, (m) => `${m.ui_change.pass_rate_initial}% pass before repair`),
    ...mk('UI change – after repair', (m) => m.ui_change.pass_rate_final, (m) => `${m.ui_change.pass_rate_final}% pass after repair (${m.ui_change.repairs_applied} repairs)`),
    ...mk('Defects detected', (m) => m.defects.mutation_score, (m) => `${m.defects.detected}/${m.defects.total} defects detected, ${m.defects.false_heals} false heals`),
    ...mk('Requirement coverage', (m) => m.requirement_coverage, (m) => `${m.requirement_coverage}% of requirements have a passing test`),
  ];

  const inline = (t: string) => esc(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`(.+?)`/g, '<code>$1</code>');
  const table = (md: string) => {
    // tiny markdown-table → HTML converter for the generated tables
    const lines = md.split('\n');
    const out: string[] = [];
    let inTable = false;
    for (const line of lines) {
      if (line.startsWith('|')) {
        const cells = line.split('|').slice(1, -1).map((c) => c.trim());
        if (cells.every((c) => /^-+$/.test(c))) continue;
        if (!inTable) {
          out.push('<table><thead><tr>' + cells.map((c) => `<th>${esc(c)}</th>`).join('') + '</tr></thead><tbody>');
          inTable = true;
        } else out.push('<tr>' + cells.map((c) => `<td class="${/MISSED|false heal!/.test(c) ? 'bad' : ''}">${esc(c)}</td>`).join('') + '</tr>');
      } else {
        if (inTable) {
          out.push('</tbody></table>');
          inTable = false;
        }
        if (line.startsWith('# ')) continue;
        if (line.startsWith('## ')) out.push(`<h2>${esc(line.slice(3))}</h2>`);
        else if (line.startsWith('> ')) out.push(`<p class="note">${inline(line.slice(2))}</p>`);
        else if (line.startsWith('- ')) out.push(`<p class="li">${inline(line.slice(2))}</p>`);
        else if (line.trim()) out.push(`<p>${esc(line).replace(/`(.+?)`/g, '<code>$1</code>')}</p>`);
      }
    }
    if (inTable) out.push('</tbody></table>');
    return out.join('\n');
  };

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>AI Test Agent – Evaluation</title>
<style>
.viz-root{color-scheme:light;--surface-1:#ffffff;--page:#f5f6f8;--text-primary:#191919;--text-secondary:#666666;--grid:#e6e6e6;--line:#e3e6ec;
  --series-1:#257de0;--series-2:#f47230;--series-3:#00b894;--bad:#b42318;--note:#fff4dc}
@media (prefers-color-scheme: dark){:root:where(:not([data-theme="light"])) .viz-root{color-scheme:dark;--surface-1:#191919;--page:#111;--text-primary:#efefef;--text-secondary:#9c9c9c;--grid:#333;--line:#2c2c2c;
  --series-1:#338ced;--series-2:#e76624;--series-3:#00a888;--bad:#ff8a80;--note:#3a2e12}}
body{margin:0}.viz-root{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:var(--page);color:var(--text-primary);padding:24px 32px;min-height:100vh}
h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:28px 0 10px}p{color:var(--text-secondary);margin:4px 0}
.charts{display:grid;grid-template-columns:minmax(0,720px);gap:16px}
.chart{background:var(--surface-1);border:1px solid var(--line);border-radius:10px;padding:14px 16px;margin:0}
.chart figcaption{display:flex;flex-direction:column;margin-bottom:6px}.chart figcaption span{font-size:12.5px;color:var(--text-secondary)}
.legend{display:flex;gap:16px;flex-wrap:wrap;font-size:12.5px;margin:6px 0 4px}.lg i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:6px;vertical-align:-1px}
svg{width:100%;height:auto}.grid{stroke:var(--grid);stroke-width:1}.tick{font-size:11px;fill:var(--text-secondary)}
.glabel{font-size:12px;fill:var(--text-primary)}.val{font-size:11.5px;fill:var(--text-primary)}.mark:hover path{opacity:.85}
table{border-collapse:collapse;background:var(--surface-1);font-size:12.5px;width:100%;border:1px solid var(--line)}
th,td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line);vertical-align:top}th{color:var(--text-secondary);font-weight:600}
td.bad{color:var(--bad);font-weight:600}.note{background:var(--note);color:var(--text-primary);padding:8px 10px;border-radius:6px}.li{margin-left:8px}
code{font-size:12px}
</style></head><body><div class="viz-root">
<h1>AI Test Agent – Evaluation</h1>
<h2>Summary charts</h2>
<div class="charts">${barChart('Agent vs manual automation', 'Higher is better for every row · hover a bar for details · tables below hold all values', bars, seriesNames)}</div>
${table(markdown)}
</div></body></html>`;
}
