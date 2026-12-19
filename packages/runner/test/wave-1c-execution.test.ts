import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createFileEmailSource,
  parseEmailMessage,
  parseMbox,
  querySqliteDatabase,
  runSandboxedJs,
  runTestCase,
  sqliteDriverAvailable,
  type Drivers,
  type TestCase,
} from "../src/index.js";

function fakeDrivers(): Drivers {
  return {
    ui: {
      async setField() {},
      async click() {},
      async readField() { return "New"; },
      async screenshot() { return "shot.png"; },
    },
    api: {
      async create(_object, fields) { return { ...fields, id: "001AAA" }; },
      async update() {},
      async delete() {},
      async soql() { return [{ Id: "001AAA", Status: "New" }]; },
    },
  };
}

const base = (steps: TestCase["steps"]): TestCase => ({
  formatVersion: 1, name: "Wave 1C", steps,
});
const setVar = (variable: string, value: string) => ({
  type: "data.setVariable", variable, value,
});

async function makeSqliteDb(t: { skip: (message: string) => void }): Promise<string | undefined> {
  if (!(await sqliteDriverAvailable())) {
    t.skip("node:sqlite not available in this runtime");
    return undefined;
  }
  const dir = mkdtempSync(join(tmpdir(), "orgsaathi-db-"));
  const file = join(dir, "leads.db");
  const { DatabaseSync } = (await import("node:sqlite")) as {
    DatabaseSync: new (path: string) => {
      exec(sql: string): void;
      prepare(sql: string): { run(...params: unknown[]): void };
      close(): void;
    };
  };
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE leads (LastName TEXT, Company TEXT, Score INTEGER)");
  const insert = db.prepare("INSERT INTO leads (LastName, Company, Score) VALUES (?, ?, ?)");
  insert.run("Sharma", "Acme", 42);
  insert.run("Patel", "Beta", 7);
  db.close();
  return file;
}

test("databaseQuery: real SQLite with bound parameters, assertions, typed rows", async (t) => {
  const file = await makeSqliteDb(t);
  if (!file) return;
  const report = await runTestCase(base([
    {
      type: "data.databaseQuery", connection: file,
      query: "SELECT LastName, Company, Score FROM leads WHERE Score > ? ORDER BY Score DESC",
      parameters: [10],
      assertCount: 1,
      assert: [{ field: "LastName", equals: "Sharma" }, { field: "Score", equals: "42" }],
      outputVariable: "Rows",
    },
    { type: "assert.count", variable: "Rows", equals: 1 },
  ]), fakeDrivers());
  assert.equal(report.status, "passed", JSON.stringify(report.results));
  assert.match(report.variables.Rows, /"Score":42/, "numbers stay numbers in typed rows");

  const rows = await querySqliteDatabase(file, "SELECT Score FROM leads WHERE LastName = ?", ["Patel"]);
  assert.deepEqual(rows, [{ Score: 7 }]);
  await assert.rejects(
    querySqliteDatabase(file, "DELETE FROM leads"),
    /single read-only SELECT/,
  );
  await assert.rejects(
    querySqliteDatabase(file, "SELECT * FROM leads WHERE Score > ?", [{}]),
    /parameter 1 must be/,
  );

  const wrongCount = await runTestCase(base([
    {
      type: "data.databaseQuery", connection: file,
      query: "SELECT * FROM leads", assertCount: 5, outputVariable: "Rows",
    },
  ]), fakeDrivers());
  assert.equal(wrongCount.status, "failed");
  assert.match(wrongCount.results[0].error ?? "", /return 5 row\(s\) but it returned 2/);
});

test("readSqlite data source with parameters feeds forEach", async (t) => {
  const file = await makeSqliteDb(t);
  if (!file) return;
  const report = await runTestCase(base([
    {
      type: "data.readSqlite", path: file,
      query: "SELECT LastName FROM leads WHERE Company = ?",
      parameters: ["Beta"], outputVariable: "Rows",
    },
    {
      type: "control.forEach", items: "{Rows}", itemVariable: "Row",
      children: [setVar("Seen", "{LastName}")],
    },
  ]), fakeDrivers());
  assert.equal(report.status, "passed", JSON.stringify(report.results));
  assert.equal(report.variables.Seen, "Patel");
});

async function withServer(
  handler: (url: string, res: import("node:http").ServerResponse) => void,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server = createServer((req, res) => handler(req.url ?? "/", res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test("external API check: status and body assertions against a local server", async () => {
  await withServer((url, res) => {
    if (url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok", version: 3 }));
    } else if (url === "/slow") {
      setTimeout(() => { res.writeHead(200); res.end("slow"); }, 400);
    } else {
      res.writeHead(503);
      res.end("maintenance");
    }
  }, async (baseUrl) => {
    const ok = await runTestCase(base([
      {
        type: "api.httpCheck", url: `${baseUrl}/health`,
        expectedStatus: 200, bodyContains: "\"status\":\"ok\"",
        output: { status: "HttpStatus", body: "HttpBody" },
      },
      { type: "assert.value", actual: "{HttpStatus}", equals: "200" },
      { type: "assert.contains", actual: "{HttpBody}", contains: "version" },
    ]), fakeDrivers());
    assert.equal(ok.status, "passed", JSON.stringify(ok.results));

    const wrongStatus = await runTestCase(base([
      { type: "api.httpCheck", url: `${baseUrl}/down`, expectedStatus: 200 },
    ]), fakeDrivers());
    assert.equal(wrongStatus.status, "failed");
    assert.match(wrongStatus.results[0].error ?? "", /to return 200 but it returned 503/);
    assert.match(wrongStatus.results[0].error ?? "", /maintenance/);

    const wrongBody = await runTestCase(base([
      { type: "api.httpCheck", url: `${baseUrl}/health`, bodyContains: "degraded" },
    ]), fakeDrivers());
    assert.match(wrongBody.results[0].error ?? "", /to contain "degraded" but it did not/);

    const head = await runTestCase(base([
      { type: "api.httpCheck", url: `${baseUrl}/health`, method: "HEAD", expectedStatus: 200 },
    ]), fakeDrivers());
    assert.equal(head.status, "passed", JSON.stringify(head.results));

    const slow = await runTestCase(base([
      { type: "api.httpCheck", url: `${baseUrl}/slow`, timeoutMs: 50 },
    ]), fakeDrivers());
    assert.match(slow.results[0].error ?? "", /timed out after 50 ms/);
  });

  for (const [step, pattern] of [
    [{ type: "api.httpCheck", url: "not a url" }, /not a valid URL/],
    [{ type: "api.httpCheck", url: "ftp://example.com/x" }, /http:\/\/ or https:\/\//],
    [{ type: "api.httpCheck", url: "https://example.com", method: "POST" }, /only supports GET and HEAD/],
    [{ type: "api.httpCheck", url: "https://example.com", method: "HEAD", bodyContains: "x" }, /no body/],
    [{ type: "api.httpCheck", url: "https://example.com", expectedStatus: 99 }, /between 100 and 599/],
  ] as const) {
    const report = await runTestCase(base([step]), fakeDrivers());
    assert.equal(report.status, "failed", JSON.stringify(step));
    assert.match(report.results[0].error ?? "", pattern);
  }
});

const welcomeEmail = [
  "From: OrgSaathi <welcome@example.com>",
  "To: rakesh@example.com",
  "Subject: =?UTF-8?B?V2VsY29tZSB0byBPcmdTYWF0aGk=?=",
  "Date: Sat, 19 Dec 2026 10:00:00 +0530",
  "Content-Type: multipart/alternative; boundary=\"b1\"",
  "",
  "--b1",
  "Content-Type: text/plain; charset=utf-8",
  "",
  "Your workspace is ready. Verification code 424242.",
  "--b1",
  "Content-Type: text/html; charset=utf-8",
  "",
  "<p>Your workspace is ready.</p>",
  "--b1--",
  "",
].join("\r\n");

test("email check: maildir source, criteria, outputs, and meaningful misses", async () => {
  const dir = mkdtempSync(join(tmpdir(), "orgsaathi-mail-"));
  mkdirSync(join(dir, "cur"));
  mkdirSync(join(dir, "new"));
  writeFileSync(join(dir, "new", "msg1.eml"), welcomeEmail);
  writeFileSync(join(dir, "cur", "msg2.eml"), [
    "From: billing@example.com",
    "To: rakesh@example.com",
    "Subject: Invoice ready",
    "",
    "Your invoice is attached.",
  ].join("\n"));

  const report = await runTestCase(base([
    {
      type: "assert.emailReceived", source: dir,
      subjectContains: "welcome", fromContains: "welcome@example.com",
      bodyContains: "424242",
      output: { subject: "EmailSubject", body: "EmailBody" },
    },
    { type: "assert.value", actual: "{EmailSubject}", equals: "Welcome to OrgSaathi" },
    { type: "assert.contains", actual: "{EmailBody}", contains: "workspace is ready" },
  ]), fakeDrivers());
  assert.equal(report.status, "passed", JSON.stringify(report.results));

  const miss = await runTestCase(base([
    { type: "assert.emailReceived", source: dir, subjectContains: "Password reset" },
  ]), fakeDrivers());
  assert.equal(miss.status, "failed");
  assert.match(miss.results[0].error ?? "", /none of the 2 message\(s\) there matched/);
  assert.match(miss.results[0].error ?? "", /Invoice ready/, "subjects seen are listed");

  const missing = await runTestCase(base([
    { type: "assert.emailReceived", source: join(dir, "nope"), subjectContains: "x" },
  ]), fakeDrivers());
  assert.match(missing.results[0].error ?? "", /was not found/);

  const noCriteria = await runTestCase(base([
    { type: "assert.emailReceived", source: dir },
  ]), fakeDrivers());
  assert.match(noCriteria.results[0].error ?? "", /at least one of subjectContains/);
});

test("email check polls until the message arrives; mbox and injected sources work", async () => {
  const dir = mkdtempSync(join(tmpdir(), "orgsaathi-mail-poll-"));
  setTimeout(() => writeFileSync(join(dir, "late.eml"), welcomeEmail), 150);
  const polled = await runTestCase(base([
    {
      type: "assert.emailReceived", source: dir,
      subjectContains: "Welcome", timeoutMs: 3000, pollIntervalMs: 50,
    },
  ]), fakeDrivers());
  assert.equal(polled.status, "passed", JSON.stringify(polled.results));

  const mbox = [
    "From sender@example.com Sat Dec 19 10:00:00 2026",
    "From: sender@example.com",
    "Subject: First",
    "",
    "one",
    "From sender@example.com Sat Dec 19 11:00:00 2026",
    "From: sender@example.com",
    "Subject: Second",
    "",
    "two",
  ].join("\n");
  assert.deepEqual(parseMbox(mbox).map((m) => m.subject), ["First", "Second"]);
  const parsed = parseEmailMessage(welcomeEmail);
  assert.equal(parsed.subject, "Welcome to OrgSaathi");
  assert.match(parsed.body, /424242/);
  assert.doesNotMatch(parsed.body, /<p>/, "plain-text part preferred over HTML");

  let calls = 0;
  const injected = await runTestCase(base([
    { type: "assert.emailReceived", source: "mailbox", subjectContains: "Hello", timeoutMs: 2000, pollIntervalMs: 50 },
  ]), fakeDrivers(), {
    emailSource: {
      async list() {
        calls++;
        return calls < 3
          ? []
          : [{ subject: "Hello there", from: "a@example.com", to: "b@example.com", body: "hi" }];
      },
    },
  });
  assert.equal(injected.status, "passed", JSON.stringify(injected.results));
  assert.ok(calls >= 3, "injected source was polled");

  const fileSource = createFileEmailSource(dir);
  assert.equal((await fileSource.list()).length, 1);
});

test("custom JavaScript sandbox: escape attempts fail, data crosses as JSON", async () => {
  const escapes = [
    "return require('node:fs');",
    "return process.pid;",
    "return globalThis.process.pid;",
    "return this.constructor.constructor('return process')().pid;",
    "return log.constructor('return process')().pid;",
    "return variables.constructor.constructor('return process')().pid;",
    "return ({}).constructor.constructor('return process')().pid;",
    "return Function('return process')().pid;",
    "return eval('1 + 1');",
    "return import('node:fs');",
    "return globalThis.constructor.constructor('return this.process')().pid;",
  ];
  for (const code of escapes) {
    const report = await runTestCase(base([
      { type: "utility.customJs", code, timeoutMs: 2000 },
    ]), fakeDrivers());
    assert.equal(report.status, "failed", `escape must fail: ${code}`);
    assert.match(
      report.results[0].error ?? "",
      /Custom JavaScript step (failed|timed out)/,
      code,
    );
  }

  const ok = await runTestCase(base([
    setVar("Name", "acme"),
    {
      type: "utility.customJs",
      code: "variables.Name = 'hacked'; log('working'); return { upper: 'ACME', count: 42, list: [1, 2] };",
      output: { upper: "Upper", count: "Count", list: "List" },
    },
    { type: "assert.value", actual: "{Name}", equals: "acme" },
    { type: "assert.value", actual: "{Count}", equals: "42" },
  ]), fakeDrivers());
  assert.equal(ok.status, "passed", JSON.stringify(ok.results));
  assert.equal(ok.variables.Name, "acme", "sandbox cannot mutate caller variables");
  assert.match(ok.results[1].output?.log ?? "", /working/);

  const direct = await runSandboxedJs("return { a: variables.X + 1 };", { X: 1 }, 5000);
  assert.deepEqual(direct.result, { a: 2 });
  await assert.rejects(
    runSandboxedJs("const o = {}; o.self = o; return o;", {}, 5000),
    /Custom JavaScript step failed/,
  );
  await assert.rejects(
    runSandboxedJs("return () => 1;", {}, 5000),
    /JSON-like data/,
  );
});

test("custom JavaScript timeout stops synchronous and asynchronous loops", async () => {
  for (const code of ["while (true) {}", "while (true) { await null; }"]) {
    const started = Date.now();
    const report = await runTestCase(base([
      { type: "utility.customJs", code, timeoutMs: 150 },
    ]), fakeDrivers());
    assert.equal(report.status, "failed", code);
    assert.match(report.results[0].error ?? "", /timed out after 150 ms/);
    assert.ok(Date.now() - started < 5000, "timeout is real, not a hang");
  }
});

/* Setup / teardown / callable strengthening */

function loader(tests: Record<string, TestCase>) {
  return (name: string): TestCase => {
    const found = tests[name];
    if (!found) throw new Error(`Test "${name}" was not found in this project.`);
    return found;
  };
}
const named = (name: string) => ({ type: "utility.log", message: name, name });

test("setup, callable (with its own setup/teardown), and teardown run in exact order", async () => {
  const main: TestCase = {
    formatVersion: 1, name: "Main", setupTest: "Seed", teardownTest: "Clean",
    steps: [named("main-1"), { type: "test.call", test: "Helper" }, named("main-2")],
  };
  const report = await runTestCase(main, fakeDrivers(), {
    loadTest: loader({
      Seed: { formatVersion: 1, name: "Seed", steps: [named("seed")] },
      Helper: {
        formatVersion: 1, name: "Helper", setupTest: "HelperSeed", teardownTest: "HelperClean",
        steps: [named("helper")],
      },
      HelperSeed: { formatVersion: 1, name: "HelperSeed", steps: [named("helper-seed")] },
      HelperClean: { formatVersion: 1, name: "HelperClean", steps: [named("helper-clean")] },
      Clean: { formatVersion: 1, name: "Clean", steps: [named("clean")] },
    }),
  });
  assert.equal(report.status, "passed", JSON.stringify(report.results));
  const leaves = report.results
    .filter((r) => r.type === "utility.log")
    .map((r) => r.label);
  assert.deepEqual(leaves, [
    "seed", "main-1", "helper-seed", "helper", "helper-clean", "main-2", "clean",
  ]);
});

test("callable parameters: typed inputs, defaults, isolation, mapped outputs only", async () => {
  const helper: TestCase = {
    formatVersion: 1, name: "Helper",
    callable: {
      inputs: [
        { name: "CompanyName" },
        { name: "Count" },
        { name: "Flag", defaultValue: true },
        { name: "Status", defaultValue: "New" },
      ],
      outputs: ["LeadId"],
    },
    steps: [
      { type: "assert.value", actual: "{CompanyName}", equals: "Acme" },
      { type: "data.increment", variable: "Count", by: 1 },
      {
        type: "control.if", condition: "{Flag} equals true",
        children: [setVar("FlagSeen", "yes")],
      },
      setVar("LeadId", "00QAAA"),
      setVar("Secret", "helper-only"),
    ],
  };
  const main: TestCase = {
    formatVersion: 1, name: "Main",
    variables: { CallerOnly: "mine" },
    steps: [
      {
        type: "test.call", test: "Helper",
        inputs: { CompanyName: "Acme", Count: 41 },
        output: { LeadId: "CreatedLead" },
      },
      { type: "assert.value", actual: "{CreatedLead}", equals: "00QAAA" },
    ],
  };
  const report = await runTestCase(main, fakeDrivers(), { loadTest: loader({ Helper: helper }) });
  assert.equal(report.status, "passed", JSON.stringify(report.results));
  assert.equal(report.variables.CreatedLead, "00QAAA");
  assert.equal(report.variables.Secret, undefined, "unmapped called variables do not leak");
  assert.equal(report.variables.Count, undefined, "inputs do not leak back either");
  assert.equal(report.variables.CallerOnly, "mine");

  // Caller variables are not visible inside the called test.
  const leaky: TestCase = {
    formatVersion: 1, name: "Leaky",
    steps: [{ type: "assert.value", actual: "{CallerOnly}", equals: "mine" }],
  };
  const leakReport = await runTestCase(
    { ...main, steps: [{ type: "test.call", test: "Leaky" }] },
    fakeDrivers(),
    { loadTest: loader({ Leaky: leaky }) },
  );
  assert.equal(leakReport.status, "failed");
  assert.match(
    leakReport.results.find((r) => r.status === "failed")?.error ?? "",
    /has no value yet/,
  );
});

test("callable failure: outputs not applied, caller stops, called teardown runs; skipOnError continues", async () => {
  const helper: TestCase = {
    formatVersion: 1, name: "Helper", teardownTest: "HelperClean",
    callable: { inputs: [], outputs: ["LeadId"] },
    steps: [setVar("LeadId", "00QAAA"), { type: "utility.fail", message: "helper broke" }],
  };
  const tests = {
    Helper: helper,
    HelperClean: { formatVersion: 1, name: "HelperClean", steps: [named("helper-clean")] } as TestCase,
  };
  const main: TestCase = {
    formatVersion: 1, name: "Main",
    steps: [
      { type: "test.call", test: "Helper", output: { LeadId: "CreatedLead" } },
      setVar("After", "yes"),
    ],
  };
  const report = await runTestCase(main, fakeDrivers(), { loadTest: loader(tests) });
  assert.equal(report.status, "failed");
  assert.equal(report.variables.CreatedLead, undefined, "outputs of a failed call are not applied");
  assert.equal(report.variables.After, undefined, "caller stops after a failed call");
  assert.ok(
    report.results.some((r) => r.label === "helper-clean" && r.status === "passed"),
    "called test teardown still ran",
  );

  const skipping: TestCase = {
    ...main,
    steps: [
      { type: "test.call", test: "Helper", output: { LeadId: "CreatedLead" }, skipOnError: true },
      setVar("After", "yes"),
    ],
  };
  const skipped = await runTestCase(skipping, fakeDrivers(), { loadTest: loader(tests) });
  assert.equal(skipped.status, "failed", "failure is still reported");
  assert.equal(skipped.variables.After, "yes", "skipOnError on the call step continues the caller");
});

test("setup failure midway: teardown sees partial variables; both failures reported", async () => {
  const main: TestCase = {
    formatVersion: 1, name: "Main", setupTest: "Seed", teardownTest: "Clean",
    steps: [setVar("MainRan", "yes")],
  };
  const report = await runTestCase(main, fakeDrivers(), {
    loadTest: loader({
      Seed: {
        formatVersion: 1, name: "Seed",
        steps: [setVar("SeededId", "001AAA"), { type: "utility.fail", message: "seed broke" }],
      },
      Clean: {
        formatVersion: 1, name: "Clean",
        steps: [
          { type: "assert.value", actual: "{SeededId}", equals: "001AAA" },
          { type: "utility.fail", message: "clean broke" },
        ],
      },
    }),
  });
  assert.equal(report.status, "failed");
  assert.equal(report.variables.MainRan, undefined);
  assert.equal(report.results.find((r) => r.path === "setup")?.status, "failed");
  assert.equal(report.results.find((r) => r.path === "teardown")?.status, "failed");
  assert.equal(report.results.find((r) => r.path === "1")?.status, "skipped");
  const cleanAssert = report.results.find((r) => r.path === "teardown.1");
  assert.equal(cleanAssert?.status, "passed", "teardown saw the variable setup set before failing");
});

test("teardown runs after pause-abort; setup callable inputs come from caller variables", async () => {
  const main: TestCase = {
    formatVersion: 1, name: "Main", teardownTest: "Clean",
    variables: { CompanyName: "Acme" },
    steps: [{ type: "utility.fail", message: "main broke" }, setVar("After", "yes")],
  };
  const aborted = await runTestCase(main, fakeDrivers(), {
    pauseOnError: true,
    onPause: async () => "abort",
    loadTest: loader({
      Clean: { formatVersion: 1, name: "Clean", steps: [setVar("Cleaned", "yes")] },
    }),
  });
  assert.equal(aborted.variables.After, undefined);
  assert.equal(aborted.variables.Cleaned, "yes", "teardown ran after abort");

  const withSetup: TestCase = {
    formatVersion: 1, name: "Main", setupTest: "Seed",
    variables: { CompanyName: "Acme" },
    steps: [{ type: "assert.value", actual: "{Seeded}", equals: "Acme" }],
  };
  const seeded = await runTestCase(withSetup, fakeDrivers(), {
    loadTest: loader({
      Seed: {
        formatVersion: 1, name: "Seed",
        callable: { inputs: [{ name: "CompanyName" }], outputs: [] },
        steps: [setVar("Seeded", "{CompanyName}")],
      },
    }),
  });
  assert.equal(seeded.status, "passed", JSON.stringify(seeded.results));

  const missingInput: TestCase = { ...withSetup, variables: {} };
  const missing = await runTestCase(missingInput, fakeDrivers(), {
    loadTest: loader({
      Seed: {
        formatVersion: 1, name: "Seed",
        callable: { inputs: [{ name: "CompanyName" }], outputs: [] },
        steps: [setVar("Seeded", "x")],
      },
    }),
  });
  assert.equal(missing.status, "failed");
  assert.match(
    missing.results.find((r) => r.path === "setup")?.error ?? "",
    /needs input \{CompanyName\}/,
  );
  assert.equal(missing.results.find((r) => r.path === "1")?.status, "skipped");
});
