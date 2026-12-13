/**
 * Step 1 of the pipeline (no AI): read manual test cases from Excel (.xlsx) or CSV.
 *
 * The importer only turns a sheet into plain rows keyed by a *canonical* column
 * name. Header spelling differs between teams ("TC ID", "Test Case Id",
 * "TestCaseID"...), so every header is normalised and matched against an alias list.
 */
import ExcelJS from 'exceljs';
import { parse as parseCsv } from 'csv-parse/sync';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

export type CanonicalColumn =
  | 'requirement_id'
  | 'test_case_id'
  | 'title'
  | 'application_url'
  | 'priority'
  | 'preconditions'
  | 'test_data'
  | 'steps'
  | 'expected_results'
  | 'tags'
  /** Free text for the human reviewer (written by AI authoring); not used by the pipeline */
  | 'review_notes';

export interface RawTestCaseRow {
  /** 1-based row number in the source file (header = row 1) */
  row: number;
  values: Partial<Record<CanonicalColumn, string>>;
}

export interface RawSheet {
  file: string;
  sheet?: string;
  headers: string[];
  unknownHeaders: string[];
  missingColumns: CanonicalColumn[];
  rows: RawTestCaseRow[];
}

const HEADER_ALIASES: Record<CanonicalColumn, string[]> = {
  requirement_id: ['requirementid', 'reqid', 'requirement', 'req'],
  test_case_id: ['testcaseid', 'tcid', 'testid', 'caseid', 'testcase'],
  title: ['title', 'testcasetitle', 'summary', 'name', 'testcasename', 'scenario'],
  application_url: ['url', 'applicationurl', 'appurl', 'starturl', 'pageurl'],
  priority: ['priority', 'severity'],
  preconditions: ['preconditions', 'precondition', 'prerequisites', 'prerequisite'],
  test_data: ['testdata', 'data', 'inputdata', 'credentials'],
  steps: ['steps', 'teststeps', 'stepdescription', 'actions'],
  expected_results: ['expectedresult', 'expectedresults', 'expected', 'expectedoutcome'],
  tags: ['tags', 'labels', 'module', 'component'],
  review_notes: ['reviewnotes', 'notes', 'comments', 'remarks', 'ainotes'],
};

export const REQUIRED_COLUMNS: CanonicalColumn[] = [
  'requirement_id',
  'test_case_id',
  'title',
  'application_url',
  'steps',
  'expected_results',
];

const normaliseHeader = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, '');

export function mapHeader(header: string): CanonicalColumn | undefined {
  const key = normaliseHeader(header);
  for (const [canonical, aliases] of Object.entries(HEADER_ALIASES) as [CanonicalColumn, string[]][]) {
    if (key === normaliseHeader(canonical) || aliases.includes(key)) return canonical;
  }
  return undefined;
}

export function buildSheet(file: string, sheet: string | undefined, table: string[][]): RawSheet {
  const [headerRow = [], ...body] = table;
  const headers = headerRow.map((h) => String(h ?? '').trim());
  const columnMap = headers.map(mapHeader);
  const unknownHeaders = headers.filter((h, i) => h && !columnMap[i]);
  const present = new Set(columnMap.filter(Boolean));
  const missingColumns = REQUIRED_COLUMNS.filter((c) => !present.has(c));

  const rows: RawTestCaseRow[] = [];
  body.forEach((cells, idx) => {
    const values: RawTestCaseRow['values'] = {};
    cells.forEach((cell, col) => {
      const canonical = columnMap[col];
      const text = String(cell ?? '').replace(/\r\n/g, '\n').trim();
      if (canonical && text) values[canonical] = text;
    });
    // Skip fully blank rows (common at the end of Excel sheets)
    if (Object.keys(values).length > 0) rows.push({ row: idx + 2, values });
  });

  return { file, sheet, headers, unknownHeaders, missingColumns, rows };
}

function cellToString(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') {
    if ('richText' in value) return value.richText.map((r) => r.text).join('');
    if ('text' in value && typeof value.text === 'string') return value.text; // hyperlink
    if ('hyperlink' in value) return String((value as { hyperlink: string }).hyperlink);
    if ('result' in value) return String(value.result ?? '');
    if (value instanceof Date) return value.toISOString();
  }
  return String(value);
}

export async function readExcel(filePath: string, sheetName?: string): Promise<RawSheet> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(filePath);
  const ws = sheetName ? wb.getWorksheet(sheetName) : wb.worksheets[0];
  if (!ws) throw new Error(`Worksheet "${sheetName ?? '(first)'}" not found in ${path.basename(filePath)}`);

  const table: string[][] = [];
  const width = ws.columnCount;
  ws.eachRow({ includeEmpty: true }, (row, rowNumber) => {
    const cells: string[] = [];
    for (let c = 1; c <= width; c++) cells.push(cellToString(row.getCell(c).value));
    table[rowNumber - 1] = cells;
  });
  for (let i = 0; i < table.length; i++) table[i] ??= [];
  return buildSheet(filePath, ws.name, table);
}

export async function readCsv(filePath: string): Promise<RawSheet> {
  const text = await readFile(filePath, 'utf8');
  const table: string[][] = parseCsv(text.replace(/^﻿/, ''), {
    relax_column_count: true,
    skip_empty_lines: false,
  });
  return buildSheet(filePath, undefined, table);
}

export async function readTestCaseFile(filePath: string, sheetName?: string): Promise<RawSheet> {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.xlsx') return readExcel(filePath, sheetName);
  if (ext === '.csv') return readCsv(filePath);
  throw new Error(`Unsupported file type "${ext}". Use .xlsx or .csv`);
}
