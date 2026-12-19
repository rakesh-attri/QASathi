# @orgsaathi/playwright-driver

Real Runner drivers for OrgSaathi:

- **PlaywrightUiDriver** — executes UI steps via Playwright, in Chromium
  by default, or Firefox/WebKit when requested (see Browser setup).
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

Cross-browser runs: pass `browser: "firefox"` or `browser: "webkit"`
(or set `ORGSAATHI_BROWSER`) after installing that engine once with
`npx playwright install firefox` / `npx playwright install webkit`.
On Linux, WebKit may also need system libraries:
`npx playwright install-deps webkit` (administrator rights). For a
branded browser already on the machine, pass `channel: "chrome"`
(Google Chrome) or `channel: "msedge"` (Microsoft Edge), or set
`ORGSAATHI_BROWSER_CHANNEL`; channels only work with the chromium
engine. An explicitly requested engine or channel is never silently
replaced with another browser — launch fails with a plain-language
error naming what is missing and how to install it.

If the Chromium download is unavailable, point the driver at any
Chromium/Chrome executable with the `executablePath` option or the
`ORGSAATHI_CHROMIUM_PATH` environment variable. With nothing
requested, the driver falls back to system Chrome/Chromium/Edge
channels when the bundled Chromium is missing, and the integration
tests skip while unit tests still run.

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
