# Architecture

OrgSaathi is a Windows desktop application built with Electron, React,
and TypeScript. It is local-first: tests live in your project folder,
and the cloud is optional.

## Overview

```
OrgSaathi.exe — Electron + React + TypeScript
├─ Renderer: Studio, Test Management, dashboards
├─ Salesforce service: OAuth only (never a password), REST/SOQL,
│  metadata (Describe) cache per connection
├─ Capture service: embedded Chromium with a preload
│  field-identification script; right-click capture inside the app
├─ Runner service: Playwright, step engine, screenshots, reports
├─ Storage: JSON test files in a project folder (Git-friendly),
│  SQLite for run history and settings
└─ NSIS installer, code-signed, auto-update
Cloud (later, optional): hosted Cloud Runner workers
```

## Core principle: metadata-first identification

Every UI step stores `{object, fieldApiName, interaction, value}`.
At runtime the Runner resolves the field through Salesforce metadata
first, then accessible label/ARIA, and only as a last resort through
DOM structure. CSS selectors are never the primary locator. This is
what keeps tests alive across layout changes and platform releases.

## Modules

| Module | Responsibility |
|---|---|
| Studio | Three-pane workspace: test tree, step editor, checklist |
| Step Builder | Embedded-browser capture, draft steps, Add / Add & Do |
| Runner | Step engine, live progress, screenshots, reports |
| Test Management | Plans, suites, cycles, defects, dashboards (in-app) |
| Cloud Runner | Parallel cloud execution (later phase) |
| AI Authoring | Plain-language generation, bring-your-own LLM key |
| AI Agent Testing | Conversation testing for Salesforce AI agents |
| Org Explorer | Browse org objects/fields, drag into tests |
| Variable Picker | Insert variables and functions into step fields |
| Environment Profiles | Per-environment connection overrides |

## Data model

Project, Connection (org, environment, persona), TestCase, Step (type,
parameters, variables in/out), PageObject, TestPlan, Suite, Cycle,
Execution, StepResult (status, duration, screenshot), Defect, Schedule.

Test files are JSON, one file per test case, designed to diff cleanly
in Git. Run history and settings live in SQLite. OAuth tokens are kept
in the operating system's encrypted credential store, never in project
files.

## Security rules

- OAuth only. OrgSaathi never asks for or stores a Salesforce password.
- Production orgs are opt-in with explicit warnings; sandbox and
  developer orgs are the default.
- No telemetry that includes org data. Any future analytics is opt-in
  and documented.
