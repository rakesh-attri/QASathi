import type { Defect, DefectSeverity, DefectStatus, ExternalIssueRef } from '@orgsaathi/test-management';

/**
 * Jira Cloud integration for Test Management defects.
 *
 * Create an issue from a defect, store the issue key on the defect
 * (`externalRef`), and sync status in both directions. Credentials are
 * supplied by the caller per session (email + API token), held in
 * memory only, and never logged or included in error messages.
 */

export interface JiraConfig {
  /** Site base URL, for example https://your-team.atlassian.net */
  baseUrl: string;
  email: string;
  /** Jira API token (not the account password). Never stored here. */
  apiToken: string;
  /** Project key new issues are created in, for example "QA". */
  projectKey: string;
  /** Issue type name. Default "Bug". */
  issueType?: string;
  /** Injected fetch for tests and non-standard runtimes. */
  fetch?: typeof fetch;
  /** Request timeout. Default 15000ms. */
  timeoutMs?: number;
}

/** Validate a Jira config; returns every problem found, in plain words. */
export function validateJiraConfig(config: Partial<JiraConfig>): string[] {
  const problems: string[] = [];
  if (!config.baseUrl?.trim()) {
    problems.push('Jira base URL is required, for example https://your-team.atlassian.net.');
  } else {
    try {
      const url = new URL(config.baseUrl);
      if (url.protocol !== 'https:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
        problems.push('Jira base URL must use https so the API token is not sent in plain text.');
      }
    } catch {
      problems.push(`Jira base URL is not a valid URL: ${config.baseUrl}`);
    }
  }
  if (!config.email?.trim() || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(config.email.trim())) {
    problems.push('A valid Jira account email is required.');
  }
  if (!config.apiToken?.trim()) {
    problems.push('A Jira API token is required (create one in your Atlassian account security settings).');
  }
  if (!config.projectKey?.trim() || !/^[A-Z][A-Z0-9_]*$/i.test(config.projectKey.trim())) {
    problems.push('A Jira project key is required, for example QA.');
  }
  return problems;
}

const PRIORITY_BY_SEVERITY: Record<DefectSeverity, string> = {
  critical: 'Highest',
  major: 'High',
  minor: 'Medium',
  trivial: 'Low',
};

/** Map a Jira status (name or category) onto a defect status. */
export function defectStatusFromJira(statusName: string, categoryKey?: string): DefectStatus {
  const name = statusName.trim().toLowerCase();
  if (/(reopen)/.test(name)) return 'reopened';
  if (/(done|closed|resolved|fixed|complete)/.test(name) || categoryKey === 'done') {
    return name.includes('fixed') || name.includes('resolved') ? 'fixed' : 'closed';
  }
  if (/(progress|review|testing|doing)/.test(name) || categoryKey === 'indeterminate') {
    return 'in-progress';
  }
  return 'open';
}

const JIRA_STATUS_NAMES: Record<DefectStatus, string[]> = {
  open: ['to do', 'open', 'backlog', 'new'],
  'in-progress': ['in progress', 'in review', 'doing'],
  fixed: ['done', 'resolved', 'fixed'],
  closed: ['done', 'closed'],
  reopened: ['reopened', 'to do', 'open'],
};

/** Atlassian Document Format paragraph, the shape Jira Cloud expects. */
function adf(text: string): unknown {
  return {
    type: 'doc',
    version: 1,
    content: text.split(/\n{2,}/).map((paragraph) => ({
      type: 'paragraph',
      content: [{ type: 'text', text: paragraph }],
    })),
  };
}

export interface JiraIssueRef {
  key: string;
  url: string;
}

export interface StatusSyncResult {
  key: string;
  externalStatus: string;
  from: DefectStatus;
  to: DefectStatus;
  changed: boolean;
}

export class JiraClient {
  readonly #baseUrl: string;
  readonly #email: string;
  readonly #apiToken: string;
  readonly #projectKey: string;
  readonly #issueType: string;
  readonly #fetch: typeof fetch;
  readonly #timeoutMs: number;

  constructor(config: JiraConfig) {
    const problems = validateJiraConfig(config);
    if (problems.length) {
      throw new Error(`Jira is not configured correctly:\n- ${problems.join('\n- ')}`);
    }
    this.#baseUrl = config.baseUrl.replace(/\/+$/, '');
    this.#email = config.email.trim();
    this.#apiToken = config.apiToken;
    this.#projectKey = config.projectKey.trim().toUpperCase();
    this.#issueType = config.issueType?.trim() || 'Bug';
    this.#fetch = config.fetch ?? fetch;
    this.#timeoutMs = config.timeoutMs ?? 15_000;
  }

  issueUrl(key: string): string {
    return `${this.#baseUrl}/browse/${encodeURIComponent(key)}`;
  }

  async #request(path: string, init: RequestInit = {}): Promise<unknown> {
    const auth = Buffer.from(`${this.#email}:${this.#apiToken}`, 'utf8').toString('base64');
    let response: Response;
    try {
      response = await this.#fetch(`${this.#baseUrl}${path}`, {
        ...init,
        headers: {
          Authorization: `Basic ${auth}`,
          Accept: 'application/json',
          'Content-Type': 'application/json',
          ...(init.headers ?? {}),
        },
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (cause) {
      throw new Error(
        `Could not reach Jira at ${this.#baseUrl}. Check the base URL and your connection.`,
        { cause },
      );
    }
    const text = await response.text().catch(() => '');
    let payload: unknown;
    if (text) { try { payload = JSON.parse(text); } catch { payload = undefined; } }
    if (!response.ok) {
      const record = (payload ?? {}) as { errorMessages?: string[]; errors?: Record<string, string> };
      const detail = [
        ...(record.errorMessages ?? []),
        ...Object.entries(record.errors ?? {}).map(([field, msg]) => `${field}: ${msg}`),
      ].join('; ');
      const hint = response.status === 401 || response.status === 403
        ? ' Check the email and API token, and that the account can access this project.'
        : response.status === 404
          ? ' Check the project key and issue key.'
          : '';
      throw new Error(`Jira request failed (HTTP ${response.status})${detail ? `: ${detail}` : ''}.${hint}`);
    }
    return payload;
  }

  /** Create a Jira issue from a defect. Does not mutate the defect. */
  async createIssueFromDefect(
    defect: Defect,
    options: { labels?: string[]; extraDescription?: string } = {},
  ): Promise<JiraIssueRef> {
    if (!defect.title?.trim()) throw new Error('Cannot create a Jira issue from a defect with no title.');
    const description = [
      defect.description ?? '',
      `OrgSaathi defect ${defect.id} (severity: ${defect.severity}, status: ${defect.status}).`,
      defect.testId ? `Failing test: ${defect.testId}` : '',
      options.extraDescription ?? '',
    ].filter(Boolean).join('\n\n');
    const payload = (await this.#request('/rest/api/3/issue', {
      method: 'POST',
      body: JSON.stringify({
        fields: {
          project: { key: this.#projectKey },
          issuetype: { name: this.#issueType },
          summary: defect.title.trim(),
          description: adf(description),
          priority: { name: PRIORITY_BY_SEVERITY[defect.severity] },
          labels: ['orgsaathi', ...(options.labels ?? [])],
        },
      }),
    })) as { key?: unknown } | undefined;
    if (typeof payload?.key !== 'string' || !payload.key) {
      throw new Error('Jira created the issue but did not return an issue key, so the defect cannot be linked.');
    }
    return { key: payload.key, url: this.issueUrl(payload.key) };
  }

  /**
   * Create the issue and store the link on the defect. Returns the
   * updated external reference; persist the state afterwards.
   */
  async createAndLinkDefect(defect: Defect, options: { labels?: string[] } = {}): Promise<ExternalIssueRef> {
    if (defect.externalRef?.provider === 'jira' && defect.externalRef.key) {
      throw new Error(
        `Defect is already linked to Jira issue ${defect.externalRef.key}; sync it instead of creating a duplicate.`,
      );
    }
    const issue = await this.createIssueFromDefect(defect, options);
    const ref: ExternalIssueRef = {
      provider: 'jira',
      key: issue.key,
      url: issue.url,
      syncedAt: new Date().toISOString(),
    };
    defect.externalRef = ref;
    defect.updatedAt = ref.syncedAt!;
    return ref;
  }

  #linkedKey(defect: Defect): string {
    const key = defect.externalRef?.provider === 'jira' ? defect.externalRef.key : undefined;
    if (!key) {
      throw new Error('This defect is not linked to a Jira issue yet; create and link it first.');
    }
    return key;
  }

  /** Pull the Jira status onto the defect (status + externalRef). */
  async syncDefectStatus(defect: Defect): Promise<StatusSyncResult> {
    const key = this.#linkedKey(defect);
    const payload = (await this.#request(
      `/rest/api/3/issue/${encodeURIComponent(key)}?fields=status`,
    )) as { fields?: { status?: { name?: string; statusCategory?: { key?: string } } } } | undefined;
    const externalStatus = payload?.fields?.status?.name;
    if (!externalStatus) {
      throw new Error(`Jira issue ${key} did not report a status, so the defect was left unchanged.`);
    }
    const from = defect.status;
    const to = defectStatusFromJira(externalStatus, payload?.fields?.status?.statusCategory?.key);
    defect.status = to;
    defect.externalRef = {
      ...defect.externalRef!,
      url: defect.externalRef?.url ?? this.issueUrl(key),
      externalStatus,
      syncedAt: new Date().toISOString(),
    };
    defect.updatedAt = defect.externalRef.syncedAt!;
    return { key, externalStatus, from, to, changed: from !== to };
  }

  /**
   * Push the defect status to Jira via the workflow transition whose
   * target status best matches. Throws readably when the workflow has
   * no such transition from the current status.
   */
  async pushDefectStatus(defect: Defect): Promise<{ key: string; transitionedTo: string }> {
    const key = this.#linkedKey(defect);
    const payload = (await this.#request(
      `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`,
    )) as { transitions?: Array<{ id: string; name: string; to?: { name?: string } }> } | undefined;
    const wanted = JIRA_STATUS_NAMES[defect.status];
    const transition = (payload?.transitions ?? []).find((t) =>
      wanted.includes((t.to?.name ?? t.name).trim().toLowerCase()),
    );
    if (!transition) {
      const available = (payload?.transitions ?? []).map((t) => t.to?.name ?? t.name).join(', ') || 'none';
      throw new Error(
        `Jira issue ${key} cannot move to a "${defect.status}" status from where it is. ` +
          `Available transitions: ${available}. Move it in Jira, then sync.`,
      );
    }
    await this.#request(`/rest/api/3/issue/${encodeURIComponent(key)}/transitions`, {
      method: 'POST',
      body: JSON.stringify({ transition: { id: transition.id } }),
    });
    defect.externalRef = {
      ...defect.externalRef!,
      externalStatus: transition.to?.name ?? transition.name,
      syncedAt: new Date().toISOString(),
    };
    return { key, transitionedTo: transition.to?.name ?? transition.name };
  }
}
