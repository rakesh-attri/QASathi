# OrgSaathi — Final Plan

**Your org's companion for Salesforce testing.**
Windows desktop application · Salesforce test automation · 18 Dec 2026

Language and naming rules (set by Rakesh, 18 Dec 2026): everything in
English for an international audience. No third-party product names,
module names, or brand terms from the reference product are used anywhere
in OrgSaathi materials, code, or marketing. "Salesforce" is used only
nominatively to describe compatibility. All module names below are our own.

Research base: `research/` (official documentation review, market and
reviews research, reference video notes). Parity matrix:
`replica/features.csv` (61 features, 26 must-have). Design tokens:
`replica/design/tokens.json` (12/12 WCAG AA pairs passing). Brand:
`replica/brand.md`.

## 1. What we are building

A complete Salesforce test automation suite as one Windows application,
with our own name, colours, copy, and design:

- **Studio** — three panes: icon rail (Tests, Files, Plans, Executions,
  Explorer, Settings, AI Assistant) and test tree | step editor |
  plain-English step checklist
- **Step Builder** — embedded browser inside the app; right-click a field
  to add it to the test; draft step pre-filled from org metadata;
  Add / Add & Do
- **Runner** — Playwright-based execution engine, live progress,
  screenshots, reports
- **Test Management** — our own module, inside the Windows app. Not a
  Salesforce package: nothing to install in the customer's org, no org
  permissions or package upgrades to manage. Scope: plans, suites, cycles,
  defects, dashboards. Release management is cut from the first version;
  it can be added later only if customers ask for it. This module is
  needed for team parity, but it is not core — it ships in P5, after the
  authoring and execution core is sellable.
- **Cloud Runner** — parallel cloud execution (later phase)
- **AI Authoring** — plain-language test generation, bring-your-own
  LLM key, self-healing locators
- **AI Agent Testing** — conversation testing for Salesforce AI agents

Demo target: **Create and Convert Lead** — connect an org, create a test,
capture steps by right-clicking, add API steps, run green, re-run in a
second environment. No code, about 10 minutes.

## 2. Why we can win (research-based)

Users of the incumbent tool love low-code authoring and metadata-based
field identification. Their consistent complaints are slowness (a heavy
Java desktop, 16 GB RAM recommended), expensive quote-only pricing,
slow onboarding (implementation reported at about four months),
hard-to-read logs, and capture that requires a separate browser extension.
Nearly all competitors are also quote-only.

OrgSaathi's three differentiators:

1. **Lightweight, with embedded capture** — no browser extension to
   install; JavaScript/JSON core instead of Java/XML.
2. **Open source** — the full automation tool is free and open source
   (decision by Rakesh, 18 Dec 2026). No licence fees, no sales calls,
   no seat counting. Anyone can inspect, self-host, and contribute.
   Revenue, if pursued later, comes from optional hosted Cloud Runner,
   support, and training — never from locking the core tool.
3. **Readable failures** — every failed step explains itself in plain
   language with a screenshot.

## 3. Design (our own)

Deep teal `#0F766E` primary, amber `#B45309` highlight, dark teal sidebar
`#0B2E2A`, slate neutrals, Inter typeface, 4/8 spacing scale, radius
6/8/12. Layout patterns are industry-standard; colours, logo, icons, and
copy are original. Logo brief: a checkmark merged with a play symbol.
Screen inventory: S01–S28 (see plan history), all labels written fresh.

Our module vocabulary (use only these names): Studio, Step Builder,
Runner, Test Management, Cloud Runner, AI Authoring, AI Agent Testing,
Org Explorer, Variable Picker, Environment Profiles.

## 4. Architecture

```
OrgSaathi.exe — Electron + React + TypeScript
├─ Renderer: Studio, Test Management, dashboards
├─ Salesforce service: OAuth only (never a password), REST/SOQL,
│  metadata (Describe) cache per connection
├─ Capture service: embedded Chromium with a preload field-identification
│  script; right-click capture inside the app
├─ Runner service: Playwright, step engine, screenshots, reports
├─ Storage: JSON test files in a project folder (Git-friendly),
│  SQLite for run history and settings
└─ NSIS installer, code-signed, auto-update
Cloud (later, optional): hosted Cloud Runner workers
```

Core principle: **metadata-first identification**. Each step stores
`{object, fieldApiName, interaction, value}`; label/ARIA is the fallback,
CSS selectors are the last resort. This is what keeps tests alive across
Salesforce releases.

## 5. Roadmap with acceptance criteria

A phase is complete only when its proof exists (screenshots/video) and the
parity score is updated. Estimates are focused-work estimates, not promises.

| Phase | Deliverable | Proof required | Parity |
|---|---|---|---|
| P0 Spike, 1 week | App shell, OAuth sign-in, field identification | 5 Lead fields identified in a real org; replay after refresh; video | ~5% |
| P1 Studio, 2–3 weeks | Three-pane UI, tree, editor, checklist, connections | Create/save/reopen a test without defects | ~20% |
| P2 Step Builder, 2–3 weeks | Embedded capture, right-click, Add & Do | A captured test runs untouched | ~35% |
| P3 Runner, 2–3 weeks | Engine, live run, reports, API/SOQL steps | Create and Convert Lead demo green | ~50% |
| P4 Depth, 3–4 weeks | Full palette, data-driven tests, personas, debug, CLI | CLI run passes in CI | ~65% |
| P5 Test Management, 3–4 weeks | Plans, suites, cycles, defects, dashboards | Scheduled cycle produces a report | ~78% |
| P6 Launch, 2 weeks | Public repository, code signing, releases, docs, website, community beta | An external user downloads, installs, and runs a first test | ~82% |
| P7 Cloud + AI, months | Parallel cloud runs, AI authoring, AI agent testing | 10 tests in parallel in the cloud | 90%+ |

First public release: **P0–P4 plus P6, roughly 3–4 months.**
Full-suite parity: 6+ months.

## 6. First sprint (P0)

Days 1–2: Electron/React skeleton, design tokens, Studio shell.
Days 3–4: OAuth flow and front-door session in the embedded browser.
Days 5–7: Field-identification spike (shadow DOM traversal,
label to API-name resolution via metadata).
Days 8–10: Save a captured step and replay it after refresh;
video proof; go/no-go report; parity update.

## 7. Risks

- Lightning component/shadow-DOM identification — the P0 spike exists to
  prove this first; if it fails, we change approach before building UI.
- Salesforce seasonal releases — regression suite every release; a
  permanent, budgeted cost.
- Code signing and SmartScreen reputation — certificate before launch,
  reputation built through beta.
- OrgSaathi trademark/domain checks — still to run; legal search before
  spending on brand.
- Scope creep — the parity matrix is the single source of truth; a new
  feature means a new row, not silent work.

## 8. Open source model

- The full tool — Studio, Step Builder, Runner, Test Management, CLI —
  is open source. Nothing essential is held back behind a paywall.
- Licence: **Apache-2.0 recommended** (permissive, enterprise-friendly,
  includes a patent grant; companies can adopt it without legal friction).
  MIT is the simpler alternative. Rakesh to confirm.
- Development in the open from P0: public GitHub repository, issues,
  roadmap, contribution guide, code of conduct.
- Community is a feature: Salesforce admins and QA engineers worldwide can
  add step types, cloud coverage, and translations.
- Sustainability later, if wanted: optional hosted Cloud Runner, paid
  support/training, sponsorships. The core stays free forever.
- Trademark note: open source code does not give away the OrgSaathi name;
  name/logo remain Rakesh's, which protects the brand from forks
  impersonating the project.

## 9. Decisions

Made: standalone product · whole Windows application · name **OrgSaathi** ·
plan before build · English everywhere · no third-party product or module
names anywhere · Test Management is our own in-app module, never a
Salesforce package, release management cut from v1 · **full automation
tool, open source**.

Open: Electron stack approval · licence (Apache-2.0 recommended vs MIT) ·
**start the P0 spike?**
