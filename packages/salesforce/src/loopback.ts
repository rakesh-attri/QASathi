import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { SalesforceAuthError } from "./oauth.js";

export interface LoopbackCallbackOptions {
  expectedState: string;
  /** Defaults to an operating-system-assigned free port. */
  port?: number;
  /** Defaults to /callback. */
  path?: string;
  /** Defaults to five minutes. */
  timeoutMs?: number;
}

export interface OAuthCallbackResult {
  code: string;
  state: string;
}

export interface LoopbackCallbackServer {
  redirectUri: string;
  port: number;
  waitForCode(): Promise<OAuthCallbackResult>;
  close(): Promise<void>;
}

const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * Start a one-shot loopback HTTP server for the OAuth redirect.
 *
 * The server binds only to 127.0.0.1, validates the OAuth state before
 * accepting a code, closes after success/failure/timeout, and never
 * renders tokens or authorization codes in its response page.
 */
export async function startLoopbackCallbackServer(
  options: LoopbackCallbackOptions,
): Promise<LoopbackCallbackServer> {
  if (!options.expectedState.trim()) {
    throw new RangeError("expectedState must not be empty.");
  }

  const callbackPath = normalizePath(options.path ?? "/callback");
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError("timeoutMs must be greater than zero.");
  }

  let resolveResult!: (result: OAuthCallbackResult) => void;
  let rejectResult!: (error: unknown) => void;
  let settled = false;

  const resultPromise = new Promise<OAuthCallbackResult>((resolve, reject) => {
    resolveResult = resolve;
    rejectResult = reject;
  });
  // Avoid an unhandled rejection if the caller closes the server before
  // attaching waitForCode(). Awaiting waitForCode() still sees the error.
  void resultPromise.catch(() => undefined);

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");

    if (request.method !== "GET" || url.pathname !== callbackPath) {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Not found.");
      return;
    }

    const state = url.searchParams.get("state") ?? "";
    if (state !== options.expectedState) {
      sendHtml(
        response,
        400,
        "Sign-in could not be verified",
        "The sign-in response did not match this OrgSaathi session. Return to OrgSaathi and try again.",
      );
      settleError(
        new SalesforceAuthError(
          "state_mismatch",
          "The Salesforce sign-in response state did not match. The response was rejected for your security.",
        ),
      );
      return;
    }

    const providerError = url.searchParams.get("error");
    if (providerError) {
      const description =
        url.searchParams.get("error_description") ?? providerError;
      sendHtml(
        response,
        400,
        "Salesforce sign-in was not completed",
        "Return to OrgSaathi and try connecting the org again.",
      );
      settleError(
        new SalesforceAuthError(
          "authorization_error",
          `Salesforce sign-in was not completed: ${description}`,
          {
            providerError,
            providerDescription: description,
          },
        ),
      );
      return;
    }

    const code = url.searchParams.get("code");
    if (!code) {
      sendHtml(
        response,
        400,
        "Salesforce sign-in was not completed",
        "The sign-in response did not include an authorization code. Return to OrgSaathi and try again.",
      );
      settleError(
        new SalesforceAuthError(
          "authorization_error",
          "The Salesforce sign-in response did not include an authorization code.",
        ),
      );
      return;
    }

    sendHtml(
      response,
      200,
      "Org connected",
      "Salesforce sign-in is complete. You can close this tab and return to OrgSaathi.",
    );
    settleSuccess({ code, state });
  });

  const timer = setTimeout(() => {
    settleError(
      new SalesforceAuthError(
        "timeout",
        "Timed out waiting for Salesforce sign-in. Please connect the org again.",
      ),
    );
  }, timeoutMs);
  timer.unref();

  function settleSuccess(result: OAuthCallbackResult): void {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    resolveResult(result);
    void closeServer(server);
  }

  function settleError(error: unknown): void {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    rejectResult(error);
    void closeServer(server);
  }

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => reject(error);
    server.once("error", onError);
    server.listen(options.port ?? 0, "127.0.0.1", () => {
      server.off("error", onError);
      resolve();
    });
  }).catch((cause: unknown) => {
    clearTimeout(timer);
    throw new SalesforceAuthError(
      "network_error",
      "Could not start the local sign-in callback server.",
      { cause },
    );
  });

  const address = server.address() as AddressInfo;
  const redirectUri = `http://127.0.0.1:${address.port}${callbackPath}`;

  return {
    redirectUri,
    port: address.port,
    waitForCode: () => resultPromise,
    close: async () => {
      if (!settled) {
        settleError(
          new SalesforceAuthError(
            "authorization_error",
            "The Salesforce sign-in callback server was closed before sign-in completed.",
          ),
        );
      }
      await closeServer(server);
    },
  };
}

function normalizePath(path: string): string {
  if (!path.startsWith("/") || path.includes("?") || path.includes("#")) {
    throw new RangeError("Loopback callback path must start with / and contain no query or fragment.");
  }
  return path;
}

function sendHtml(
  response: import("node:http").ServerResponse,
  status: number,
  title: string,
  message: string,
): void {
  response.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
  });
  response.end(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${title}</title></head>
<body style="font-family: system-ui, sans-serif; margin: 3rem; color: #14201e;">
<h1>${title}</h1><p>${message}</p>
</body>
</html>`);
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    if (!server.listening) {
      resolve();
      return;
    }
    server.close(() => resolve());
    server.closeAllConnections?.();
  });
}
