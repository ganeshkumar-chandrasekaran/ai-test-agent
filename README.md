# AI Test Agent

**From manual test cases to self-healing Playwright and Cypress tests, with requirement traceability.**

AI Test Agent is a desktop application that reads manual test cases from Excel/CSV, or drafts them with AI from a plain-English request. It inspects the real web application and uses an AI model to plan and write **Playwright** and **Cypress** tests. It runs them, repairs tests broken by UI changes **without ever hiding a real defect**, and reports every result against its requirement.

![TypeScript](https://img.shields.io/badge/TypeScript-5-3178c6?logo=typescript&logoColor=white)
![Node](https://img.shields.io/badge/Node.js-22%2B-339933?logo=node.js&logoColor=white)
![Platforms](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey)
![Playwright](https://img.shields.io/badge/Playwright-1.63-2EAD33?logo=playwright&logoColor=white)
![Cypress](https://img.shields.io/badge/Cypress-16-69D3A7?logo=cypress&logoColor=white)
![Electron](https://img.shields.io/badge/Electron-desktop-47848F?logo=electron&logoColor=white)
![Tests](https://img.shields.io/badge/tests-26%20unit%20%2B%201%20e2e-brightgreen)

![The desktop app after a run: 3 tests broken by a renamed button were repaired, 1 real change went to human review](docs/images/desktop-app.png)

> **Status: early-stage prototype.** This is a first step toward an AI-driven desktop agent for end-to-end test generation. The core flow works end to end and has been evaluated on two demo applications. It has not yet been tried on large real-world applications, and the APIs, file formats and UI may still change. Feedback and ideas are welcome.

---

## Contents

- [Why](#why)
- [Highlights](#highlights)
- [How it works](#how-it-works)
- [Quick start](#quick-start)
- [Using the desktop app](#using-the-desktop-app)
- [Bring your own test cases (Excel)](#bring-your-own-test-cases-excel)
- [Let AI write the test cases](#let-ai-write-the-test-cases-step-0)
- [Configuration](#configuration)
- [Outputs](#outputs)
- [Evaluation: agent vs manual automation](#evaluation-agent-vs-manual-automation)
- [Command line](#command-line)
- [Project structure](#project-structure)
- [Testing](#testing)
- [Safety model](#safety-model)
- [Limitations and roadmap](#limitations-and-roadmap)
- [Author](#author)

---

## Why

Manual test cases live in spreadsheets. Turning each one into an automated script is slow, and keeping those scripts working as the UI changes is slower. AI tools can write and "heal" tests, but they usually start from scratch rather than from a team's existing test cases, target one framework, and can't show which requirement a test covers. Worse, an over-eager healer can make a test pass by hiding a real bug.

This agent keeps the team's test cases and IDs, produces both frameworks from one plan, repairs only what is provably a script problem, and reports everything as a requirement traceability matrix (RTM).

## Highlights

- **Excel/CSV in, tests out.** Flexible header matching ("TC ID", "Test Case Id"…), row validation with clear errors, and a framework-neutral JSON format.
- **Or let AI draft the Excel.** Give a config (URL and login) and say what to test. The agent explores the page for evidence first, so expected results quote real messages.
- **Grounded AI planning.** The model may only use elements the agent actually observed on the page, including pages reached after login.
- **AI-written scripts, strictly checked.** Code is checked for syntax, an API allow-list, safety, intent and traceability, with one retry using the checker's findings.
- **Two frameworks, one plan.** Playwright `.spec.ts` and Cypress 16 `.cy.ts`.
- **Controlled self-healing.** Only "element not found" failures are repaired, with evidence from the replayed page, at most 2 attempts, and assertions frozen. In the evaluation: 10/10 injected defects caught, **0 hidden**.
- **Requirement traceability.** REQ → TC → script → first result → repairs → final result, as HTML, CSV and JSON.
- **Secrets stay local.** Only names like `DEMO_PASSWORD` reach the AI or the scripts; values live in `.env`.
- **Works offline too.** A rule-based planner and code templates need no AI key.

## How it works

The example follows one test case, **TC_001 'Valid user can log in'**, through every step. 📥 is what a step receives and 📤 is what it produces.

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 420, "nodeSpacing": 40, "rankSpacing": 50}} }%%
flowchart TB
    X["📄 <b>Excel / CSV written by a tester</b><br/>📤 <b>Out:</b> Login_TestCases.xlsx<br/>row TC_001 · 'Valid user can log in'"]
    S0["🤖 <b>Step 0 · AI drafts the test cases (optional)</b><br/>📥 <b>In:</b> config (URL, login as env names) + 'test the login page'<br/>📤 <b>Out:</b> generated TestCases.xlsx with TC_001, TC_002, …"]
    X --> I
    S0 --> I
    I["<b>1 · Import</b><br/>📥 <b>In:</b> TestCases.xlsx<br/>📤 <b>Out:</b> rows with standard columns<br/>TC_001 · Steps: Open page, Enter username, Enter password, Click Login<br/>Expected: 'Dashboard heading is visible'"]
    I --> V["<b>2 · Validate</b><br/>📥 <b>In:</b> rows<br/>📤 <b>Out:</b> TC_001.json (common format)<br/>password stored only as the name DEMO_PASSWORD, never the value"]
    V --> P["<b>3 · Inspect</b><br/>📥 <b>In:</b> TC_001.json + http://localhost:4173/login.html<br/>📤 <b>Out:</b> page snapshot of real elements<br/>#username · #password · #loginBtn 'Login'"]
    P --> PL["🤖 <b>4 · Plan</b><br/>📥 <b>In:</b> TC_001.json + page snapshot<br/>📤 <b>Out:</b> plan: fill #username, fill #password, click #loginBtn,<br/>expect heading 'Dashboard' (checked by code against the page)"]
    PL --> G["🤖 <b>5 · Generate</b><br/>📥 <b>In:</b> plan (or a fixed plan from step 8)<br/>📤 <b>Out:</b> TC_001.spec.ts (Playwright) · TC_001.cy.ts (Cypress)"]
    G --> CH["<b>6 · Check</b><br/>📥 <b>In:</b> script + plan + TC_001.json<br/>📤 <b>Out:</b> ✅ approved, or ❌ rejected with reasons<br/>(e.g. 'expected result not asserted')"]
    CH -- "❌ rejected → AI rewrites once" --> G
    CH -- "✅ approved" --> R["<b>7 · Run</b><br/>📥 <b>In:</b> approved script + real login values from .env<br/>📤 <b>Out:</b> passed / failed + error, screenshot, trace"]
    R -- "✅ passed" --> RP
    R -- "❌ element missing<br/>'#loginBtn not found'" --> RE["🤖 <b>8 · Repair</b><br/>📥 <b>In:</b> error + replay of the page up to the failed step<br/>📤 <b>Out:</b> #loginBtn → #signInBtn 'Sign In' (confidence 0.9)<br/>expected results never changed · max 2 tries"]
    RE -- "fixed selector → update script" --> G
    R -- "❌ expected result failed<br/>'Dashboard' not shown" --> H["👤 <b>Human review</b><br/>📥 <b>In:</b> failure + screenshot<br/>📤 <b>Out:</b> flagged for a tester: possible real defect<br/>(never auto-fixed)"]
    RE -- "still failing after 2 tries<br/>or low confidence" --> H
    H --> RP["<b>9 · Report</b><br/>📥 <b>In:</b> every result, repair and review<br/>📤 <b>Out:</b> RTM report (REQ_001 → TC_001 → passed / repaired / review)<br/>+ metrics: pass rate, repairs, time"]
    classDef ai fill:#e8f0fe,stroke:#2f5d93,stroke-width:2px;
    classDef human fill:#fff4e5,stroke:#b26a00,stroke-width:2px;
    classDef done fill:#e9f7ef,stroke:#2e7d32,stroke-width:2px;
    class S0,PL,G,RE ai;
    class H human;
    class RP done;
```

Blue boxes (🤖) are where the AI model is used, orange (👤) is a person, and green is the final output.

The application, not the AI, controls every step. **The AI suggests; the code decides.**

1. **Import:** reads `.xlsx`/`.csv` and maps column names.
2. **Validate:** required fields, unique IDs, valid URLs and secret *names only*. Valid rows become `TC_xxx.json`.
3. **Inspect:** a headless browser lists the page's real elements and headings. Later pages are reached by replaying earlier steps.
4. **Plan (AI):** maps "Click Login" to `#loginBtn`, values to secret names, and expected results to checks. Code then verifies the plan against the page and the test case.
5. **Generate (AI):** the model writes each Playwright and Cypress file from the verified plan.
6. **Check:** syntax, allowed APIs, no shell/files/foreign hosts/leaked secrets, every expected result asserted (comments don't count), plan selectors used, TC ID in the title, plus optional AI review. Rejected files go back to the model once.
7. **Run:** the native runners record status, time, screenshots and traces.
8. **Repair (AI):** classifies the failure. If an element is missing, it replays the earlier steps, the AI proposes a replacement, and code verifies the element exists, has the same role and confidence ≥ 0.5, and that assertions are unchanged. The fixed selector then goes back to step 5 to update the script, which is checked (6) and rerun (7). Assertion failures go to a person.
9. **Report:** the RTM and metrics.

Without an AI model, a rule-based planner and fixed templates take over steps 4, 5 and 8.

## Quick start

**Requirements:** [Node.js](https://nodejs.org) **22 LTS or newer** and Git, on Windows 10/11, macOS or Linux. Everything else (Playwright's Chromium, Electron, and optionally Cypress) is installed by the setup steps below.

### 1. Get the code

```bash
git clone https://github.com/ganeshkumar-chandrasekaran/ai-test-agent.git
cd ai-test-agent
```

### 2a. Windows: double-click

Open the `ai-test-agent` folder in File Explorer and double-click:

| Launcher | What it does |
|---|---|
| `Run Demo.bat` | First run: installs everything (a few minutes). Then runs the self-healing demo, opens the HTML report and starts the desktop app |
| `Open Desktop App.bat` | Opens just the desktop app |
| `Setup Cypress.bat` | Installs Cypress 16 and runs the demo with Cypress and Playwright |

If Windows SmartScreen warns about a downloaded file, choose **More info → Run anyway**. The `.bat` files are plain text, so you can open them in Notepad first.

### 2b. macOS: double-click

| Launcher | What it does |
|---|---|
| `Run Demo.command` | First run: installs everything. Then runs the demo, opens the report and starts the desktop app |
| `Open Desktop App.command` | Opens just the desktop app |
| `Setup Cypress.command` | Installs Cypress 16 and runs the demo with both frameworks |

If macOS says the file can't be opened, right-click it and choose **Open**. If it isn't executable after cloning, run `chmod +x *.command` once.

### 2c. Any OS: terminal

The same commands work in Windows PowerShell or Command Prompt, macOS Terminal and Linux shells:

```bash
npm install
npm run setup:browsers        # Chromium for Playwright (once)
npm run setup:cypress         # optional: Cypress 16 (once)

npm run demo                  # self-healing demo in the terminal
npm run desktop               # desktop app (Electron)
npm run ui                    # same UI in a browser: http://localhost:5174
```

Optional: create your own settings file. The demo works without one, using `.env.example`.

```bash
copy .env.example .env        # Windows (Command Prompt or PowerShell)
cp .env.example .env          # macOS / Linux
```

### What the demo shows

The demo plans and writes tests against the local **DemoShop** site (v1). It then "deploys" v2, where the Login button became `#signInBtn` "Sign In" and one error message changed, and runs the tests:

```
playwright pass rate 33.3% → 83.3% | repaired 3/4 | human review 1
cypress    pass rate 33.3% → 83.3% | repaired 3/4 | human review 1
```

TC_001, TC_002 and TC_006 are repaired (`#loginBtn → #signInBtn`). TC_003 is **not**: its expected message really changed, so it's reported for review instead of being "healed".

## Using the desktop app

| Section | What you do | What you get |
|---|---|---|
| **0 · Create test cases with AI** *(optional)* | Pick or upload a config, describe what to test, click **Generate test cases** | A generated Excel file, pre-selected for the run, with review notes |
| **1 · Test cases** | Pick a sample or upload your Excel/CSV; **Import & validate** | Valid cases, row errors and warnings, the JSON for each case |
| **2 · Generation** | Frameworks, AI model (rule-based, Claude, OpenAI-compatible, Ollama), who writes scripts, repair attempts, AI review | — |
| **3 · DemoShop test site** | For the samples only; "Deploy v2" simulates a UI change. **Untick it for your own app.** | — |
| **Run agent** | — | Live log, workflow progress, summary cards, a results table (view each script, its repairs and review reasons) and the full HTML report |

## Bring your own test cases (Excel)

Start from a copy of [`sample-data/testcases/Login_TestCases.xlsx`](sample-data/testcases). The first sheet is read; row 1 holds the headers.

| Column | Required | Example |
|---|---|---|
| Requirement ID | ✓ | `REQ_201` |
| Test Case ID | ✓ (unique) | `TC_301` |
| Title | ✓ | `Doctor can view today's appointments` |
| URL | ✓ | `https://staging.myclinic.com/login` |
| Steps | ✓ | one per line: `1. Open the login page` / `2. Enter username` / … |
| Expected Result | ✓ | `Today's appointments heading is visible` |
| Test Data | | `username=CLINIC_USER; password=CLINIC_PASSWORD` (names, not values) |
| Priority, Preconditions, Tags, Review Notes | | |

**Writing steps:** start each step with **Open / Enter / Click / Select / Tick**, and put fixed values in quotes: `Enter "Asha Rao" in the patient name field`. For a new line inside an Excel cell, press **Alt+Enter** on Windows or **Control+Option+Return** on a Mac. Writing the steps on one line as `1. … 2. … 3. …` also works.

**Writing expected results:** use a checkable form:
- `Dashboard heading is visible`
- `Error message "Invalid username or password" is displayed`
- `Cart count shows "1"`
- `URL contains "/dashboard"`

**Secrets:** put the values in `.env` (`CLINIC_PASSWORD=…`). A row with a plain-text password is rejected. Edit `.env` with any text editor, such as Notepad on Windows or TextEdit on a Mac. On a Mac, Finder hides files starting with a dot; press **Cmd+Shift+.** to show them.

## Let AI write the test cases (step 0)

```json
{
  "app_name": "DemoShop",
  "start_url": "http://localhost:4173/login.html",
  "credentials": { "username": "env:DEMO_USERNAME", "password": "env:DEMO_PASSWORD" },
  "id_prefix": { "requirement": "REQ", "test_case": "TC", "start": 401 },
  "exploration": { "submit_empty_form": true, "try_wrong_password": true, "log_in": true },
  "max_test_cases": 8
}
```

```bash
npm run agent -- author sample-data/configs/demoshop.config.json \
  --request "Test the login page: valid login, a wrong password and empty fields" \
  --provider anthropic --run
```

1. **Explore (no AI):** opens the page, submits the empty form, optionally tries a wrong password (off by default; it can lock real accounts) and logs in. Real messages are recorded.
2. **AI writes the test cases** from your request and that evidence. It sees only page details and secret *names*.
3. **Validate:** the same validator as hand-written Excel, with one retry carrying the errors.
4. **Excel:** written to `output/generated/` with a **Review Notes** column and an **About** sheet. Review it, then run it.

Plain-text credentials in a config are moved to `.env` automatically (with a warning). Without an AI model, a basic evidence-based set is generated instead.

## Configuration

`.env` (copy from [`.env.example`](.env.example)):

| Variable | Purpose |
|---|---|
| `DEMO_USERNAME`, `DEMO_PASSWORD`, … | Test-data values referenced from Excel or a config |
| `AI_PROVIDER` | `rule-based` (default, offline) · `anthropic` · `openai` · `ollama` |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` | Claude |
| `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `OPENAI_MODEL` | Any OpenAI-compatible endpoint |
| `OLLAMA_BASE_URL`, `OLLAMA_MODEL` | Local model |
| `GENERATION_MODE` | `ai` (the model writes scripts) or `template` |
| `AI_COST_PER_1K_INPUT_TOKENS`, `AI_COST_PER_1K_OUTPUT_TOKENS` | Optional cost metric |

## Outputs

Every run writes `output/run-<timestamp>/`:

```
01-import/     validation-report.json, testcases/TC_xxx.json
02-inspect/    page snapshots
03-plan/       TC_xxx.plan.json (+ repaired plans)
04-scripts/    playwright/*.spec.ts, cypress/*.cy.ts (+ repaired / rejected attempts)
05-run/        runner results, screenshots, traces
report/        report.html, rtm.csv, rtm.json, summary.json, ai-usage.json
```

## Evaluation: agent vs manual automation

`npm run evaluate` runs the agent and a hand-written baseline (`evaluation/manual-baseline/`) on 9 test cases across **14 app versions**: the correct app, 3 UI changes and 10 injected defects. Rule-based planner, Playwright:

![Evaluation chart](docs/images/evaluation-chart.png)

| | Agent | Manual scripts |
|---|---|---|
| Pass rate on the correct app | 100% | 100% |
| Injected defects detected | 10/10 | 10/10 |
| UI-change runs passing (before → after repair) | 70.4% → **100%** | 85.2% (4 scripts need manual fixes) |
| Defects hidden by repair (false heals) | **0** | – |
| Hand-written test code | 0 lines | 88 lines |

The agent's first-run locators (`#id`) are more brittle than an engineer's role and label locators, but controlled repair recovers every UI break while never hiding a defect. Engineer-effort figures need real timing: `evaluation/effort-log.csv` ships with SAMPLE rows.

```bash
npm run evaluate -- --providers rule-based,anthropic --frameworks playwright,cypress
```

## Command line

```bash
npm run agent -- import  <file.xlsx|csv>                       # validate only
npm run agent -- inspect <url>                                 # list page elements
npm run agent -- author  <config.json> --request "…" [--run]   # step 0
npm run agent -- run     <file.xlsx|csv> [--frameworks playwright,cypress]
                         [--provider rule-based|anthropic|openai|ollama]
                         [--generation ai|template] [--only TC_001,TC_002]
                         [--max-repairs 2] [--ai-review|--no-ai-review]
npm run demo:site                                              # DemoShop + ClinicBook on :4173
```

## Project structure

```
src/
  core/        importer, validator, inspector, env, types (common JSON schema)
  author/      step 0: config loading, exploration, AI test-case authoring
  ai/          AI providers, planner (LLM + rule-based), multi-page exploration, matching
  generate/    AI code generation prompts, framework templates
  check/       script checker (syntax, API, safety, intent, traceability)
  run/         Playwright and Cypress runners
  repair/      failure classification, evidence replay
  report/      RTM and metrics
  eval/        evaluation metrics and charts
  demo/        DemoShop/ClinicBook server and evaluation variants
  ui/          local server for the desktop UI
  pipeline.ts  orchestrates steps 1–9
desktop/       Electron shell and UI
*.bat          Windows launchers (Run Demo, Open Desktop App, Setup Cypress)
*.command      macOS launchers (same three)
sample-data/   test-case files, app configs, demo sites
evaluation/    manual baseline, effort log, results
tests/         unit tests and the end-to-end test
```

## Testing

```bash
npm test            # 26 unit tests: no browser, no API key
npm run test:e2e    # AI-written script, feedback retry and repair, with a simulated model in a real browser
npm run typecheck
```

## Safety model

- Secrets are environment-variable **names** everywhere except the browser at run time. They are never in prompts, scripts or reports.
- Every AI output is validated against facts: the inspected page, the original test case, the runner's result.
- Generated code may not use shell, file or network calls, `page.evaluate`, `cy.exec`/`cy.task`, other hosts, or `.only`/`.skip`.
- Repair never changes an assertion, needs evidence on the page, and stops after 2 attempts.
- Local servers bind to `127.0.0.1` only.

## Limitations and roadmap

- **Locators:** the inspector prefers `#id`. Role- and label-first locators with a stored fallback would survive more UI changes without repair.
- **Not supported yet:** CAPTCHA, iframes, file upload and drag-and-drop; such cases go to human review.
- **Evaluation:** so far run on two synthetic apps. Next: a real application, an independent manual baseline, and repeated online-LLM runs for variance and cost.
- **Platforms:** developed and tested on macOS and Linux; the Windows launchers and path handling are written for Windows but have not yet been run on a Windows machine.
- **Out of scope for the prototype:** ETM/Polarion integration, CI/CD pipelines and mobile testing.

## Author

**Ganeshkumar Chandrasekaran** · [@ganeshkumar-chandrasekaran](https://github.com/ganeshkumar-chandrasekaran)
