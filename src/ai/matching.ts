/**
 * Small text-matching helpers used by the rule-based planner and the repair
 * step to compare test-step wording ("Click Login") with real page elements
 * (#signInBtn "Sign In").
 */
import type { PageElement } from '../core/types.js';

const STOP = new Set(['the', 'a', 'an', 'on', 'in', 'into', 'to', 'of', 'for', 'and', 'with', 'without', 'any', 'field', 'box', 'button', 'link', 'page', 'is', 'then', 'user', 'enter', 'type', 'click', 'press', 'tap', 'fill', 'input', 'details', 'entering', 'it', 'value']);

/** Words that mean the same thing in UI labels. Each group is treated as one concept. */
const SYNONYMS: string[][] = [
  ['login', 'log', 'signin', 'sign', 'logon', 'submit'],
  ['logout', 'signout', 'logoff'],
  ['username', 'user', 'userid', 'login id', 'email', 'name'],
  ['password', 'pwd', 'passcode', 'pass'],
  ['search', 'find', 'query', 'lookup'],
  ['cart', 'basket', 'bag'],
  ['add', 'append', 'insert'],
  ['error', 'alert', 'warning', 'message'],
  ['summary', 'result', 'results', 'count'],
];

const CONCEPT = new Map<string, string>();
SYNONYMS.forEach((group) => group.forEach((w) => CONCEPT.set(w, group[0])));

/** "signInBtn" -> "sign in btn", "search-input" -> "search input" */
export function splitIdentifier(s: string): string {
  return s
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_\-#.[\]="]+/g, ' ')
    .toLowerCase();
}

export function words(s: string | undefined): string[] {
  if (!s) return [];
  return splitIdentifier(s)
    .replace(/[^a-z0-9 ]/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !STOP.has(w) && w !== 'btn' && w !== 'input');
}

export function concepts(s: string | undefined): Set<string> {
  const ws = words(s);
  const out = new Set<string>();
  for (let i = 0; i < ws.length; i++) {
    // join "sign in" / "log in" into one concept
    if ((ws[i] === 'sign' || ws[i] === 'log') && ws[i + 1] === 'in') {
      out.add('login');
      i++;
      continue;
    }
    if ((ws[i] === 'sign' || ws[i] === 'log') && ws[i + 1] === 'out') {
      out.add('logout');
      i++;
      continue;
    }
    out.add(CONCEPT.get(ws[i]) ?? ws[i]);
  }
  return out;
}

/**
 * What identifies an element. For buttons/links the visible text is part of the
 * identity ("Login"); for other elements only stable attributes are used,
 * because their text changes at run time ("4 products found").
 */
export function elementDescription(e: PageElement): string {
  const stable = [e.label, e.placeholder, e.id, e.name, e.testId, e.type === 'password' ? 'password' : ''].filter(Boolean);
  const clickable = e.role === 'button' || e.role === 'link' || e.tag === 'button' || e.tag === 'a';
  if (clickable || stable.length === 0) stable.unshift(e.text ?? '');
  return stable.join(' ');
}

/**
 * 0..1 similarity between the step phrase and the element description.
 *   recall    = share of the step's concepts found on the element (main signal)
 *   precision = share of the element's concepts that the step mentions (tie-breaker)
 * "Result summary" therefore prefers #resultSummary over #cartCount ("Cart count").
 */
export function similarity(phrase: string, e: PageElement): number {
  const p = concepts(phrase);
  if (p.size === 0) return 0;
  const d = concepts(elementDescription(e));
  let hit = 0;
  p.forEach((c) => d.has(c) && hit++);
  if (hit === 0) return 0;
  const recall = hit / p.size;
  const precision = hit / d.size;
  return Math.round(recall * (0.8 + 0.2 * precision) * 1000) / 1000;
}

export interface Ranked {
  element: PageElement;
  score: number;
}

export function rankElements(phrase: string, elements: PageElement[], filter: (e: PageElement) => boolean): Ranked[] {
  return elements
    .filter((e) => e.visible && filter(e))
    .map((element) => ({ element, score: similarity(phrase, element) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score);
}

export const isTextInput = (e: PageElement) =>
  e.tag === 'textarea' || (e.tag === 'input' && !['submit', 'button', 'checkbox', 'radio', 'reset', 'hidden', 'file'].includes(e.type ?? 'text'));
export const isClickable = (e: PageElement) => e.role === 'button' || e.role === 'link' || e.tag === 'button' || e.tag === 'a';
export const isSelect = (e: PageElement) => e.tag === 'select';
export const isCheckable = (e: PageElement) => e.role === 'checkbox' || e.role === 'radio';

const ORDINALS: Record<string, number> = { first: 0, second: 1, third: 2, fourth: 3, last: -1 };
export function ordinalIn(text: string): number | undefined {
  const m = text.toLowerCase().match(/\b(first|second|third|fourth|last)\b/);
  return m ? ORDINALS[m[1]] : undefined;
}

/** Quoted literals in a step: Enter "Laptop" in the search box -> ["Laptop"] */
export function quoted(text: string): string[] {
  return [...text.matchAll(/["“']([^"”']+)["”']/g)].map((m) => m[1]);
}
