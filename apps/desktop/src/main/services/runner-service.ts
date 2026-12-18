import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { RunReport, StepResult, TestCase } from '@orgsaathi/runner';

/**
 * Live run experience: executes the current test through the Runner
 * engine with the Playwright UI driver and the Salesforce API driver,
 * streams step progress to the renderer, supports pause-on-error and
 * breakpoint pauses with Continue/Abort, and persists run history.
 *
 * The runner and playwright-driver packages are ESM-only while the
 * desktop main process compiles to CommonJS, so they are loaded with a
 * native dynamic import (same pattern as the capture collector).
 * Tokens and front-door URLs are never logged or sent to the renderer.
 */

export interface RunnerSession {
  instanceUrl: string;
  accessToken: string;
  frontDoorUrl: string;
}

export interface RunRequest {
  testCase: TestCase;
  pauseOnError?: boolean;
  /** Step ids (or dotted paths) to pause before/after via the pause handler. */
  breakpointStepIds?: string[];
  /** Environment Profile variables, available to steps as {Name}. */
  variables?: Record<string, string>;
  /** Settings default: record a run video (default true). */
  recordVideo?: boolean;
  /** Settings default: screenshot on failure (default true). */
  screenshotOnFailure?: boolean;
}

export type RunEvent =
  | { type: 'started'; runId: string; testName: string; totalSteps: number }
  | { type: 'step'; runId: string; result: StepResult }
  | { type: 'paused'; runId: string; reason: 'error' | 'breakpoint'; result: StepResult }
  | { type: 'finished'; runId: string; record: RunRecord }
  | { type: 'failed'; runId: string; error: string };

export interface RunRecord {
  id: string;
  testName: string;
  status: 'passed' | 'failed' | 'aborted';
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  summary: { total: number; passed: number; failed: number; skipped: number };
  results: StepResult[];
  instanceUrl?: string;
  /** Recorded run video (WebM) under runs/<runId>/, when recording worked. */
  videoPath?: string;
  /** Why no video was recorded (for example ffmpeg missing); run unaffected. */
  videoWarning?: string;
}

export interface RunnerDrivers {
  ui: {
    connect?(connection: string): Promise<void>;
    screenshot?(): Promise<string>;
    close?(): Promise<void>;
    /** Recorded video path, available after close(). */
    videoPath?: string;
    videoWarning?: string;
    [key: string]: unknown;
  };
  api: Record<string, unknown>;
}

export interface RunnerServiceDeps {
  /** Connected Salesforce session, or null when signed out. */
  session: () => Promise<RunnerSession | null>;
  /** Directory for run history JSON and failure screenshots. */
  runsDir: string | (() => string);
  onEvent: (event: RunEvent) => void;
  /** Injectable for tests; defaults to Playwright + Salesforce drivers. */
  createDrivers?: (
    session: RunnerSession,
    screenshotDir: string,
    videoDir: string,
  ) => Promise<RunnerDrivers>;
  /** Injectable engine for tests; defaults to @orgsaathi/runner. */
  runEngine?: (
    testCase: TestCase,
    drivers: RunnerDrivers,
    options: Record<string, unknown>,
  ) => Promise<RunReport>;
  now?: () => Date;
}

const HISTORY_FILE = 'run-history.json';
const MAX_HISTORY = 50;

const nativeImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

async function importEsm(packageName: string): Promise<Record<string, unknown>> {
  try {
    return await nativeImport(packageName);
  } catch {
    // Fall back to resolving from the workspace layout next to the app.
    const candidate = path.join(__dirname, '..', '..', '..', '..', 'packages', packageName.replace('@orgsaathi/', ''), 'dist', 'index.js');
    return nativeImport(pathToFileURL(candidate).toString());
  }
}

export class RunnerService {
  readonly #deps: RunnerServiceDeps;
  #activeRunId: string | null = null;
  #pauseDecision: ((decision: 'continue' | 'abort') => void) | null = null;
  #abortRequested = false;

  constructor(deps: RunnerServiceDeps) {
    this.#deps = deps;
  }

  #runsDir(): string {
    return typeof this.#deps.runsDir === 'function'
      ? this.#deps.runsDir()
      : this.#deps.runsDir;
  }

  get running(): boolean {
    return this.#activeRunId !== null;
  }

  history(): RunRecord[] {
    try {
      const raw = fs.readFileSync(path.join(this.#runsDir(), HISTORY_FILE), 'utf8');
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) ? (parsed as RunRecord[]) : [];
    } catch {
      return [];
    }
  }

  /** Seed a finished mixed-result run for the demo screenshot. */
  seedDemoRun(): RunRecord[] {
    const now = (this.#deps.now ?? (() => new Date()))();
    const started = new Date(now.getTime() - 42_000);
    const results: StepResult[] = [
      { stepId: 'step-1', path: '1', type: 'salesforce.connect', label: 'Connect to Salesforce: DemoEnv', status: 'passed', durationMs: 1820 },
      { stepId: 'step-2', path: '2', type: 'ui.screen', label: 'On Lead New screen', status: 'passed', durationMs: 2410 },
      { stepId: 'step-3', path: '2.1', type: 'ui.setField', label: 'Set the Last Name field to Sharma', status: 'passed', durationMs: 640 },
      { stepId: 'step-4', path: '2.2', type: 'ui.setField', label: 'Set the Company field to Acme', status: 'passed', durationMs: 590 },
      { stepId: 'step-5', path: '2.3', type: 'ui.setField', label: 'Set the Lead Status field to New', status: 'passed', durationMs: 720 },
      { stepId: 'step-6', path: '2.4', type: 'ui.click', label: 'Click the Save button', status: 'passed', durationMs: 3110 },
      {
        stepId: 'step-7', path: '3', type: 'api.create', label: 'Create Object: Lead => LeadId',
        status: 'failed', durationMs: 980,
        error: 'REQUIRED_FIELD_MISSING: Required fields are missing: [Company]',
        explanation: 'Creating the Lead failed because the Company field is required but was empty. Check the step values and the org validation rules, then run again.',
      },
      { stepId: 'step-8', path: '4', type: 'api.soql', label: 'Query Lead and assert Status equals New', status: 'skipped', durationMs: 0 },
    ];
    const record: RunRecord = {
      id: `demo-${started.getTime()}`,
      testName: 'Create and Convert Lead',
      status: 'failed',
      startedAt: started.toISOString(),
      finishedAt: now.toISOString(),
      durationMs: 42_000,
      summary: { total: 8, passed: 6, failed: 1, skipped: 1 },
      results,
      instanceUrl: 'https://demo.my.salesforce.com',
    };
    const older: RunRecord = {
      ...record,
      id: `demo-${started.getTime() - 3_600_000}`,
      status: 'passed',
      startedAt: new Date(started.getTime() - 3_600_000).toISOString(),
      finishedAt: new Date(started.getTime() - 3_560_000).toISOString(),
      durationMs: 40_000,
      summary: { total: 8, passed: 8, failed: 0, skipped: 0 },
      results: results.map(({ error: _error, explanation: _explanation, ...r }) => ({
        ...r,
        status: 'passed' as const,
      })),
    };
    this.#saveHistory([record, older]);
    return this.history();
  }

  async start(request: RunRequest): Promise<RunRecord> {
    if (this.#activeRunId) throw new Error('A run is already in progress. Stop it before starting another.');
    const session = await this.#deps.session();
    if (!session) {
      throw new Error('No Salesforce org is connected. Open Connections and sign in before running a test.');
    }
    const runId = `run-${Date.now()}`;
    this.#activeRunId = runId;
    this.#abortRequested = false;
    const screenshotDir = path.join(this.#runsDir(), runId);
    fs.mkdirSync(screenshotDir, { recursive: true });
    const totalSteps = countSteps(request.testCase.steps as Array<Record<string, unknown>>);
    this.#deps.onEvent({ type: 'started', runId, testName: request.testCase.name, totalSteps });

    let drivers: RunnerDrivers | undefined;
    let driversClosed = false;
    try {
      // Video records into the same per-run folder as screenshots:
      // userData/runs/<runId>/ (WebM, finalised when the driver closes).
      drivers = this.#deps.createDrivers
        ? await this.#deps.createDrivers(session, screenshotDir, screenshotDir)
        : await this.#defaultDrivers(session, screenshotDir, request.recordVideo !== false);
      if (request.screenshotOnFailure === false) {
        // Settings default off: failure screenshots are not captured.
        delete drivers.ui.screenshot;
      }
      const breakpoints = new Set(request.breakpointStepIds ?? []);
      const options: Record<string, unknown> = {
        pauseOnError: Boolean(request.pauseOnError) || breakpoints.size > 0,
        initialVariables: { ...(request.variables ?? {}) },
        onStepResult: (result: StepResult) => {
          this.#deps.onEvent({ type: 'step', runId, result });
        },
        onPause: async (result: StepResult) => {
          if (this.#abortRequested) return 'abort';
          const isBreakpoint = breakpoints.has(result.stepId) || breakpoints.has(result.path);
          if (!isBreakpoint && !request.pauseOnError) return 'continue';
          this.#deps.onEvent({
            type: 'paused',
            runId,
            reason: isBreakpoint ? 'breakpoint' : 'error',
            result,
          });
          return new Promise<'continue' | 'abort'>((resolve) => {
            this.#pauseDecision = resolve;
          });
        },
      };
      const report = this.#deps.runEngine
        ? await this.#deps.runEngine(request.testCase, drivers, options)
        : await this.#defaultEngine(request.testCase, drivers, options);
      // Close before recording history: closing finalises the video file
      // and makes drivers.ui.videoPath available.
      await drivers.ui.close?.().catch(() => undefined);
      driversClosed = true;
      const record: RunRecord = {
        id: runId,
        testName: report.testName,
        status: this.#abortRequested ? 'aborted' : report.status,
        startedAt: report.startedAt,
        finishedAt: report.finishedAt,
        durationMs: report.durationMs,
        summary: report.summary,
        results: report.results,
        instanceUrl: session.instanceUrl,
        ...(drivers.ui.videoPath ? { videoPath: drivers.ui.videoPath } : {}),
        ...(drivers.ui.videoWarning ? { videoWarning: drivers.ui.videoWarning } : {}),
      };
      this.#saveHistory([record, ...this.history()].slice(0, MAX_HISTORY));
      this.#deps.onEvent({ type: 'finished', runId, record });
      return record;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'The run failed to start.';
      this.#deps.onEvent({ type: 'failed', runId, error: message });
      throw error;
    } finally {
      this.#activeRunId = null;
      this.#pauseDecision = null;
      if (!driversClosed) await drivers?.ui.close?.().catch(() => undefined);
    }
  }

  /** Continue or abort a paused run (pause-on-error / breakpoint). */
  decide(decision: 'continue' | 'abort'): boolean {
    if (!this.#pauseDecision) return false;
    const resolve = this.#pauseDecision;
    this.#pauseDecision = null;
    if (decision === 'abort') this.#abortRequested = true;
    resolve(decision);
    return true;
  }

  /** Request abort; takes effect at the next pause point. */
  abort(): boolean {
    if (!this.#activeRunId) return false;
    this.#abortRequested = true;
    return this.decide('abort');
  }

  /** Self-contained HTML report for one run record. */
  reportHtml(record: RunRecord): string {
    return buildReportHtml(record);
  }

  #saveHistory(records: RunRecord[]): void {
    fs.mkdirSync(this.#runsDir(), { recursive: true });
    fs.writeFileSync(
      path.join(this.#runsDir(), HISTORY_FILE),
      JSON.stringify(records, null, 2),
      { mode: 0o600 },
    );
  }

  async #defaultDrivers(session: RunnerSession, screenshotDir: string, recordVideo = true): Promise<RunnerDrivers> {
    const driverModule = await importEsm('@orgsaathi/playwright-driver');
    const salesforceModule = await importEsm('@orgsaathi/salesforce');
    const PlaywrightUiDriver = driverModule.PlaywrightUiDriver as new (
      options: Record<string, unknown>,
    ) => RunnerDrivers['ui'];
    const SalesforceApiDriver = driverModule.SalesforceApiDriver as new (
      client: unknown,
    ) => Record<string, unknown>;
    const SalesforceRestClient = salesforceModule.SalesforceRestClient as new (
      options: Record<string, unknown>,
    ) => unknown;
    const ui = new PlaywrightUiDriver({
      baseUrl: session.instanceUrl,
      frontDoorUrl: session.frontDoorUrl,
      screenshotDir,
      // Record runs unless Settings turns video off; missing ffmpeg
      // warns on the record, never fails it.
      ...(recordVideo ? { recordVideoDir: screenshotDir } : {}),
      headless: false,
    });
    const api = new SalesforceApiDriver(
      new SalesforceRestClient({ instanceUrl: session.instanceUrl, accessToken: session.accessToken }),
    );
    return { ui, api };
  }

  async #defaultEngine(
    testCase: TestCase,
    drivers: RunnerDrivers,
    options: Record<string, unknown>,
  ): Promise<RunReport> {
    const runnerModule = await importEsm('@orgsaathi/runner');
    const runTestCase = runnerModule.runTestCase as (
      tc: TestCase,
      d: RunnerDrivers,
      o: Record<string, unknown>,
    ) => Promise<RunReport>;
    return runTestCase(testCase, drivers, options);
  }
}

function countSteps(steps: Array<Record<string, unknown>>): number {
  return steps.reduce(
    (n, s) => n + 1 + (Array.isArray(s.children) ? countSteps(s.children as Array<Record<string, unknown>>) : 0),
    0,
  );
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildReportHtml(record: RunRecord): string {
  const rows = record.results
    .map(
      (r) => `<tr class="${r.status}"><td>${escapeHtml(r.path)}</td><td>${escapeHtml(r.label)}</td>` +
        `<td>${r.status}</td><td>${(r.durationMs / 1000).toFixed(1)}s</td>` +
        `<td>${escapeHtml(r.explanation ?? r.error ?? '')}</td></tr>`,
    )
    .join('\n');
  const video = record.videoPath
    ? `<h2>Run video</h2><p><video controls preload="metadata" style="max-width:100%" src="${escapeHtml(pathToFileURL(record.videoPath).toString())}"></video></p>` +
      `<p><a href="${escapeHtml(pathToFileURL(record.videoPath).toString())}">Open the run video file</a> (${escapeHtml(record.videoPath)})</p>`
    : record.videoWarning
      ? `<p class="meta">${escapeHtml(record.videoWarning)}</p>`
      : '';
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<title>OrgSaathi run report — ${escapeHtml(record.testName)}</title>
<style>
body{font-family:Inter,"Segoe UI",sans-serif;color:#14201e;background:#f4f7f7;margin:40px}
h1{font-size:22px}.meta{color:#52635f;margin-bottom:20px}
table{border-collapse:collapse;width:100%;background:#fff}
th,td{border:1px solid #d8e2e0;padding:8px 10px;text-align:left;font-size:13px}
th{background:#0b2e2a;color:#fff}
tr.failed td{background:#fef3f2}tr.passed td:nth-child(3){color:#067647;font-weight:600}
tr.failed td:nth-child(3){color:#b42318;font-weight:600}
</style></head><body>
<h1>${escapeHtml(record.testName)} — ${record.status}</h1>
<p class="meta">Started ${escapeHtml(record.startedAt)} · Duration ${(record.durationMs / 1000).toFixed(1)}s ·
${record.summary.passed} passed, ${record.summary.failed} failed, ${record.summary.skipped} skipped of ${record.summary.total}</p>
<table><thead><tr><th>Step</th><th>Description</th><th>Status</th><th>Duration</th><th>Details</th></tr></thead>
<tbody>${rows}</tbody></table>
${video}
</body></html>`;
}
