import { test } from "node:test";
import assert from "node:assert/strict";
import {
  evaluateCondition,
  parseCsv,
  reportToHtml,
  runTestCase,
  type Drivers,
  type TestCase,
} from "../src/index.js";

function fakeDrivers(): { drivers: Drivers; set: string[]; clicked: string[] } {
  const set: string[] = [];
  const clicked: string[] = [];
  const drivers: Drivers = {
    ui: {
      async setField(step) { set.push(`${step.field}=${step.value}`); },
      async click(step) { clicked.push(step.label); },
      async readField(step) { return step.label === "Lead created" ? "Lead created" : "New"; },
      async readMessage() { return "Lead created successfully"; },
      async readLabel() { return "Lead Status"; },
    },
    api: {
      async create(_o, fields) { return { ...fields, id: "00Q1" }; },
      async update() {},
      async delete() {},
      async soql() { return [{ Id: "00Q1", Status: "New" }]; },
    },
  };
  return { drivers, set, clicked };
}

const base = (steps: TestCase["steps"], variables?: Record<string, string>): TestCase => ({
  formatVersion: 1, name: "Control", variables, steps,
});

test("condition operators", () => {
  const vars = { Status: "New", Count: "3", Name: "Acme Corp", Email: "" };
  assert.equal(evaluateCondition("{Status} equals New", vars), true);
  assert.equal(evaluateCondition("{Status} notEquals Closed", vars), true);
  assert.equal(evaluateCondition("{Name} contains Acme", vars), true);
  assert.equal(evaluateCondition("{Count} greaterThan 2", vars), true);
  assert.equal(evaluateCondition("{Count} lessThan 2", vars), false);
  assert.equal(evaluateCondition("{Email} isEmpty", vars), true);
  assert.equal(evaluateCondition("{Status} isNotEmpty", vars), true);
});

test("if/else, switch, group, finally after failure", async () => {
  const { drivers, clicked } = fakeDrivers();
  const report = await runTestCase(base([
    { type: "control.if", condition: "{Status} equals New", children: [{ type: "ui.click", label: "Save" }], elseChildren: [{ type: "ui.click", label: "Cancel" }] },
    { type: "control.switch", expression: "{Status}", cases: [{ value: "Closed", children: [{ type: "ui.click", label: "Reopen" }] }], defaultChildren: [{ type: "ui.click", label: "Convert" }] },
    { type: "control.group", groupName: "Cleanup group", children: [{ type: "utility.log", message: "hi" }] },
    { type: "utility.fail", message: "boom" },
    { type: "ui.click", label: "Never" },
    { type: "control.finally", children: [{ type: "ui.click", label: "Cleanup" }] },
  ], { Status: "New" }), drivers);
  assert.deepEqual(clicked, ["Save", "Convert", "Cleanup"]);
  assert.equal(report.status, "failed");
});

test("forEach over CSV rows, while with break, assert.count", async () => {
  const { drivers, set } = fakeDrivers();
  const report = await runTestCase(base([
    { type: "data.readCsv", path: "leads.csv", outputVariable: "Rows" },
    { type: "assert.count", variable: "Rows", equals: 2 },
    { type: "control.forEach", items: "{Rows}", itemVariable: "Row", children: [
      { type: "ui.setField", object: "Lead", field: "LastName", value: "{LastName}" },
    ] },
    { type: "data.setVariable", variable: "N", value: "0" },
    { type: "control.while", condition: "{N} lessThan 10", maxIterations: 5, children: [
      { type: "data.setVariable", variable: "N", value: "3" },
      { type: "control.break" },
    ] },
    { type: "assert.value", actual: "{N}", equals: "3" },
  ]), drivers, {
    readFile: (path) => {
      assert.equal(path, "leads.csv");
      return 'LastName,Company\nSharma,"Acme, Inc"\nPatel,Beta\n';
    },
  });
  assert.equal(report.status, "passed", JSON.stringify(report.results.filter((r) => r.status === "failed")));
  assert.deepEqual(set, ["LastName=Sharma", "LastName=Patel"]);
});

test("readJson, assertions, callable test with inputs/outputs", async () => {
  const { drivers } = fakeDrivers();
  const child: TestCase = base([
    { type: "api.create", object: "Lead", fields: { LastName: "{LastName}" }, output: { id: "NewLeadId" } },
  ]);
  child.name = "Create Lead";
  const report = await runTestCase(base([
    { type: "data.readJson", path: "data.json", outputVariable: "Items" },
    { type: "assert.count", variable: "Items", equals: 2 },
    { type: "test.call", test: "Create Lead", inputs: { LastName: "Sharma" }, output: { NewLeadId: "LeadId" } },
    { type: "assert.value", actual: "{LeadId}", equals: "00Q1" },
    { type: "api.soql", query: "SELECT Status FROM Lead" },
    { type: "assert.apiResult", assert: [{ field: "Status", equals: "New" }] },
    { type: "assert.label", object: "Lead", field: "Status", expectedLabel: "Lead Status" },
    { type: "assert.message", expectedMessage: "Lead created" },
  ]), drivers, {
    readFile: () => '[{"a":1},{"a":2}]',
    loadTest: (name) => { assert.equal(name, "Create Lead"); return child; },
  });
  assert.equal(report.status, "passed", JSON.stringify(report.results.filter((r) => r.status === "failed")));
  assert.equal(report.variables.LeadId, "00Q1");
});

test("parseCsv quotes and HTML report content", async () => {
  assert.deepEqual(parseCsv('A,B\n"x,y","q""z"\n'), [{ A: "x,y", B: 'q"z' }]);
  const { drivers } = fakeDrivers();
  const report = await runTestCase(base([{ type: "utility.fail", message: "<boom>" }]), drivers);
  const html = reportToHtml([report, report]);
  assert.match(html, /OrgSaathi run report/);
  assert.match(html, /iteration 2/);
  assert.match(html, /&lt;boom&gt;/);
  assert.doesNotMatch(html, /<boom>/);
});
