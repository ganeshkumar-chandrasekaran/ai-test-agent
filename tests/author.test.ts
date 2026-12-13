/**
 * Step 0 – AI test-case authoring (no browser, no API key: simulated model + prepared observations).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadAppConfig } from '../src/author/config.js';
import { authorTestCases, authorUserPrompt, offlineCases } from '../src/author/author.js';
import type { Observations } from '../src/author/explore.js';
import { importTestCases } from '../src/core/validator.js';
import type { AiProvider, CompletionRequest } from '../src/ai/provider.js';

async function setup() {
  const dir = await mkdtemp(path.join(tmpdir(), 'author-'));
  const cfg = path.join(dir, 'app.config.json');
  await writeFile(cfg, JSON.stringify({ app_name: 'DemoShop', start_url: 'http://localhost:4173/login.html', credentials: { username: 'demo_user', password: 'Demo@123' }, id_prefix: { start: 401 } }));
  const loaded = await loadAppConfig(cfg, { envFile: path.join(dir, '.env') });
  return { dir, loaded };
}

const OBS: Observations = {
  start: {
    url: 'http://localhost:4173/login.html', title: 'Login', captured_at: '', headings: [{ level: 1, text: 'Login' }],
    elements: [
      { tag: 'input', id: 'username', type: 'text', label: 'Username', visible: true, selector: '#username' },
      { tag: 'input', id: 'password', type: 'password', label: 'Password', visible: true, selector: '#password' },
      { tag: 'button', id: 'loginBtn', text: 'Login', role: 'button', visible: true, selector: '#loginBtn' },
    ],
  },
  loginForm: {
    username: { tag: 'input', id: 'username', label: 'Username', visible: true, selector: '#username' },
    password: { tag: 'input', id: 'password', type: 'password', visible: true, selector: '#password' },
    submit: { tag: 'button', id: 'loginBtn', text: 'Login', visible: true, selector: '#loginBtn' },
  },
  emptySubmitMessages: ['Username and password are required'],
  wrongPasswordMessages: ['Invalid username or password'],
  afterLogin: { url: 'http://localhost:4173/dashboard.html', title: 'Dashboard', captured_at: '', headings: [{ level: 1, text: 'Dashboard' }], elements: [] },
  notes: ['Welcome back, demo_user!'],
};

const goodCase = (id: string, extra: object = {}) => ({
  requirement_id: 'REQ_401', test_case_id: id, title: 'Valid user can log in', priority: 'High',
  test_data: { username: 'DEMOSHOP_USERNAME', password: 'DEMOSHOP_PASSWORD' },
  steps: ['Open the login page', 'Enter username', 'Enter password', 'Click Login'],
  expected_results: ['Dashboard heading is visible'], tags: ['login'], review_notes: '', ...extra,
});

test('config: plain credentials go to .env, only names remain', async () => {
  const { dir, loaded } = await setup();
  assert.deepEqual(loaded.refs, { username: 'DEMOSHOP_USERNAME', password: 'DEMOSHOP_PASSWORD', invalid_password: 'DEMOSHOP_INVALID_PASSWORD' });
  const env = await readFile(path.join(dir, '.env'), 'utf8');
  assert.match(env, /^DEMOSHOP_PASSWORD=Demo@123$/m);
  assert.match(env, /^DEMOSHOP_INVALID_PASSWORD=wrong-/m);
  assert.ok(loaded.warnings.some((w) => /plain text/.test(w)));
});

test('prompt carries evidence and names, never the secret values', async () => {
  const { loaded } = await setup();
  const prompt = authorUserPrompt(loaded, 'Test login for demo_user with password Demo@123', OBS);
  assert.match(prompt, /Invalid username or password/);
  assert.match(prompt, /DEMOSHOP_PASSWORD/);
  assert.doesNotMatch(prompt, /Demo@123/);
  assert.doesNotMatch(prompt, /demo_user/);
});

test('AI authoring: a leaked secret is rejected, the retry becomes a valid Excel', async () => {
  const { dir, loaded } = await setup();
  const requests: CompletionRequest[] = [];
  const replies = [
    // attempt 1: password written as a value, and an unknown test-data name
    JSON.stringify({ test_cases: [goodCase('TC_401', { test_data: { username: 'DEMOSHOP_USERNAME', password: 'ADMIN_PASSWORD' }, steps: ['Open the login page', 'Enter username', 'Enter "Demo@123" as password', 'Click Login'] })] }),
    // attempt 2: correct
    '```json\n' + JSON.stringify({ test_cases: [
      goodCase('TC_401'),
      goodCase('TC_402', { title: 'Login fails with a wrong password', test_data: { username: 'DEMOSHOP_USERNAME', password: 'DEMOSHOP_INVALID_PASSWORD' }, expected_results: ['Error message "Invalid username or password" is displayed'] }),
      goodCase('TC_403', { requirement_id: 'REQ_402', title: 'Login requires username and password', test_data: {}, steps: ['Open the login page', 'Click Login without entering any details'], expected_results: ['Error message "Username and password are required" is displayed'] }),
    ] }) + '\n```',
  ];
  const fake: AiProvider = { name: 'fake', model: 'sim', complete: async (r) => (requests.push(r), { text: replies.shift()!, inputTokens: 1, outputTokens: 1 }) };
  const out = path.join(dir, 'Generated.xlsx');
  const r = await authorTestCases({ loaded, request: 'Test login: valid, wrong password, empty fields', ai: fake, observations: OBS, outFile: out });
  assert.equal(r.attempts, 2);
  assert.match(requests[1].user, /REJECTED/);
  assert.match(requests[1].user, /ADMIN_PASSWORD is not one of the available names|contains a secret value/);
  assert.equal(r.problems.length, 0);
  const imported = await importTestCases(out);
  assert.deepEqual(imported.validCases.map((c) => c.test_case_id), ['TC_401', 'TC_402', 'TC_403']);
  assert.equal(imported.issues.filter((i) => i.severity === 'error').length, 0);
  assert.equal(imported.issues.length, 0, 'Review Notes column is recognised, not "unknown"');
});

test('offline fallback builds evidence-based cases without a model', async () => {
  const { loaded } = await setup();
  const cases = offlineCases(loaded, OBS);
  assert.deepEqual(cases.map((c) => c.expected_results[0]), [
    'Dashboard heading is visible',
    'Error message "Invalid username or password" is displayed',
    'Error message "Username and password are required" is displayed',
  ]);
});
