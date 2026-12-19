import assert from "node:assert/strict";
import { test } from "node:test";
import {
  SalesforceRestClient,
  SalesforceRestError,
} from "../src/index.js";

interface CapturedRequest {
  url: string;
  init?: RequestInit;
}

function clientWith(
  handler: (request: CapturedRequest) => Response,
): { client: SalesforceRestClient; requests: CapturedRequest[] } {
  const requests: CapturedRequest[] = [];
  const fetchMock = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const request = { url: String(input), init };
    requests.push(request);
    return handler(request);
  }) as typeof fetch;
  return {
    requests,
    client: new SalesforceRestClient({
      instanceUrl: "https://example.my.salesforce.com",
      accessToken: "test-token",
      fetch: fetchMock,
    }),
  };
}

test("composite sends subrequests and flattens results by reference id", async () => {
  const { client, requests } = clientWith(() =>
    Response.json({
      compositeResponse: [
        {
          body: { id: "001AAA", success: true, errors: [] },
          httpStatusCode: 201,
          referenceId: "newAccount",
        },
        { body: { DailyApiRequests: { Max: 100, Remaining: 90 } }, httpStatusCode: 200, referenceId: "limits" },
      ],
    }),
  );
  const result = await client.composite([
    {
      method: "POST",
      url: "/services/data/v62.0/sobjects/Account",
      referenceId: "newAccount",
      body: { Name: "Acme" },
    },
    { method: "get", url: "services/data/v62.0/limits", referenceId: "limits" },
  ]);
  assert.equal(result.success, true);
  assert.equal(result.newAccountStatus, 201);
  assert.equal(result.newAccount_id, "001AAA");
  assert.equal(requests[0].url, "https://example.my.salesforce.com/services/data/v62.0/composite");
  const sent = JSON.parse(String(requests[0].init?.body));
  assert.equal(sent.allOrNone, false);
  assert.equal(sent.compositeRequest[1].method, "GET");
  assert.equal(sent.compositeRequest[1].url, "/services/data/v62.0/limits");
});

test("composite fails with reference id and Salesforce message, never the token", async () => {
  const { client } = clientWith(() =>
    Response.json({
      compositeResponse: [
        {
          body: [{ message: "Required fields are missing: [Name]", errorCode: "REQUIRED_FIELD_MISSING" }],
          httpStatusCode: 400,
          referenceId: "newAccount",
        },
      ],
    }),
  );
  await assert.rejects(
    client.composite([
      { method: "POST", url: "/services/data/v62.0/sobjects/Account", referenceId: "newAccount", body: {} },
    ]),
    (error: unknown) => {
      assert.ok(error instanceof SalesforceRestError);
      assert.match(error.message, /"newAccount" returned HTTP 400/);
      assert.match(error.message, /Required fields are missing/);
      assert.doesNotMatch(error.message, /test-token/);
      return true;
    },
  );
});

test("composite validates count, method, url, and reference ids before calling", async () => {
  const { client, requests } = clientWith(() => Response.json({}));
  await assert.rejects(client.composite([]), /at least one subrequest/);
  await assert.rejects(
    client.composite(Array.from({ length: 26 }, () => ({ method: "GET", url: "/x" }))),
    /at most 25/,
  );
  await assert.rejects(
    client.composite([{ method: "FETCH", url: "/x" }]),
    /Use GET, POST, PATCH, PUT, or DELETE/,
  );
  await assert.rejects(
    client.composite([{ method: "GET", url: "https://other.example.com/x" }]),
    /not a full web address/,
  );
  await assert.rejects(
    client.composite([
      { method: "GET", url: "/a", referenceId: "one" },
      { method: "GET", url: "/b", referenceId: "one" },
    ]),
    /used twice/,
  );
  assert.equal(requests.length, 0);
});

test("toolingQuery hits the Tooling API and follows pagination", async () => {
  const { client, requests } = clientWith((request) => {
    if (request.url.includes("next")) {
      return Response.json({ totalSize: 2, done: true, records: [{ Id: "2", Name: "B" }] });
    }
    return Response.json({
      totalSize: 2,
      done: false,
      records: [{ Id: "1", Name: "A" }],
      nextRecordsUrl: "/services/data/v62.0/tooling/query/next",
    });
  });
  const records = await client.toolingQuery("SELECT Id, Name FROM ApexClass");
  assert.deepEqual(records.map((r) => r.Name), ["A", "B"]);
  assert.match(requests[0].url, /\/tooling\/query\?q=/);
  await assert.rejects(client.toolingQuery("  "), /must not be empty/);
});

test("search runs SOSL and rejects non-FIND queries", async () => {
  const { client, requests } = clientWith(() =>
    Response.json({ searchRecords: [{ Id: "001AAA", Name: "Acme" }] }),
  );
  const records = await client.search("FIND {Acme} IN ALL FIELDS RETURNING Account(Id, Name)");
  assert.equal(records[0].Name, "Acme");
  assert.match(requests[0].url, /\/search\?q=FIND/);
  await assert.rejects(client.search("SELECT Id FROM Account"), /must start with FIND/);
});

test("limits flattens Max and Remaining for output mapping", async () => {
  const { client, requests } = clientWith(() =>
    Response.json({
      DailyApiRequests: { Max: 15000, Remaining: 14900 },
      DataStorageMB: { Max: 1024, Remaining: 900 },
    }),
  );
  const limits = await client.limits();
  assert.equal(limits.DailyApiRequestsMax, 15000);
  assert.equal(limits.DailyApiRequestsRemaining, 14900);
  assert.deepEqual(limits.DataStorageMB, { Max: 1024, Remaining: 900 });
  assert.match(requests[0].url, /\/limits$/);
});

test("executeAnonymous returns the result and reports compile/runtime failures", async () => {
  const ok = clientWith(() =>
    Response.json({ compiled: true, success: true, compileProblem: null, exceptionMessage: null, line: -1, column: -1 }),
  );
  const result = await ok.client.executeAnonymous("System.debug('hi');");
  assert.equal(result.success, true);
  assert.match(ok.requests[0].url, /\/tooling\/executeAnonymous\/\?anonymousBody=/);

  const compileFail = clientWith(() =>
    Response.json({ compiled: false, success: false, compileProblem: "Variable does not exist: x", line: 1, column: 5 }),
  );
  await assert.rejects(
    compileFail.client.executeAnonymous("x();"),
    /did not compile: Variable does not exist: x \(line 1, column 5\)/,
  );

  const runtimeFail = clientWith(() =>
    Response.json({ compiled: true, success: false, exceptionMessage: "Attempt to de-reference a null object" }),
  );
  await assert.rejects(
    runtimeFail.client.executeAnonymous("throw new DmlException('x');"),
    /Anonymous Apex failed: Attempt to de-reference/,
  );
});

test("executeApexMethod builds a safe call and explains signature problems", async () => {
  const { client, requests } = clientWith(() =>
    Response.json({ compiled: true, success: true }),
  );
  const result = await client.executeApexMethod("TestDataFactory", "seed", {
    Company: "O'Brien \\ Co",
  });
  assert.equal(result.success, true);
  const body = new URL(requests[0].url).searchParams.get("anonymousBody") ?? "";
  assert.match(body, /Map<String, String> orgSaathiParams/);
  assert.match(body, /'Company' => 'O\\'Brien \\\\ Co'/);
  assert.match(body, /TestDataFactory\.seed\(orgSaathiParams\);/);

  await assert.rejects(client.executeApexMethod("TestDataFactory", undefined), /needs a method name/);
  await assert.rejects(
    client.executeApexMethod("Bad; DROP", "seed"),
    /not a valid Apex name/,
  );

  const missing = clientWith(() =>
    Response.json({ compiled: false, success: false, compileProblem: "Method does not exist" }),
  );
  await assert.rejects(
    missing.client.executeApexMethod("TestDataFactory", "seed"),
    /Check that TestDataFactory\.seed exists, is static, and takes no arguments/,
  );
});

test("metadataDeployStatus reads the latest DeployRequest or one by id", async () => {
  const { client, requests } = clientWith(() =>
    Response.json({
      totalSize: 1,
      done: true,
      records: [
        {
          Id: "0Af000000000001",
          Status: "Succeeded",
          Success: true,
          NumberComponentsTotal: 3,
          NumberComponentsDeployed: 3,
          NumberComponentErrors: 0,
          ErrorMessage: null,
          CreatedDate: "2026-12-19T00:00:00.000Z",
          CompletedDate: "2026-12-19T00:01:00.000Z",
        },
      ],
    }),
  );
  const latest = await client.metadataDeployStatus();
  assert.equal(latest.status, "Succeeded");
  assert.equal(latest.success, true);
  assert.equal(latest.numberComponentsDeployed, 3);
  const query = new URL(requests[0].url).searchParams.get("q") ?? "";
  assert.match(query, /FROM DeployRequest ORDER BY CreatedDate DESC LIMIT 1/);

  await client.metadataDeployStatus("0Af000000000001");
  const byId = new URL(requests[1].url).searchParams.get("q") ?? "";
  assert.match(byId, /WHERE Id = '0Af000000000001'/);

  await assert.rejects(client.metadataDeployStatus("not-an-id"), /not a valid metadata deployment id/);
});

test("metadataDeployStatus explains when no deployment exists", async () => {
  const { client } = clientWith(() =>
    Response.json({ totalSize: 0, done: true, records: [] }),
  );
  await assert.rejects(client.metadataDeployStatus(), /No metadata deployments were found/);
  await assert.rejects(
    client.metadataDeployStatus("0Af000000000001"),
    /was not found in this org/,
  );
});
