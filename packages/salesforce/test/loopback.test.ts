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

test("loopback server start/stop/start reuses the same port", async () => {
  const first = await startLoopbackCallbackServer({
    expectedState: "state-1",
    timeoutMs: 2_000,
  });
  const { port } = first;
  await first.close();
  await assert.rejects(first.waitForCode(), /closed before sign-in/);

  const second = await startLoopbackCallbackServer({
    expectedState: "state-2",
    port,
    timeoutMs: 2_000,
  });
  try {
    const responsePromise = fetch(
      `${second.redirectUri}?code=code-2&state=state-2`,
    );
    assert.deepEqual(await second.waitForCode(), {
      code: "code-2",
      state: "state-2",
    });
    assert.equal((await responsePromise).status, 200);
  } finally {
    await second.close();
  }
});

test("loopback server retries briefly when the port is being released", async () => {
  const first = await startLoopbackCallbackServer({
    expectedState: "state-1",
    timeoutMs: 2_000,
  });
  const { port } = first;
  const secondPromise = startLoopbackCallbackServer({
    expectedState: "state-2",
    port,
    timeoutMs: 2_000,
    bindRetryMs: 2_000,
  });
  setTimeout(() => void first.close(), 150);
  const second = await secondPromise;
  await second.close();
});

test("loopback server reports a busy port with an action", async () => {
  const first = await startLoopbackCallbackServer({
    expectedState: "state-1",
    timeoutMs: 2_000,
  });
  try {
    await assert.rejects(
      startLoopbackCallbackServer({
        expectedState: "state-2",
        port: first.port,
        timeoutMs: 2_000,
        bindRetryMs: 200,
      }),
      (error: unknown) => {
        assert.ok(error instanceof SalesforceAuthError);
        assert.match(error.message, new RegExp(`Port ${first.port} is busy`));
        assert.match(error.message, /Close other OrgSaathi windows/);
        return true;
      },
    );
  } finally {
    await first.close();
  }
});
