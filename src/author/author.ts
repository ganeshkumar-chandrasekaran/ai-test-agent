/**
 * Step 0 (optional): AI test-case authoring.
 *
 *   config file + what the tester asks for ("test login with valid and wrong passwords…")
 *        │
 *        ├─ exploreApplication()   evidence from the real page (no AI)
 *        ├─ AI model writes test cases as JSON (or the offline fallback, no AI)
 *        ├─ the SAME validator as step 2 checks them; one retry with the errors
 *        └─ written as an Excel file in the normal format (+ "Review Notes" column)
 *
 * The person reviews/edits that Excel, then steps 1–9 run unchanged on it.
 */
import { z } from 'zod';
import ExcelJS from 'exceljs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { PROJECT_ROOT } from '../core/env.js';
import { buildSheet } from '../core/importer.js';
import { validateSheet } from '../core/validator.js';
import type { ImportResult } from '../core/types.js';
import { extractJson, type AiProvider } from '../ai/provider.js';
import type { LoadedConfig } from './config.js';
import { exploreApplication, observationsForPrompt, redact, type Observations } from './explore.js';

export const AuthoredCaseSchema = z.object({
  requirement_id: z.string().min(1),
  test_case_id: z.string().min(1),
  title: z.string().min(1),
  priority: z.enum(['High', 'Medium', 'Low']).default('Medium'),
  preconditions: z.array(z.string()).default([]),
  test_data: z.record(z.string(), z.string()).default({}),
  steps: z.array(z.string().min(1)).min(1),
  expected_results: z.array(z.string().min(1)).min(1),
  tags: z.array(z.string()).default([]),
  review_notes: z.string().default(''),
});
export type AuthoredCase = z.infer<typeof AuthoredCaseSchema>;
const AuthoredSetSchema = z.object({ test_cases: z.array(AuthoredCaseSchema).min(1) });

export const EXCEL_HEADERS = ['Requirement ID', 'Test Case ID', 'Title', 'URL', 'Priority', 'Preconditions', 'Test Data', 'Steps', 'Expected Result', 'Tags', 'Review Notes'];

const numbered = (xs: string[]) => (xs.length === 1 ? xs[0] : xs.map((x, i) => `${i + 1}. ${x}`).join('\n'));

export function toTable(cases: AuthoredCase[], startUrl: string): string[][] {
  return [
    EXCEL_HEADERS,
    ...cases.map((c) => [
      c.requirement_id,
      c.test_case_id,
      c.title,
      startUrl,
      c.priority,
      c.preconditions.join('\n'),
      Object.entries(c.test_data).map(([k, v]) => `${k}=${v}`).join('; '),
      c.steps.map((s, i) => `${i + 1}. ${s}`).join('\n'),
      numbered(c.expected_results),
      c.tags.join(', '),
      c.review_notes,
    ]),
  ];
}

/* --------------------------------- prompt --------------------------------- */

export function authorSystemPrompt(): string {
  return `You are a senior QA engineer. From a tester's request and evidence collected from the real application, write manual web test cases.
Return ONE JSON object: {"test_cases":[{"requirement_id","test_case_id","title","priority":"High|Medium|Low","preconditions":[string],"test_data":{"<key>":"<ENV_NAME>"},"steps":[string],"expected_results":[string],"tags":[string],"review_notes":string}]}

Rules (an automatic validator checks them; violations are sent back to you):
1. Cover what the request asks for, with positive and negative cases where they make sense. Do not exceed the maximum number of test cases.
2. Use only pages, fields, buttons, headings and messages listed in the evidence. Never invent UI.
3. Steps: one action per step, starting with Open, Enter, Click, Select or Tick. The first step opens the start page ("Open the login page"). Refer to fields and buttons by their visible label (e.g. "Click Login"). Put literal values in double quotes (Enter "Laptop" in the search box).
4. Secrets: NEVER write a username or password value. Use test_data with ONLY the names listed under "Available test data", e.g. {"username":"DEMOSHOP_USERNAME","password":"DEMOSHOP_PASSWORD"}, and write the steps as "Enter username", "Enter password". For a wrong-password test use the invalid_password name as the value of the "password" key.
5. Expected results must be checkable, in one of these forms:
   - <Heading text> heading is visible
   - Error message "<exact text>" is displayed
   - <Element label> shows "<exact text>"
   - URL contains "<path>"
   Quote exact texts ONLY when they appear in the evidence. If you need a text that was not observed, still write the case and explain in review_notes exactly what a person must confirm.
6. IDs: requirement_id "<REQ prefix>_<3 digits>", one per feature; test_case_id "<TC prefix>_<3 digits>", numbered from the start number. All test_case_ids unique.
7. review_notes: one short sentence on anything uncertain; empty string if nothing.
Reply with the JSON object only.`;
}

export function authorUserPrompt(loaded: LoadedConfig, request: string, obs: Observations, previous?: { json: string; problems: string[] }): string {
  const { config, refs } = loaded;
  const parts = [
    `Tester's request:\n${redact(request, loaded)}`,
    `Application: ${config.app_name}\nStart URL: ${config.start_url}`,
    `Available test data (names only): ${Object.entries(refs).map(([k, v]) => `${k} → ${v}`).join(', ') || '(none)'}`,
    `IDs: requirement prefix ${config.id_prefix.requirement}, test case prefix ${config.id_prefix.test_case}, start at ${config.id_prefix.start}. Maximum ${config.max_test_cases} test cases.`,
    `Evidence collected from the application:\n${observationsForPrompt(obs, loaded)}`,
  ];
  if (previous) parts.push(`Your previous answer was REJECTED:\n${previous.problems.map((p) => `- ${p}`).join('\n')}\nPrevious answer:\n${previous.json}\nReturn the complete corrected JSON.`);
  return parts.join('\n\n');
}

/* ------------------------------- validation ------------------------------- */

interface Checked {
  importResult: ImportResult;
  problems: string[];
}

function checkCases(cases: AuthoredCase[], loaded: LoadedConfig): Checked {
  const table = toTable(cases, loaded.config.start_url);
  const importResult = validateSheet(buildSheet('generated', 'TestCases', table));
  const problems = importResult.issues.filter((i) => i.severity === 'error').map((i) => `Row ${i.row}${i.test_case_id ? ` (${i.test_case_id})` : ''} ${i.field}: ${i.message}`);
  const allowed = new Set(Object.values(loaded.refs));
  const secrets = Object.values(loaded.values).filter((v) => v && v.length >= 3);
  cases.forEach((c) => {
    for (const [k, ref] of Object.entries(c.test_data)) if (!allowed.has(ref)) problems.push(`${c.test_case_id}: test data ${k}=${ref} is not one of the available names`);
    const text = JSON.stringify(c);
    if (secrets.some((s) => text.includes(s))) problems.push(`${c.test_case_id}: contains a secret value; use the test data names instead`);
  });
  if (cases.length > loaded.config.max_test_cases) problems.push(`${cases.length} test cases, maximum is ${loaded.config.max_test_cases}`);
  return { importResult, problems };
}

/* ---------------------------- offline fallback ---------------------------- */

/** No AI model: a basic, evidence-based set (the request text is not interpreted). */
export function offlineCases(loaded: LoadedConfig, obs: Observations): AuthoredCase[] {
  const { config, refs } = loaded;
  const req = (n: number) => `${config.id_prefix.requirement}_${String(config.id_prefix.start + n).padStart(3, '0')}`;
  let next = config.id_prefix.start;
  const tc = () => `${config.id_prefix.test_case}_${String(next++).padStart(3, '0')}`;
  const note = 'Generated without an AI model from what the exploration observed; the request text was not interpreted.';
  const cases: AuthoredCase[] = [];
  const form = obs.loginForm;
  const submit = form?.submit.text || 'Login';
  const startHeading = obs.start.headings[0]?.text;

  if (form && obs.afterLogin && refs.username && refs.password) {
    const landing = obs.afterLogin.headings[0]?.text;
    cases.push({
      requirement_id: req(0), test_case_id: tc(), title: 'Valid user can log in', priority: 'High', preconditions: ['Registered user exists'],
      test_data: { username: refs.username, password: refs.password },
      steps: ['Open the login page', 'Enter username', 'Enter password', `Click ${submit}`],
      expected_results: [landing ? `${landing} heading is visible` : `URL contains "${new URL(obs.afterLogin.url).pathname}"`],
      tags: ['login', 'smoke'], review_notes: note,
    });
  }
  if (form && obs.wrongPasswordMessages?.length && refs.username && refs.invalid_password) {
    cases.push({
      requirement_id: req(0), test_case_id: tc(), title: 'Login fails with a wrong password', priority: 'High', preconditions: ['Registered user exists'],
      test_data: { username: refs.username, password: refs.invalid_password },
      steps: ['Open the login page', 'Enter username', 'Enter password', `Click ${submit}`],
      expected_results: [`Error message "${obs.wrongPasswordMessages[0]}" is displayed`],
      tags: ['login', 'negative'], review_notes: note,
    });
  }
  if (form && obs.emptySubmitMessages?.length) {
    cases.push({
      requirement_id: req(1), test_case_id: tc(), title: 'Login requires username and password', priority: 'Medium', preconditions: [],
      test_data: {}, steps: ['Open the login page', `Click ${submit} without entering any details`],
      expected_results: [`Error message "${obs.emptySubmitMessages[0]}" is displayed`],
      tags: ['login', 'validation'], review_notes: note,
    });
  }
  if (!cases.length && startHeading) {
    cases.push({
      requirement_id: req(0), test_case_id: tc(), title: `${config.app_name} start page loads`, priority: 'Medium', preconditions: [],
      test_data: {}, steps: ['Open the start page'], expected_results: [`${startHeading} heading is visible`], tags: ['smoke'], review_notes: note,
    });
  }
  return cases.slice(0, config.max_test_cases);
}

/* --------------------------------- excel ---------------------------------- */

export async function writeTestCaseWorkbook(file: string, table: string[][], about: Record<string, string>): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const wb = new ExcelJS.Workbook();
  wb.creator = 'AI Test Agent – test-case authoring';
  const ws = wb.addWorksheet('TestCases');
  table.forEach((r) => ws.addRow(r));
  ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3A5F' } };
  [14, 13, 34, 34, 10, 26, 40, 50, 50, 18, 44].forEach((w, i) => (ws.getColumn(i + 1).width = w));
  ws.eachRow((row, n) => {
    if (n > 1) row.alignment = { wrapText: true, vertical: 'top' };
  });
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  const info = wb.addWorksheet('About');
  info.addRow(['Field', 'Value']).font = { bold: true };
  Object.entries(about).forEach(([k, v]) => info.addRow([k, v]));
  info.getColumn(1).width = 22;
  info.getColumn(2).width = 100;
  info.getColumn(2).alignment = { wrapText: true, vertical: 'top' };
  await wb.xlsx.writeFile(file);
}

/* ---------------------------------- main ---------------------------------- */

export interface AuthorOptions {
  loaded: LoadedConfig;
  request: string;
  /** null → offline fallback (no AI model) */
  ai: AiProvider | null;
  outFile?: string;
  maxAttempts?: number;
  onEvent?: (level: 'info' | 'warn' | 'error' | 'done', message: string) => void;
  /** pre-collected observations (tests) */
  observations?: Observations;
}

export interface AuthorResult {
  mode: 'ai' | 'offline';
  cases: AuthoredCase[];
  importResult: ImportResult;
  problems: string[];
  attempts: number;
  excelPath: string;
  observations: Observations;
}

export async function authorTestCases(opts: AuthorOptions): Promise<AuthorResult> {
  const { loaded, request } = opts;
  const emit = opts.onEvent ?? (() => undefined);
  const maxAttempts = opts.maxAttempts ?? 2;

  emit('info', `Exploring ${loaded.config.start_url} …`);
  const obs = opts.observations ?? (await exploreApplication(loaded, (m) => emit('info', m)));

  let cases: AuthoredCase[] = [];
  let checked: Checked = { importResult: { file: 'generated', totalRows: 0, validCases: [], issues: [] }, problems: [] };
  let attempts = 0;

  if (opts.ai) {
    let previous: { json: string; problems: string[] } | undefined;
    for (attempts = 1; attempts <= maxAttempts; attempts++) {
      emit('info', attempts === 1 ? `Asking ${opts.ai.name} (${opts.ai.model}) to write the test cases…` : `Returning ${previous!.problems.length} problem(s) to the model (attempt ${attempts})…`);
      const res = await opts.ai.complete({ system: authorSystemPrompt(), user: authorUserPrompt(loaded, request, obs, previous), purpose: `author:${loaded.config.app_name}#${attempts}`, maxTokens: 4000 });
      let json = res.text;
      try {
        const parsed = AuthoredSetSchema.parse(extractJson(res.text));
        json = JSON.stringify(parsed, null, 1);
        cases = parsed.test_cases;
        checked = checkCases(cases, loaded);
      } catch (e) {
        checked = { importResult: checked.importResult, problems: [`Reply is not valid JSON in the required shape: ${e instanceof Error ? e.message.slice(0, 300) : e}`] };
      }
      if (!checked.problems.length) break;
      previous = { json: json.slice(0, 12000), problems: checked.problems };
      emit('warn', `Validation found ${checked.problems.length} problem(s)`);
    }
    attempts = Math.min(attempts, maxAttempts);
  } else {
    emit('warn', 'No AI model configured: building a basic set from the exploration (the request text is not interpreted)');
    cases = offlineCases(loaded, obs);
    checked = checkCases(cases, loaded);
  }

  // Rows with errors are kept in the Excel (marked) so the person can fix them
  const table = toTable(cases, loaded.config.start_url);
  checked.importResult.issues
    .filter((i) => i.severity === 'error')
    .forEach((i) => {
      const row = table.at(i.row - 1);
      if (row) row[10] = `FIX BEFORE RUNNING: ${i.field} – ${i.message}${row[10] ? ` | ${row[10]}` : ''}`;
    });

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const excelPath = opts.outFile ?? path.join(PROJECT_ROOT, 'output', 'generated', `${loaded.config.app_name.replace(/[^\w-]+/g, '_')}_TestCases_${stamp}.xlsx`);
  await writeTestCaseWorkbook(excelPath, table, {
    'Generated at': new Date().toISOString(),
    Application: loaded.config.app_name,
    'Start URL': loaded.config.start_url,
    "Tester's request": redact(request, loaded),
    'Written by': opts.ai ? `${opts.ai.name} (${opts.ai.model}), ${attempts} attempt(s)` : 'offline fallback (no AI model)',
    'Exploration': obs.notes.map((n) => redact(n, loaded)).join('\n'),
    'Before running': 'Review every row, especially the Review Notes column. Secrets are names only; their values are in .env.',
  });
  emit(checked.problems.length ? 'warn' : 'done', `${cases.length} test case(s) written to ${excelPath}${checked.problems.length ? ` – ${checked.problems.length} problem(s) marked in Review Notes` : ''}`);

  return { mode: opts.ai ? 'ai' : 'offline', cases, importResult: checked.importResult, problems: checked.problems, attempts, excelPath, observations: obs };
}
