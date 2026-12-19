import { test } from "node:test";
import assert from "node:assert/strict";
import { runTestCase, type Drivers, type TestCase } from "../src/index.js";

/** Fake page: Lead Status = New, toast shown, label "Lead Status". */
function fakeDrivers(overrides: Partial<Drivers["ui"]> = {}): Drivers {
  return {
    ui: {
      async setField() {},
      async click() {},
      async readField(step) {
        return step.field === "Company" ? "OrgSaathi App Co 123" : "New";
      },
      async readMessage() { return "Lead \"AppRun123\" was created."; },
      async readLabel() { return "Lead Status"; },
      ...overrides,
    },
    api: {
      async create(_o, fields) { return { ...fields, id: "00Q1" }; },
      async update() {},
      async delete() {},
      async soql() { return [{ Id: "00Q1", Status: "New", Company: "OrgSaathi App Co 123" }]; },
    },
  };
}

const base = (steps: TestCase["steps"], variables?: Record<string, string>): TestCase => ({
  formatVersion: 1, name: "Assertions", variables, steps,
});

async function expectPass(steps: TestCase["steps"], drivers = fakeDrivers(), variables?: Record<string, string>) {
  const report = await runTestCase(base(steps, variables), drivers);
  assert.equal(report.status, "passed", JSON.stringify(report.results.filter((r) => r.status === "failed")));
  return report;
}

async function expectFail(steps: TestCase["steps"], pattern: RegExp, drivers = fakeDrivers(), variables?: Record<string, string>) {
  const report = await runTestCase(base(steps, variables), drivers);
  assert.equal(report.status, "failed");
  const failed = report.results.find((r) => r.status === "failed");
  assert.match(failed?.explanation ?? "", pattern);
  return report;
}

test("ui.readAssert equals: pass and fail with field name in message", async () => {
  await expectPass([{ type: "ui.readAssert", object: "Lead", field: "Status", fieldLabel: "Lead Status", expected: "New" }]);
  await expectFail(
    [{ type: "ui.readAssert", object: "Lead", field: "Status", fieldLabel: "Lead Status", expected: "Working" }],
    /Expected the Lead Status field to equal "Working" but found "New"/,
  );
});

test("ui.readAssert contains: text verify pass and fail", async () => {
  await expectPass([{ type: "ui.readAssert", object: "Lead", field: "Company", contains: "OrgSaathi" }]);
  await expectFail(
    [{ type: "ui.readAssert", object: "Lead", field: "Company", contains: "Other Co" }],
    /Expected the Company field to contain "Other Co" but found "OrgSaathi App Co 123"/,
  );
});

test("ui.readAssert read-only stores variable", async () => {
  const report = await expectPass([
    { type: "ui.readAssert", object: "Lead", field: "Status", output: { value: "LeadStatus" } },
    { type: "assert.value", actual: "{LeadStatus}", equals: "New" },
  ]);
  assert.equal(report.variables.LeadStatus, "New");
});

test("assert.message toast text: pass and meaningful fail", async () => {
  await expectPass([{ type: "assert.message", expectedMessage: "was created" }]);
  await expectFail(
    [{ type: "assert.message", expectedMessage: "was deleted" }],
    /Expected the message "was deleted" to be shown but it was not found/,
  );
  await expectFail(
    [{ type: "assert.message", expectedMessage: "was created" }],
    /No toast or message was visible/,
    fakeDrivers({ async readMessage() { return ""; } }),
  );
});

test("assert.label: pass and fail", async () => {
  await expectPass([{ type: "assert.label", object: "Lead", field: "Status", expectedLabel: "Lead Status" }]);
  await expectFail(
    [{ type: "assert.label", object: "Lead", field: "Status", expectedLabel: "Status" }],
    /Expected the Status label to equal "Status" but found "Lead Status"/,
  );
});

test("assert.value equals/contains/notEquals: pass and fail", async () => {
  await expectPass([
    { type: "assert.value", actual: "{Name}", equals: "AppRun123" },
    { type: "assert.value", actual: "{Name}", contains: "AppRun" },
  ], fakeDrivers(), { Name: "AppRun123" });
  await expectFail(
    [{ type: "assert.value", actual: "{Name}", equals: "Other" }],
    /Expected the value to equal "Other" but found "AppRun123"/,
    fakeDrivers(), { Name: "AppRun123" },
  );
  await expectFail(
    [{ type: "assert.value", actual: "{Name}", contains: "XYZ" }],
    /Expected the value to contain "XYZ" but found "AppRun123"/,
    fakeDrivers(), { Name: "AppRun123" },
  );
});

test("assert.count: pass and fail", async () => {
  await expectPass(
    [{ type: "assert.count", variable: "Rows", equals: 2 }],
    fakeDrivers(), { Rows: "a,b" },
  );
  await expectFail(
    [{ type: "assert.count", variable: "Rows", equals: 3 }],
    /Expected \{Rows\} to have 3 items but found 2/,
    fakeDrivers(), { Rows: "a,b" },
  );
});

test("assert.apiResult and SOQL assert: pass and fail", async () => {
  await expectPass([
    { type: "api.soql", query: "SELECT Status FROM Lead", assert: [{ field: "Status", equals: "New" }] },
    { type: "assert.apiResult", assert: [{ field: "Company", contains: "OrgSaathi" }] },
  ]);
  await expectFail(
    [{ type: "api.soql", query: "SELECT Status FROM Lead", assert: [{ field: "Status", equals: "Closed" }] }],
    /Expected Status to equal "Closed" but found "New"/,
  );
  await expectFail(
    [{ type: "assert.apiResult", assert: [{ field: "Status", equals: "New" }] }],
    /No API result yet/,
  );
});
