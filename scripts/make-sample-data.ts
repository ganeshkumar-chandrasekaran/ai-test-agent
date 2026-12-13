/**
 * Generates the sample manual test-case files in sample-data/testcases/.
 *   npm run sample:data
 *
 *  - Login_TestCases.xlsx       6 valid DemoShop test cases (incl. a multi-page logout flow)
 *  - Clinic_TestCases.xlsx      3 ClinicBook booking cases (select, date, checkbox)
 *  - Evaluation_TestCases.xlsx  all 9 valid cases in one sheet (used by npm run evaluate) (standard headers, multi-line cells)
 *  - DemoShop_TestCases.csv     same cases with *different* header spellings (alias mapping demo)
 *  - Invalid_TestCases.csv      rows that deliberately break validation rules
 */
import ExcelJS from 'exceljs';
import { writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../sample-data/testcases');
const BASE = process.env.DEMO_BASE_URL ?? 'http://localhost:4173';

const HEADERS = ['Requirement ID', 'Test Case ID', 'Title', 'URL', 'Priority', 'Preconditions', 'Test Data', 'Steps', 'Expected Result', 'Tags'];

const CASES: string[][] = [
  [
    'REQ_001', 'TC_001', 'Valid user can log in', `${BASE}/login.html`, 'High',
    'Registered user exists',
    'username=DEMO_USERNAME; password=DEMO_PASSWORD',
    '1. Open the login page\n2. Enter username\n3. Enter password\n4. Click Login',
    'Dashboard heading is visible',
    'login, smoke',
  ],
  [
    'REQ_001', 'TC_002', 'Login fails with wrong password', `${BASE}/login.html`, 'High',
    'Registered user exists',
    'username=DEMO_USERNAME; password=DEMO_INVALID_PASSWORD',
    '1. Open the login page\n2. Enter username\n3. Enter password\n4. Click Login',
    'Error message "Invalid username or password" is displayed',
    'login, negative',
  ],
  [
    'REQ_002', 'TC_003', 'Login requires username and password', `${BASE}/login.html`, 'Medium',
    '',
    '',
    '1. Open the login page\n2. Click Login without entering any details',
    'Error message "Username and password are required" is displayed',
    'login, validation',
  ],
  [
    'REQ_003', 'TC_004', 'Search returns matching products', `${BASE}/products.html`, 'Medium',
    'Product catalogue contains laptops',
    '',
    '1. Open the products page\n2. Enter "Laptop" in the search box\n3. Click Search',
    'Result summary shows "2 products found"',
    'search',
  ],
  [
    'REQ_004', 'TC_005', 'Add a product to the cart', `${BASE}/products.html`, 'Low',
    'Cart is empty',
    '',
    '1. Open the products page\n2. Click Add to Cart for the first product',
    'Cart count shows "1"',
    'cart',
  ],
  // Multi-page flow: the Logout link only exists after login (needs multi-page inspection)
  [
    'REQ_005', 'TC_006', 'User can log out', `${BASE}/login.html`, 'Medium',
    'Registered user exists',
    'username=DEMO_USERNAME; password=DEMO_PASSWORD',
    '1. Open the login page\n2. Enter username\n3. Enter password\n4. Click Login\n5. Click Logout',
    'Login heading is visible',
    'login, multi-page',
  ],
];

/** ClinicBook – appointment booking (select, date and checkbox inputs) */
const CLINIC_CASES: string[][] = [
  [
    'REQ_101', 'TC_201', 'Patient can book an appointment', `${BASE}/book.html`, 'High',
    'Clinic has open slots',
    '',
    '1. Open the booking page\n2. Enter "Asha Rao" in the patient name field\n3. Select "Cardiology" from the department list\n4. Enter "2027-01-15" in the preferred date field\n5. Tick the consent checkbox\n6. Click Book appointment',
    'Booking message shows "Appointment confirmed for Asha Rao in Cardiology on 2027-01-15"',
    'booking, smoke',
  ],
  [
    'REQ_101', 'TC_202', 'Patient name is required', `${BASE}/book.html`, 'Medium',
    '',
    '',
    '1. Open the booking page\n2. Select "Dermatology" from the department list\n3. Tick the consent checkbox\n4. Click Book appointment',
    'Booking message shows "Patient name is required"',
    'booking, validation',
  ],
  [
    'REQ_102', 'TC_203', 'Consent is required before booking', `${BASE}/book.html`, 'High',
    '',
    '',
    '1. Open the booking page\n2. Enter "Ravi Kumar" in the patient name field\n3. Select "Orthopaedics" from the department list\n4. Click Book appointment',
    'Booking message shows "Please accept the clinic terms"',
    'booking, consent',
  ],
];

const csvEscape = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const toCsv = (rows: string[][]) => rows.map((r) => r.map(csvEscape).join(',')).join('\n') + '\n';

async function main() {
  await mkdir(OUT, { recursive: true });

  // 1. Excel
  const wb = new ExcelJS.Workbook();
  wb.creator = 'AI Test Agent – sample data';
  const ws = wb.addWorksheet('TestCases');
  ws.addRow(HEADERS);
  CASES.forEach((c) => ws.addRow(c));
  ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3A5F' } };
  [14, 13, 36, 36, 10, 28, 44, 44, 52, 18].forEach((w, i) => (ws.getColumn(i + 1).width = w));
  ws.eachRow((row, n) => {
    if (n > 1) row.alignment = { wrapText: true, vertical: 'top' };
  });
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  await wb.xlsx.writeFile(path.join(OUT, 'Login_TestCases.xlsx'));

  // 1b. ClinicBook Excel
  const wb2 = new ExcelJS.Workbook();
  const ws2 = wb2.addWorksheet('TestCases');
  ws2.addRow(HEADERS);
  CLINIC_CASES.forEach((c) => ws2.addRow(c));
  ws2.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ws2.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3A5F' } };
  [14, 13, 36, 36, 10, 28, 30, 60, 60, 18].forEach((w, i) => (ws2.getColumn(i + 1).width = w));
  ws2.eachRow((row, n) => {
    if (n > 1) row.alignment = { wrapText: true, vertical: 'top' };
  });
  await wb2.xlsx.writeFile(path.join(OUT, 'Clinic_TestCases.xlsx'));

  // 1c. Combined file used by the evaluation (npm run evaluate)
  const wb3 = new ExcelJS.Workbook();
  const ws3 = wb3.addWorksheet('TestCases');
  ws3.addRow(HEADERS);
  [...CASES, ...CLINIC_CASES].forEach((c) => ws3.addRow(c));
  ws3.getRow(1).font = { bold: true };
  await wb3.xlsx.writeFile(path.join(OUT, 'Evaluation_TestCases.xlsx'));

  // 2. CSV with alternative header spellings (tests the alias mapping)
  const altHeaders = ['Req ID', 'TC ID', 'Test Case Name', 'App URL', 'Severity', 'Prerequisites', 'Data', 'Test Steps', 'Expected Outcome', 'Module'];
  await writeFile(path.join(OUT, 'DemoShop_TestCases.csv'), toCsv([altHeaders, ...CASES]));

  // 3. Invalid rows – each row breaks at least one rule
  const invalid: string[][] = [
    [...HEADERS, 'Owner'], // unknown column -> warning
    // valid row (should still import)
    ['REQ_010', 'TC_101', 'Valid row among invalid ones', `${BASE}/login.html`, 'High', '', 'username=DEMO_USERNAME; password=DEMO_PASSWORD',
      '1. Open the login page\n2. Enter username\n3. Enter password\n4. Click Login', 'Dashboard heading is visible', 'login', 'Asha'],
    // duplicate test case id -> error
    ['REQ_010', 'TC_101', 'Duplicate ID', `${BASE}/login.html`, 'High', '', '', '1. Open the login page', 'Login heading is visible', '', 'Asha'],
    // missing expected result -> error
    ['REQ_011', 'TC_102', 'Missing expected result', `${BASE}/login.html`, 'Medium', '', '', '1. Open the login page\n2. Click Login', '', '', 'Ravi'],
    // literal password in test data -> error (secrets must be env references)
    ['REQ_011', 'TC_103', 'Literal password', `${BASE}/login.html`, 'Medium', '', 'username=DEMO_USERNAME; password=Demo@123',
      '1. Open the login page\n2. Enter username\n3. Enter password\n4. Click Login', 'Dashboard heading is visible', '', 'Ravi'],
    // invalid URL -> error
    ['REQ_012', 'TC_104', 'Invalid URL', 'demo.example/login', 'Low', '', '', '1. Open the login page', 'Login heading is visible', '', 'Meena'],
    // warnings only: odd ID formats, unknown priority, "Verify" inside steps
    ['Login-Req-7', 'LOGIN-7', 'Warnings only', `${BASE}/login.html`, 'Urgent', '', '',
      '1. Open the login page\n2. Verify the Login heading', 'Login heading is visible', '', 'Meena'],
    // missing test case id -> error
    ['REQ_013', '', 'No ID', `${BASE}/login.html`, 'Low', '', '', '1. Open the login page', 'Login heading is visible', '', ''],
  ];
  await writeFile(path.join(OUT, 'Invalid_TestCases.csv'), toCsv(invalid));

  console.log(`Sample data written to ${OUT}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
