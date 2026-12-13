/**
 * Step 2 of the pipeline (no AI): check every row and convert valid rows
 * into the common JSON test-case format.
 *
 * Rule-based checks are deliberately done *before* any AI call:
 *   - they are cheap, deterministic and explainable to the QA engineer;
 *   - the AI only ever receives clean, structured input.
 *
 * Errors   -> the row is rejected (not converted).
 * Warnings -> the row is converted, but the engineer should look at it.
 */
import { ENV_REF_PATTERN, TestCaseSchema, type ImportResult, type TestCase, type ValidationIssue } from './types.js';
import { REQUIRED_COLUMNS, readTestCaseFile, type RawSheet, type RawTestCaseRow } from './importer.js';
import path from 'node:path';

export interface ValidatorOptions {
  /** Expected ID formats. Only produce warnings, because naming conventions differ by team. */
  requirementIdPattern?: RegExp;
  testCaseIdPattern?: RegExp;
}

const DEFAULTS: Required<ValidatorOptions> = {
  requirementIdPattern: /^REQ[_-]\d{3,}$/,
  testCaseIdPattern: /^TC[_-]\d{3,}$/,
};

const SECRET_KEY = /pass|pwd|secret|token|apikey|api_key|otp|pin/i;
const NUMBERED_ITEM = /(?:^|\s)(?:step\s*)?\d+\s*[.):-]\s+/i;

/** "1. Open login page\n2. Enter username" -> ["Open login page", "Enter username"] */
export function splitList(text: string | undefined): string[] {
  if (!text) return [];
  let parts = text.split(/\n+/);
  // Single-line numbered lists: "1. Open page 2. Click Login"
  if (parts.length === 1 && (text.match(new RegExp(NUMBERED_ITEM, 'gi')) ?? []).length > 1) {
    parts = text.split(/(?=(?:^|\s)\d+\s*[.)]\s+)/);
  }
  return parts
    .map((p) => p.replace(/^\s*(?:step\s*)?\d+\s*[.):-]\s*/i, '').replace(/^[-•*]\s*/, '').trim())
    .filter(Boolean);
}

/** "username=DEMO_USERNAME; password: DEMO_PASSWORD" -> { username: "DEMO_USERNAME", ... } */
export function parseTestData(text: string | undefined): { data: Record<string, string>; problems: string[] } {
  const data: Record<string, string> = {};
  const problems: string[] = [];
  if (!text) return { data, problems };
  for (const pair of text.split(/[;\n,]+/).map((p) => p.trim()).filter(Boolean)) {
    const m = pair.match(/^([A-Za-z][\w ]*?)\s*[:=]\s*(.+)$/);
    if (!m) {
      problems.push(`cannot read "${pair}" (expected key=ENV_REFERENCE)`);
      continue;
    }
    const key = m[1].trim().toLowerCase().replace(/\s+/g, '_');
    const value = m[2].trim().replace(/^\$\{?|\}$/g, ''); // allow ${DEMO_USERNAME}
    if (!ENV_REF_PATTERN.test(value)) {
      problems.push(
        SECRET_KEY.test(key)
          ? `"${key}" looks like a literal secret. Store it in .env and reference it, e.g. ${key}=DEMO_${key.toUpperCase()}`
          : `"${key}" must be an environment reference (UPPER_CASE). Put literal values in the step text in quotes instead`,
      );
      continue;
    }
    data[key] = value;
  }
  return { data, problems };
}

function normalisePriority(p: string | undefined): { value: TestCase['priority']; ok: boolean } {
  if (!p) return { value: 'Medium', ok: true };
  const v = p.trim().toLowerCase();
  if (['high', 'h', 'p1', '1', 'critical'].includes(v)) return { value: 'High', ok: true };
  if (['medium', 'm', 'p2', '2', 'normal'].includes(v)) return { value: 'Medium', ok: true };
  if (['low', 'l', 'p3', '3', 'minor'].includes(v)) return { value: 'Low', ok: true };
  return { value: 'Medium', ok: false };
}

function isHttpUrl(u: string | undefined): boolean {
  if (!u) return false;
  try {
    const parsed = new URL(u);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function validateSheet(sheet: RawSheet, options: ValidatorOptions = {}): ImportResult {
  const opts = { ...DEFAULTS, ...options };
  const issues: ValidationIssue[] = [];
  const validCases: TestCase[] = [];
  const fileName = path.basename(sheet.file);

  for (const col of sheet.missingColumns) {
    issues.push({ severity: 'error', row: 1, field: col, message: `Required column "${col}" is missing from the header row` });
  }
  for (const h of sheet.unknownHeaders) {
    issues.push({ severity: 'warning', row: 1, field: h, message: `Column "${h}" is not recognised and will be ignored` });
  }
  if (sheet.missingColumns.length) {
    return { file: sheet.file, sheet: sheet.sheet, totalRows: sheet.rows.length, validCases, issues };
  }

  const seenTc = new Map<string, number>();

  for (const raw of sheet.rows) {
    const v = raw.values;
    const tcId = v.test_case_id;
    const rowIssues: ValidationIssue[] = [];
    const add = (severity: ValidationIssue['severity'], field: string, message: string) =>
      rowIssues.push({ severity, row: raw.row, test_case_id: tcId, field, message });

    // Required fields
    for (const col of REQUIRED_COLUMNS) if (!v[col]) add('error', col, `"${col}" is empty`);

    // IDs
    if (tcId) {
      if (seenTc.has(tcId)) add('error', 'test_case_id', `Duplicate test case ID (first used on row ${seenTc.get(tcId)})`);
      else seenTc.set(tcId, raw.row);
      if (!opts.testCaseIdPattern.test(tcId)) add('warning', 'test_case_id', `"${tcId}" does not follow the expected format ${opts.testCaseIdPattern}`);
    }
    if (v.requirement_id && !opts.requirementIdPattern.test(v.requirement_id)) {
      add('warning', 'requirement_id', `"${v.requirement_id}" does not follow the expected format ${opts.requirementIdPattern}`);
    }

    // URL
    if (v.application_url && !isHttpUrl(v.application_url)) add('error', 'application_url', `"${v.application_url}" is not a valid http(s) URL`);

    // Steps / expected results
    const steps = splitList(v.steps);
    const expected = splitList(v.expected_results);
    if (v.steps && steps.length === 0) add('error', 'steps', 'No readable steps found');
    if (v.expected_results && expected.length === 0) add('error', 'expected_results', 'No readable expected result found');
    steps.forEach((s, i) => {
      if (/^(verify|check|confirm|ensure|validate)\b/i.test(s)) {
        add('warning', 'steps', `Step ${i + 1} "${s}" looks like an expected result; consider moving it to Expected Result`);
      }
    });
    if (expected.some((e) => e.length < 6)) add('warning', 'expected_results', 'An expected result is very short and may be ambiguous');

    // Test data must only contain references
    const { data, problems } = parseTestData(v.test_data);
    problems.forEach((p) => add('error', 'test_data', p));
    const stepText = steps.join(' ').toLowerCase();
    for (const key of Object.keys(data)) {
      if (!stepText.includes(key.replace(/_/g, ' ')) && !stepText.includes(key)) {
        add('warning', 'test_data', `Test data "${key}" is not mentioned in any step`);
      }
    }

    // Priority
    const pr = normalisePriority(v.priority);
    if (!pr.ok) add('warning', 'priority', `Unknown priority "${v.priority}", using Medium`);

    issues.push(...rowIssues);
    if (rowIssues.some((i) => i.severity === 'error')) continue;

    const candidate = {
      schema_version: '1.0' as const,
      requirement_id: v.requirement_id!,
      test_case_id: tcId!,
      title: v.title!,
      application_url: v.application_url!,
      priority: pr.value,
      preconditions: splitList(v.preconditions),
      test_data: data,
      steps,
      expected_results: expected,
      tags: (v.tags ?? '').split(/[,;]/).map((t) => t.trim()).filter(Boolean),
      source: { file: fileName, sheet: sheet.sheet, row: raw.row },
    };
    // Final guard: the schema is the contract for every later stage
    const parsed = TestCaseSchema.safeParse(candidate);
    if (!parsed.success) {
      for (const e of parsed.error.issues) {
        issues.push({ severity: 'error', row: raw.row, test_case_id: tcId, field: e.path.join('.'), message: e.message });
      }
      continue;
    }
    validCases.push(parsed.data);
  }

  return { file: sheet.file, sheet: sheet.sheet, totalRows: sheet.rows.length, validCases, issues };
}

export async function importTestCases(filePath: string, options?: ValidatorOptions & { sheet?: string }): Promise<ImportResult> {
  const sheet = await readTestCaseFile(filePath, options?.sheet);
  return validateSheet(sheet, options);
}

export type { RawTestCaseRow };
