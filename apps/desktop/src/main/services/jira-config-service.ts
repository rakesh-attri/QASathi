import { importEsmPackage } from './dynamic-import';
import type { JiraStoredConfig, JsonStore, TokenCipher } from './studio-service';

/**
 * Jira configuration for Test Management defect sync.
 *
 * baseUrl / email / projectKey live in the project's
 * orgsaathi.project.json (jira section). The API token lives only as
 * OS-encrypted ciphertext (Electron safeStorage) in that section: it
 * is never written in plain text, never returned to the renderer
 * (only `tokenSet`), and never logged. When secure storage is
 * unavailable, saving a token is refused with a plain-language error
 * instead of falling back to plain text.
 *
 * Connection testing validates through @orgsaathi/integrations'
 * JiraClient/validateJiraConfig, then probes Jira's /myself and
 * project endpoints (the client exposes issue operations, not an
 * account probe) to report who the token belongs to.
 */

export interface JiraConfigState {
  baseUrl: string;
  email: string;
  projectKey: string;
  tokenSet: boolean;
}

export interface JiraConfigInput {
  baseUrl: string;
  email: string;
  projectKey: string;
  /** Omit to keep the stored token. */
  apiToken?: string;
}

interface IntegrationsModule {
  validateJiraConfig(config: {
    baseUrl?: string;
    email?: string;
    apiToken?: string | undefined;
    projectKey?: string;
  }): string[];
  JiraClient: new (config: {
    baseUrl: string;
    email: string;
    apiToken: string;
    projectKey: string;
    fetch?: typeof fetch;
  }) => { issueUrl(key: string): string };
}

export interface JiraConfigServiceDeps {
  /** Project-file section store, or a getter returning null with no project. */
  store: () => JsonStore<JiraStoredConfig | null> | null;
  /** OS encryption (safeStorage in the app). */
  cipher: TokenCipher;
  fetch?: typeof fetch;
  /** Injectable integrations module for tests. */
  loadIntegrations?: () => Promise<IntegrationsModule>;
}

const NO_PROJECT =
  'Open or create a project first. Jira configuration is stored in the project file.';

export class JiraConfigService {
  readonly #deps: JiraConfigServiceDeps;
  #integrations: Promise<IntegrationsModule> | undefined;

  constructor(deps: JiraConfigServiceDeps) {
    this.#deps = deps;
  }

  #store(): JsonStore<JiraStoredConfig | null> {
    const store = this.#deps.store();
    if (!store) throw new Error(NO_PROJECT);
    return store;
  }

  async #module(): Promise<IntegrationsModule> {
    this.#integrations ??= this.#deps.loadIntegrations
      ? this.#deps.loadIntegrations()
      : (importEsmPackage('@orgsaathi/integrations') as Promise<unknown> as Promise<IntegrationsModule>);
    return this.#integrations;
  }

  /** Saved configuration without the token, or null when never saved. */
  get(): JiraConfigState | null {
    const stored = this.#store().read(null);
    if (!stored?.baseUrl) return null;
    return {
      baseUrl: stored.baseUrl,
      email: stored.email,
      projectKey: stored.projectKey,
      tokenSet: Boolean(stored.encryptedApiToken),
    };
  }

  #storedToken(stored: JiraStoredConfig | null): string | undefined {
    if (!stored?.encryptedApiToken) return undefined;
    if (!this.#deps.cipher.available()) {
      throw new Error(
        'Secure storage is unavailable on this system, so the saved Jira API token ' +
          'cannot be read. Paste the token again on a system with secure storage, ' +
          'or check the operating system keychain.',
      );
    }
    try {
      return this.#deps.cipher.decrypt(stored.encryptedApiToken);
    } catch {
      throw new Error(
        'The saved Jira API token could not be decrypted (it may have been saved by a ' +
          'different user or machine). Paste the token again and save.',
      );
    }
  }

  async #validate(input: JiraConfigInput, apiToken: string | undefined): Promise<{
    baseUrl: string;
    email: string;
    projectKey: string;
  }> {
    const baseUrl = String(input?.baseUrl ?? '').trim().replace(/\/+$/, '');
    const email = String(input?.email ?? '').trim();
    const projectKey = String(input?.projectKey ?? '').trim().toUpperCase();
    const integrations = await this.#module();
    const problems = integrations.validateJiraConfig({
      baseUrl,
      email,
      projectKey,
      apiToken,
    });
    if (problems.length > 0) {
      throw new Error(`Jira is not configured correctly:\n- ${problems.join('\n- ')}`);
    }
    return { baseUrl, email, projectKey };
  }

  async save(input: JiraConfigInput): Promise<JiraConfigState> {
    const store = this.#store();
    const stored = store.read(null);
    const providedToken = input?.apiToken?.trim() || undefined;
    const apiToken = providedToken ?? this.#storedToken(stored);
    const clean = await this.#validate(input, apiToken);
    let encryptedApiToken = stored?.encryptedApiToken;
    if (providedToken) {
      if (!this.#deps.cipher.available()) {
        throw new Error(
          'Secure storage is unavailable on this system, so the Jira API token was not ' +
            'saved. OrgSaathi never stores tokens in plain text. Enable the operating ' +
            'system keychain (or sign in to your desktop session), then save again.',
        );
      }
      encryptedApiToken = this.#deps.cipher.encrypt(providedToken);
    }
    store.write({
      ...clean,
      ...(encryptedApiToken ? { encryptedApiToken } : {}),
    });
    return { ...clean, tokenSet: Boolean(encryptedApiToken) };
  }

  /**
   * Probe Jira with the given (or saved) configuration. Returns the
   * account the token belongs to and the project name when Jira
   * reports it. Nothing is saved.
   */
  async testConnection(
    input?: JiraConfigInput,
  ): Promise<{ account: string; projectName?: string }> {
    const stored = this.#store().read(null);
    const merged: JiraConfigInput = {
      baseUrl: input?.baseUrl ?? stored?.baseUrl ?? '',
      email: input?.email ?? stored?.email ?? '',
      projectKey: input?.projectKey ?? stored?.projectKey ?? '',
      ...(input?.apiToken ? { apiToken: input.apiToken } : {}),
    };
    const apiToken = merged.apiToken?.trim() || this.#storedToken(stored);
    const clean = await this.#validate(merged, apiToken);
    const integrations = await this.#module();
    const fetchFn = this.#deps.fetch ?? fetch;
    // Constructing the client re-validates exactly as defect sync will.
    new integrations.JiraClient({ ...clean, apiToken: apiToken as string, fetch: fetchFn });

    const auth = Buffer.from(`${clean.email}:${apiToken}`, 'utf8').toString('base64');
    const probe = async (path: string): Promise<Record<string, unknown>> => {
      let response: Response;
      try {
        response = await fetchFn(`${clean.baseUrl}${path}`, {
          headers: { Authorization: `Basic ${auth}`, Accept: 'application/json' },
          signal: AbortSignal.timeout(15_000),
        });
      } catch {
        throw new Error(
          `Could not reach Jira at ${clean.baseUrl}. Check the base URL and your connection.`,
        );
      }
      const text = await response.text().catch(() => '');
      let payload: Record<string, unknown> = {};
      if (text) {
        try {
          payload = JSON.parse(text) as Record<string, unknown>;
        } catch {
          payload = {};
        }
      }
      if (!response.ok) {
        const detail = Array.isArray(payload.errorMessages)
          ? payload.errorMessages.join('; ')
          : '';
        const hint =
          response.status === 401 || response.status === 403
            ? ' Check the email and API token, and that the account can access this project.'
            : response.status === 404
              ? ` Check the project key "${clean.projectKey}".`
              : '';
        throw new Error(
          `Jira request failed (HTTP ${response.status})${detail ? `: ${detail}` : ''}.${hint}`,
        );
      }
      return payload;
    };

    const myself = await probe('/rest/api/3/myself');
    const account =
      (typeof myself.displayName === 'string' && myself.displayName) ||
      (typeof myself.emailAddress === 'string' && myself.emailAddress) ||
      clean.email;
    const project = await probe(
      `/rest/api/3/project/${encodeURIComponent(clean.projectKey)}`,
    );
    return {
      account,
      ...(typeof project.name === 'string' && project.name
        ? { projectName: project.name }
        : {}),
    };
  }
}
