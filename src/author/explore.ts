/**
 * Step 0 – exploration: collect EVIDENCE from the real application before the
 * AI writes any test case, so expected results quote text that really appears.
 *
 *   1. start page          – elements and headings (same inspector as step 3)
 *   2. empty submit        – validation messages shown for an empty form    (exploration.submit_empty_form)
 *   3. wrong password      – error message for bad credentials              (exploration.try_wrong_password)
 *   4. valid login         – the page reached after logging in               (exploration.log_in)
 *
 * Credentials are typed into the browser locally. Anything shown to the AI is
 * passed through redact(), so a username echoed on a page ("Welcome, demo_user")
 * reaches the model only as its reference name.
 */
import { chromium, type Page } from 'playwright-core';
import type { PageElement, PageSnapshot } from '../core/types.js';
import { NAME_SHIM, snapshotFromPage, snapshotForPrompt } from '../core/inspector.js';
import { isClickable, isTextInput, rankElements } from '../ai/matching.js';
import type { LoadedConfig } from './config.js';

export interface LoginForm {
  username: PageElement;
  password: PageElement;
  submit: PageElement;
}

export interface Observations {
  start: PageSnapshot;
  loginForm?: LoginForm;
  emptySubmitMessages?: string[];
  wrongPasswordMessages?: string[];
  afterLogin?: PageSnapshot;
  notes: string[];
}

/** Texts of message-like elements currently visible on the page. */
async function visibleMessages(page: Page): Promise<string[]> {
  await page.evaluate(NAME_SHIM);
  return page.evaluate(() => {
    const sel = '[role="alert"], [role="status"], [aria-live], [class*="error" i], [id*="error" i], [class*="message" i], [id*="message" i], .invalid-feedback, .help-block';
    const out = new Set<string>();
    document.querySelectorAll(sel).forEach((el) => {
      const r = (el as HTMLElement).getBoundingClientRect();
      const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
      if (text && text.length <= 200 && r.width > 0 && r.height > 0) out.add(text);
    });
    return [...out];
  });
}

export function findLoginForm(s: PageSnapshot): LoginForm | undefined {
  const password = s.elements.find((e) => e.visible && e.type === 'password');
  if (!password) return undefined;
  const username = rankElements('username email user login', s.elements, (e) => isTextInput(e) && e.type !== 'password')[0]?.element;
  const submit =
    rankElements('login sign in submit continue', s.elements, (e) => isClickable(e) && e.tag !== 'a')[0]?.element ??
    s.elements.find((e) => e.visible && e.tag === 'button');
  return username && submit ? { username, password, submit } : undefined;
}

export async function exploreApplication(loaded: LoadedConfig, onNote: (m: string) => void = () => undefined): Promise<Observations> {
  const { config, refs, values } = loaded;
  const user = refs.username ? values[refs.username] : undefined;
  const pass = refs.password ? values[refs.password] : undefined;
  const wrong = refs.invalid_password ? values[refs.invalid_password] : undefined;
  const notes: string[] = [];
  const note = (m: string) => {
    notes.push(m);
    onNote(m);
  };

  const browser = await chromium.launch({ headless: true });
  const fresh = async () => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const res = await page.goto(config.start_url, { waitUntil: 'domcontentloaded', timeout: 20000 });
    if (res && res.status() >= 400) throw new Error(`${config.start_url} returned HTTP ${res.status()}`);
    await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => undefined);
    return { ctx, page };
  };

  try {
    const first = await fresh();
    const start = await snapshotFromPage(first.page);
    await first.ctx.close();
    note(`Start page: ${start.elements.length} elements, headings: ${start.headings.map((h) => h.text).join(', ') || 'none'}`);
    const obs: Observations = { start, notes };

    const form = findLoginForm(start);
    if (!form) {
      note('No login form found on the start page');
      return obs;
    }
    obs.loginForm = form;
    note(`Login form found: ${form.username.selector}, ${form.password.selector}, ${form.submit.selector}`);

    if (config.exploration.submit_empty_form) {
      const { ctx, page } = await fresh();
      const before = await visibleMessages(page);
      await page.locator(form.submit.selector).click({ timeout: 5000 });
      await page.waitForTimeout(600);
      obs.emptySubmitMessages = (await visibleMessages(page)).filter((m) => !before.includes(m));
      note(`Empty form submitted: ${obs.emptySubmitMessages.length ? obs.emptySubmitMessages.map((m) => `"${m}"`).join(', ') : 'no message shown'}`);
      await ctx.close();
    }

    if (config.exploration.try_wrong_password && user && wrong) {
      const { ctx, page } = await fresh();
      const before = await visibleMessages(page);
      await page.locator(form.username.selector).fill(user);
      await page.locator(form.password.selector).fill(wrong);
      await page.locator(form.submit.selector).click({ timeout: 5000 });
      await page.waitForLoadState('domcontentloaded').catch(() => undefined);
      await page.waitForTimeout(800);
      obs.wrongPasswordMessages = (await visibleMessages(page)).filter((m) => !before.includes(m));
      note(`Wrong password tried: ${obs.wrongPasswordMessages.length ? obs.wrongPasswordMessages.map((m) => `"${m}"`).join(', ') : 'no message shown'}`);
      await ctx.close();
    }

    if (config.exploration.log_in && user && pass) {
      const { ctx, page } = await fresh();
      await page.locator(form.username.selector).fill(user);
      await page.locator(form.password.selector).fill(pass);
      await page.locator(form.submit.selector).click({ timeout: 5000 });
      await page.waitForLoadState('domcontentloaded').catch(() => undefined);
      await page.waitForTimeout(1000);
      const after = await snapshotFromPage(page);
      if (after.url !== start.url || after.headings.map((h) => h.text).join() !== start.headings.map((h) => h.text).join()) {
        obs.afterLogin = after;
        note(`Logged in: ${new URL(after.url).pathname}, headings: ${after.headings.map((h) => h.text).join(', ') || 'none'}`);
      } else {
        note('Login did not change the page (check the credentials in the config / .env)');
      }
      await ctx.close();
    }
    return obs;
  } finally {
    await browser.close();
  }
}

/** Replaces every secret value with its reference name. */
export function redact(text: string, loaded: LoadedConfig): string {
  let out = text;
  for (const [name, value] of Object.entries(loaded.values)) {
    if (value && value.length >= 3) out = out.split(value).join(`<${name}>`);
  }
  return out;
}

/** Observations as text for the AI prompt (redacted). */
export function observationsForPrompt(obs: Observations, loaded: LoadedConfig): string {
  const parts = [`START PAGE\n${snapshotForPrompt(obs.start)}`];
  if (obs.loginForm) parts.push(`LOGIN FORM: username field ${obs.loginForm.username.selector} ("${obs.loginForm.username.label ?? ''}"), password field ${obs.loginForm.password.selector}, submit button "${obs.loginForm.submit.text ?? obs.loginForm.submit.selector}"`);
  if (obs.emptySubmitMessages) parts.push(`AFTER SUBMITTING THE EMPTY FORM, messages shown: ${obs.emptySubmitMessages.map((m) => `"${m}"`).join(', ') || '(none)'}`);
  if (obs.wrongPasswordMessages) parts.push(`AFTER A WRONG PASSWORD, messages shown: ${obs.wrongPasswordMessages.map((m) => `"${m}"`).join(', ') || '(none)'}`);
  if (obs.afterLogin) parts.push(`PAGE AFTER A SUCCESSFUL LOGIN\n${snapshotForPrompt(obs.afterLogin)}`);
  return redact(parts.join('\n\n'), loaded);
}
