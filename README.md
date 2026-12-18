# OrgSaathi

**Your org's companion for Salesforce testing.**

OrgSaathi is a free, open-source Windows desktop application for
Salesforce test automation. Build tests by right-clicking fields in a
live org, verify data with API and SOQL steps in the same test, and run
everything locally or in CI — no code required, no licence fees, no
sales calls.

![OrgSaathi Studio](apps/desktop/screenshots/studio.png)

> Status: working build, pre-release. Studio, Step Builder capture,
> Runner with live Executions, metadata auto-fetch with Org Explorer,
> Test Management, AI Authoring, and the CLI are built and test-covered
> (125+ automated tests). OAuth sign-in and metadata field
> identification are proven against a real org. Honest gaps: embedded
> capture and a full live-org run still need final proof on a Windows
> machine, the signed Windows installer is built in CI, and Cloud
> Runner / AI Agent Testing are later phases. See
> [docs/roadmap.md](docs/roadmap.md).

## Why OrgSaathi

Salesforce teams need regression tests that survive three platform
releases a year. Existing tools in this space are heavy, expensive, and
quote-only. OrgSaathi is built on three ideas:

1. **Metadata-first identification.** Steps store the object and field
   API name, not fragile page selectors, so tests keep working when
   layouts and releases change.
2. **Embedded capture.** The browser lives inside the app. Right-click a
   field, get a pre-filled step, press Add & Do. No browser extension
   to install.
3. **Open source, end to end.** Studio, Step Builder, Runner, Test
   Management, and CLI are all free under the MIT licence. Optional
   hosted services may come later; the core tool never will be locked.

## Features

- **Studio** — three-pane workspace: test tree, step editor, and a
  plain-English step checklist with pass/fail status.
- **Step Builder** — embedded-browser capture; right-click a field and
  get a metadata-filled draft step with Add / Add & Do.

  ![Step Builder capture](apps/desktop/screenshots/capture-proof.png)

- **Metadata auto-fetch + Org Explorer** — connect and your org's
  objects and fields fetch in the background, cache to disk, and stay
  browsable and searchable, with a Refresh button.

  ![Org Explorer](apps/desktop/screenshots/org-explorer.png)

- **Runner** — Playwright execution with live progress, pause-on-error,
  breakpoints, failure screenshots, run video, and HTML reports.

  ![Executions](apps/desktop/screenshots/executions.png)

- **API + UI in one test** — create, read, update, delete, SOQL, and
  Convert Lead steps alongside UI steps, variables passed between them.
- **Depth** — control flow, data-driven CSV/JSON tests, callable
  tests, full assertions, and a CLI for CI.
- **Test Management** — plans, suites, cycles, defects, and dashboards
  inside the app. Nothing to install in your Salesforce org.

  ![Test Management](apps/desktop/screenshots/test-management.png)

- **AI Authoring** — plain-language test generation with your own LLM
  key, validated against org metadata, plus self-healing suggestions.

  ![AI Authoring](apps/desktop/screenshots/ai-authoring.png)

- **OAuth only** — PKCE sign-in in your system browser. OrgSaathi
  never asks for your Salesforce password.

Planned: Cloud Runner (parallel cloud execution) and AI Agent Testing
(conversation testing for Salesforce AI agents).

## Quick start

Users: download the Windows installer from GitHub Releases when
published, create the External Client App
([docs/oauth-setup.md](docs/oauth-setup.md)), connect your sandbox or
developer org, and record your first test. Full walkthrough:
[docs/user-guide.md](docs/user-guide.md).

Developers:

```bash
git clone https://github.com/rakesh-attri/QASathi.git
cd QASathi
npm install
npx playwright install chromium
npm run build && npm test
node apps/cli/dist/src/cli.js validate examples/account-crud/account-crud.testcase.json
node apps/cli/dist/src/cli.js run examples/lead-conversion/lead-conversion.testcase.json --dry-run
```

Examples: [examples/](examples/) — lead conversion, account CRUD with
assertions, and data-driven CSV tests, all validated by the CLI.

## Architecture

Electron + React + TypeScript desktop app over framework-free
TypeScript packages shared with the CLI:

```text
apps/desktop   Studio, Step Builder, Executions, Test Management UI
apps/cli       orgsaathi validate / run for local and CI use
packages/core          test format, validator, variables, wording
packages/palette       step catalogue (38 step types)
packages/salesforce    PKCE OAuth, REST/SOQL client, metadata cache
packages/capture       field identification, fallback ladder, collector
packages/runner        step engine, reports, readable failures
packages/playwright-driver  UI + API drivers for real execution
packages/test-management    plans, suites, cycles, defects, dashboard
packages/ai-authoring       bring-your-own-key generation and healing
```

Details: [docs/architecture.md](docs/architecture.md) and
[docs/technical-plan.md](docs/technical-plan.md).

## Roadmap status

| Phase | Status |
|---|---|
| P0 Spike | Complete — live-org OAuth + metadata proof |
| P1 Studio | Built — UI, connections, project files, Org Explorer |
| P2 Step Builder | Built — embedded capture proven on mock; live Lightning proof pending |
| P3 Runner | Built — driver, Executions, debug, reports, video |
| P4 Depth | Built — control flow, data-driven, callable tests, CLI |
| P5 Test Management | Built — plans, suites, cycles, defects, dashboard |
| P6 Launch | In progress — packaging config, docs, website; signed installer via CI |
| P7 Cloud + AI | AI Authoring built; Cloud Runner and AI Agent Testing planned |

## Documentation

- [User guide](docs/user-guide.md)
- [Getting started](docs/getting-started.md)
- [OAuth setup](docs/oauth-setup.md)
- [FAQ](docs/faq.md) · [Troubleshooting](docs/troubleshooting.md)
- [Architecture](docs/architecture.md) · [Roadmap](docs/roadmap.md)
- [Release guide](docs/release.md) · [Contributing](CONTRIBUTING.md)

## Principles

- English everywhere; built for an international community.
- OAuth only. OrgSaathi never asks for your Salesforce password.
- Local-first. Tests are JSON files in your project folder, friendly to
  Git. Cloud is optional, never required.
- Original name, design, and copy. "Salesforce" is used only to
  describe compatibility.

## Licence

MIT — see [LICENSE](LICENSE). The OrgSaathi name and logo remain
trademarks of the project owner; forks must use their own branding.
