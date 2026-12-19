# Integrations

`@orgsaathi/integrations` connects Test Management to the tools
around it: Jira for defects, CSV/XML interchange for plans, cases
and results, and webhooks for run-finished notifications. All
credentials are supplied by the caller per session, held in memory
only, and never logged or stored.

## Jira defect sync

```ts
import { JiraClient } from '@orgsaathi/integrations';

const jira = new JiraClient({
  baseUrl: 'https://your-team.atlassian.net',
  email: process.env.JIRA_EMAIL!,
  apiToken: process.env.JIRA_API_TOKEN!, // Atlassian API token, not a password
  projectKey: 'QA',
});

// Create an issue from a defect; the key is stored on the defect.
const ref = await jira.createAndLinkDefect(defect); // defect.externalRef = { provider: 'jira', key: 'QA-42', ... }

// Pull the Jira status onto the defect, or push the defect status out.
await jira.syncDefectStatus(defect);
await jira.pushDefectStatus(defect);
```

- Configuration is validated up front and reports every problem at
  once (missing token, non-https URL, bad project key).
- Severity maps to Jira priority (critical → Highest … trivial → Low);
  the description carries the OrgSaathi defect id and failing test.
- Creating a second issue for an already-linked defect is refused, so
  sync cannot create duplicates.
- Status mapping: To Do/Open → `open`, In Progress/In Review →
  `in-progress`, Resolved/Fixed → `fixed`, Done/Closed → `closed`,
  Reopened → `reopened`. Push uses the workflow transition whose
  target status matches, and errors readably listing the transitions
  actually available.
- Persist Test Management state after syncing; the link and last
  external status live on `defect.externalRef`.

## CSV / XML interchange

Export from real Test Management state (nothing is invented to fill
a column):

```ts
import { exportPlansCsv, exportCasesCsv, exportResultsCsv, exportToXml } from '@orgsaathi/integrations';
```

- `exportPlansCsv` — one row per plan with suite/cycle counts.
- `exportCasesCsv` — one row per case (ID, Title, Section, Plan,
  Type, Path, latest result) in the column shape common
  test-management tools import.
- `exportResultsCsv` — one row per run, including the linked tracker
  key (e.g. `QA-42`) for defects raised from that run.
- `exportToXml` — plans, suites as sections of cases, and a results
  block, XML-escaped.

Import generic CSV test cases from a spreadsheet or another tool:

```ts
import { importTestCasesCsv, importedCasesToTestRefs } from '@orgsaathi/integrations';

const { cases, errors } = importTestCasesCsv(csvText);
// cases: { title, section?, description?, steps?, expected?, priority?, type? }
// errors: rows skipped (e.g. no title), with row numbers
const refs = importedCasesToTestRefs(cases); // stable ids for a suite
```

Header names are matched case-insensitively with common aliases
(Title/Name/Summary, Section/Suite/Folder, Steps, Expected Result…).
A missing title column is a clear error naming the columns found.
Imported steps text is returned for review; OrgSaathi never invents
executable steps from prose — author them in Step Builder or with AI
Authoring, then link the case.

## Run-finished webhooks

```ts
import { buildRunFinishedPayload, notifyRunFinished } from '@orgsaathi/integrations';

await notifyRunFinished(
  { url: process.env.ORGSAATHI_WEBHOOK_URL!, secret: process.env.ORGSAATHI_WEBHOOK_SECRET },
  buildRunFinishedPayload({
    testName: 'Create lead', status: 'failed', durationMs: 1200,
    summary: { total: 5, passed: 4, failed: 1, skipped: 0 },
    cycle: { id: cycle.id, name: cycle.name },
  }),
);
```

Payload: `{ event: 'run.finished', finishedAt, test, status,
durationMs?, summary?, cycle?, plan?, message?, reportUrl? }`, sent
as JSON with `X-OrgSaathi-Event: run.finished`. When a secret is
configured, `X-OrgSaathi-Signature: sha256=<hmac>` signs the exact
body so receivers can verify authenticity. URLs must be https (http
allowed only for localhost receivers). A rejected delivery throws
with the HTTP status and a short response excerpt; callers that must
not fail a run over a webhook should catch and log.
