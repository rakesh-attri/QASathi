# OrgSaathi User Guide

OrgSaathi is a free, open-source Windows desktop app for Salesforce
test automation. You build tests by right-clicking fields in a live
org, mix UI steps with API and SOQL steps in the same test, and run
everything locally or in CI. No code required.

## 1. Connect your org

OrgSaathi signs in with OAuth 2.0 and PKCE. It never asks for your
Salesforce password or security token.

1. Create the External Client App in your org once — follow
   [oauth-setup.md](oauth-setup.md) exactly, including all three
   callback URL lines.
2. In OrgSaathi, open **Connections**, paste the Consumer Key, choose
   Production or Sandbox, and click Connect.
3. Your system browser opens Salesforce's own login page. Sign in
   there (MFA and SSO work as usual) and approve.
4. Back in OrgSaathi the connection shows your instance URL. Metadata
   fetch starts automatically in the background; progress shows in
   the status bar. Use a sandbox or developer org for testing, never
   production data.

Refresh tokens are stored encrypted by your operating system. Access
can be revoked any time in Salesforce Setup.

## 2. Explore metadata

Open **Explorer** (Org Explorer) to browse objects and fields fetched
from your org: labels, API names, types, picklist values, and required
markers. Search filters the tree. **Refresh Metadata** re-fetches when
your org changes. "Add API Create step" on any object appends a
pre-filled create step to your test.

## 3. Record a test with Step Builder

1. Create or open a test in **Studio**. The checklist on the right
   shows steps in plain English.
2. Launch **Step Builder**. Your org opens in the embedded browser,
   already signed in.
3. Right-click a field, for example Lead Status on the New Lead form.
   A draft step opens, pre-filled from org metadata: page structure,
   field details, interaction type, waits, and options.
4. Choose **Add** to save the step, or **Add & Do** to save and run it
   immediately.
5. Repeat for the rest of the form, then capture the Save button.

Steps store the object and field API name, not fragile page
selectors, so tests survive layout and release changes. If a field
cannot be identified from metadata, the draft step says so and shows
the fallback it used — nothing is guessed silently.

You can also add steps from the **Palette**: control flow (If, For
Each, While, Switch), UI, Salesforce (Connect, Create, Read, Update,
Delete, SOQL, Convert Lead), data, assertions, and utilities.

## 4. Add assertions and variables

- API create steps can save output variables, for example
  `{LeadId}`. Later steps reference them anywhere: SOQL queries,
  field values, assertions.
- SOQL steps assert field values on the first record, for example
  `IsConverted` equals `true` after a Convert Lead step.
- Assert steps check values, labels, messages, counts, and API
  results, with plain-language failure explanations.

See [../examples/](../examples/) for complete, validated examples:
lead conversion, account CRUD, and data-driven CSV tests.

## 5. Run a test

Press **Run** in Studio. The **Executions** view streams live step
progress, shows durations, and attaches a screenshot plus a readable
explanation to any failure. Options:

- **Pause on error** — stop at the first failure; Continue or Abort.
- **Breakpoints** — tick Breakpoint on a step in the editor.
- **Video** — runs can record a WebM video of the browser session.
- **Export HTML report** — a self-contained report with every step,
  status, screenshot, and video link.

## 6. Test Management

The **Plans** view is OrgSaathi's own test management module, inside
the app — nothing to install in your org:

- **Plans and suites** organise tests into nested suites.
- **Cycles** seed items from suites and track each item's status:
  not run, running, passed, failed, blocked, skipped.
- **Defects** record severity and status next to the cycle that found
  them.
- **Dashboard** shows pass rate, cycle progress, and open defects.

## 7. AI Authoring

Open **AI Assistant**, describe the test in plain language, and paste
your own LLM API key (bring-your-own-key; the key stays in memory and
is never saved or logged). Generated steps are validated against your
org metadata before you add them: unknown fields are flagged, never
invented. Self-healing suggestions propose metadata-backed repairs
for failed steps, with confidence and reasoning — they only suggest;
you approve.

## 8. CLI

The same engine runs headless for CI:

```bash
orgsaathi validate path/to/test.testcase.json
orgsaathi run path/to/test.testcase.json --dry-run
orgsaathi run path/to/test.testcase.json --data rows.csv --report report.html --video ./videos
```

Real runs read `ORGSAATHI_INSTANCE_URL` and `ORGSAATHI_ACCESS_TOKEN`
from the environment; tokens are never printed. Exit codes: 0 pass,
1 fail or invalid, 2 usage error.

## 9. CI

Run the CLI in any CI system that can run Node 20+:

```yaml
- uses: actions/setup-node@v4
  with: { node-version: 20 }
- run: npm ci && npm run build
- run: npx playwright install chromium
- run: node apps/cli/dist/src/cli.js run examples/account-crud/account-crud.testcase.json --report report.html
  env:
    ORGSAATHI_INSTANCE_URL: ${{ secrets.ORGSAATHI_INSTANCE_URL }}
    ORGSAATHI_ACCESS_TOKEN: ${{ secrets.ORGSAATHI_ACCESS_TOKEN }}
```

Store credentials as CI secrets. A JWT bearer flow for headless
service users is planned; until then, supply a short-lived access
token from your own OAuth flow.
