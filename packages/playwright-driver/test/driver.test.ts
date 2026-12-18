import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runTestCase, type TestCase } from "@orgsaathi/runner";
import { SalesforceRestClient } from "@orgsaathi/salesforce";
import {
  PlaywrightUiDriver,
  SalesforceApiDriver,
  defaultScreenUrl,
  humanizeFieldName,
  labelCandidates,
} from "../src/index.js";

test("label candidates cover object-prefixed and bare forms", () => {
  assert.equal(humanizeFieldName("Lead_Status__c"), "Lead Status");
  assert.deepEqual(labelCandidates({ object: "Lead", field: "Status" }), [
    "Lead Status",
    "Status",
  ]);
  assert.deepEqual(labelCandidates({ object: "Lead", label: "Lead Status" }), [
    "Lead Status",
    "Status",
  ]);
  assert.deepEqual(labelCandidates({ object: "Lead", field: "LastName" }), [
    "Lead Last Name",
    "Last Name",
    "LastName",
  ]);
});

test("default screen URLs follow Lightning routes", () => {
  assert.equal(
    defaultScreenUrl("https://example.my.salesforce.com/", { type: "ui.screen", object: "Lead", screen: "New", children: [] }, {}),
    "https://example.my.salesforce.com/lightning/o/Lead/new",
  );
  assert.equal(
    defaultScreenUrl("https://example.my.salesforce.com", { type: "ui.screen", object: "Lead", recordId: "{LeadId}", children: [] }, { LeadId: "00Q1" }),
    "https://example.my.salesforce.com/lightning/r/Lead/00Q1/view",
  );
});

test("SalesforceApiDriver maps runner calls to the REST client", async () => {
  const calls: Array<{ url: string; method: string }> = [];
  const fetchMock = async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    calls.push({ url: u, method: init?.method ?? "GET" });
    if (u.includes("/query")) {
      return Response.json({ totalSize: 1, done: true, records: [{ Id: "00Q1", Status: "New" }] });
    }
    if (init?.method === "POST") return Response.json({ id: "00Q1", success: true, errors: [] });
    return new Response(null, { status: 204 });
  };
  const client = new SalesforceRestClient({
    instanceUrl: "https://example.my.salesforce.com",
    accessToken: "test-token",
    fetch: fetchMock as typeof fetch,
  });
  const api = new SalesforceApiDriver(client);
  const created = await api.create("Lead", { LastName: "Sharma" });
  assert.equal(created.id, "00Q1");
  await api.update("Lead", "00Q1", { Status: "Working" });
  const rows = await api.soql("SELECT Id, Status FROM Lead WHERE Id = '00Q1'");
  assert.equal(rows[0].Status, "New");
  await api.delete("Lead", "00Q1");
  assert.deepEqual(calls.map((c) => c.method), ["POST", "PATCH", "GET", "DELETE"]);
});

const fixtureUrl = pathToFileURL(
  fileURLToPath(new URL("./fixtures/lead-new.html", import.meta.url)),
).href;

let driver: PlaywrightUiDriver;
let screenshotDir: string;
let launchError: Error | undefined;

before(async () => {
  screenshotDir = await mkdtemp(join(tmpdir(), "orgsaathi-driver-"));
  driver = new PlaywrightUiDriver({
    screenUrlTemplate: () => fixtureUrl,
    screenshotDir,
    timeoutMs: 10000,
  });
  try {
    await driver.launch();
  } catch (error) {
    // No browser available (bundled Chromium not downloaded and no system
    // Chrome): integration tests skip, unit tests still run.
    launchError = error as Error;
  }
});

after(async () => {
  await driver.close();
});

test("runner drives a shadow-DOM Lead form end to end", async (t) => {
  if (launchError) return t.skip(`browser unavailable: ${launchError.message.split("\n")[0]}`);
  const fetchMock = async (url: string | URL, init?: RequestInit) => {
    if (String(url).includes("/query")) {
      return Response.json({ totalSize: 1, done: true, records: [{ Id: "00Q1", Status: "New" }] });
    }
    return Response.json({ id: "00Q1", success: true, errors: [] });
  };
  const api = new SalesforceApiDriver(
    new SalesforceRestClient({
      instanceUrl: "https://example.my.salesforce.com",
      accessToken: "test-token",
      fetch: fetchMock as typeof fetch,
    }),
  );

  const testCase: TestCase = {
    formatVersion: 1,
    name: "Create and Convert Lead",
    connection: "DemoEnv",
    steps: [
      { id: "s1", type: "salesforce.connect", connection: "DemoEnv" },
      {
        id: "s2",
        type: "ui.screen",
        object: "Lead",
        screen: "New",
        children: [
          { id: "s3", type: "ui.setField", object: "Lead", field: "LastName", value: "Sharma" },
          { id: "s4", type: "ui.setField", object: "Lead", field: "Company", value: "Acme" },
          // Field API name is Status; the form label is "Lead Status".
          { id: "s5", type: "ui.setField", object: "Lead", field: "Status", value: "New" },
          { id: "s6", type: "ui.click", label: "Save" },
          { id: "s7", type: "ui.assert", label: "Result", expected: "Lead created" },
        ],
      },
      {
        id: "s8",
        type: "api.create",
        object: "Lead",
        fields: { LastName: "ApiLead", Company: "Acme" },
        output: { id: "LeadId" },
      },
      {
        id: "s9",
        type: "api.soql",
        query: "SELECT Id, Status FROM Lead WHERE Id = '{LeadId}'",
        assert: [{ field: "Status", equals: "New" }],
      },
    ],
  };

  const report = await runTestCase(testCase, { ui: driver, api });
  assert.equal(
    report.status,
    "passed",
    report.results.map((r) => `${r.path} ${r.status} ${r.error ?? ""}`).join("\n"),
  );
  assert.equal(report.variables.LeadId, "00Q1");

  const shot = await driver.screenshot();
  assert.ok(existsSync(shot), `screenshot exists at ${shot}`);
});

test("failure produces a screenshot through the runner", async (t) => {
  if (launchError) return t.skip(`browser unavailable: ${launchError.message.split("\n")[0]}`);
  const api = new SalesforceApiDriver(
    new SalesforceRestClient({
      instanceUrl: "https://example.my.salesforce.com",
      accessToken: "test-token",
      fetch: (async () => Response.json({})) as typeof fetch,
    }),
  );
  const report = await runTestCase(
    {
      formatVersion: 1,
      name: "Failing assert",
      steps: [
        {
          id: "f1",
          type: "ui.screen",
          object: "Lead",
          screen: "New",
          children: [
            { id: "f2", type: "ui.assert", object: "Lead", field: "Company", expected: "Nope" },
          ],
        },
      ],
    },
    { ui: driver, api },
  );
  assert.equal(report.status, "failed");
  const failed = report.results.find((r) => r.status === "failed");
  assert.ok(failed?.screenshot && existsSync(failed.screenshot));
});
