import assert from "node:assert/strict";
import { generateKeyPairSync, createVerify } from "node:crypto";
import { test } from "node:test";
import {
  buildJwtAssertion,
  exchangeJwtBearer,
  jwtOptionsFromEnv,
  JwtConfigError,
  SalesforceRestClient,
} from "../src/index.js";

const { publicKey, privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }) as string;

function decodeSegment(segment: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
}

test("assertion carries RS256 header, Salesforce claims, valid signature", () => {
  const assertion = buildJwtAssertion({
    clientId: "consumer-key-123",
    username: "ci@example.com",
    privateKeyPem,
    loginUrl: "https://example.my.salesforce.com/",
    now: () => 1_700_000_000_000,
  });
  const [header, claims, signature] = assertion.split(".");
  assert.deepEqual(decodeSegment(header), { alg: "RS256", typ: "JWT" });
  assert.deepEqual(decodeSegment(claims), {
    iss: "consumer-key-123",
    sub: "ci@example.com",
    aud: "https://example.my.salesforce.com",
    exp: 1_700_000_000 + 180,
  });
  const verifier = createVerify("RSA-SHA256");
  verifier.update(`${header}.${claims}`);
  verifier.end();
  assert.equal(verifier.verify(publicKey, Buffer.from(signature, "base64url")), true);
});

test("assertion defaults audience to production login and rejects bad keys without leaking them", () => {
  const assertion = buildJwtAssertion({
    clientId: "k",
    username: "u@example.com",
    privateKeyPem,
  });
  assert.equal(decodeSegment(assertion.split(".")[1]).aud, "https://login.salesforce.com");

  assert.throws(
    () =>
      buildJwtAssertion({
        clientId: "k",
        username: "u@example.com",
        privateKeyPem: "-----BEGIN PRIVATE KEY-----\nnot-a-key\n-----END PRIVATE KEY-----",
      }),
    (error: unknown) =>
      error instanceof JwtConfigError &&
      /could not be parsed/.test(error.message) &&
      !error.message.includes("not-a-key"),
  );

  const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });
  assert.throws(
    () =>
      buildJwtAssertion({
        clientId: "k",
        username: "u@example.com",
        privateKeyPem: ec.privateKey.export({ type: "pkcs8", format: "pem" }) as string,
      }),
    /requires an RSA key/,
  );
  assert.throws(
    () =>
      buildJwtAssertion({
        clientId: "k",
        username: "u@example.com",
        privateKeyPem,
        expiresInSeconds: 3600,
      }),
    /between 1 and 300 seconds/,
  );
});

test("exchange posts the jwt-bearer grant and returns the token set", async () => {
  let seenUrl = "";
  let seenBody = "";
  const fetchMock = (async (url: string, init: RequestInit) => {
    seenUrl = String(url);
    seenBody = String(init.body);
    return new Response(
      JSON.stringify({
        access_token: "token-value",
        instance_url: "https://example.my.salesforce.com/",
        token_type: "Bearer",
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;

  const tokens = await exchangeJwtBearer({
    clientId: "consumer-key",
    username: "ci@example.com",
    privateKeyPem,
    environment: "sandbox",
    fetch: fetchMock,
  });
  assert.equal(seenUrl, "https://test.salesforce.com/services/oauth2/token");
  const form = new URLSearchParams(seenBody);
  assert.equal(form.get("grant_type"), "urn:ietf:params:oauth:grant-type:jwt-bearer");
  assert.equal(form.get("assertion")?.split(".").length, 3);
  assert.equal(tokens.accessToken, "token-value");
  assert.equal(tokens.instanceUrl, "https://example.my.salesforce.com");
});

test("exchange maps invalid_grant to setup guidance, never echoing secrets", async () => {
  const fetchMock = (async () =>
    new Response(
      JSON.stringify({ error: "invalid_grant", error_description: "invalid assertion" }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    )) as typeof fetch;
  await assert.rejects(
    exchangeJwtBearer({
      clientId: "consumer-key",
      username: "ci@example.com",
      privateKeyPem,
      fetch: fetchMock,
    }),
    (error: unknown) => {
      const message = error instanceof Error ? error.message : "";
      return (
        /pre-authorized/.test(message) &&
        /certificate/.test(message) &&
        !message.includes("PRIVATE KEY") &&
        !message.includes(privateKeyPem.slice(40, 80))
      );
    },
  );
});

test("jwtOptionsFromEnv lists missing variable names only", () => {
  assert.throws(
    () => jwtOptionsFromEnv({ ORGSAATHI_JWT_CLIENT_ID: "secret-client-id" }),
    (error: unknown) => {
      if (!(error instanceof JwtConfigError)) return false;
      assert.deepEqual(error.missing, [
        "ORGSAATHI_JWT_USERNAME",
        "ORGSAATHI_JWT_PRIVATE_KEY_PATH",
      ]);
      assert.ok(!error.message.includes("secret-client-id"));
      return true;
    },
  );

  const options = jwtOptionsFromEnv(
    {
      ORGSAATHI_JWT_CLIENT_ID: "key",
      ORGSAATHI_JWT_USERNAME: "ci@example.com",
      ORGSAATHI_JWT_PRIVATE_KEY_PATH: "/ci/key.pem",
      ORGSAATHI_LOGIN_URL: "https://example.my.salesforce.com",
    },
    (path) => {
      assert.equal(path, "/ci/key.pem");
      return privateKeyPem;
    },
  );
  assert.equal(options.clientId, "key");
  assert.equal(options.loginUrl, "https://example.my.salesforce.com");

  assert.throws(
    () =>
      jwtOptionsFromEnv(
        {
          ORGSAATHI_JWT_CLIENT_ID: "key",
          ORGSAATHI_JWT_USERNAME: "ci@example.com",
          ORGSAATHI_JWT_PRIVATE_KEY_PATH: "/missing.pem",
        },
        () => {
          throw new Error("ENOENT");
        },
      ),
    /Could not read the JWT private key file/,
  );
});

test("composite create/delete and queryAll pagination over mocked fetch", async () => {
  const calls: Array<{ url: string; method: string; body?: string }> = [];
  const fetchMock = (async (url: string, init: RequestInit = {}) => {
    calls.push({ url: String(url), method: init.method ?? "GET", body: init.body as string });
    const json = (payload: unknown) =>
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    if (String(url).includes("/query")) {
      if (String(url).includes("q=")) {
        return json({
          totalSize: 3,
          done: false,
          records: [{ Id: "1" }, { Id: "2" }],
          nextRecordsUrl: "/services/data/v62.0/query/01g-2000",
        });
      }
      return json({ totalSize: 3, done: true, records: [{ Id: "3" }] });
    }
    if (init.method === "DELETE") {
      return json([
        { id: "1", success: true, errors: [] },
        { id: "2", success: false, errors: [{ message: "locked", errorCode: "ENTITY_IS_LOCKED" }] },
      ]);
    }
    return json([
      { id: "a1", success: true, errors: [] },
      { success: false, errors: [{ message: "Required fields are missing: [Company]", errorCode: "REQUIRED_FIELD_MISSING" }] },
    ]);
  }) as typeof fetch;

  const client = new SalesforceRestClient({
    instanceUrl: "https://example.my.salesforce.com",
    accessToken: "token-value",
    fetch: fetchMock,
  });

  const created = await client.createRecords("Lead", [
    { LastName: "A", Company: "Acme" },
    { LastName: "B" },
  ]);
  assert.equal(created[0].id, "a1");
  assert.equal(created[1].success, false);
  const createBody = JSON.parse(calls[0].body ?? "{}");
  assert.equal(createBody.allOrNone, false);
  assert.deepEqual(createBody.records[0].attributes, { type: "Lead" });
  assert.ok(calls[0].url.endsWith("/services/data/v62.0/composite/sobjects"));

  const deleted = await client.deleteRecords(["1", "2"]);
  assert.equal(deleted[1].errors[0].errorCode, "ENTITY_IS_LOCKED");
  assert.match(calls[1].url, /ids=1%2C2/);

  const all = await client.queryAll<{ Id: string }>("SELECT Id FROM Lead");
  assert.deepEqual(all.map((r) => r.Id), ["1", "2", "3"]);

  await assert.rejects(
    client.createRecords("Lead", Array.from({ length: 201 }, () => ({}))),
    /at most 200 records/,
  );
});
