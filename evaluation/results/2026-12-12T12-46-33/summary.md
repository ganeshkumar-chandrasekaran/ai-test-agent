# Evaluation results

Generated 2026-12-12T12:51:55.332Z · input `Evaluation_TestCases.xlsx` · frameworks: playwright, cypress · agent planners: rule-based

> **Effort figures use SAMPLE rows from `evaluation/effort-log.csv`. Replace them with measured minutes before quoting them.**

> Cypress is not installed, so Cypress scripts were generated and checked but not executed. Run `npm run setup:cypress` to include them.

## Table 1 – Scenarios

| Scenario | Type | Description | Tests that must fail |
|---|---|---|---|
| v1 | baseline | Original, correct application | – |
| ui-login-renamed | ui-change | Login button renamed: #loginBtn "Login" → #signInBtn "Sign In" | – |
| ui-search-id-changed | ui-change | Search button id changed: #searchBtn → #runSearch (same text) | – |
| ui-clinic-id-changed | ui-change | Booking button id changed: #bookBtn → #bookAppointment (same text) | – |
| defect-valid-login-rejected | defect | Valid credentials are rejected | TC_001, TC_006 |
| defect-no-wrong-password-error | defect | Wrong password shows no error message | TC_002 |
| defect-empty-login-accepted | defect | Empty username/password shows no validation message | TC_003 |
| defect-search-ignores-query | defect | Search returns all products regardless of the query | TC_004 |
| defect-cart-not-updated | defect | Add to Cart does not update the cart count | TC_005 |
| defect-dashboard-heading | defect | Dashboard heading text changed to "Home" | TC_001 |
| defect-logout-broken | defect | Logout clears the session but stays on the dashboard | TC_006 |
| defect-booking-wrong-confirmation | defect | Booking confirmation omits the patient name | TC_201 |
| defect-consent-not-enforced | defect | Booking is accepted without consent | TC_203 |
| defect-name-not-required | defect | Patient name is not validated | TC_202 |

## Table 2 – Correctness, robustness and coverage

| Approach | Framework | Pass rate (correct app) | Requirement coverage | UI-change pass rate (before → after repair) | Defects detected (mutation score) | False heals | Repairs refused on defects | Review items |
|---|---|---|---|---|---|---|---|---|
| Agent (rule-based) | playwright | 100% | 100% | 70.4% → 100% | 10/10 (100%) | 0 | 1 | 0 |
| Manual automation | playwright | 100% | 100% | 85.2% → 85.2% | 10/10 (100%) | 0 | – | 0 |

## Table 3 – Time, effort and AI cost

| Approach | Framework | Effort (min, from log) | Min per test | Scripts needing manual fix after UI changes | Generation time (agent) | Execution time (correct app) | AI calls / tokens per test | Code written by hand (LOC) |
|---|---|---|---|---|---|---|---|---|
| Agent (rule-based) | playwright | 45 (SAMPLE) | 5 | 0 | 3.2 s | 3.5 s | 0.00 / 0 | 0 |
| Manual automation | playwright | 160 (SAMPLE) | 17.8 | 4 | – | 3.5 s | – | 88 |

## Table 4 – Results per scenario

| Scenario | Type | Agent (rule-based) · playwright | Manual automation · playwright |
|---|---|---|---|
| v1 | baseline | 9/9 pass | 9/9 pass |
| ui-login-renamed | ui-change | 9/9 pass (4 repaired) | 5/9 pass |
| ui-search-id-changed | ui-change | 9/9 pass (1 repaired) | 9/9 pass |
| ui-clinic-id-changed | ui-change | 9/9 pass (3 repaired) | 9/9 pass |
| defect-valid-login-rejected | defect | detected | detected |
| defect-no-wrong-password-error | defect | detected | detected |
| defect-empty-login-accepted | defect | detected | detected |
| defect-search-ignores-query | defect | detected | detected |
| defect-cart-not-updated | defect | detected | detected |
| defect-dashboard-heading | defect | detected | detected |
| defect-logout-broken | defect | detected | detected |
| defect-booking-wrong-confirmation | defect | detected | detected |
| defect-consent-not-enforced | defect | detected | detected |
| defect-name-not-required | defect | detected | detected |

Cross-framework reuse: 100% of test cases produced approved scripts for every selected framework from one common plan.

Not executed in this run (runner not installed): Agent (rule-based) · cypress, Manual automation · cypress.

## How to read these numbers

- **Pass rate (correct app)**: share of tests that pass on the unchanged application. Below 100% means false failures.
- **UI-change pass rate**: tests run against versions whose markup changed but whose behaviour is still correct. The agent may repair locators; manual scripts are not changed.
- **Mutation score**: share of injected application defects that make at least one of the expected tests fail. Higher is better.
- **False heals**: defects where an automatic repair made a test pass and so hid the defect. This must be 0.
- **Repairs refused on defects**: failures on defective versions where the agent analysed a repair but rejected it for lack of evidence (correct behaviour).
- **Effort**: minutes recorded in `evaluation/effort-log.csv` (writing/debugging/fixing for manual; preparing Excel and reviewing for the agent).
