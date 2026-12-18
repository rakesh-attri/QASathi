# OrgSaathi — Final Technical Plan

Version 1.0 · 18 Dec 2026 · Status: approved direction, P0 spike next
Companion documents: [plan.md](plan.md) (product plan),
[architecture.md](architecture.md), [roadmap.md](roadmap.md),
[design.md](design.md), [feature-matrix.csv](feature-matrix.csv)

Rules that govern all technical work:

- English everywhere. No third-party product or module names in code,
  comments, docs, or UI. Our vocabulary: Studio, Step Builder, Runner,
  Test Management, Cloud Runner, AI Authoring, AI Agent Testing,
  Org Explorer, Variable Picker, Environment Profiles.
- Open source, MIT licence, developed in the open in this repository.
- OAuth only. The app never asks for or stores a Salesforce password.
- Local-first. Cloud is optional, never required.
- Metadata-first field identification. CSS selectors are a last resort.

## 1. Technology stack

| Layer | Choice | Why |
|---|---|---|
| Desktop shell | Electron (latest stable) | Embedded Chromium for capture, proven for this product class |
| UI | React + TypeScript | Team familiarity, component ecosystem |
| Build | Vite + electron-builder | Fast dev loop, NSIS Windows installer |
| Automation | Playwright (bundled Chromium) | Reliable browser control, screenshots, tracing |
| State | Zustand | Small, predictable, no boilerplate |
| Local database | SQLite (better-sqlite3) | Run history, settings, metadata cache index |
| Test format | JSON files in project folder | Git-friendly diffs, human-readable |
| Secrets | OS credential store via Electron safeStorage | Tokens encrypted at rest |
| CLI | Node.js, same core packages | CI execution without the GUI |
| Tests | Vitest (unit), Playwright (app E2E) | Fast unit loop, real-window verification |
| CI | GitHub Actions | Build, test, and release on every push |

Version policy: pin exact versions in `package.json`, upgrade Electron
and Playwright deliberately each quarter, and run the regression suite
against Salesforce seasonal releases (Spring, Summer, Winter).

## 2. Repository structure

```
QASathi/
├─ apps/
│  ├─ desktop/          Electron app (main, preload, renderer)
│  └─ cli/              Headless runner for CI
├─ packages/
│  ├─ core/             Step model, test format, variable engine
│  ├─ salesforce/       OAuth, REST/SOQL client, metadata cache
│  ├─ capture/          Field identification, draft-step builder
│  ├─ runner/           Step engine, Playwright driver, reporting
│  ├─ palette/          Built-in step type definitions
│  └─ ui/               Shared React components and design tokens
├─ docs/                This plan and companion documents
├─ examples/            Sample projects (Create and Convert Lead)
└─ .github/workflows/   CI: build, test, release
```

Monorepo with npm workspaces. Packages are framework-free TypeScript
where possible so the CLI and desktop app share the same engine.

## 3. Desktop architecture

```
┌────────────────────────────────────────────────────────────┐
│ Renderer (React)                                           │
│ Studio · Step Builder panel · Test Management · dashboards │
└───────────────▲──────────────────────┬─────────────────────┘
                │ typed IPC (preload)  │
┌───────────────┴──────────────────────▼─────────────────────┐
│ Main process services                                      │
│ ProjectService   SalesforceService   CaptureService        │
│ RunnerService    StorageService      UpdateService         │
├────────────────────────────────────────────────────────────┤
│ Embedded browser (WebContentsView)   Playwright Chromium   │
│ Salesforce Lightning for capture     Test execution        │
└────────────────────────────────────────────────────────────┘
```

- The renderer never touches Node APIs directly. A preload script
  exposes a typed, minimal IPC bridge; every channel is declared in
  `packages/core` so main and renderer cannot drift.
- Long work (runs, metadata sync) happens in the main process or a
  utility process, never blocking the UI. Progress streams to the
  renderer as events.
- The embedded browser and the Runner share session handling: capture
  what you see, replay what you captured.

## 4. Salesforce integration

### Authentication

OrgSaathi deliberately does **not** ask for a Salesforce username,
password, and security token. That is the legacy SOAP login pattern:
the tool stores the user's actual password, MFA and SSO break it,
security-token resets silently break every connection, and Salesforce
is progressively restricting password-based API login. For an
open-source desktop app it is also the wrong trust model — users
should never type their org password into a third-party window.

Instead, interactive sign-in uses **OAuth 2.0 authorization-code flow
with PKCE** (Proof Key for Code Exchange):

1. The user clicks "Connect org" and picks Production or Sandbox.
2. OrgSaathi generates a one-time secret (`code_verifier`) and sends
   only its SHA-256 hash (`code_challenge`) with the authorization
   request, opened in the user's system browser at Salesforce's own
   login page (`login.salesforce.com` or `test.salesforce.com`).
3. The user signs in directly with Salesforce — password, MFA, and SSO
   are handled by Salesforce and never touch OrgSaathi.
4. Salesforce redirects back to a local loopback address
   (`http://127.0.0.1:<port>/callback`) with a short-lived code.
5. OrgSaathi exchanges the code **plus the original `code_verifier`**
   for an access token and refresh token. Because only the hash was
   sent earlier, an intercepted code is useless without the verifier.
   This is what makes PKCE safe for a public desktop client that
   cannot hide a client secret.
6. The refresh token is stored OS-encrypted; access tokens live in
   memory and are refreshed silently. Revoking access is one click in
   Salesforce Setup, and no password change is ever needed.

Requirements and limits, stated plainly:

- A Connected App / External Client App registration provides the
  client ID and callback configuration. For the open-source build the
  client ID is public by design; PKCE is what protects the flow.
- Org admins can approve, restrict, or revoke the app centrally, and
  refresh-token policies (expiry, IP ranges) still apply.
- Device flow is the fallback for restricted environments; JWT bearer
  flow is planned later for headless CI service users.
- Device flow as a fallback for restricted environments.
- Refresh tokens stored with Electron `safeStorage` (OS-encrypted).
  Access tokens live in memory only.
- Front-door session URL bridges the OAuth session into the embedded
  browser and the Runner, so capture and execution act as the same user.
- Connections represent personas (profile/permission set). Environment
  Profiles override org, user, and variables per environment
  (sandbox, QA, production) without editing tests.
- Production connections are opt-in, clearly labelled, and guarded by
  confirmation before destructive steps.

### APIs and metadata

- REST API for CRUD and composite requests; SOQL via query endpoints;
  Bulk API for large data steps (later phase).
- Describe metadata cached per connection: objects, fields, types,
  picklist values, record types, layouts where available. Cache is
  versioned by org and refreshed on demand or on release change.
- Org Explorer renders the cached metadata tree; dragging an object
  into a test creates an API step with a field picker.

## 5. Capture engine (Step Builder)

Goal: right-click any field in Lightning and receive a correct,
metadata-backed draft step.

Pipeline:

1. A preload script injected into the embedded browser listens for
   context-menu events and walks the DOM, piercing shadow roots, to
   find the interactive element and its label, role, and component
   ancestry (record page, related list, modal, flow screen).
2. The capture service matches label + page context against cached
   Describe metadata to resolve `{object, fieldApiName}`. Ambiguity is
   surfaced in the draft form, never guessed silently.
3. A draft step opens in the Step Builder panel: Page Structure,
   Field Details, Interaction Type (Set, Clear, Click, Read/Assert),
   Waits, Options. Add saves the step; Add & Do also executes it
   immediately so authoring continues on the next screen.
4. Screen-context parent steps ("On Lead New screen") are created
   automatically, enabling auto-navigation at run time.

Fallback ladder when metadata resolution fails: accessible label/ARIA,
then component-relative DOM path, then a user-confirmed custom locator.
Every fallback is visible in the step and flagged for repair.

## 6. Test format

One JSON file per test case. Human-readable, diff-friendly, versioned.

```json
{
  "formatVersion": 1,
  "name": "Create and Convert Lead",
  "connection": "DemoEnv",
  "steps": [
    { "type": "salesforce.connect", "connection": "DemoEnv" },
    { "type": "ui.screen", "object": "Lead", "screen": "New",
      "children": [
        { "type": "ui.setField", "object": "Lead",
          "field": "LastName", "value": "Sharma" },
        { "type": "ui.setField", "object": "Lead",
          "field": "Company", "value": "Acme" },
        { "type": "ui.click", "label": "Save" }
      ] },
    { "type": "api.create", "object": "Lead",
      "fields": { "LastName": "ApiLead", "Company": "Acme" },
      "output": { "id": "LeadId" } },
    { "type": "api.soql",
      "query": "SELECT Id, Status FROM Lead WHERE Id = '{LeadId}'",
      "assert": [{ "field": "Status", "equals": "New" }] }
  ]
}
```

Rules: stable step IDs for reporting and repair; variables referenced
as `{Name}`; secrets never stored in test files; format migrations are
explicit and tested.

## 7. Runner engine

- Executes steps sequentially with a variable context passed between
  steps; callable tests declare input/output parameters.
- UI steps resolve fields metadata-first at run time, wait for
  component readiness (not fixed sleeps), and auto-navigate to screen
  contexts.
- Debug controls: breakpoints, step forward/backward, pause on error,
  Step To (jump execution to a chosen step), abort.
- Every step records status, duration, and a screenshot on failure
  (optionally on every step). Failures produce a plain-language
  explanation: what was expected, what was found, where it stopped.
- Reports: HTML and CSV export, run history in SQLite, optional
  JUnit XML for CI.
- CLI (`orgsaathi run`) executes the same engine headlessly with
  exit codes for Jenkins, GitHub Actions, GitLab, and Azure DevOps.

## 8. Step palette

Built-in step types, grouped for the drag-and-drop palette:

- **Control:** If, For Each, While, Switch, Break, Group, Finally
- **UI:** On Screen, Set Field, Click, Select, Lookup, Read/Assert,
  Wait For, Screenshot
- **Salesforce:** Connect, Create, Read, Update, Delete, SOQL, Apex
  (later), Navigate
- **Data:** Set Variable, Read CSV/Excel/JSON, Database Query (later)
- **Assert:** Value, Label, Message, Count, API Result
- **Utility:** Comment, Fail Test, Log, Custom JavaScript step

Custom steps are JavaScript with a typed API, sandboxed, versioned
with the project. The palette is data-driven so the community can add
step types without touching the engine.

## 9. Test Management (in-app)

Plans, suites, cycles, defects, and dashboards live inside the desktop
app, stored in SQLite with JSON export. Nothing is installed in the
customer's Salesforce org. Scheduling runs locally first; the optional
Cloud Runner adds parallel cloud execution in a later phase. Release
management is out of scope for v1.

## 10. AI features (later phases)

- AI Authoring: plain-language prompt to draft steps, using the user's
  own LLM API key (provider-agnostic). Generated steps are ordinary
  steps, reviewed before saving.
- Self-healing: when a locator fails, propose a metadata-backed repair
  and ask before applying. Never silently rewrite a test.
- AI Agent Testing: scripted conversations against Salesforce AI
  agents with outcome assertions.

## 11. Packaging and updates

- electron-builder NSIS installer for Windows 10/11 (x64), per-user
  install by default, code-signed before public launch.
- Auto-update from GitHub Releases; update channel stable/beta.
- Playwright Chromium bundled; first-run size and startup time are
  tracked as release criteria (target: cold start under 3 seconds on
  a mid-range laptop, installer under 250 MB).

## 12. Testing strategy

- Unit tests for core, capture matching, variable engine, and format
  migrations (Vitest), run in CI on every push.
- Contract tests against a mocked Salesforce API for the client and
  metadata cache.
- App E2E tests drive the real Electron window (Playwright).
- A reference regression project (Create and Convert Lead) runs
  against a developer org before each release and at every Salesforce
  seasonal release.
- No test ever runs against production data.

## 13. Security and privacy

- OAuth only; tokens in OS-encrypted storage; no passwords anywhere.
- Renderer sandboxed, context isolation on, strict IPC allowlist.
- Custom JavaScript steps run sandboxed with no filesystem or network
  access unless explicitly granted per project.
- No telemetry containing org data. Any future analytics is opt-in
  and documented in the open.

## 14. Delivery plan

| Phase | Technical deliverable | Acceptance proof |
|---|---|---|
| P0 Spike, 1 week | Electron/React skeleton, design tokens, OAuth sign-in, embedded browser, field-identification proof | 5 Lead fields identified in a real org; captured step replays after refresh; video |
| P1 Studio, 2–3 weeks | Three-pane UI, project/test tree, step editor, checklist, connections | Create/save/reopen a test; format round-trip tests green |
| P2 Step Builder, 2–3 weeks | Capture pipeline, draft-step form, Add & Do, screen contexts | Captured test runs untouched |
| P3 Runner, 2–3 weeks | Step engine, live progress, screenshots, reports, API/SOQL steps | Create and Convert Lead demo green end to end |
| P4 Depth, 3–4 weeks | Full palette, data-driven tests, personas, debug controls, CLI | CLI run passes in GitHub Actions |
| P5 Test Management, 3–4 weeks | Plans, suites, cycles, defects, dashboards, scheduling | Scheduled cycle produces a report |
| P6 Launch, 2 weeks | Signed installer, auto-update, docs site, community beta | External user installs and runs a first test |
| P7 Cloud + AI, months | Cloud Runner, AI Authoring, self-healing, AI Agent Testing | 10 parallel cloud tests; AI-drafted test runs |

## 15. P0 spike, day by day

- Days 1–2: Monorepo scaffold, Electron + React shell, design tokens,
  Studio layout mock, CI workflow (build + unit tests).
- Days 3–4: OAuth sign-in (PKCE + loopback), token storage, front-door
  session in the embedded browser, connection list UI.
- Days 5–7: Capture preload script, shadow-DOM traversal, label to
  API-name resolution against Describe metadata; identify 5 Lead form
  fields and show the draft-step data.
- Days 8–10: Save one captured step to a JSON test file, replay it
  after a page refresh, record video proof, update parity score,
  go/no-go report.

Go criteria: field identification is metadata-backed for standard
Lightning record forms, and replay survives refresh. If either fails,
we fix the approach before building Studio UI on top of it.

## 16. Key risks and mitigations

| Risk | Mitigation |
|---|---|
| Lightning shadow DOM / component changes | Metadata-first resolution, fallback ladder, seasonal regression suite |
| Salesforce auth changes | OAuth-first design, device-flow fallback, no password dependency |
| Electron size/startup | Performance budgets as release criteria, lazy-loaded modules |
| Scope creep | Feature matrix is the single source of truth; new scope means a new row |
| Single-maintainer load | Open development, contribution guide, modular packages |
| Brand/trademark | Original name and design; legal search before brand spend |
