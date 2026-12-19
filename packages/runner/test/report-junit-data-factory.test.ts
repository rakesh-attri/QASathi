import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  cleanupQuery,
  cleanupTestData,
  createTestData,
  generateRecords,
  tagMarkerField,
  readSqliteRows,
  reportToJUnitXml,
  type DataFactoryApi,
  type RunReport,
} from "../src/index.js";

const report: RunReport = {
  testName: 'Create <Lead> & "Convert"',
  status: "failed",
  startedAt: "2026-12-19T04:00:00.000Z",
  finishedAt: "2026-12-19T04:00:10.000Z",
  durationMs: 10000,
  results: [
    { stepId: "s1", path: "1", type: "salesforce.connect", label: "Connect", status: "passed", durationMs: 100 },
    {
      stepId: "s2", path: "2", type: "api.create", label: "Create Lead", status: "failed", durationMs: 250,
      error: "REQUIRED_FIELD_MISSING: [Company]",
      explanation: "Company is required <here>.",
      screenshot: "shots/fail.png",
    },
    { stepId: "s3", path: "3", type: "api.soql", label: "Verify", status: "skipped", durationMs: 0 },
  ],
  summary: { total: 3, passed: 1, failed: 1, skipped: 1 },
  variables: {},
};

test("JUnit XML: suites, cases, failure, skipped, escaping", () => {
  const xml = reportToJUnitXml([report, { ...report, testName: "Second", status: "passed", summary: { total: 3, passed: 3, failed: 0, skipped: 0 }, results: report.results.map((r) => ({ ...r, status: "passed" as const })) }]);
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.match(xml, /<testsuites name="OrgSaathi" tests="6" failures="1" errors="0" skipped="1" time="20\.000">/);
  assert.match(xml, /<testsuite name="Create &lt;Lead&gt; &amp; &quot;Convert&quot;" tests="3" failures="1"/);
  assert.match(xml, /<testcase classname="[^"]+" name="1 Connect" time="0\.100"\/>/);
  assert.match(xml, /<failure message="Company is required &lt;here&gt;\." type="api\.create">/);
  assert.match(xml, /REQUIRED_FIELD_MISSING/);
  assert.match(xml, /Screenshot: shots\/fail\.png/);
  assert.match(xml, /<skipped\/>/);
  assert.doesNotMatch(xml, /<Lead>/);
});

test("JUnit XML marks flaky tests with property and note", () => {
  const xml = reportToJUnitXml(report, {
    flakyTestNames: [report.testName],
    attemptsByTestName: { [report.testName]: 3 },
  });
  assert.match(xml, /<property name="flaky" value="true"\/>/);
  assert.match(xml, /<property name="attempts" value="3"\/>/);
  assert.match(xml, /<system-out>Flaky:/);
});

test("generateRecords is deterministic per seed and carries the tag", () => {
  const a = generateRecords("Lead", 5, { seed: 42, tag: "nightly" });
  const b = generateRecords("Lead", 5, { seed: 42, tag: "nightly" });
  const c = generateRecords("Lead", 5, { seed: 43, tag: "nightly" });
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
  for (const lead of a) {
    assert.ok(lead.LastName && lead.Company && lead.Email.endsWith("@example.com"));
    assert.match(lead.Description, /\[orgsaathi:nightly\]/);
  }
  assert.equal(new Set(a.map((l) => l.Email)).size, 5);
  for (const object of ["Account", "Contact", "Case"]) {
    const rows = generateRecords(object, 3, { seed: "s", tag: "t1" });
    assert.equal(rows.length, 3);
    assert.match(rows[0].Description, /\[orgsaathi:t1\]/);
  }
  assert.throws(() => generateRecords("Opportunity", 1, { tag: "x" }), /Unsupported object/);
  assert.throws(() => generateRecords("Lead", 0, { tag: "x" }), /between 1 and 10000/);
  assert.throws(() => generateRecords("Lead", 1, { tag: " " }), /tag is required/);
});

function mockApi() {
  const calls = { create: [] as number[], del: [] as number[], queries: [] as string[] };
  let nextId = 0;
  const api: DataFactoryApi = {
    async createRecords(_object, records) {
      calls.create.push(records.length);
      return records.map((_, i) =>
        i === 0 && calls.create.length === 2
          ? { success: false, errors: [{ message: "Duplicate value" }] }
          : { id: `id-${++nextId}`, success: true, errors: [] },
      );
    },
    async deleteRecords(ids) {
      calls.del.push(ids.length);
      return ids.map((id) => ({ id, success: true, errors: [] }));
    },
    async query(soql) {
      calls.queries.push(soql);
      return { records: [{ Id: "x1" }, { Id: "x2" }] };
    },
    async queryAll(soql) {
      calls.queries.push(soql);
      return [{ Id: "x1" }, { Id: "x2" }, { Id: "x3" }];
    },
  };
  return { api, calls };
}

test("createTestData batches, reports per-record failures, dry-run sends nothing", async () => {
  const { api, calls } = mockApi();
  const result = await createTestData(api, { object: "Lead", count: 450, seed: 7, tag: "ci-1" }, { batchSize: 200 });
  assert.deepEqual(calls.create, [200, 200, 50]);
  assert.equal(result.createdIds.length, 449);
  assert.deepEqual(result.failures, [{ index: 200, message: "Duplicate value" }]);

  const dry = await createTestData(null, { object: "Account", count: 10, tag: "ci-1" }, { dryRun: true });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.createdIds.length, 0);
  assert.ok(dry.sample?.Name);

  await assert.rejects(
    createTestData(null, { object: "Lead", count: 1, tag: "x" }),
    /No Salesforce connection/,
  );
  await assert.rejects(
    createTestData(api, { object: "Lead", count: 1, tag: "x" }, { batchSize: 500 }),
    /between 1 and 200/,
  );
});

test("cleanupTestData queries by tag, deletes in batches, dry-run only counts", async () => {
  const { api, calls } = mockApi();
  const dry = await cleanupTestData(api, { tag: "ci-1", objects: ["Lead"] }, { dryRun: true });
  assert.equal(dry.found.Lead, 3);
  assert.equal(dry.deletedIds.length, 0);
  assert.equal(calls.del.length, 0);
  // Cleanup must not filter on Description: it is long text and SOQL
  // refuses it (live proof 2026-12-19). Each object queries its
  // filterable marker field instead.
  assert.match(dry.queries.Lead, /Title LIKE '%\[orgsaathi:ci-1\]%'/);
  assert.doesNotMatch(dry.queries.Lead, /Description/);
  assert.match(cleanupQuery("Account", "ci-1"), /Name LIKE/);
  assert.match(cleanupQuery("Contact", "ci-1"), /Title LIKE/);
  assert.match(cleanupQuery("Case", "ci-1"), /Subject LIKE/);
  for (const object of ["Lead", "Account", "Contact", "Case"] as const) {
    const rows = generateRecords(object, 2, { seed: "s", tag: "ci-1" });
    for (const row of rows) {
      assert.match(row[tagMarkerField(object)], /\[orgsaathi:ci-1\]/, `${object} marker field carries the tag`);
    }
  }

  const done = await cleanupTestData(api, { tag: "ci-1", objects: ["Lead", "Account"] });
  assert.deepEqual(done.deletedIds, ["x1", "x2", "x3", "x1", "x2", "x3"]);
  assert.equal(done.found.Account, 3);

  const queriesOnly = await cleanupTestData(null, { tag: "ci-1" }, { dryRun: true });
  assert.deepEqual(Object.keys(queriesOnly.queries), ["Case", "Contact", "Lead", "Account"]);
  await assert.rejects(cleanupTestData(null, { tag: "ci-1" }), /No Salesforce connection/);

  // Tag escaping: quotes and LIKE wildcards cannot widen the match.
  assert.match(cleanupQuery("Lead", "a'b%c_d"), /a\\'b\\%c\\_d/);
});

test("readSqliteRows reads a table and a SELECT as string records", async (t) => {
  let DatabaseSync: typeof import("node:sqlite").DatabaseSync;
  try {
    ({ DatabaseSync } = await import("node:sqlite"));
  } catch {
    t.skip("node:sqlite unavailable in this runtime");
    return;
  }
  const file = join(mkdtempSync(join(tmpdir(), "orgsaathi-sqlite-")), "data.db");
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE leads (LastName TEXT, Company TEXT, Score INTEGER)");
  db.prepare("INSERT INTO leads VALUES (?, ?, ?)").run("Sharma", "Acme", 10);
  db.prepare("INSERT INTO leads VALUES (?, ?, ?)").run("Patel", null, 20);
  db.close();

  assert.deepEqual(await readSqliteRows(file, { table: "leads" }), [
    { LastName: "Sharma", Company: "Acme", Score: "10" },
    { LastName: "Patel", Company: "", Score: "20" },
  ]);
  assert.deepEqual(
    await readSqliteRows(file, { query: "SELECT LastName FROM leads WHERE Score > 15" }),
    [{ LastName: "Patel" }],
  );
  await assert.rejects(readSqliteRows(file, {}), /needs a table or query/);
  await assert.rejects(
    readSqliteRows(file, { query: "DELETE FROM leads" }),
    /single read-only SELECT/,
  );
  await assert.rejects(readSqliteRows(file, { table: "leads; DROP TABLE leads" }), /Invalid SQLite table name/);
  await assert.rejects(readSqliteRows(join(tmpdir(), "no-such-orgsaathi.db"), { table: "leads" }), /Could not open SQLite/);
});
