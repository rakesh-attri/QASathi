# OrgSaathi

**Your org's companion for Salesforce testing.**

OrgSaathi is a free, open-source Windows desktop application for
Salesforce test automation. Build tests by right-clicking fields in a
live org, verify data with API and SOQL steps in the same test, and run
everything locally or in CI — no code required, no licence fees, no
sales calls.

> Status: early development. The roadmap and architecture are public;
> the first proof-of-concept (P0 spike) is in progress. Star the repo to
> follow along, and see [docs/roadmap.md](docs/roadmap.md) for phases.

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

## What is planned

- **Studio** — three-pane workspace: test tree, step editor, and a
  plain-English step checklist with pass/fail status.
- **Step Builder** — embedded browser capture with metadata-filled
  draft steps and Add / Add & Do.
- **Runner** — Playwright-based execution, live progress, screenshots,
  readable failure explanations, HTML/CSV reports.
- **API + UI in one test** — create, read, update, delete, and SOQL
  steps alongside UI steps, with variables passed between them.
- **Test Management** — plans, suites, cycles, defects, and dashboards
  inside the app. Nothing to install in your Salesforce org.
- **AI Authoring** — plain-language test generation with your own LLM
  key, plus self-healing locators.
- **AI Agent Testing** — conversation testing for Salesforce AI agents.
- **Cloud Runner** — parallel cloud execution (later phase).

Demo target: **Create and Convert Lead** — connect an org, capture the
form, convert the lead, verify by API, re-run in a second environment.
No code, about ten minutes.

## Getting started

OrgSaathi is not released yet. Developers can follow the build from
source once the P0 spike lands; see
[docs/getting-started.md](docs/getting-started.md).

## Documentation

- [Architecture](docs/architecture.md) — how the app is put together
- [Roadmap](docs/roadmap.md) — phases, acceptance criteria, parity targets
- [Design](docs/design.md) — design system, colours, layout patterns
- [Final Plan](docs/plan.md) — the complete product plan
- [Contributing](CONTRIBUTING.md) — how to help build OrgSaathi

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
