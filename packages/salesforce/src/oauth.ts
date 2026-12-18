export type SalesforceEnvironment = "production" | "sandbox";

export type FetchLike = typeof fetch;

export interface AuthorizationUrlOptions {
  environment?: SalesforceEnvironment;
  /** Custom login origin, for example a My Domain URL. Overrides environment. */
  loginUrl?: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state: string;
  scopes?: readonly string[];
}

export interface TokenExchangeOptions {
  environment?: SalesforceEnvironment;
  loginUrl?: string;
  clientId: string;
  redirectUri: string;
  code: string;
  codeVerifier: string;
  fetch?: FetchLike;
}

export interface RefreshTokenOptions {
  environment?: SalesforceEnvironment;
  loginUrl?: string;
  clientId: string;
  refreshToken: string;
  fetch?: FetchLike;
}

export interface SalesforceTokenSet {
  accessToken: string;
  refreshToken?: string;
  instanceUrl: string;
  idUrl?: string;
  tokenType: string;
  scope?: string;
  issuedAt?: string;
  signature?: string;
}

export type SalesforceAuthErrorCode =
  | "invalid_grant"
  | "invalid_client"
  | "invalid_request"
  | "network_error"
  | "invalid_response"
  | "state_mismatch"
  | "authorization_error"
  | "timeout"
  | "unknown_error";

export class SalesforceAuthError extends Error {
  readonly code: SalesforceAuthErrorCode;
  readonly status?: number;
  readonly providerError?: string;
  readonly providerDescription?: string;

  constructor(
    code: SalesforceAuthErrorCode,
    message: string,
    options: {
      status?: number;
      providerError?: string;
      providerDescription?: string;
      cause?: unknown;
    } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = "SalesforceAuthError";
    this.code = code;
    this.status = options.status;
    this.providerError = options.providerError;
    this.providerDescription = options.providerDescription;
  }
}

const LOGIN_URLS: Record<SalesforceEnvironment, string> = {
  production: "https://login.salesforce.com",
  sandbox: "https://test.salesforce.com",
};

export function resolveLoginUrl(options: {
  environment?: SalesforceEnvironment;
  loginUrl?: string;
}): string {
  const raw = options.loginUrl ?? LOGIN_URLS[options.environment ?? "production"];
  const url = new URL(raw);

  if (url.protocol !== "https:" && url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
    throw new RangeError("Salesforce login URL must use HTTPS.");
  }

  url.pathname = url.pathname.replace(/\/+$/g, "");
  url.search = "";
  url.hash = "";
  return url.toString().replace(/\/$/g, "");
}

/**
 * Build the Salesforce authorization URL for the OAuth authorization-code
 * flow with PKCE. The user signs in on Salesforce's own page; OrgSaathi
 * never receives the user's password.
 */
export function buildAuthorizationUrl(options: AuthorizationUrlOptions): string {
  requireNonEmpty(options.clientId, "clientId");
  requireNonEmpty(options.redirectUri, "redirectUri");
  requireNonEmpty(options.codeChallenge, "codeChallenge");
  requireNonEmpty(options.state, "state");

  const url = new URL(
    `${resolveLoginUrl(options)}/services/oauth2/authorize`,
  );
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", options.clientId);
  url.searchParams.set("redirect_uri", options.redirectUri);
  url.searchParams.set("code_challenge", options.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", options.state);

  const scopes = options.scopes ?? ["full", "refresh_token"];
  if (scopes.length > 0) {
    url.searchParams.set("scope", scopes.join(" "));
  }

  return url.toString();
}

export async function exchangeAuthorizationCode(
  options: TokenExchangeOptions,
): Promise<SalesforceTokenSet> {
  requireNonEmpty(options.clientId, "clientId");
  requireNonEmpty(options.redirectUri, "redirectUri");
  requireNonEmpty(options.code, "code");
  requireNonEmpty(options.codeVerifier, "codeVerifier");

  return requestToken(options, {
    grant_type: "authorization_code",
    client_id: options.clientId,
    redirect_uri: options.redirectUri,
    code: options.code,
    code_verifier: options.codeVerifier,
  });
}

export async function refreshAccessToken(
  options: RefreshTokenOptions,
): Promise<SalesforceTokenSet> {
  requireNonEmpty(options.clientId, "clientId");
  requireNonEmpty(options.refreshToken, "refreshToken");

  const tokenSet = await requestToken(options, {
    grant_type: "refresh_token",
    client_id: options.clientId,
    refresh_token: options.refreshToken,
  });

  // Salesforce may omit a rotated refresh token. Preserve the existing
  // one so callers can safely replace their stored token set.
  return {
    ...tokenSet,
    refreshToken: tokenSet.refreshToken ?? options.refreshToken,
  };
}

async function requestToken(
  options: {
    environment?: SalesforceEnvironment;
    loginUrl?: string;
    fetch?: FetchLike;
  },
  form: Record<string, string>,
): Promise<SalesforceTokenSet> {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    throw new SalesforceAuthError(
      "network_error",
      "No fetch implementation is available for the Salesforce token request.",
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
        body: new URLSearchParams(form),
      },
    );
  } catch (cause) {
    throw new SalesforceAuthError(
      "network_error",
      "Could not reach Salesforce to complete sign-in. Check the network connection and try again.",
      { cause },
    );
  }

  const payload = await readJson(response);

  if (!response.ok) {
    throw mapTokenError(response.status, payload);
  }

  return parseTokenSet(payload, response.status);
}

function parseTokenSet(payload: unknown, status: number): SalesforceTokenSet {
  if (!isRecord(payload)) {
    throw invalidResponse(status);
  }

  const accessToken = stringValue(payload.access_token);
  const instanceUrl = stringValue(payload.instance_url);
  if (!accessToken || !instanceUrl) {
    throw invalidResponse(status);
  }

  return {
    accessToken,
    refreshToken: stringValue(payload.refresh_token),
    instanceUrl: instanceUrl.replace(/\/+$/g, ""),
    idUrl: stringValue(payload.id),
    tokenType: stringValue(payload.token_type) ?? "Bearer",
    scope: stringValue(payload.scope),
    issuedAt: stringValue(payload.issued_at),
    signature: stringValue(payload.signature),
  };
}

function mapTokenError(status: number, payload: unknown): SalesforceAuthError {
  const providerError = isRecord(payload)
    ? stringValue(payload.error)
    : undefined;
  const providerDescription = isRecord(payload)
    ? stringValue(payload.error_description)
    : undefined;

  const details = {
    status,
    providerError,
    providerDescription,
  };

  switch (providerError) {
    case "invalid_grant":
      return new SalesforceAuthError(
        "invalid_grant",
        "Salesforce rejected the sign-in grant. It may have expired, already been used, or been revoked. Please connect the org again.",
        details,
      );
    case "invalid_client":
    case "invalid_client_id":
      return new SalesforceAuthError(
        "invalid_client",
        "Salesforce rejected the OrgSaathi client configuration. Check the connected app client ID and callback settings.",
        details,
      );
    case "invalid_request":
      return new SalesforceAuthError(
        "invalid_request",
        providerDescription
          ? `Salesforce rejected the sign-in request: ${providerDescription}`
          : "Salesforce rejected the sign-in request as invalid.",
        details,
      );
    default:
      return new SalesforceAuthError(
        "unknown_error",
        providerDescription
          ? `Salesforce sign-in failed: ${providerDescription}`
          : `Salesforce sign-in failed with HTTP ${status}.`,
        details,
      );
  }
}

function invalidResponse(status: number): SalesforceAuthError {
  return new SalesforceAuthError(
    "invalid_response",
    "Salesforce returned an unexpected sign-in response. Please try connecting the org again.",
    { status },
  );
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) {
    return undefined;
  }

  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function requireNonEmpty(value: string, name: string): void {
  if (!value.trim()) {
    throw new RangeError(`${name} must not be empty.`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}
