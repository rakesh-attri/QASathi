import { test } from "node:test";
import assert from "node:assert/strict";
import {
  runTestCase,
  reportToCsv,
  interpolate,
  type Drivers,
  type TestCase,
} from "../src/index.js";

function fakeDrivers(overrides: Partial<Drivers> = {}): Drivers & { calls: string[] } {
  const calls: string[] = [];
  const fields = new Map<string, string>([["Data_Quality__c", "3"]]);
  const drivers: Drivers = {
    ui: {
      async connect(connection) { calls.push(`connect:${connection}`); },
      async navigateScreen(step) { calls.push(`screen:${step.object}:${step.screen}`); },
      async setField(step) {
        calls.push(`set:${step.field}=${step.value}`);
        fields.set(step.field ?? step.label ?? "", step.value);
      },
      async click(step) { calls.push(`click:${step.label}`); },
      async readField(step) {
        const value = fields.get(step.field ?? step.label ?? "");
        if (value == null) throw new Error(`Field ${step.field} not found on page`);
        return value;
      },
      async screenshot() { return "fake-screenshot.png"; },
    },
    api: {
      async create(object, createFields) {
        calls.push(`api.create:${object}:${createFields.LastName}`);
        return { id: "00Q000000000001", ...createFields };
      },
      async update(object, id) { calls.push(`api.update:${object}:${id}`); },
      async delete(object, id) { calls.push(`api.delete:${object}:${id}`); },
      async soql(query) {
        calls.push(`api.soql:${query}`);
        return [{ Id: "00Q000000000001", Status: "New" }];
      },
    },
  };
  return { ...drivers, ...overrides, calls };
}

const leadTest: TestCase = {
  formatVersion: 1,
  name: "Create and Convert Lead",
  connection: "DemoEnv",
  steps: [
    { type: "salesforce.connect", connection: "DemoEnv" },
    {
      type: "ui.screen", object: "Lead", screen: "New",
      children: [
        { type: "ui.setField", object: "Lead", field: "LastName", label: "Last Name", value: "Sharma" },
        { type: "ui.setField", object: "Lead", field: "Company", label: "Company", value: "Acme" },
        { type: "ui.click", label: "Save" },
        { type: "ui.assert", object: "Lead", field: "Data_Quality__c", label: "Data Quality", expected: "3" },
      ],
    },
    {
      type: "api.create", object: "Lead",
      fields: { LastName: "ApiLead", Company: "Acme" },
      output: { id: "LeadId" },
    },
    {
      type: "api.soql",
      query: "SELECT Id, Status FROM Lead WHERE Id = '{LeadId}'",
      assert: [{ field: "Status", equals: "New" }],
    },
  ],
};

test("happy path: Create and Convert Lead style test passes end to end", async () => {
  const drivers = fakeDrivers();
  const report = await runTestCase(leadTest, drivers);
  assert.equal(report.status, "passed");
  assert.equal(report.summary.failed, 0);
  assert.equal(report.summary.passed, report.summary.total);
  assert.deepEqual(drivers.calls.slice(0, 3), [
    "connect:DemoEnv",
    "screen:Lead:New",
    "set:LastName=Sharma",
  ]);
  // Screen children are reported with dotted paths.
  assert.ok(report.results.some((r) => r.path === "2.1" && r.status === "passed"));
});

test("variable passing: API create output feeds the SOQL assert", async () => {
  const drivers = fakeDrivers();
  const report = await runTestCase(leadTest, drivers);
  assert.equal(report.variables.LeadId, "00Q000000000001");
  assert.ok(
    drivers.calls.some((c) => c === "api.soql:SELECT Id, Status FROM Lead WHERE Id = '00Q000000000001'"),
    drivers.calls.join(" | "),
  );
  const create = report.results.find((r) => r.type === "api.create");
  assert.deepEqual(create?.output, { LeadId: "00Q000000000001" });
});

test("failure stops the run, explains plainly, and skips the rest", async () => {
  const drivers = fakeDrivers();
  const failing: TestCase = {
    formatVersion: 1,
    name: "Failing assert",
    steps: [
      { type: "ui.assert", object: "Lead", field: "Data_Quality__c", label: "Data Quality", expected: "5" },
      { type: "ui.click", label: "Save" },
    ],
  };
  const report = await runTestCase(failing, drivers);
  assert.equal(report.status, "failed");
  assert.equal(report.results[0].status, "failed");
  assert.match(report.results[0].explanation ?? "", /Expected the Data Quality field to equal "5" but found "3"/);
  assert.equal(report.results[0].screenshot, "fake-screenshot.png");
  assert.equal(report.results[1].status, "skipped");
  assert.ok(!drivers.calls.includes("click:Save"));
});

test("skip-on-error continues and still reports the failure", async () => {
  const drivers = fakeDrivers();
  const testCase: TestCase = {
    formatVersion: 1,
    name: "Skip on error",
    steps: [
      { type: "ui.assert", field: "Data_Quality__c", label: "Data Quality", expected: "5", skipOnError: true },
      { type: "ui.click", label: "Save" },
    ],
  };
  const report = await runTestCase(testCase, drivers);
  assert.equal(report.status, "failed");
  assert.equal(report.summary.failed, 1);
  assert.equal(report.summary.passed, 1);
  assert.ok(drivers.calls.includes("click:Save"));
});

test("global skipOnError option applies to every step", async () => {
  const drivers = fakeDrivers();
  const report = await runTestCase(
    {
      formatVersion: 1, name: "Global skip",
      steps: [
        { type: "ui.click", label: "Missing" },
        { type: "ui.click", label: "Save" },
      ],
    },
    {
      ...drivers,
      ui: {
        ...drivers.ui,
        async click(step) {
          if (step.label === "Missing") throw new Error("Element not found");
          drivers.calls.push(`click:${step.label}`);
        },
      },
    },
    { skipOnError: true },
  );
  assert.equal(report.summary.failed, 1);
  assert.ok(drivers.calls.includes("click:Save"));
  assert.match(report.results[0].explanation ?? "", /could not be found/);
});

test("pause-on-error asks the handler and can continue", async () => {
  const drivers = fakeDrivers();
  let pauses = 0;
  const report = await runTestCase(
    {
      formatVersion: 1, name: "Pause",
      steps: [
        { type: "ui.assert", field: "Data_Quality__c", label: "Data Quality", expected: "9" },
        { type: "ui.click", label: "Save" },
      ],
    },
    drivers,
    { pauseOnError: true, onPause: async () => { pauses++; return "continue"; } },
  );
  assert.equal(pauses, 1);
  assert.ok(drivers.calls.includes("click:Save"));
  assert.equal(report.status, "failed");
});

test("missing variable fails with a readable explanation", async () => {
  const drivers = fakeDrivers();
  const report = await runTestCase(
    {
      formatVersion: 1, name: "Missing var",
      steps: [{ type: "api.soql", query: "SELECT Id FROM Lead WHERE Id = '{Nope}'" }],
    },
    drivers,
  );
  assert.equal(report.status, "failed");
  assert.match(report.results[0].explanation ?? "", /Variable \{Nope\} has no value yet/);
  assert.equal(interpolate("hi {Name}", { Name: "Rakesh" }), "hi Rakesh");
});

test("disabled steps are skipped and CSV export is well-formed", async () => {
  const drivers = fakeDrivers();
  const report = await runTestCase(
    {
      formatVersion: 1, name: "CSV, test",
      steps: [
        { type: "ui.click", label: "Save, then close" },
        { type: "ui.click", label: "Delete", disabled: true },
      ],
    },
    drivers,
  );
  assert.equal(report.summary.skipped, 1);
  const csv = reportToCsv(report);
  const lines = csv.trimEnd().split("\n");
  assert.equal(lines[0], "path,step_id,type,label,status,duration_ms,error,explanation");
  assert.equal(lines.length, 3);
  assert.match(lines[1], /"Click the Save, then close button"/);
  assert.match(lines[2], /,skipped,/);
});

test("convertLead step maps converted ids into variables", async () => {
  const seen: string[] = [];
  const drivers = fakeDrivers();
  drivers.api.convertLead = async (leadId, options) => {
    seen.push(`${leadId}:${options.createOpportunity}`);
    return { leadId, accountId: "001AAA", contactId: "003AAA", opportunityId: "006AAA", success: true };
  };
  const report = await runTestCase(
    {
      formatVersion: 1,
      name: "Convert",
      variables: { LeadId: "00QAAA" },
      steps: [
        {
          type: "salesforce.convertLead",
          leadId: "{LeadId}",
          output: { accountId: "AccountId", contactId: "ContactId", opportunityId: "OpportunityId" },
        },
        { type: "api.soql", query: "SELECT Id FROM Account WHERE Id = '{AccountId}'" },
      ],
    },
    drivers,
  );
  assert.equal(report.status, "passed");
  assert.deepEqual(seen, ["00QAAA:true"]);
  assert.equal(report.variables.AccountId, "001AAA");
  assert.equal(report.variables.ContactId, "003AAA");
  assert.equal(report.variables.OpportunityId, "006AAA");
  assert.equal(report.results[0].label, "Convert Lead 00QAAA");
});

test("convertLead fails readably when the driver cannot convert", async () => {
  const report = await runTestCase(
    {
      formatVersion: 1,
      name: "Convert",
      steps: [{ type: "salesforce.convertLead", leadId: "00QAAA", createOpportunity: false }],
    },
    fakeDrivers(),
  );
  assert.equal(report.status, "failed");
  assert.match(report.results[0].error ?? "", /does not support Lead conversion/);
});
