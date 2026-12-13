/**
 * Evaluation scenarios for the synthetic sites (DemoShop + ClinicBook).
 *
 * Every variant is the v1 site with a few text patches applied when the file
 * is served, so each scenario is small, reviewable and reproducible:
 *
 *   baseline   – correct application, tests should pass
 *   ui-change  – locator/markup change only; behaviour is still correct.
 *                Good tests should pass after a (controlled) repair.
 *   defect     – an injected application bug ("mutant"). A correct test suite must
 *                FAIL on at least one of `expectFailing`. If a repair makes such a
 *                test pass, that is a *false heal* (a hidden defect).
 */
export interface Patch {
  file: string;
  find: string;
  replace: string;
}

export type VariantKind = 'baseline' | 'ui-change' | 'defect';

export interface Variant {
  name: string;
  kind: VariantKind;
  description: string;
  /** Serve this folder's files first (legacy demo v2); otherwise v1 + patches */
  folder?: string;
  patches: Patch[];
  /** Test cases that a correct suite must fail on (defects only) */
  expectFailing: string[];
}

export const VARIANTS: Variant[] = [
  { name: 'v1', kind: 'baseline', description: 'Original, correct application', patches: [], expectFailing: [] },

  /* ------------------------------ UI changes ------------------------------ */
  {
    name: 'ui-login-renamed',
    kind: 'ui-change',
    description: 'Login button renamed: #loginBtn "Login" → #signInBtn "Sign In"',
    patches: [{ file: 'login.html', find: '<button id="loginBtn" type="submit">Login</button>', replace: '<button id="signInBtn" type="submit">Sign In</button>' }],
    expectFailing: [],
  },
  {
    name: 'ui-search-id-changed',
    kind: 'ui-change',
    description: 'Search button id changed: #searchBtn → #runSearch (same text)',
    patches: [{ file: 'products.html', find: '<button id="searchBtn"', replace: '<button id="runSearch"' }],
    expectFailing: [],
  },
  {
    name: 'ui-clinic-id-changed',
    kind: 'ui-change',
    description: 'Booking button id changed: #bookBtn → #bookAppointment (same text)',
    patches: [{ file: 'book.html', find: '<button id="bookBtn"', replace: '<button id="bookAppointment"' }],
    expectFailing: [],
  },

  /* ------------------------------- Defects -------------------------------- */
  {
    name: 'defect-valid-login-rejected',
    kind: 'defect',
    description: 'Valid credentials are rejected',
    patches: [{ file: 'app.js', find: 'if (u === DEMO_USER && p === DEMO_PASS) {', replace: "if (u === DEMO_USER && p === DEMO_PASS + ' ') {" }],
    expectFailing: ['TC_001', 'TC_006'],
  },
  {
    name: 'defect-no-wrong-password-error',
    kind: 'defect',
    description: 'Wrong password shows no error message',
    patches: [{ file: 'app.js', find: "err.textContent = 'Invalid username or password';", replace: "err.textContent = '';" }],
    expectFailing: ['TC_002'],
  },
  {
    name: 'defect-empty-login-accepted',
    kind: 'defect',
    description: 'Empty username/password shows no validation message',
    patches: [{ file: 'app.js', find: "err.textContent = 'Username and password are required';", replace: "err.textContent = '';" }],
    expectFailing: ['TC_003'],
  },
  {
    name: 'defect-search-ignores-query',
    kind: 'defect',
    description: 'Search returns all products regardless of the query',
    patches: [{ file: 'app.js', find: 'renderProducts(PRODUCTS.filter((p) => p.name.toLowerCase().includes(q)));', replace: 'renderProducts(PRODUCTS);' }],
    expectFailing: ['TC_004'],
  },
  {
    name: 'defect-cart-not-updated',
    kind: 'defect',
    description: 'Add to Cart does not update the cart count',
    patches: [{ file: 'app.js', find: 'el.textContent = String(Number(el.textContent) + 1);', replace: 'el.textContent = el.textContent;' }],
    expectFailing: ['TC_005'],
  },
  {
    name: 'defect-dashboard-heading',
    kind: 'defect',
    description: 'Dashboard heading text changed to "Home"',
    patches: [{ file: 'dashboard.html', find: '<h1>Dashboard</h1>', replace: '<h1>Home</h1>' }],
    expectFailing: ['TC_001'],
  },
  {
    name: 'defect-logout-broken',
    kind: 'defect',
    description: 'Logout clears the session but stays on the dashboard',
    patches: [{ file: 'app.js', find: "sessionStorage.removeItem('demoshop.user');\n  window.location.href = 'login.html';", replace: "sessionStorage.removeItem('demoshop.user');" }],
    expectFailing: ['TC_006'],
  },
  {
    name: 'defect-booking-wrong-confirmation',
    kind: 'defect',
    description: 'Booking confirmation omits the patient name',
    patches: [{ file: 'clinic.js', find: "'Appointment confirmed for ' + name + ' in ' + dept", replace: "'Appointment confirmed in ' + dept" }],
    expectFailing: ['TC_201'],
  },
  {
    name: 'defect-consent-not-enforced',
    kind: 'defect',
    description: 'Booking is accepted without consent',
    patches: [{ file: 'clinic.js', find: "if (!consent) { msg.textContent = 'Please accept the clinic terms'; return; }", replace: '' }],
    expectFailing: ['TC_203'],
  },
  {
    name: 'defect-name-not-required',
    kind: 'defect',
    description: 'Patient name is not validated',
    patches: [{ file: 'clinic.js', find: "if (!name) { msg.textContent = 'Patient name is required'; return; }", replace: '' }],
    expectFailing: ['TC_202'],
  },

  /* ------------------------- Legacy demo (slide 7) ------------------------- */
  {
    name: 'v2',
    kind: 'ui-change',
    description: 'Demo v2: login button renamed AND empty-field message changed',
    folder: 'v2',
    patches: [],
    expectFailing: [],
  },
];

export const variantByName = (name: string) => VARIANTS.find((v) => v.name === name);
