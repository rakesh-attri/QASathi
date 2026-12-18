# @orgsaathi/playwright-driver

Real Runner drivers for OrgSaathi:

- **PlaywrightUiDriver** — executes UI steps in Chromium via Playwright.
  Fields are found by accessible label using metadata-first identification:
  a step stores object + field API name, and label variants are tried
  ("Lead Status" and "Status" for `Lead.Status`). Clicks resolve by
  button/link role and name. Waits are for component readiness (network
  idle, target label visible), never fixed sleeps. Screenshots are saved
  to a configurable directory; the Runner requests one on failure.
- **SalesforceApiDriver** — adapts the `@orgsaathi/salesforce` REST client
  to the Runner `ApiDriver` interface (create, update, delete, SOQL).

## Browser setup

Install the bundled Chromium once:

```bash
npx playwright install chromium
```

If the download is unavailable, point the driver at any Chromium/Chrome
executable with the `executablePath` option or the
`ORGSAATHI_CHROMIUM_PATH` environment variable. Without a browser, the
driver falls back to system Chrome/Chromium/Edge channels, and the
integration tests skip while unit tests still run.

## Usage

```ts
import { runTestCase } from "@orgsaathi/runner";
import { SalesforceRestClient } from "@orgsaathi/salesforce";
import { PlaywrightUiDriver, SalesforceApiDriver } from "@orgsaathi/playwright-driver";

const ui = new PlaywrightUiDriver({
  baseUrl: "https://example.my.salesforce.com",
  frontDoorUrl, // from the OAuth session, establishes login
  screenshotDir: "orgsaathi-screenshots",
});
const api = new SalesforceApiDriver(
  new SalesforceRestClient({ instanceUrl, accessToken }),
);
const report = await runTestCase(testCase, { ui, api });
await ui.close();
```

Screen contexts navigate to Lightning routes by default
(`/lightning/o/{object}/new`, `/lightning/r/{object}/{recordId}/view`);
pass `screenUrlTemplate` to override.
