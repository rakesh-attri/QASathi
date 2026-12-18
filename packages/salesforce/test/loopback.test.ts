import assert from "node:assert/strict";
import test from "node:test";

import {
  SalesforceAuthError,
  startLoopbackCallbackServer,
} from "../src/index.js";

test("loopback server receives a code when state matches", async () => {
  const server = await startLoopbackCallbackServer({
    expectedState: "expected-state",
    timeoutMs: 2_000,
  });

  try {
    assert.match(server.redirectUri, /^http:\/\/127\.0\.0\.1:\d+\/callback$/);

    const responsePromise = fetch(
      `${server.redirectUri}?code=code-123&state=expected-state`,
    );
    const result = await server.waitForCode();
    const response = await responsePromise;

    assert.deepEqual(result, { code: "code-123", state: "expected-state" });
    assert.equal(response.status, 200);
    assert.match(await response.text(), /Org connected/);
  } finally {
    await server.close();
  }
});

test("loopback server rejects a mismatched state", async () => {
  const server = await startLoopbackCallbackServer({
    expectedState: "expected-state",
    timeoutMs: 2_000,
  });

  try {
    const responsePromise = fetch(
      `${server.redirectUri}?code=code-123&state=wrong-state`,
    );

    await assert.rejects(server.waitForCode(), (error: unknown) => {
      assert.ok(error instanceof SalesforceAuthError);
      assert.equal(error.code, "state_mismatch");
      return true;
    });

    const response = await responsePromise;
    assert.equal(response.status, 400);
  } finally {
    await server.close();
  }
});

test("loopback server times out cleanly", async () => {
  const server = await startLoopbackCallbackServer({
    expectedState: "expected-state",
    timeoutMs: 25,
  });

  try {
    await assert.rejects(server.waitForCode(), (error: unknown) => {
      assert.ok(error instanceof SalesforceAuthError);
      assert.equal(error.code, "timeout");
      return true;
    });
  } finally {
    await server.close();
  }
});
