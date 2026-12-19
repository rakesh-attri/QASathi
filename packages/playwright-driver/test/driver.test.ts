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
  describeVideoError,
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
  // Lookup steps carry the metadata label; it must be tried, and the
  // reference-field "Name" rendering is a candidate too.
  assert.deepEqual(
    labelCandidates({ object: "Contact", field: "AccountId", fieldLabel: "Account Name" }),
    ["Account Name", "Contact Account Id", "Account Id", "Account", "AccountId"],
  );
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
    if (u.includes("executeAnonymous")) {
      return Response.json({ compiled: true, success: true });
    }
    if (u.includes("/query")) {
      return u.includes("ConvertedAccountId")
        ? Response.json({ totalSize: 1, done: true, records: [{ IsConverted: true, ConvertedAccountId: "001000000000001AAA", ConvertedContactId: "003000000000001AAA", ConvertedOpportunityId: "006000000000001AAA" }] })
        : Response.json({ totalSize: 1, done: true, records: [{ Id: "00Q1", Status: "New" }] });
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
  const converted = await api.convertLead("00Q000000000001AAA", { createOpportunity: true });
  assert.equal(converted.accountId, "001000000000001AAA");
  assert.equal(converted.contactId, "003000000000001AAA");
  assert.equal(converted.opportunityId, "006000000000001AAA");
  assert.deepEqual(calls.map((c) => c.method), ["POST", "PATCH", "GET", "DELETE", "GET", "GET"]);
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

test("video options plumbing and ffmpeg warning text", () => {
  const plain = new PlaywrightUiDriver({});
  assert.equal(plain.recordingVideo, false);
  assert.equal(plain.videoPath, undefined);
  assert.equal(plain.videoWarning, undefined);
  const recording = new PlaywrightUiDriver({ recordVideoDir: "/tmp/orgsaathi-video" });
  assert.equal(recording.recordingVideo, true);
  assert.equal(recording.videoPath, undefined);
  assert.match(
    describeVideoError(new Error("Executable doesn't exist at .../ffmpeg-linux")),
    /npx playwright install ffmpeg/,
  );
  assert.match(describeVideoError(new Error("disk full")), /not recorded \(disk full\)/);
});

test("recorded run produces a video file, or warns without crashing", async (t) => {
  if (launchError) return t.skip(`browser unavailable: ${launchError.message.split("\n")[0]}`);
  const videoDir = await mkdtemp(join(tmpdir(), "orgsaathi-video-"));
  const warnings: string[] = [];
  const videoDriver = new PlaywrightUiDriver({
    screenUrlTemplate: () => fixtureUrl,
    screenshotDir,
    recordVideoDir: videoDir,
    onWarning: (m) => warnings.push(m),
    timeoutMs: 10000,
  });
  await videoDriver.launch();
  await videoDriver.navigateScreen(
    { id: "v1", type: "ui.screen", object: "Lead", screen: "New", children: [] },
    {},
  );
  await videoDriver.close();
  if (videoDriver.videoWarning) {
    // Graceful path: warning surfaced, run itself worked.
    assert.deepEqual(warnings, [videoDriver.videoWarning]);
    assert.equal(videoDriver.videoPath, undefined);
  } else {
    assert.ok(videoDriver.videoPath, "videoPath set after close");
    assert.ok(existsSync(videoDriver.videoPath!), `video exists at ${videoDriver.videoPath}`);
  }
});
