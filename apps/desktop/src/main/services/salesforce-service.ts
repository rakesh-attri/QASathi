import {
  SalesforceRestClient,
  buildAuthorizationUrl,
  buildFrontDoorUrl,
  deriveCodeChallenge,
  exchangeAuthorizationCode,
  generateCodeVerifier,
  generateOAuthState,
  refreshAccessToken,
  startLoopbackCallbackServer,
  type FetchLike,
  type GlobalDescribe,
  type LoopbackCallbackServer,
  type ObjectDescribe,
  type SalesforceEnvironment,
} from '@orgsaathi/salesforce';

/**
 * Default OAuth redirect URI for the desktop sign-in.
 *
 * The loopback callback server speaks plain HTTP on 127.0.0.1, so the
 * redirect URI must be an http://localhost value, and that exact value
 * must be present in the External Client App's Callback URL list.
 * (docs/oauth-setup.md lists https:// values, which suit the manual
 * copy-the-code proof; for in-app sign-in add this http://localhost
 * line to the callback list as well. Salesforce matches redirect URIs
 * exactly, including scheme and trailing slash.)
 */
export const DEFAULT_REDIRECT_URI = 'http://localhost:1717/callback';

export interface StoredConnection {
  clientId: string;
  environment: SalesforceEnvironment;
  instanceUrl: string;
  refreshToken: string;
}

/**
 * Persistence for the refresh token. Implementations must encrypt at
 * rest (Electron safeStorage in the real app). `save` returns false
 * when secure storage is unavailable; the service then keeps the
 * refresh token in memory only and warns — it never falls back to
 * plaintext on disk.
 */
export interface TokenStorage {
  load(): StoredConnection | null;
  save(connection: StoredConnection): boolean;
  clear(): void;
}

export interface SalesforceServiceDeps {
  openExternal: (url: string) => Promise<void>;
  storage: TokenStorage;
  /** Called when refresh-token rotation replaces the stored connection. */
  onConnectionChanged?: (connection: StoredConnection) => void;
  fetch?: FetchLike;
  startLoopback?: (options: {
    expectedState: string;
    port: number;
    path: string;
    timeoutMs: number;
  }) => Promise<LoopbackCallbackServer>;
  /** How long a sign-in attempt waits for the browser callback. Default 5 minutes. */
  connectTimeoutMs?: number;
}

export interface ConnectOptions {
  clientId: string;
  environment: SalesforceEnvironment;
  /** Overrides DEFAULT_REDIRECT_URI. Must match an app Callback URL exactly. */
  redirectUri?: string;
}

export interface ConnectionStatus {
  connected: boolean;
  instanceUrl?: string;
  environment?: SalesforceEnvironment;
  /** Where the refresh token lives: OS-encrypted, memory only, or absent. */
  refreshTokenStored: 'safe-storage' | 'memory-only' | 'none';
  warning?: string;
}

const MEMORY_ONLY_WARNING =
  'Secure storage is unavailable on this system, so the sign-in is kept in memory only and will end when OrgSaathi closes.';

/**
 * Owns the Salesforce OAuth session in the main process.
 *
 * Sign-in is the authorization-code flow with PKCE: the system browser
 * opens Salesforce's own login page, Salesforce redirects to the local
 * loopback callback, and the code is exchanged with the PKCE verifier.
 * The access token lives in memory only; the refresh token is stored
 * OS-encrypted through TokenStorage. Tokens are never logged or sent
 * to the renderer.
 */
interface ActiveConnectAttempt {
  server: LoopbackCallbackServer | null;
  cancelled: boolean;
  /** Resolves when the attempt has fully settled and released the port. */
  done: Promise<void>;
}

export class SalesforceService {
  readonly #deps: SalesforceServiceDeps;
  #accessToken: string | null = null;
  #connection: StoredConnection | null;
  #persisted: boolean;
  #activeConnect: ActiveConnectAttempt | null = null;

  constructor(deps: SalesforceServiceDeps) {
    this.#deps = deps;
    this.#connection = deps.storage.load();
    this.#persisted = this.#connection !== null;
  }

  status(): ConnectionStatus {
    if (!this.#connection) {
      return { connected: false, refreshTokenStored: 'none' };
    }
    return {
      connected: true,
      instanceUrl: this.#connection.instanceUrl,
      environment: this.#connection.environment,
      refreshTokenStored: this.#persisted ? 'safe-storage' : 'memory-only',
      ...(this.#persisted ? {} : { warning: MEMORY_ONLY_WARNING }),
    };
  }

  /**
   * Cancel an in-flight sign-in attempt, releasing the callback port
   * so the next Connect works immediately. Safe to call when idle.
   */
  async cancelConnect(): Promise<void> {
    const attempt = this.#activeConnect;
    if (!attempt) return;
    attempt.cancelled = true;
    await attempt.server?.close().catch(() => undefined);
    await attempt.done;
  }

  async connect(options: ConnectOptions): Promise<ConnectionStatus> {
    const clientId = options.clientId.trim();
    if (!clientId) {
      throw new Error('Enter the Consumer Key (client ID) from your External Client App first.');
    }
    const redirectUri = options.redirectUri?.trim() || DEFAULT_REDIRECT_URI;
    const { port, path } = parseLoopbackRedirect(redirectUri);

    // A previous attempt (panel closed, browser tab abandoned) may
    // still hold the callback port. Cancel it and wait for the port
    // to be released before starting cleanly.
    await this.cancelConnect();

    const codeVerifier = generateCodeVerifier();
    const state = generateOAuthState();
    const authorizeUrl = buildAuthorizationUrl({
      environment: options.environment,
      clientId,
      redirectUri,
      codeChallenge: deriveCodeChallenge(codeVerifier),
      state,
      scopes: ['full', 'refresh_token'],
    });

    const attempt: ActiveConnectAttempt = {
      server: null,
      cancelled: false,
      done: Promise.resolve(),
    };
    let markDone!: () => void;
    attempt.done = new Promise<void>((resolve) => {
      markDone = resolve;
    });
    this.#activeConnect = attempt;

    const startLoopback = this.#deps.startLoopback ?? startLoopbackCallbackServer;
    try {
      const server = await startLoopback({
        expectedState: state,
        port,
        path,
        timeoutMs: this.#deps.connectTimeoutMs ?? 5 * 60 * 1000,
      });
      attempt.server = server;
      if (attempt.cancelled) {
        await server.close().catch(() => undefined);
        throw new Error('Sign-in cancelled. Connect the org again when you are ready.');
      }
      await this.#deps.openExternal(authorizeUrl);
      const { code } = await server.waitForCode();
      const tokens = await exchangeAuthorizationCode({
        environment: options.environment,
        clientId,
        redirectUri,
        code,
        codeVerifier,
        ...(this.#deps.fetch ? { fetch: this.#deps.fetch } : {}),
      });
      if (!tokens.refreshToken) {
        throw new Error(
          'Salesforce did not return a refresh token. Check that the refresh_token scope is selected on the app.',
        );
      }
      this.#accessToken = tokens.accessToken;
      this.#connection = {
        clientId,
        environment: options.environment,
        instanceUrl: tokens.instanceUrl,
        refreshToken: tokens.refreshToken,
      };
      this.#persisted = this.#deps.storage.save(this.#connection);
      return this.status();
    } catch (error) {
      if (attempt.cancelled) {
        throw new Error('Sign-in cancelled. Connect the org again when you are ready.');
      }
      throw error;
    } finally {
      await attempt.server?.close().catch(() => undefined);
      if (this.#activeConnect === attempt) this.#activeConnect = null;
      markDone();
    }
  }

  /** Current stored connection (main-process only; contains the refresh token). */
  currentConnection(): StoredConnection | null {
    return this.#connection ? { ...this.#connection } : null;
  }

  /**
   * Switch the active session to another persona's stored connection.
   * The access token is dropped and refreshed lazily on next use.
   */
  adoptConnection(connection: StoredConnection): ConnectionStatus {
    this.#accessToken = null;
    this.#connection = { ...connection };
    this.#persisted = this.#deps.storage.save(this.#connection);
    return this.status();
  }

  disconnect(): ConnectionStatus {
    this.#accessToken = null;
    this.#connection = null;
    this.#persisted = false;
    this.#deps.storage.clear();
    return this.status();
  }

  /** Connected org base URL, or undefined when signed out. */
  instanceUrl(): string | undefined {
    return this.#connection?.instanceUrl;
  }

  /**
   * Session for the Runner: instance URL, access token (API driver) and
   * front-door URL (Playwright UI driver). Main-process only — callers
   * must never log these values or send them to the renderer.
   */
  async runnerSession(): Promise<{
    instanceUrl: string;
    accessToken: string;
    frontDoorUrl: string;
  } | null> {
    if (!this.#connection) return null;
    // Always mint a fresh access token for a run. The cached token
    // can be expired or invalidated by refresh-token rotation, and
    // a front-door URL built from it lands on the login page — the
    // connect step then waits out its full timeout with a misleading
    // "session not ready" error (live proof 2026-12-19: first run
    // connected, every later run timed out). A dead refresh token
    // now fails here immediately with the OAuth error instead.
    this.#accessToken = null;
    await this.#restClient();
    if (!this.#accessToken) return null;
    return {
      instanceUrl: this.#connection.instanceUrl,
      accessToken: this.#accessToken,
      frontDoorUrl: buildFrontDoorUrl(this.#connection.instanceUrl, this.#accessToken),
    };
  }

  /**
   * Record API for the active connection (data factory generate /
   * list / cleanup), or null when no org is connected. Each call
   * refreshes the access token once on a 401, like describe does.
   * Main-process only; tokens never reach the renderer.
   */
  async dataFactoryApi(): Promise<{
    instanceUrl: string;
    environment: SalesforceEnvironment;
    api: {
      createRecords(
        object: string,
        records: Array<Record<string, unknown>>,
      ): Promise<Array<{ id?: string; success: boolean; errors: Array<{ message: string }> }>>;
      deleteRecords(
        ids: string[],
      ): Promise<Array<{ id?: string; success: boolean; errors: Array<{ message: string }> }>>;
      query(soql: string): Promise<{ records: Array<Record<string, unknown>>; nextRecordsUrl?: string }>;
      queryAll(soql: string): Promise<Array<Record<string, unknown>>>;
    };
  } | null> {
    if (!this.#connection) return null;
    // Ensure a live access token before handing the API out, so a
    // dead refresh token fails here with the OAuth error, not midway
    // through record creation.
    await this.#restClient();
    const connection = this.#connection;
    return {
      instanceUrl: connection.instanceUrl,
      environment: connection.environment,
      api: {
        createRecords: (object, records) =>
          this.#withRefreshRetry((client) => client.createRecords(object, records)),
        deleteRecords: (ids) =>
          this.#withRefreshRetry((client) => client.deleteRecords(ids)),
        query: (soql) => this.#withRefreshRetry((client) => client.query(soql)),
        queryAll: (soql) => this.#withRefreshRetry((client) => client.queryAll(soql)),
      },
    };
  }

  /**
   * Runner session for a stored connection that is not necessarily
   * the active one (multi-org runs). Refreshes an access token for
   * that persona; when Salesforce rotates the refresh token,
   * onRotated receives the replacement so the caller can persist it
   * against the right persona. Main-process only.
   */
  async sessionForConnection(
    connection: StoredConnection,
    onRotated?: (connection: StoredConnection) => void,
  ): Promise<{ instanceUrl: string; accessToken: string; frontDoorUrl: string }> {
    const tokens = await refreshAccessToken({
      environment: connection.environment,
      clientId: connection.clientId,
      refreshToken: connection.refreshToken,
      ...(this.#deps.fetch ? { fetch: this.#deps.fetch } : {}),
    });
    if (tokens.refreshToken && tokens.refreshToken !== connection.refreshToken) {
      onRotated?.({ ...connection, refreshToken: tokens.refreshToken });
    }
    return {
      instanceUrl: connection.instanceUrl,
      accessToken: tokens.accessToken,
      frontDoorUrl: buildFrontDoorUrl(connection.instanceUrl, tokens.accessToken),
    };
  }

  async describeObject(objectApiName: string): Promise<ObjectDescribe> {
    return this.#withRefreshRetry((client) => client.describeObject(objectApiName));
  }

  async describeGlobal(): Promise<GlobalDescribe> {
    return this.#withRefreshRetry((client) => client.describeGlobal());
  }

  async #withRefreshRetry<T>(run: (client: SalesforceRestClient) => Promise<T>): Promise<T> {
    const client = await this.#restClient();
    try {
      return await run(client);
    } catch (error) {
      // Access tokens expire; refresh once and retry before giving up.
      if (!isUnauthorized(error) || !this.#connection) throw error;
      this.#accessToken = null;
      return run(await this.#restClient());
    }
  }

  async #restClient(): Promise<SalesforceRestClient> {
    if (!this.#connection) {
      throw new Error('No Salesforce org is connected yet. Connect an org first.');
    }
    if (!this.#accessToken) {
      const tokens = await refreshAccessToken({
        environment: this.#connection.environment,
        clientId: this.#connection.clientId,
        refreshToken: this.#connection.refreshToken,
        ...(this.#deps.fetch ? { fetch: this.#deps.fetch } : {}),
      });
      this.#accessToken = tokens.accessToken;
      // Refresh token rotation: persist the replacement when one is issued.
      if (tokens.refreshToken && tokens.refreshToken !== this.#connection.refreshToken) {
        this.#connection = { ...this.#connection, refreshToken: tokens.refreshToken };
        this.#persisted = this.#deps.storage.save(this.#connection);
        // The rotated token must replace the saved sign-in, or the
        // next launch presents a dead refresh token.
        this.#deps.onConnectionChanged?.({ ...this.#connection });
      }
    }
    return new SalesforceRestClient({
      instanceUrl: this.#connection.instanceUrl,
      accessToken: this.#accessToken,
      ...(this.#deps.fetch ? { fetch: this.#deps.fetch } : {}),
    });
  }
}

function isUnauthorized(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    (error as { status?: unknown }).status === 401
  );
}

function parseLoopbackRedirect(redirectUri: string): { port: number; path: string } {
  let url: URL;
  try {
    url = new URL(redirectUri);
  } catch {
    throw new Error(`Redirect URI is not a valid URL: ${redirectUri}`);
  }
  if (url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
    throw new Error('Redirect URI must point at localhost so OrgSaathi can receive the sign-in callback.');
  }
  const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
  return { port, path: url.pathname || '/callback' };
}
