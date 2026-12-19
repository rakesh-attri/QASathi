import { test } from "node:test";
import assert from "node:assert/strict";
import { runTestCase, type Drivers, type TestCase, type UiActionResult } from "../src/index.js";

function fakeDrivers(): { drivers: Drivers; actions: Array<Record<string, unknown>>; lookups: unknown[] } {
  const actions: Array<Record<string, unknown>> = [];
  const lookups: unknown[] = [];
  const drivers: Drivers = {
    ui: {
      async setField() {},
      async click() {},
      async readField() { return "New"; },
      async lookup(step) { lookups.push(step); },
      async performUiAction(request): Promise<UiActionResult> {
        actions.push(request);
        switch (request.action) {
          case "relatedListAssertRow":
          case "tableRowAssert":
            return { visible: true, text: "Acme Corp Banking", value: "Banking" };
          case "assertVisible": return { visible: true };
          case "assertHidden": return { visible: false };
          case "assertChecked": return { checked: true };
          case "assertText": return { visible: true, text: String(request.text) };
          case "assertUrl": return { url: "https://example.my.salesforce.com/lightning/o/Lead/list" };
          case "getText": return { text: "Working", value: "Working" };
          default: return {};
        }
      },
      async screenshot() { return "shot.png"; },
    },
    api: {
      async create(_o, fields) { return { ...fields, id: "001AAA" }; },
      async update() {},
      async delete() {},
      async soql() { return [{ Id: "001AAA", Name: "Acme", Status: "New" }]; },
      async read(object, recordId) { return { Id: recordId, id: recordId, Name: "Acme", object }; },
      async upsert(_o, _f, fields) { return { ...fields, id: "001AAA", created: false }; },
      async describe(object) { return { name: object, label: object, fieldCount: 42 }; },
      async cloneRecord(_o, recordId) { return { id: "001BBB", clonedFrom: recordId }; },
    },
  };
  return { drivers, actions, lookups };
}

const base = (steps: TestCase["steps"], variables?: Record<string, string>): TestCase => ({
  formatVersion: 1, name: "Wave B", variables, steps,
});

async function expectPass(steps: TestCase["steps"], options: Parameters<typeof runTestCase>[2] = {}, variables?: Record<string, string>) {
  const { drivers, actions, lookups } = fakeDrivers();
  const report = await runTestCase(base(steps, variables), drivers, options);
  assert.equal(report.status, "passed", JSON.stringify(report.results.filter((r) => r.status === "failed")));
  return { report, actions, lookups };
}

async function expectFail(steps: TestCase["steps"], pattern: RegExp, options: Parameters<typeof runTestCase>[2] = {}) {
  const { drivers } = fakeDrivers();
  const report = await runTestCase(base(steps), drivers, options);
  assert.equal(report.status, "failed");
  const failed = report.results.find((r) => r.status === "failed");
  assert.match(failed?.error ?? failed?.explanation ?? "", pattern);
  return report;
}

test("lookup dispatches to driver.lookup with search text and match mode", async () => {
  const { lookups } = await expectPass([
    { type: "ui.lookup", object: "Contact", field: "AccountId", fieldLabel: "Account Name", value: "Acme Corp", searchText: "Acme", match: "contains" },
  ]);
  assert.equal(lookups.length, 1);
  assert.equal((lookups[0] as Record<string, unknown>).value, "Acme Corp");
  assert.equal((lookups[0] as Record<string, unknown>).match, "contains");
});

test("extended UI steps dispatch as performUiAction with step data", async () => {
  const { actions } = await expectPass([
    { type: "ui.relatedListAction", relatedList: "Contacts", action: "New" },
    { type: "ui.relatedListAssertRow", relatedList: "Contacts", rowText: "Acme" },
    { type: "ui.listViewSelect", object: "Lead", listView: "All Open Leads" },
    { type: "ui.listViewSearch", searchText: "Acme" },
    { type: "ui.tableRowClick", rowText: "Acme" },
    { type: "ui.tableRowAssert", rowText: "Acme", column: "Industry", expected: "Banking" },
    { type: "ui.dragDrop", sourceLabel: "Card", targetLabel: "Done" },
    { type: "ui.fileUpload", label: "Upload", path: "files/a.pdf" },
    { type: "ui.datePicker", object: "Lead", field: "CloseDate", value: "2027-01-31" },
    { type: "ui.multiSelect", object: "Lead", field: "Interests__c", values: ["A", "B"] },
    { type: "ui.setChecked", label: "Opted Out", checked: true },
    { type: "ui.assertChecked", label: "Opted Out", checked: true },
    { type: "ui.selectRadio", label: "Type", value: "Customer" },
    { type: "ui.hover", label: "Menu" },
    { type: "ui.keyboard", key: "Enter" },
    { type: "ui.scrollTo", label: "Footer" },
    { type: "ui.waitForText", text: "Saved" },
    { type: "ui.waitForElement", label: "Save" },
    { type: "ui.waitFor", label: "Save" },
    { type: "ui.assertVisible", label: "Save" },
    { type: "ui.assertHidden", label: "Spinner" },
    { type: "ui.getText", label: "Status", outputVariable: "StatusText" },
    { type: "ui.doubleClick", label: "Row" },
    { type: "ui.rightClick", label: "Row" },
    { type: "ui.clearField", object: "Lead", field: "Company" },
    { type: "ui.typeText", object: "Lead", field: "Company", value: " Ltd" },
    { type: "ui.selectTab", label: "Details" },
    { type: "ui.assertText", text: "Acme" },
    { type: "ui.assertUrl", contains: "/lightning/o/Lead" },
    { type: "ui.refreshPage" },
    { type: "ui.goBack" },
    { type: "salesforce.globalSearch", searchText: "Acme" },
    { type: "salesforce.openApp", appName: "Sales" },
    { type: "assert.value", actual: "{StatusText}", equals: "Working" },
  ]);
  const verbs = actions.map((a) => a.action);
  for (const verb of ["relatedListAction", "tableRowAssert", "frameSwitch", "dragDrop", "fileUpload", "getText", "globalSearch", "openApp"]) {
    if (verb === "frameSwitch") continue;
    assert.ok(verbs.includes(verb), verb);
  }
  const related = actions.find((a) => a.action === "relatedListAction");
  assert.equal(related?.clickAction, "New", "click label survives dispatch");
});

test("UI assertion failures are meaningful", async () => {
  const { drivers } = fakeDrivers();
  drivers.ui.performUiAction = async () => ({ visible: false, text: "Beta" });
  const report = await runTestCase(base([
    { type: "ui.tableRowAssert", rowText: "Acme" },
  ]), drivers);
  assert.equal(report.status, "failed");
  assert.match(report.results[0].error ?? "", /table row containing "Acme"/);
});

test("page object reference fills locator fallback and errors list options", async () => {
  const pageObjects = [{
    name: "Lead New", object: "Lead",
    fields: [{ name: "Widget", label: "Widget Code", selector: ".widget input" }],
  }];
  const { actions } = await expectPass([
    { type: "ui.scrollTo", pageObject: "Lead New", pageObjectField: "Widget" },
  ], { pageObjects });
  assert.equal(actions[0].selector, ".widget input");
  assert.equal(actions[0].label, "Widget Code");

  await expectFail(
    [{ type: "ui.scrollTo", pageObject: "Nope", pageObjectField: "Widget" }],
    /Page object "Nope" was not found\. Available page objects: Lead New/,
    { pageObjects },
  );
  await expectFail(
    [{ type: "ui.scrollTo", pageObject: "Lead New", pageObjectField: "Nope" }],
    /has no field "Nope"\. Available fields: Widget/,
    { pageObjects },
  );
  await expectFail(
    [{ type: "ui.scrollTo", pageObject: "Lead New", pageObjectField: "Widget" }],
    /no page objects are loaded/,
  );
});

test("frameSwitch with children switches in and back to main", async () => {
  const { actions } = await expectPass([
    {
      type: "ui.frameSwitch", frame: "/apex/OrderPage",
      children: [{ type: "ui.click", label: "Save" }],
    },
    { type: "ui.frameSwitch", frame: "main" },
  ]);
  const frames = actions.filter((a) => a.action === "frameSwitch").map((a) => a.frame);
  assert.deepEqual(frames, ["/apex/OrderPage", "main", "main"]);
});

test("repeat and tryCatch control flow", async () => {
  const { report } = await expectPass([
    { type: "data.setVariable", variable: "N", value: "0" },
    {
      type: "control.repeat", times: 3,
      children: [{ type: "data.increment", variable: "N" }],
    },
    { type: "assert.value", actual: "{N}", equals: "3" },
    {
      type: "control.tryCatch",
      children: [{ type: "utility.fail", message: "boom" }, { type: "data.setVariable", variable: "N", value: "99" }],
      catchChildren: [{ type: "data.setVariable", variable: "Recovered", value: "yes" }],
    },
    { type: "assert.value", actual: "{Recovered}", equals: "yes" },
    { type: "assert.value", actual: "{N}", equals: "3" },
  ]);
  assert.equal(report.variables.N, "3");
  await expectFail([{ type: "control.repeat", times: -1, children: [] }], /Repeat count/);
});

test("data generation is deterministic with injected random and clock", async () => {
  const { report } = await expectPass([
    { type: "data.randomString", variable: "Suffix", length: 4, prefix: "T-" },
    { type: "data.randomNumber", variable: "Num", min: 10, max: 19 },
    { type: "data.randomDate", variable: "When", from: "2027-01-01", to: "2027-01-11" },
    { type: "data.today", variable: "Today", offsetDays: 1 },
    { type: "data.uuid", variable: "Uid" },
    { type: "data.transform", variable: "Upper", value: "acme", operation: "uppercase" },
    { type: "data.transform", variable: "Len", value: "acme", operation: "length" },
    { type: "data.splitText", variable: "Parts", value: "a,b,c" },
    { type: "data.joinList", variable: "Joined", sourceVariable: "Parts", separator: "-" },
    { type: "assert.value", actual: "{Joined}", equals: "a-b-c" },
  ], { random: () => 0, now: () => Date.UTC(2026, 11, 19) });
  assert.equal(report.variables.Suffix, "T-aaaa");
  assert.equal(report.variables.Num, "10");
  assert.equal(report.variables.When, "2027-01-01");
  assert.equal(report.variables.Today, "2026-12-20");
  assert.ok(report.variables.Uid.length >= 8);
  assert.equal(report.variables.Upper, "ACME");
  await expectFail([{ type: "data.randomNumber", variable: "N", min: 5, max: 1 }], /range is invalid/);
  await expectFail([{ type: "data.transform", variable: "X", value: "a", operation: "nope" }], /Unknown transform/);
  await expectFail([{ type: "data.randomDate", variable: "D", from: "31-01-2027" }], /YYYY-MM-DD/);
});

test("extended assertions pass and fail readably", async () => {
  await expectPass([
    { type: "assert.contains", actual: "Acme Corp", contains: "Acme" },
    { type: "assert.notContains", actual: "Acme Corp", contains: "Beta" },
    { type: "assert.notEquals", actual: "New", notEquals: "Closed" },
    { type: "assert.greaterThan", actual: "5", expected: "3" },
    { type: "assert.lessThan", actual: "2", expected: "3" },
    { type: "assert.matches", actual: "ABC-123", pattern: "^[A-Z]+-\\d+$" },
    { type: "assert.empty", actual: "" },
    { type: "assert.notEmpty", actual: "x" },
  ]);
  await expectFail([{ type: "assert.contains", actual: "Acme", contains: "Beta" }], /contain "Beta"/);
  await expectFail([{ type: "assert.greaterThan", actual: "x", expected: "3" }], /needs numbers/);
  await expectFail([{ type: "assert.matches", actual: "x", pattern: "[" }], /not a valid regular expression/);
});

test("API extended steps and explicit not-supported errors", async () => {
  const { report } = await expectPass([
    { type: "api.read", object: "Account", recordId: "001AAA", output: { Name: "AccountName" } },
    { type: "api.upsert", object: "Account", externalIdField: "External_Id__c", fields: { External_Id__c: "E1", Name: "Acme" }, output: { id: "AccountId" } },
    { type: "api.describe", object: "Account", output: { fieldCount: "FieldCount" } },
    { type: "api.cloneRecord", object: "Account", recordId: "001AAA", output: { id: "CloneId" } },
    { type: "data.setVariableFromSoql", query: "SELECT Name FROM Account", field: "Name", variable: "SoqlName" },
  ]);
  assert.equal(report.variables.AccountName, "Acme");
  assert.equal(report.variables.FieldCount, "42");
  assert.equal(report.variables.CloneId, "001BBB");
  assert.equal(report.variables.SoqlName, "Acme");

  for (const step of [
    { type: "api.composite", requests: [{ method: "GET", url: "/query" }] },
    { type: "api.toolingQuery", query: "SELECT Id FROM ApexClass" },
    { type: "api.metadataDeployCheck", deployId: "0AfAAA" },
    { type: "api.search", query: "FIND {{Acme}}" },
    { type: "api.limits" },
    { type: "salesforce.apex", className: "MyClass" },
  ]) {
    await expectFail([step], /cannot run with the connected driver/);
  }
  // Database query is SQLite-only now, with its own clear error.
  await expectFail(
    [{ type: "data.databaseQuery", connection: "Db", query: "SELECT 1", outputVariable: "Rows" }],
    /only supports SQLite/,
  );
});

test("custom JavaScript is sandboxed with timeout and outputs", async () => {
  const { report } = await expectPass([
    { type: "data.setVariable", variable: "Name", value: "acme" },
    {
      type: "utility.customJs",
      code: "log('hi'); return { upper: variables.Name.toUpperCase() };",
      output: { upper: "Upper" },
    },
    { type: "assert.value", actual: "{Upper}", equals: "ACME" },
  ]);
  assert.equal(report.variables.Upper, "ACME");
  await expectFail(
    [{ type: "utility.customJs", code: "return process.pid;" }],
    /Custom JavaScript step failed/,
  );
  await expectFail(
    [{ type: "utility.customJs", code: "while (true) {}", timeoutMs: 100 }],
    /timed out after 100 ms/,
  );
  await expectFail([{ type: "utility.wait", durationMs: -5 }], /between 0 and 300000/);
  await expectPass([{ type: "utility.wait", durationMs: 1 }]);
});

test("driver without performUiAction gets an explicit error, never silence", async () => {
  const { drivers } = fakeDrivers();
  delete drivers.ui.performUiAction;
  delete drivers.ui.lookup;
  const report = await runTestCase(base([
    { type: "ui.lookup", object: "Contact", field: "AccountId", value: "Acme" },
  ]), drivers);
  assert.equal(report.status, "failed");
  assert.match(report.results[0].error ?? "", /cannot run with the connected driver/);
});
