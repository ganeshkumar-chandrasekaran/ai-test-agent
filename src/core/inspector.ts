/**
 * Step 3 of the pipeline (no AI): collect real page details from the DOM.
 *
 * Uses the native Playwright *library* (playwright-core) to open the page in a
 * headless browser. No Playwright MCP server is involved: the agent owns the
 * browser and decides exactly what is read.
 *
 * The output is a compact list of interactive elements + headings, each with
 * the most stable selector available. This list is what the AI planner is
 * allowed to choose from, which keeps it from inventing locators.
 */
import { chromium, type Browser, type Page } from 'playwright-core';
import type { PageElement, PageSnapshot } from './types.js';

export interface InspectOptions {
  timeoutMs?: number;
  /** Optional browser reuse when inspecting many pages */
  browser?: Browser;
}

/** Runs inside the browser. Must be self-contained (no closures over Node values). */
function collectElementsInPage() {
  const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
  const cssEscape = (s: string) => (window as any).CSS?.escape?.(s) ?? s.replace(/([^\w-])/g, '\\$1');

  const labelFor = (el: Element): string => {
    const aria = el.getAttribute('aria-label');
    if (aria) return clean(aria);
    const id = el.getAttribute('id');
    if (id) {
      const lbl = document.querySelector(`label[for="${cssEscape(id)}"]`);
      if (lbl) return clean(lbl.textContent);
    }
    const parentLabel = el.closest('label');
    return parentLabel ? clean(parentLabel.textContent) : '';
  };

  const implicitRole = (el: Element): string => {
    const explicit = el.getAttribute('role');
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute('type') ?? '').toLowerCase();
    if (tag === 'button' || (tag === 'input' && ['submit', 'button', 'reset'].includes(type))) return 'button';
    if (tag === 'a') return 'link';
    if (tag === 'select') return 'combobox';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'input' && type === 'checkbox') return 'checkbox';
    if (tag === 'input' && type === 'radio') return 'radio';
    if (tag === 'input') return 'textbox';
    return '';
  };

  const isVisible = (el: Element) => {
    const r = (el as HTMLElement).getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none';
  };

  const uniqueCount = (sel: string) => {
    try {
      return document.querySelectorAll(sel).length;
    } catch {
      return 0;
    }
  };

  const bestSelector = (el: Element, text: string): string => {
    const tag = el.tagName.toLowerCase();
    const testId = el.getAttribute('data-testid') ?? el.getAttribute('data-test') ?? el.getAttribute('data-cy');
    if (testId) {
      const attr = el.hasAttribute('data-testid') ? 'data-testid' : el.hasAttribute('data-test') ? 'data-test' : 'data-cy';
      const s = `[${attr}="${testId}"]`;
      if (uniqueCount(s) === 1) return s;
    }
    const id = el.getAttribute('id');
    if (id && uniqueCount(`#${cssEscape(id)}`) === 1) return `#${cssEscape(id)}`;
    const name = el.getAttribute('name');
    if (name && uniqueCount(`${tag}[name="${name}"]`) === 1) return `${tag}[name="${name}"]`;
    const href = tag === 'a' ? el.getAttribute('href') : null;
    if (href && href !== '#' && uniqueCount(`a[href="${href}"]`) === 1) return `a[href="${href}"]`;
    const aria = el.getAttribute('aria-label');
    if (aria && uniqueCount(`${tag}[aria-label="${aria}"]`) === 1) return `${tag}[aria-label="${aria}"]`;
    const ph = el.getAttribute('placeholder');
    if (ph && uniqueCount(`${tag}[placeholder="${ph}"]`) === 1) return `${tag}[placeholder="${ph}"]`;
    // Fallback: positional CSS path (least stable, flagged by the planner)
    const parts: string[] = [];
    let cur: Element | null = el;
    while (cur && cur !== document.body && parts.length < 4) {
      const t = cur.tagName.toLowerCase();
      const parent: Element | null = cur.parentElement;
      const sameTag = parent ? Array.from(parent.children).filter((c) => c.tagName === cur!.tagName) : [];
      parts.unshift(sameTag.length > 1 ? `${t}:nth-of-type(${sameTag.indexOf(cur) + 1})` : t);
      cur = parent;
    }
    void text;
    return parts.join(' > ');
  };

  const interactive = Array.from(
    document.querySelectorAll('input, button, a[href], select, textarea, [role="button"], [role="link"], [data-testid], [aria-live], [aria-label], [role="alert"], [role="status"], output'),
  );
  const seen = new Set<Element>();
  const elements = [];
  for (const el of interactive) {
    if (seen.has(el)) continue;
    seen.add(el);
    const tag = el.tagName.toLowerCase();
    const type = el.getAttribute('type') ?? undefined;
    if (tag === 'input' && type === 'hidden') continue;
    const text = clean(tag === 'input' ? (el as HTMLInputElement).value || '' : el.textContent).slice(0, 80);
    elements.push({
      tag,
      id: el.getAttribute('id') ?? undefined,
      name: el.getAttribute('name') ?? undefined,
      type,
      role: implicitRole(el) || undefined,
      text: text || undefined,
      label: labelFor(el) || undefined,
      placeholder: el.getAttribute('placeholder') ?? undefined,
      testId: el.getAttribute('data-testid') ?? el.getAttribute('data-test') ?? el.getAttribute('data-cy') ?? undefined,
      visible: isVisible(el),
      selector: bestSelector(el, text),
    });
  }

  const headings = Array.from(document.querySelectorAll('h1, h2, h3')).map((h) => ({
    level: Number(h.tagName.substring(1)),
    text: clean(h.textContent),
  }));

  return { title: document.title, elements, headings };
}

/** Some TS runners (tsx/esbuild keepNames) wrap functions with __name(); make it a no-op in the page. */
export const NAME_SHIM = 'globalThis.__name = globalThis.__name || ((f) => f);';

/** Snapshot of whatever page is currently open (used after replaying steps, too). */
export async function snapshotFromPage(page: Page): Promise<PageSnapshot> {
  await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => undefined);
  await page.evaluate(NAME_SHIM);
  const data = await page.evaluate(collectElementsInPage);
  return {
    url: page.url(),
    title: data.title,
    captured_at: new Date().toISOString(),
    elements: data.elements as PageElement[],
    headings: data.headings,
  };
}

export async function inspectPage(url: string, options: InspectOptions = {}): Promise<PageSnapshot> {
  const ownBrowser = !options.browser;
  const browser = options.browser ?? (await chromium.launch({ headless: true }));
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: options.timeoutMs ?? 15000 });
    if (response && response.status() >= 400) throw new Error(`${url} returned HTTP ${response.status()}`);
    return await snapshotFromPage(page);
  } finally {
    await context.close();
    if (ownBrowser) await browser.close();
  }
}

/** Inspect several distinct URLs with one browser instance. */
export async function inspectPages(urls: string[], options: Omit<InspectOptions, 'browser'> = {}): Promise<Map<string, PageSnapshot>> {
  const browser = await chromium.launch({ headless: true });
  const result = new Map<string, PageSnapshot>();
  try {
    for (const url of [...new Set(urls)]) {
      result.set(url, await inspectPage(url, { ...options, browser }));
    }
  } finally {
    await browser.close();
  }
  return result;
}

/** Text form of a snapshot used inside AI prompts (short, no values typed by users). */
export function snapshotForPrompt(s: PageSnapshot): string {
  const lines = s.elements
    .filter((e) => e.visible)
    .map((e) => {
      const bits = [`selector=${e.selector}`, `tag=${e.tag}`];
      if (e.page) bits.push(`page=${e.page}`);
      if (e.type) bits.push(`type=${e.type}`);
      if (e.role) bits.push(`role=${e.role}`);
      if (e.label) bits.push(`label="${e.label}"`);
      if (e.placeholder) bits.push(`placeholder="${e.placeholder}"`);
      if (e.text && e.type !== 'password') bits.push(`text="${e.text}"`);
      return `- ${bits.join(' ')}`;
    });
  const heads = s.headings.map((h) => `- h${h.level} "${h.text}"`);
  return [`URL: ${s.url}`, ...(s.pages && s.pages.length > 1 ? [`Pages inspected (in step order): ${s.pages.join(' -> ')}`] : []), `Title: ${s.title}`, 'Elements:', ...lines, 'Headings:', ...(heads.length ? heads : ['- (none)'])].join('\n');
}
