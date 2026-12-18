import assert from "node:assert/strict";
import test from "node:test";

import {
  SalesforceAuthError,
  buildAuthorizationUrl,
  buildFrontDoorUrl,
  deriveCodeChallenge,
  exchangeAuthorizationCode,
  generateCodeVerifier,
  refreshAccessToken,
} from "../src/index.js";

test("PKCE challenge matches the RFC 7636 test vector", () => {
  const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
  assert.equal(
    deriveCodeChallenge(verifier),
    "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
  );
});

test("generated PKCE verifiers are URL-safe and within RFC length limits", () => {
  for (let i = 0; i < 25; i += 1) {
    const verifier = generateCodeVerifier();
    assert.match(verifier, /^[A-Za-z0-9\-._~]{43,128}$/);
    assert.equal(verifier.length, 86);
  }
});

test("authorization URL targets sandbox with PKCE and state parameters", () => {
  const url = new URL(
    buildAuthorizationUrl({
      environment: "sandbox",
      clientId: "client-123",
      redirectUri: "http://127.0.0.1:49152/callback",
      codeChallenge: "challenge-value",
      state: "state-value",
    }),
  );

  assert.equal(url.origin, "https://test.salesforce.com");
  assert.equal(url.pathname, "/services/oauth2/authorize");
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("client_id"), "client-123");
  assert.equal(
    url.searchParams.get("redirect_uri"),
    "http://127.0.0.1:49152/callback",
  );
  assert.equal(url.searchParams.get("code_challenge"), "challenge-value");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("state"), "state-value");
  assert.equal(url.searchParams.get("scope"), "full refresh_token");
});

test("token exchange posts the authorization-code form and maps the result", async () => {
  let requestedUrl = "";
  let requestedInit: RequestInit | undefined;

  const fetchMock = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    requestedUrl = String(input);
    requestedInit = init;
    return Response.json({
      access_token: "access-123",
      refresh_token: "refresh-123",
      instance_url: "https://example.my.salesforce.com/",
      id: "https://login.salesforce.com/id/00D/005",
      token_type: "Bearer",
      scope: "full refresh_token",
      issued_at: "1760000000000",
    });
  };

  const tokens = await exchangeAuthorizationCode({
    clientId: "client-123",
    redirectUri: "http://127.0.0.1:49152/callback",
    code: "code-123",
    codeVerifier: "verifier-123",
    fetch: fetchMock as typeof fetch,
  });

  assert.equal(
    requestedUrl,
    "https://login.salesforce.com/services/oauth2/token",
  );
  assert.equal(requestedInit?.method, "POST");
  const body = new URLSearchParams(String(requestedInit?.body));
  assert.equal(body.get("grant_type"), "authorization_code");
  assert.equal(body.get("client_id"), "client-123");
  assert.equal(body.get("code"), "code-123");
  assert.equal(body.get("code_verifier"), "verifier-123");
  assert.deepEqual(tokens, {
    accessToken: "access-123",
    refreshToken: "refresh-123",
    instanceUrl: "https://example.my.salesforce.com",
    idUrl: "https://login.salesforce.com/id/00D/005",
    tokenType: "Bearer",
    scope: "full refresh_token",
    issuedAt: "1760000000000",
    signature: undefined,
  });
});

test("token exchange maps invalid_grant to a readable typed error", async () => {
  const fetchMock = async (): Promise<Response> =>
    Response.json(
      {
        error: "invalid_grant",
        error_description: "expired authorization code",
      },
      { status: 400 },
    );

  await assert.rejects(
    exchangeAuthorizationCode({
      clientId: "client-123",
      redirectUri: "http://127.0.0.1:49152/callback",
      code: "expired-code",
      codeVerifier: "verifier-123",
      fetch: fetchMock as typeof fetch,
    }),
    (error: unknown) => {
      assert.ok(error instanceof SalesforceAuthError);
      assert.equal(error.code, "invalid_grant");
      assert.equal(error.status, 400);
      assert.match(error.message, /connect the org again/i);
      return true;
    },
  );
});

test("token exchange maps invalid_client and network failures", async () => {
  const invalidClientFetch = async (): Promise<Response> =>
    Response.json({ error: "invalid_client_id" }, { status: 400 });

  await assert.rejects(
    refreshAccessToken({
      clientId: "bad-client",
      refreshToken: "refresh-123",
      fetch: invalidClientFetch as typeof fetch,
    }),
    (error: unknown) =>
      error instanceof SalesforceAuthError && error.code === "invalid_client",
  );

  const failingFetch = async (): Promise<Response> => {
    throw new Error("socket closed");
  };

  await assert.rejects(
    refreshAccessToken({
      clientId: "client-123",
      refreshToken: "refresh-123",
      fetch: failingFetch as typeof fetch,
    }),
    (error: unknown) =>
      error instanceof SalesforceAuthError && error.code === "network_error",
  );
});

test("refresh preserves the existing refresh token when none is rotated", async () => {
  const fetchMock = async (): Promise<Response> =>
    Response.json({
      access_token: "access-new",
      instance_url: "https://example.my.salesforce.com",
      token_type: "Bearer",
    });

  const tokens = await refreshAccessToken({
    environment: "sandbox",
    clientId: "client-123",
    refreshToken: "refresh-existing",
    fetch: fetchMock as typeof fetch,
  });

  assert.equal(tokens.accessToken, "access-new");
  assert.equal(tokens.refreshToken, "refresh-existing");
});

test("front-door URL encodes the session and return URL", () => {
  const url = new URL(
    buildFrontDoorUrl(
      "https://example.my.salesforce.com/",
      "token/with+symbols",
      "/lightning/o/Lead/list?filterName=Recent",
    ),
  );

  assert.equal(url.pathname, "/secur/frontdoor.jsp");
  assert.equal(url.searchParams.get("sid"), "token/with+symbols");
  assert.equal(
    url.searchParams.get("retURL"),
    "/lightning/o/Lead/list?filterName=Recent",
  );
});
