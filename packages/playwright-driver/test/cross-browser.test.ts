import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  PlaywrightUiDriver,
  describeBrowserLaunchError,
  resolveBrowserSelection,
  BROWSER_ENGINES,
  type BrowserChannel,
  type BrowserEngine,
} from "../src/index.js";

const fixtureUrl = pathToFileURL(
  fileURLToPath(new URL("./fixtures/lead-new.html", import.meta.url)),
).href;

function withBrowserEnv(
  env: Record<string, string | undefined>,
  run: () => void,
): void {
  const saved = new Map<string, string | undefined>();
  for (const [name, value] of Object.entries(env)) {
    saved.set(name, process.env[name]);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  try {
    run();
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test("browser selection defaults to chromium and honours options over env", () => {
  withBrowserEnv(
    { ORGSAATHI_BROWSER: undefined, ORGSAATHI_BROWSER_CHANNEL: undefined },
    () => {
      assert.deepEqual(resolveBrowserSelection({}), {
        engine: "chromium",
        channel: undefined,
        explicit: false,
      });
      assert.equal(new PlaywrightUiDriver({}).browserEngine, "chromium");
      assert.equal(new PlaywrightUiDriver({}).browserChannel, undefined);
    },
  );
  withBrowserEnv(
    { ORGSAATHI_BROWSER: "firefox", ORGSAATHI_BROWSER_CHANNEL: undefined },
    () => {
      assert.equal(resolveBrowserSelection({}).engine, "firefox");
      // An explicit option wins over the environment.
      assert.equal(
        resolveBrowserSelection({ browser: "webkit" }).engine,
        "webkit",
      );
      assert.equal(new PlaywrightUiDriver({}).browserEngine, "firefox");
    },
  );
  withBrowserEnv(
    { ORGSAATHI_BROWSER: undefined, ORGSAATHI_BROWSER_CHANNEL: "msedge" },
    () => {
      const selection = resolveBrowserSelection({});
      assert.equal(selection.engine, "chromium");
      assert.equal(selection.channel, "msedge");
      assert.equal(selection.explicit, true);
    },
  );
});

test("invalid browser or channel fails at setup with a clear message", () => {
  assert.throws(
    () => resolveBrowserSelection({ browser: "safari" }),
    /Unknown browser "safari"\. Use one of: chromium, firefox, webkit/,
  );
  assert.throws(
    () => resolveBrowserSelection({ channel: "opera" }),
    /Unknown browser channel "opera"\. Use one of: chrome, msedge/,
  );
  assert.throws(
    () => resolveBrowserSelection({ browser: "firefox", channel: "chrome" }),
    /channel "chrome" only works with the chromium engine, not firefox/,
  );
  assert.throws(
    () => new PlaywrightUiDriver({ browser: "webkit", channel: "msedge" }),
    /only works with the chromium engine, not webkit/,
  );
  withBrowserEnv({ ORGSAATHI_BROWSER: "netscape" }, () => {
    assert.throws(() => new PlaywrightUiDriver({}), /Unknown browser "netscape"/);
  });
});

test("launch error text names the engine and the install command", () => {
  assert.match(
    describeBrowserLaunchError("firefox", undefined, new Error("Executable doesn't exist")),
    /Could not launch the firefox browser engine:.*npx playwright install firefox/,
  );
  assert.match(
    describeBrowserLaunchError(
      "webkit",
      undefined,
      new Error("Host system is missing dependencies to run browsers."),
    ),
    /missing system libraries.*npx playwright install-deps webkit/,
  );
  assert.match(
    describeBrowserLaunchError("chromium", "msedge", new Error("not found")),
    /"msedge" channel.*Install Microsoft Edge/,
  );
});

test("an explicitly requested engine never falls back to another browser", async () => {
  const driver = new PlaywrightUiDriver({
    browser: "firefox",
    executablePath: "/nonexistent/orgsaathi-firefox",
    timeoutMs: 5000,
  });
  await assert.rejects(
    () => driver.launch(),
    /Could not launch the firefox browser engine/,
  );
  await driver.close();
});

/** Drive the local Lead fixture end to end in one engine/channel. */
async function driveFixture(
  driver: PlaywrightUiDriver,
): Promise<void> {
  await driver.launch();
  assert.ok(driver.browserVersion, "browser version reported after launch");
  await driver.navigateScreen(
    { id: "s", type: "ui.screen", object: "Lead", screen: "New", children: [] },
    {},
  );
  await driver.setField({
    id: "a",
    type: "ui.setField",
    object: "Lead",
    field: "LastName",
    value: "Sharma",
  });
  await driver.setField({
    id: "b",
    type: "ui.setField",
    object: "Lead",
    field: "Company",
    value: "Acme",
  });
  await driver.setField({
    id: "c",
    type: "ui.setField",
    object: "Lead",
    field: "Status",
    value: "New",
  });
  await driver.click({ id: "d", type: "ui.click", label: "Save" });
  const result = await driver.readField({
    id: "e",
    type: "ui.assert",
    label: "Result",
    expected: "Lead created",
  });
  assert.equal(result, "Lead created");
}

for (const engine of BROWSER_ENGINES) {
  test(`local Lead page runs in ${engine}`, async (t) => {
    const driver = new PlaywrightUiDriver({
      browser: engine as BrowserEngine,
      screenUrlTemplate: () => fixtureUrl,
      timeoutMs: 10000,
    });
    try {
      await driveFixture(driver);
      t.diagnostic(`${engine} ran, version ${driver.browserVersion}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/Could not launch/.test(message)) {
        // Engine not installed / system libraries missing on this
        // machine: skip honestly instead of claiming coverage.
        return t.skip(`${engine} unavailable: ${message.split("\n")[0]}`);
      }
      throw error;
    } finally {
      await driver.close();
    }
  });
}

for (const channel of ["chrome", "msedge"] as BrowserChannel[]) {
  test(`local Lead page runs in the ${channel} channel when installed`, async (t) => {
    const driver = new PlaywrightUiDriver({
      browser: "chromium",
      channel,
      screenUrlTemplate: () => fixtureUrl,
      timeoutMs: 10000,
    });
    try {
      await driveFixture(driver);
      t.diagnostic(`${channel} channel ran, version ${driver.browserVersion}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/Could not launch/.test(message)) {
        return t.skip(`${channel} channel unavailable: ${message.split("\n")[0]}`);
      }
      throw error;
    } finally {
      await driver.close();
    }
  });
}
