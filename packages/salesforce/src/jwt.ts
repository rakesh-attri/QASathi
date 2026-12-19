import { createPrivateKey, createSign } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  resolveLoginUrl,
  SalesforceAuthError,
  type FetchLike,
  type SalesforceEnvironment,
  type SalesforceTokenSet,
} from "./oauth.js";

/**
 * OAuth 2.0 JWT bearer flow for headless CI runs.
 *
 * A connected app with a digital certificate (the public half of an
 * RSA key pair) pre-authorizes one Salesforce user. CI holds only the
 * private key file; OrgSaathi signs a short-lived RS256 assertion and
 * exchanges it for an access token. No password, no browser, no
 * refresh token to rotate.
 *
 * Secrets rule: the private key, the signed assertion, and the access
 * token are never included in error messages or logs.
 */

export interface JwtBearerOptions {
  /** Connected app consumer key. */
  clientId: string;
  /** Salesforce username the connected app pre-authorizes. */
  username: string;
  /** PEM-encoded RSA private key matching the connected app certificate. */
  privateKeyPem: string;
  environment?: SalesforceEnvironment;
  /** Custom login origin, for example a My Domain URL. Overrides environment. */
  loginUrl?: string;
  /** Assertion lifetime in seconds. Salesforce accepts at most 5 minutes. */
  expiresInSeconds?: number;
  /** Injectable clock (milliseconds) for deterministic tests. */
  now?: () => number;
  fetch?: FetchLike;
}

/** Environment variables the CLI reads for `--auth jwt`. */
export const JWT_ENV_VARS = {
  clientId: "ORGSAATHI_JWT_CLIENT_ID",
  username: "ORGSAATHI_JWT_USERNAME",
  privateKeyPath: "ORGSAATHI_JWT_PRIVATE_KEY_PATH",
  loginUrl: "ORGSAATHI_LOGIN_URL",
} as const;

/** Configuration problem (missing env vars, unreadable key file). */
export class JwtConfigError extends Error {
  /** Names of missing environment variables. Never their values. */
  readonly missing: string[];

  constructor(message: string, missing: string[] = []) {
    super(message);
    this.name = "JwtConfigError";
    this.missing = missing;
  }
}

function base64Url(data: string | Buffer): string {
  return Buffer.from(data)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function requireNonEmpty(value: string, name: string): void {
  if (!value || !value.trim()) {
    throw new JwtConfigError(
      `JWT bearer auth needs a ${name}. Check the ${name === "clientId" ? JWT_ENV_VARS.clientId : name === "username" ? JWT_ENV_VARS.username : "private key"} setting and try again.`,
    );
  }
}

/**
 * Build and sign the RS256 assertion. Exported so callers and tests can
 * inspect the claims; the returned string is a credential and must not
 * be logged.
 */
export function buildJwtAssertion(options: JwtBearerOptions): string {
  requireNonEmpty(options.clientId, "clientId");
  requireNonEmpty(options.username, "username");
  requireNonEmpty(options.privateKeyPem, "privateKeyPem");

  const lifetime = options.expiresInSeconds ?? 180;
  if (!Number.isFinite(lifetime) || lifetime <= 0 || lifetime > 300) {
    throw new JwtConfigError(
      "JWT assertion lifetime must be between 1 and 300 seconds (Salesforce rejects longer assertions).",
    );
  }

  let key;
  try {
    key = createPrivateKey(options.privateKeyPem);
  } catch {
    throw new JwtConfigError(
      "The JWT private key could not be parsed. Provide the PEM-encoded RSA private key that matches the certificate uploaded to the connected app.",
    );
  }
  if (key.asymmetricKeyType !== "rsa") {
    throw new JwtConfigError(
      `The JWT private key is a ${key.asymmetricKeyType ?? "non-RSA"} key; Salesforce JWT bearer auth requires an RSA key (RS256). Generate an RSA key pair and upload its certificate to the connected app.`,
    );
  }

  const audience = resolveLoginUrl(options);
  const issuedAt = Math.floor((options.now ?? Date.now)() / 1000);
  const header = { alg: "RS256", typ: "JWT" };
  const claims = {
    iss: options.clientId,
    sub: options.username,
    aud: audience,
    exp: issuedAt + Math.floor(lifetime),
  };
  const signingInput = `${base64Url(JSON.stringify(header))}.${base64Url(JSON.stringify(claims))}`;
  const signer = createSign("RSA-SHA256");
  signer.update(signingInput);
  signer.end();
  let signature: Buffer;
  try {
    signature = signer.sign(key);
  } catch {
    throw new JwtConfigError(
      "Signing the JWT assertion failed. Check that the private key file is complete and unencrypted (passphrase-protected keys are not supported).",
    );
  }
  return `${signingInput}.${base64Url(signature)}`;
}

/**
 * Exchange a signed assertion for an access token at
 * `<loginUrl>/services/oauth2/token`.
 */
export async function exchangeJwtBearer(
  options: JwtBearerOptions,
): Promise<SalesforceTokenSet> {
  const assertion = buildJwtAssertion(options);
  const fetchImpl = options.fetch ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    throw new SalesforceAuthError(
      "network_error",
      "No fetch implementation is available for the Salesforce JWT token request.",
    );
  }

  let response: Response;
  try {
    response = await fetchImpl(
      `${resolveLoginUrl(options)}/services/oauth2/token`,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
          assertion,
        }),
      },
    );
  } catch (cause) {
    throw new SalesforceAuthError(
      "network_error",
      "Could not reach Salesforce for JWT bearer sign-in. Check the network connection and the login URL, then try again.",
      { cause },
    );
  }

  const text = await response.text().catch(() => "");
  let payload: unknown;
  try {
    payload = text ? (JSON.parse(text) as unknown) : undefined;
  } catch {
    payload = undefined;
  }
  const record =
    typeof payload === "object" && payload !== null && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : undefined;
  const str = (v: unknown): string | undefined =>
    typeof v === "string" && v.length > 0 ? v : undefined;

  if (!response.ok) {
    const providerError = str(record?.error);
    const providerDescription = str(record?.error_description);
    const details = {
      status: response.status,
      providerError,
      providerDescription,
    };
    if (providerError === "invalid_grant") {
      throw new SalesforceAuthError(
        "invalid_grant",
        "Salesforce rejected the JWT assertion. Check that the connected app has the matching certificate uploaded, the user is pre-authorized (Permitted Users / profile or permission set), the username is exact, and the CI clock is in sync.",
        details,
      );
    }
    if (providerError === "invalid_client" || providerError === "invalid_client_id") {
      throw new SalesforceAuthError(
        "invalid_client",
        "Salesforce rejected the JWT client ID. Check that ORGSAATHI_JWT_CLIENT_ID is the connected app consumer key for this org.",
        details,
      );
    }
    throw new SalesforceAuthError(
      providerError === "invalid_request" ? "invalid_request" : "unknown_error",
      providerDescription
        ? `Salesforce JWT sign-in failed: ${providerDescription}`
        : `Salesforce JWT sign-in failed with HTTP ${response.status}.`,
      details,
    );
  }

  const accessToken = str(record?.access_token);
  const instanceUrl = str(record?.instance_url);
  if (!accessToken || !instanceUrl) {
    throw new SalesforceAuthError(
      "invalid_response",
      "Salesforce returned an unexpected JWT sign-in response (no access token or instance URL).",
      { status: response.status },
    );
  }
  return {
    accessToken,
    instanceUrl: instanceUrl.replace(/\/+$/g, ""),
    idUrl: str(record?.id),
    tokenType: str(record?.token_type) ?? "Bearer",
    scope: str(record?.scope),
    issuedAt: str(record?.issued_at),
    signature: str(record?.signature),
  };
}

/**
 * Read JWT settings from environment variables (the CI contract):
 *   ORGSAATHI_JWT_CLIENT_ID        connected app consumer key
 *   ORGSAATHI_JWT_USERNAME         pre-authorized Salesforce username
 *   ORGSAATHI_JWT_PRIVATE_KEY_PATH path to the PEM private key file
 *   ORGSAATHI_LOGIN_URL            optional; defaults to production login
 * Missing variables are reported by name only, never by value.
 */
export function jwtOptionsFromEnv(
  env: Record<string, string | undefined>,
  readFile: (path: string) => string = (path) => readFileSync(path, "utf8"),
): JwtBearerOptions {
  const required: Array<[string, string | undefined]> = [
    [JWT_ENV_VARS.clientId, env[JWT_ENV_VARS.clientId]],
    [JWT_ENV_VARS.username, env[JWT_ENV_VARS.username]],
    [JWT_ENV_VARS.privateKeyPath, env[JWT_ENV_VARS.privateKeyPath]],
  ];
  const missing = required
    .filter(([, value]) => !value || !value.trim())
    .map(([name]) => name);
  if (missing.length > 0) {
    throw new JwtConfigError(
      `JWT bearer auth is missing required environment variable(s): ${missing.join(", ")}. Set them as CI secrets (see docs/ci) and run again.`,
      missing,
    );
  }
  const keyPath = env[JWT_ENV_VARS.privateKeyPath] as string;
  let privateKeyPem: string;
  try {
    privateKeyPem = readFile(keyPath);
  } catch {
    throw new JwtConfigError(
      `Could not read the JWT private key file named by ${JWT_ENV_VARS.privateKeyPath}. Check the path exists in the CI workspace and the secret was written to it before this step.`,
    );
  }
  if (!privateKeyPem.includes("PRIVATE KEY")) {
    throw new JwtConfigError(
      `The file named by ${JWT_ENV_VARS.privateKeyPath} does not look like a PEM private key. Write the RSA private key (-----BEGIN PRIVATE KEY-----) to that path from your CI secret store.`,
    );
  }
  return {
    clientId: env[JWT_ENV_VARS.clientId] as string,
    username: env[JWT_ENV_VARS.username] as string,
    privateKeyPem,
    loginUrl: env[JWT_ENV_VARS.loginUrl] || undefined,
  };
}
