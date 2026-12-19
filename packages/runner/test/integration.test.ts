import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSalesforceApiDriver,
  runTestCase,
  type Drivers,
  type SalesforceClientLike,
  type TestCase,
} from "../src/index.js";

function fakeDrivers(): Drivers {
  return {
    ui: {
      async setField() {},
      async click() {},
      async readField() { return "New"; },
      async performUiAction() { return { visible: true, text: "New" }; },
      async screenshot() { return "shot.png"; },
    },
    api: {
      async create(_object, fields) { return { ...fields, id: "001AAA" }; },
      async update() {},
      async delete() {},
      async soql() { return [{ Id: "001AAA", Name: "Acme", Status: "New" }]; },
    },
  };
}

const log = (message: string) => ({ type: "utility.log", message });
const setVar = (variable: string, value: string) => ({
  type: "data.setVariable",
  variable,
  value,
});

function linkedLoader(tests: Record<string, TestCase>) {
  return (name: string): TestCase => {
    const found = tests[name];
    if (!found) throw new Error(`Test "${name}" was not found in this project.`);
    return found;
  };
}

test("setup runs before, teardown after, sharing variables", async () => {
  const order: string[] = [];
  const drivers = fakeDrivers();
  const main: TestCase = {
    formatVersion: 1,
    name: "Main",
    setupTest: "Seed",
    teardownTest: "Clean",
    steps: [
      { type: "assert.value", actual: "{SeededId}", equals: "001AAA" },
      setVar("MainDone", "yes"),
    ],
  };
  const report = await runTestCase(main, drivers, {
    loadTest: linkedLoader({
      Seed: {
        formatVersion: 1, name: "Seed",
        steps: [setVar("SeededId", "001AAA")],
      },
      Clean: {
        formatVersion: 1, name: "Clean",
        steps: [
          { type: "assert.value", actual: "{MainDone}", equals: "yes" },
          setVar("Cleaned", "yes"),
        ],
      },
    }),
    onStepResult: (r) => order.push(r.path),
  });
  assert.equal(report.status, "passed", JSON.stringify(report.results));
  assert.equal(report.variables.Cleaned, "yes");
  assert.deepEqual(
    report.results.map((r) => r.path),
    ["setup", "setup.1", "1", "2", "teardown", "teardown.1", "teardown.2"],
  );
  assert.deepEqual(order, report.results.map((r) => r.path));
});

test("setup failure skips main steps and teardown still runs", async () => {
  const main: TestCase = {
    formatVersion: 1,
    name: "Main",
    setupTest: "Seed",
    teardownTest: "Clean",
    steps: [setVar("MainRan", "yes")],
  };
  const report = await runTestCase(main, fakeDrivers(), {
    loadTest: linkedLoader({
      Seed: {
        formatVersion: 1, name: "Seed",
        steps: [{ type: "utility.fail", message: "seed data missing" }],
      },
      Clean: {
        formatVersion: 1, name: "Clean",
        steps: [setVar("Cleaned", "yes")],
      },
    }),
  });
  assert.equal(report.status, "failed");
  assert.equal(report.variables.MainRan, undefined);
  assert.equal(report.variables.Cleaned, "yes");
  const mainStep = report.results.find((r) => r.path === "1");
  assert.equal(mainStep?.status, "skipped");
  assert.match(mainStep?.explanation ?? "", /setup test "Seed" failed/);
  assert.equal(report.results.find((r) => r.path === "setup")?.status, "failed");
  assert.equal(report.results.find((r) => r.path === "teardown")?.status, "passed");
});

test("teardown runs when main steps fail, and teardown failure fails the run", async () => {
  const failingMain: TestCase = {
    formatVersion: 1,
    name: "Main",
    teardownTest: "Clean",
    steps: [{ type: "utility.fail", message: "main broke" }, log("never")],
  };
  const report = await runTestCase(failingMain, fakeDrivers(), {
    loadTest: linkedLoader({
      Clean: { formatVersion: 1, name: "Clean", steps: [setVar("Cleaned", "yes")] },
    }),
  });
  assert.equal(report.status, "failed");
  assert.equal(report.variables.Cleaned, "yes");

  const badTeardown: TestCase = {
    formatVersion: 1,
    name: "Main",
    teardownTest: "Clean",
    steps: [log("main ok")],
  };
  const second = await runTestCase(badTeardown, fakeDrivers(), {
    loadTest: linkedLoader({
      Clean: {
        formatVersion: 1, name: "Clean",
        steps: [{ type: "utility.fail", message: "cleanup broke" }],
      },
    }),
  });
  assert.equal(second.status, "failed");
  assert.equal(second.results.find((r) => r.path === "teardown")?.status, "failed");
});

test("missing loader and missing linked test fail clearly, teardown attempted", async () => {
  const main: TestCase = {
    formatVersion: 1,
    name: "Main",
    setupTest: "Seed",
    teardownTest: "Clean",
    steps: [log("main")],
  };
  const noLoader = await runTestCase(main, fakeDrivers());
  assert.equal(noLoader.status, "failed");
  assert.match(
    noLoader.results.find((r) => r.path === "setup")?.error ?? "",
    /No test loader is configured/,
  );
  assert.equal(noLoader.results.find((r) => r.path === "1")?.status, "skipped");
  assert.equal(noLoader.results.find((r) => r.path === "teardown")?.status, "failed");

  const missing = await runTestCase(main, fakeDrivers(), {
    loadTest: linkedLoader({
      Clean: { formatVersion: 1, name: "Clean", steps: [setVar("Cleaned", "yes")] },
    }),
  });
  assert.equal(missing.status, "failed");
  assert.match(
    missing.results.find((r) => r.path === "setup")?.error ?? "",
    /Setup test "Seed" could not be loaded/,
  );
  assert.equal(missing.variables.Cleaned, "yes");
});

test("setup and Call Test cycles are detected with the chain named", async () => {
  const a: TestCase = {
    formatVersion: 1, name: "A", setupTest: "B", teardownTest: "Clean",
    steps: [log("a")],
  };
  const report = await runTestCase(a, fakeDrivers(), {
    loadTest: linkedLoader({
      B: { formatVersion: 1, name: "B", setupTest: "A", steps: [log("b")] },
      A: a,
      Clean: { formatVersion: 1, name: "Clean", steps: [setVar("Cleaned", "yes")] },
    }),
  });
  assert.equal(report.status, "failed");
  const cycle = report.results.find((r) => /cycle/.test(r.error ?? ""));
  assert.match(cycle?.error ?? "", /A -> B -> A/);
  assert.equal(report.results.find((r) => r.path === "1")?.status, "skipped");
  assert.equal(report.variables.Cleaned, "yes");

  const selfCall: TestCase = {
    formatVersion: 1, name: "Loop",
    steps: [{ type: "test.call", test: "Loop" }],
  };
  const callReport = await runTestCase(selfCall, fakeDrivers(), {
    loadTest: linkedLoader({ Loop: selfCall }),
  });
  assert.equal(callReport.status, "failed");
  assert.match(
    callReport.results.find((r) => r.status === "failed")?.error ?? "",
    /cycle: Loop -> Loop/,
  );
});

test("callable inputs use defaults, require declared inputs, reject unknown ones", async () => {
  const child: TestCase = {
    formatVersion: 1,
    name: "Create Lead",
    callable: {
      inputs: [{ name: "CompanyName" }, { name: "Status", defaultValue: "New" }],
      outputs: ["LeadId"],
    },
    setupTest: "Seed",
    steps: [
      { type: "assert.value", actual: "{Seeded}", equals: "yes" },
      setVar("LeadId", "{CompanyName}-{Status}"),
    ],
  };
  const loader = linkedLoader({
    "Create Lead": child,
    Seed: { formatVersion: 1, name: "Seed", steps: [setVar("Seeded", "yes")] },
  });
  const main: TestCase = {
    formatVersion: 1, name: "Main",
    steps: [{
      type: "test.call", test: "Create Lead",
      inputs: { CompanyName: "Acme" }, output: { LeadId: "NewLead" },
    }],
  };
  const report = await runTestCase(main, fakeDrivers(), { loadTest: loader });
  assert.equal(report.status, "passed", JSON.stringify(report.results));
  assert.equal(report.variables.NewLead, "Acme-New");

  const missingInput: TestCase = {
    formatVersion: 1, name: "Main",
    steps: [{ type: "test.call", test: "Create Lead", inputs: {} }],
  };
  const missing = await runTestCase(missingInput, fakeDrivers(), { loadTest: loader });
  assert.equal(missing.status, "failed");
  assert.match(
    missing.results.find((r) => r.status === "failed")?.error ?? "",
    /needs input \{CompanyName\}/,
  );

  const unknownInput: TestCase = {
    formatVersion: 1, name: "Main",
    steps: [{
      type: "test.call", test: "Create Lead",
      inputs: { CompanyName: "Acme", Typo: "x" },
    }],
  };
  const unknown = await runTestCase(unknownInput, fakeDrivers(), { loadTest: loader });
  assert.equal(unknown.status, "failed");
  assert.match(
    unknown.results.find((r) => r.status === "failed")?.error ?? "",
    /does not declare an input named "Typo".*Declared inputs: CompanyName, Status/,
  );

  const unknownOutput: TestCase = {
    formatVersion: 1, name: "Main",
    steps: [{
      type: "test.call", test: "Create Lead",
      inputs: { CompanyName: "Acme" }, output: { Nope: "X" },
    }],
  };
  const badOutput = await runTestCase(unknownOutput, fakeDrivers(), { loadTest: loader });
  assert.equal(badOutput.status, "failed");
  assert.match(
    badOutput.results.find((r) => r.status === "failed")?.error ?? "",
    /does not declare an output named "Nope"/,
  );
});

async function sqliteFixture(t: { skip: (message: string) => void }): Promise<string | undefined> {
  let DatabaseSync: typeof import("node:sqlite").DatabaseSync;
  try {
    ({ DatabaseSync } = await import("node:sqlite"));
  } catch {
    t.skip("node:sqlite unavailable in this runtime");
    return undefined;
  }
  const file = join(mkdtempSync(join(tmpdir(), "orgsaathi-step-")), "leads.db");
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE leads (LastName TEXT, Company TEXT, Score INTEGER)");
  db.exec("INSERT INTO leads VALUES ('Sharma', 'Acme', 10), ('Patel', 'Beta', 20)");
  db.close();
  return file;
}

test("data.readSqlite reads a table and a SELECT into a list variable", async (t) => {
  const file = await sqliteFixture(t);
  if (!file) return;
  const main: TestCase = {
    formatVersion: 1, name: "Sqlite",
    steps: [
      { type: "data.readSqlite", path: file, table: "leads", outputVariable: "Leads" },
      { type: "assert.count", variable: "Leads", equals: 2 },
      {
        type: "data.readSqlite", path: file,
        query: "SELECT LastName FROM leads WHERE Score > 15",
        outputVariable: "Top",
      },
      { type: "assert.count", variable: "Top", equals: 1 },
      {
        type: "control.forEach", items: "{Top}", itemVariable: "Row",
        children: [{ type: "assert.value", actual: "{LastName}", equals: "Patel" }],
      },
    ],
  };
  const report = await runTestCase(main, fakeDrivers());
  assert.equal(report.status, "passed", JSON.stringify(report.results));

  const both: TestCase = {
    formatVersion: 1, name: "Sqlite",
    steps: [{
      type: "data.readSqlite", path: file, table: "leads",
      query: "SELECT * FROM leads", outputVariable: "Leads",
    }],
  };
  const failed = await runTestCase(both, fakeDrivers());
  assert.equal(failed.status, "failed");
  assert.match(
    failed.results[0].error ?? "",
    /exactly one of "table".*or "query"/,
  );
});

test("data.databaseQuery runs SQLite files and rejects other databases clearly", async (t) => {
  const file = await sqliteFixture(t);
  if (!file) return;
  const main: TestCase = {
    formatVersion: 1, name: "Db",
    steps: [
      {
        type: "data.databaseQuery", connection: file,
        query: "SELECT LastName FROM leads ORDER BY Score",
        outputVariable: "Leads",
      },
      { type: "assert.count", variable: "Leads", equals: 2 },
    ],
  };
  const report = await runTestCase(main, fakeDrivers());
  assert.equal(report.status, "passed", JSON.stringify(report.results));

  for (const connection of [
    "postgres://db.example.com/leads",
    "mysql://db.example.com/leads",
    "ProductionDb",
  ]) {
    const other: TestCase = {
      formatVersion: 1, name: "Db",
      steps: [{
        type: "data.databaseQuery", connection,
        query: "SELECT LastName FROM leads", outputVariable: "Leads",
      }],
    };
    const failed = await runTestCase(other, fakeDrivers());
    assert.equal(failed.status, "failed", connection);
    assert.match(failed.results[0].error ?? "", /only supports SQLite/);
    assert.match(failed.results[0].error ?? "", /not supported/);
  }
});

test("planned API steps run through the Salesforce ApiDriver factory", async () => {
  const calls: string[] = [];
  const client: SalesforceClientLike = {
    async createRecord(_o, fields) { return { id: "001AAA", success: true, ...fields }; },
    async updateRecord() {},
    async deleteRecord() {},
    async query() { return { records: [{ Id: "001AAA", Name: "Acme" }] }; },
    async convertLead() { return { accountId: "001AAA" }; },
    async describeObject(object) { return { name: object, label: object, fields: [{ name: "Id" }] }; },
    async composite(requests, options) {
      calls.push(`composite:${requests.length}:${options?.allOrNone}`);
      return { success: true, newAccount_id: "001AAA", newAccountStatus: 201 };
    },
    async toolingQuery(query) {
      calls.push(`tooling:${query}`);
      return [{ Id: "01pAAA", Name: "TestDataFactory" }];
    },
    async search(query) {
      calls.push(`search:${query}`);
      return [{ Id: "001AAA", Name: "Acme" }];
    },
    async limits() {
      calls.push("limits");
      return { DailyApiRequestsMax: 15000, DailyApiRequestsRemaining: 14900 };
    },
    async executeApexMethod(className, method, parameters) {
      calls.push(`apex:${className}.${method}:${JSON.stringify(parameters)}`);
      return { success: true, className, method };
    },
    async metadataDeployStatus(deployId) {
      calls.push(`deploy:${deployId ?? "latest"}`);
      return { id: "0AfAAA", status: "Succeeded", success: true };
    },
  };
  const drivers = fakeDrivers();
  drivers.api = createSalesforceApiDriver(client);
  const main: TestCase = {
    formatVersion: 1, name: "Api steps",
    steps: [
      {
        type: "api.composite", allOrNone: true,
        requests: [{
          method: "POST", url: "/services/data/v62.0/sobjects/Account",
          referenceId: "newAccount", body: { Name: "Acme" },
        }],
        output: { newAccount_id: "AccountId" },
      },
      {
        type: "api.toolingQuery",
        query: "SELECT Id, Name FROM ApexClass WHERE Name = 'TestDataFactory'",
        assert: [{ field: "Name", equals: "TestDataFactory" }],
        output: { Id: "ClassId" },
      },
      {
        type: "api.search",
        query: "FIND {{Acme}} IN ALL FIELDS RETURNING Account(Id, Name)",
        assert: [{ field: "Name", equals: "Acme" }],
      },
      {
        type: "api.limits",
        output: { DailyApiRequestsRemaining: "ApiRemaining" },
      },
      {
        type: "salesforce.apex", className: "TestDataFactory", method: "seed",
        parameters: { Company: "Acme" }, output: { success: "ApexOk" },
      },
      {
        type: "api.metadataDeployCheck", expectedStatus: "Succeeded",
        output: { status: "DeployStatus" },
      },
      { type: "assert.value", actual: "{AccountId}", equals: "001AAA" },
      { type: "assert.value", actual: "{DeployStatus}", equals: "Succeeded" },
    ],
  };
  const report = await runTestCase(main, drivers);
  assert.equal(report.status, "passed", JSON.stringify(report.results));
  assert.equal(report.variables.ApiRemaining, "14900");
  assert.deepEqual(calls, [
    "composite:1:true",
    "tooling:SELECT Id, Name FROM ApexClass WHERE Name = 'TestDataFactory'",
    "search:FIND {Acme} IN ALL FIELDS RETURNING Account(Id, Name)",
    "limits",
    'apex:TestDataFactory.seed:{"Company":"Acme"}',
    "deploy:latest",
  ]);
});

test("metadata deploy check fails clearly on the wrong status", async () => {
  const drivers = fakeDrivers();
  drivers.api = {
    ...drivers.api,
    async metadataDeployCheck() { return { status: "Failed", success: false }; },
  };
  const main: TestCase = {
    formatVersion: 1, name: "Deploy",
    steps: [{ type: "api.metadataDeployCheck", expectedStatus: "Succeeded" }],
  };
  const report = await runTestCase(main, drivers);
  assert.equal(report.status, "failed");
  assert.match(
    report.results[0].error ?? "",
    /Expected metadata deployment status "Succeeded" but found "Failed"/,
  );
});
