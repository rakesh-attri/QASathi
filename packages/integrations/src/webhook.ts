import { createHmac } from 'node:crypto';

/**
 * Run-finished webhook notifier: POST a JSON payload to a user
 * endpoint (chat tools, CI dashboards, custom services) when a run
 * completes. Optional HMAC-SHA256 signing so receivers can verify
 * the payload came from OrgSaathi.
 */

export interface RunFinishedPayload {
  event: 'run.finished';
  /** ISO timestamp the run finished. */
  finishedAt: string;
  test: { id?: string; name: string; path?: string };
  status: 'passed' | 'failed' | 'blocked' | 'skipped';
  durationMs?: number;
  summary?: { total: number; passed: number; failed: number; skipped: number };
  cycle?: { id: string; name: string };
  plan?: { id: string; name: string };
  message?: string;
  reportUrl?: string;
}

/** Build a run-finished payload from a runner-shaped report summary. */
export function buildRunFinishedPayload(input: {
  testName: string;
  testId?: string;
  testPath?: string;
  status: RunFinishedPayload['status'];
  finishedAt?: string;
  durationMs?: number;
  summary?: RunFinishedPayload['summary'];
  cycle?: RunFinishedPayload['cycle'];
  plan?: RunFinishedPayload['plan'];
  message?: string;
  reportUrl?: string;
}): RunFinishedPayload {
  if (!input.testName?.trim()) throw new Error('A run-finished payload needs the test name.');
  return {
    event: 'run.finished',
    finishedAt: input.finishedAt ?? new Date().toISOString(),
    test: {
      name: input.testName.trim(),
      ...(input.testId ? { id: input.testId } : {}),
      ...(input.testPath ? { path: input.testPath } : {}),
    },
    status: input.status,
    ...(input.durationMs !== undefined ? { durationMs: input.durationMs } : {}),
    ...(input.summary ? { summary: input.summary } : {}),
    ...(input.cycle ? { cycle: input.cycle } : {}),
    ...(input.plan ? { plan: input.plan } : {}),
    ...(input.message ? { message: input.message } : {}),
    ...(input.reportUrl ? { reportUrl: input.reportUrl } : {}),
  };
}

export interface WebhookConfig {
  url: string;
  /** When set, payloads are signed: X-OrgSaathi-Signature: sha256=<hmac>. */
  secret?: string;
  headers?: Record<string, string>;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export function validateWebhookConfig(config: Partial<WebhookConfig>): string[] {
  const problems: string[] = [];
  if (!config.url?.trim()) {
    problems.push('A webhook URL is required.');
  } else {
    try {
      const url = new URL(config.url);
      if (url.protocol !== 'https:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
        problems.push('Webhook URL must use https (http is allowed only for localhost receivers).');
      }
    } catch {
      problems.push(`Webhook URL is not a valid URL: ${config.url}`);
    }
  }
  return problems;
}

/** HMAC-SHA256 signature header value for a payload body. */
export function signWebhookBody(secret: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(body, 'utf8').digest('hex')}`;
}

export interface WebhookResult {
  status: number;
  ok: true;
}

/**
 * Send the payload. Throws with the HTTP status and a short body
 * excerpt on failure, so a broken receiver is diagnosable; callers
 * that must not fail a run over a webhook should catch and log.
 */
export async function notifyRunFinished(
  config: WebhookConfig,
  payload: RunFinishedPayload,
): Promise<WebhookResult> {
  const problems = validateWebhookConfig(config);
  if (problems.length) throw new Error(`Webhook is not configured correctly: ${problems.join(' ')}`);
  const body = JSON.stringify(payload);
  const doFetch = config.fetch ?? fetch;
  let response: Response;
  try {
    response = await doFetch(config.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-OrgSaathi-Event': payload.event,
        ...(config.secret ? { 'X-OrgSaathi-Signature': signWebhookBody(config.secret, body) } : {}),
        ...(config.headers ?? {}),
      },
      body,
      signal: AbortSignal.timeout(config.timeoutMs ?? 10_000),
    });
  } catch (cause) {
    throw new Error(`Could not reach the webhook receiver at ${config.url}.`, { cause });
  }
  if (!response.ok) {
    const excerpt = (await response.text().catch(() => '')).slice(0, 200);
    throw new Error(
      `Webhook receiver rejected the run-finished payload (HTTP ${response.status})` +
        `${excerpt ? `: ${excerpt}` : ''}.`,
    );
  }
  return { status: response.status, ok: true };
}
