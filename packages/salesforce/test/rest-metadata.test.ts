import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_SALESFORCE_API_VERSION,
  MetadataCache,
  SalesforceRestClient,
  SalesforceRestError,
  type ObjectDescribe,
} from "../src/index.js";

interface CapturedRequest {
  url: string;
  init?: RequestInit;
}

function recordingFetch(
  requests: CapturedRequest[],
  handler: (request: CapturedRequest) => Response,
): typeof fetch {
  return (async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const request = { url: String(input), init };
    requests.push(request);
    return handler(request);
  }) as typeof fetch;
}

test("REST client builds query and CRUD request shapes with bearer auth", async () => {
  const requests: CapturedRequest[] = [];
  const fetchMock = recordingFetch(requests, (request) => {
    if (request.url.includes("/query?")) {
      return Response.json({
        totalSize: 1,
        done: true,
        records: [{ Id: "00Q000000000001", LastName: "Sharma" }],
      });
    }
    if (request.init?.method === "POST") {
      return Response.json(
        { id: "00Q000000000001", success: true, errors: [] },
        { status: 201 },
      );
    }
    return new Response(null, { status: 204 });
  });

  const client = new SalesforceRestClient({
    instanceUrl: "https://example.my.salesforce.com/",
    accessToken: "access-123",
    fetch: fetchMock,
  });

  const query = await client.query<{ Id: string; LastName: string }>(
    "SELECT Id, LastName FROM Lead WHERE LastName = 'Sharma'",
  );
  assert.equal(query.records[0]?.LastName, "Sharma");

  const created = await client.createRecord("Lead", {
    LastName: "Sharma",
    Company: "Acme",
  });
  assert.equal(created.id, "00Q000000000001");

  await client.updateRecord("Lead", created.id, { Status: "Working" });
  await client.deleteRecord("Lead", created.id);

  assert.equal(requests.length, 4);
  assert.match(
    requests[0]!.url,
    new RegExp(
      `/services/data/${DEFAULT_SALESFORCE_API_VERSION.replace(".", "\\.")}/query\\?q=`,
    ),
  );
  assert.equal(
    new URL(requests[0]!.url).searchParams.get("q"),
    "SELECT Id, LastName FROM Lead WHERE LastName = 'Sharma'",
  );
  assert.deepEqual(
    requests.map((request) => request.init?.method),
    ["GET", "POST", "PATCH", "DELETE"],
  );
  assert.match(requests[1]!.url, /\/sobjects\/Lead$/);
  assert.match(requests[2]!.url, /\/sobjects\/Lead\/00Q000000000001$/);
  assert.deepEqual(JSON.parse(String(requests[1]!.init?.body)), {
    LastName: "Sharma",
    Company: "Acme",
  });

  for (const request of requests) {
    const headers = new Headers(request.init?.headers);
    assert.equal(headers.get("Authorization"), "Bearer access-123");
    assert.equal(headers.get("Accept"), "application/json");
  }
});

test("REST client describes global and object metadata", async () => {
  const requests: CapturedRequest[] = [];
  const fetchMock = recordingFetch(requests, (request) => {
    if (request.url.endsWith("/sobjects")) {
      return Response.json({
        sobjects: [{ name: "Lead", label: "Lead" }],
      });
    }
    return Response.json(leadDescribe());
  });

  const client = new SalesforceRestClient({
    instanceUrl: "https://example.my.salesforce.com",
    accessToken: async () => "access-from-provider",
    apiVersion: "v61.0",
    fetch: fetchMock,
  });

  const globalDescribe = await client.describeGlobal();
  const objectDescribe = await client.describeObject("Lead");

  assert.equal(globalDescribe.sobjects[0]?.name, "Lead");
  assert.equal(objectDescribe.fields[0]?.name, "LastName");
  assert.match(requests[0]!.url, /\/services\/data\/v61\.0\/sobjects$/);
  assert.match(
    requests[1]!.url,
    /\/services\/data\/v61\.0\/sobjects\/Lead\/describe$/,
  );
  assert.equal(
    new Headers(requests[0]!.init?.headers).get("Authorization"),
    "Bearer access-from-provider",
  );
});

test("REST client maps Salesforce error arrays to typed errors", async () => {
  const fetchMock = async (): Promise<Response> =>
    Response.json(
      [
        {
          message: "Required fields are missing: [LastName]",
          errorCode: "REQUIRED_FIELD_MISSING",
          fields: ["LastName"],
        },
      ],
      { status: 400 },
    );

  const client = new SalesforceRestClient({
    instanceUrl: "https://example.my.salesforce.com",
    accessToken: "access-123",
    fetch: fetchMock as typeof fetch,
  });

  await assert.rejects(client.createRecord("Lead", {}), (error: unknown) => {
    assert.ok(error instanceof SalesforceRestError);
    assert.equal(error.status, 400);
    assert.equal(error.errorCode, "REQUIRED_FIELD_MISSING");
    assert.deepEqual(error.fields, ["LastName"]);
    assert.match(error.message, /LastName/);
    return true;
  });
});

test("metadata cache finds fields by API name and normalized label", () => {
  const cache = new MetadataCache();
  cache.setGlobalDescribe({
    sobjects: [{ name: "Lead", label: "Lead", labelPlural: "Leads" }],
  });
  cache.setObject(leadDescribe());

  assert.equal(cache.listObjects()[0]?.labelPlural, "Leads");
  assert.equal(
    cache.findFieldByApiName("lead", "lastname")?.label,
    "Last Name",
  );
  assert.equal(
    cache.findFieldByLabel("Lead", "  Lead   Status * ")?.name,
    "Status",
  );
  assert.equal(cache.findFieldByLabel("Lead", "Missing"), undefined);
});

test("metadata cache returns ambiguity instead of guessing duplicate labels", () => {
  const cache = new MetadataCache();
  const describe = leadDescribe();
  describe.fields.push({
    name: "Custom_Status__c",
    label: "Lead Status",
    type: "picklist",
  });
  cache.setObject(describe);

  assert.equal(cache.findFieldsByLabel("Lead", "Lead Status").length, 2);
  assert.equal(cache.findFieldByLabel("Lead", "Lead Status"), undefined);
});

test("metadata cache serializes and restores snapshots", () => {
  const cache = new MetadataCache();
  cache.setObject(leadDescribe());

  const restored = MetadataCache.deserialize(cache.serialize());

  assert.equal(restored.getObject("Lead")?.label, "Lead");
  assert.equal(
    restored.findFieldByLabel("Lead", "Company")?.name,
    "Company",
  );
});

function leadDescribe(): ObjectDescribe {
  return {
    name: "Lead",
    label: "Lead",
    labelPlural: "Leads",
    createable: true,
    updateable: true,
    deletable: true,
    queryable: true,
    fields: [
      {
        name: "LastName",
        label: "Last Name",
        type: "string",
        createable: true,
        updateable: true,
      },
      {
        name: "Company",
        label: "Company",
        type: "string",
        createable: true,
        updateable: true,
      },
      {
        name: "Status",
        label: "Lead Status",
        type: "picklist",
        createable: true,
        updateable: true,
        picklistValues: [
          { label: "New", value: "New", active: true, defaultValue: true },
        ],
      },
    ],
  };
}

test("convertLead uses executeAnonymous then reads converted ids", async () => {
  const requests: CapturedRequest[] = [];
  const fetchMock = recordingFetch(requests, (request) => {
    if (request.url.includes("/tooling/executeAnonymous/")) {
      return Response.json({ compiled: true, success: true, compileProblem: null, exceptionMessage: null });
    }
    return Response.json({
      totalSize: 1,
      done: true,
      records: [{
        IsConverted: true,
        ConvertedAccountId: "001000000000001AAA",
        ConvertedContactId: "003000000000001AAA",
        ConvertedOpportunityId: "006000000000001AAA",
      }],
    });
  });
  const client = new SalesforceRestClient({
    instanceUrl: "https://example.my.salesforce.com",
    accessToken: "access-123",
    fetch: fetchMock,
  });
  const result = await client.convertLead("00Q000000000001AAA");
  assert.deepEqual(result, {
    leadId: "00Q000000000001AAA",
    accountId: "001000000000001AAA",
    contactId: "003000000000001AAA",
    opportunityId: "006000000000001AAA",
    success: true,
  });
  const apex = decodeURIComponent(requests[0].url);
  assert.match(apex, /Database\.convertLead/);
  assert.match(apex, /setDoNotCreateOpportunity\(false\)/);
  assert.match(decodeURIComponent(requests[1].url), /ConvertedAccountId/);
});

test("convertLead honours createOpportunity=false and rejects bad ids", async () => {
  const requests: CapturedRequest[] = [];
  const fetchMock = recordingFetch(requests, (request) =>
    request.url.includes("executeAnonymous")
      ? Response.json({ compiled: true, success: true })
      : Response.json({ totalSize: 1, done: true, records: [{ IsConverted: true, ConvertedAccountId: "001000000000001AAA", ConvertedContactId: "003000000000001AAA", ConvertedOpportunityId: null }] }),
  );
  const client = new SalesforceRestClient({
    instanceUrl: "https://example.my.salesforce.com",
    accessToken: "access-123",
    fetch: fetchMock,
  });
  const result = await client.convertLead("00Q000000000001AAA", { createOpportunity: false });
  assert.equal(result.opportunityId, undefined);
  assert.match(decodeURIComponent(requests[0].url), /setDoNotCreateOpportunity\(true\)/);
  await assert.rejects(
    () => client.convertLead("x'; DROP"),
    (e: unknown) => e instanceof SalesforceRestError && e.errorCode === "INVALID_ID",
  );
});

test("convertLead surfaces Apex conversion errors", async () => {
  const client = new SalesforceRestClient({
    instanceUrl: "https://example.my.salesforce.com",
    accessToken: "access-123",
    fetch: recordingFetch([], () =>
      Response.json({ compiled: true, success: false, exceptionMessage: "Lead is already converted" }),
    ),
  });
  await assert.rejects(
    () => client.convertLead("00Q000000000001AAA"),
    (e: unknown) => e instanceof SalesforceRestError && /already converted/.test(e.message),
  );
});
