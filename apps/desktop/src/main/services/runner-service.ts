import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { RunReport, StepResult, TestCase } from '@orgsaathi/runner';
import { validateTestCase } from '@orgsaathi/core';
import { ElectronUiDriver } from './electron-ui-driver';
import { loadPageObjects, type PageObjectFile } from './page-object-service';

/**
 * Live run experience: executes the current test through the Runner
 * engine with the embedded Electron UI driver and the Runner's
 * Salesforce API driver,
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
  /** Capture a screenshot after every UI step, not only on failure. */
  screenshotEveryStep?: boolean;
  /**
   * Retry a failed test this many extra times (0-5, default 0). A test
   * that passes after a retry is marked flaky on its run record.
   */
  retryCount?: number;
  /** Video frame capture interval in ms (100-5000, default 500). */
  videoFrameIntervalMs?: number;
}

export interface ParallelRunOptions {
  /** How many tests run at once in startMany (1-8, default 2). */
  concurrency?: number;
}

/** Defaults the renderer settings UI can present and override. */
export const DEFAULT_RUNNER_OPTIONS = {
  concurrency: 2,
  retryCount: 0,
  screenshotEveryStep: false,
  screenshotOnFailure: true,
  recordVideo: true,
  videoFrameIntervalMs: 500,
} as const;

export type RunEvent =
  | { type: 'started'; runId: string; testName: string; totalSteps: number }
  | { type: 'step'; runId: string; result: StepResult }
  | { type: 'paused'; runId: string; reason: 'error' | 'breakpoint'; result: StepResult }
  | { type: 'retry'; runId: string; testName: string; attempt: number; maxAttempts: number }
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
  /** Kept video frames directory when frames could not be assembled. */
  framesPath?: string;
  /** Attempts made (1 + retries actually used). */
  attempts?: number;
  /** True when the test passed only after at least one retry. */
  flaky?: boolean;
  /** Status of each attempt, in order. */
  attemptStatuses?: Array<'passed' | 'failed' | 'aborted'>;
  /** Why per-step screenshots could not all be captured. */
  screenshotWarning?: string;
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
  /**
   * Open project root; page-objects.json is loaded from here and
   * passed to the Runner as RunOptions.pageObjects on every run.
   */
  projectRoot?: () => string | null;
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
  /** ffmpeg executable for assembling video frames. Default: 'ffmpeg' on PATH. */
  ffmpegPath?: string;
  /** Injectable video assembly for tests; defaults to ffmpeg. */
  assembleVideo?: (framesDir: string, outputPath: string, fps: number) => Promise<void>;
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
  #activeRunIds = new Set<string>();
  #pauseDecisions = new Map<string, (decision: 'continue' | 'abort') => void>();
  #abortRequestedIds = new Set<string>();

  constructor(deps: RunnerServiceDeps) {
    this.#deps = deps;
  }

  #runsDir(): string {
    return typeof this.#deps.runsDir === 'function'
      ? this.#deps.runsDir()
      : this.#deps.runsDir;
  }

  get running(): boolean {
    return this.#activeRunIds.size > 0;
  }

  /** Ids of runs currently executing (more than one during startMany). */
  get activeRunIds(): string[] {
    return [...this.#activeRunIds];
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
    if (this.#activeRunIds.size > 0) {
      throw new Error('A run is already in progress. Stop it before starting another.');
    }
    return this.#execute(request);
  }

  /**
   * Run several tests with bounded concurrency. Each test gets its own
   * drivers, run folder, and pause/abort handling; records come back
   * in request order. One test throwing does not cancel the others:
   * the first error is rethrown after all runs settle.
   */
  async startMany(
    requests: RunRequest[],
    options: ParallelRunOptions = {},
  ): Promise<RunRecord[]> {
    if (this.#activeRunIds.size > 0) {
      throw new Error('A run is already in progress. Stop it before starting another.');
    }
    if (requests.length === 0) {
      throw new Error('No tests were selected to run. Choose at least one test, then run again.');
    }
    const concurrency = options.concurrency ?? DEFAULT_RUNNER_OPTIONS.concurrency;
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8) {
      throw new Error(
        `Concurrency must be a whole number between 1 and 8 (got ${concurrency}). Higher values open many browser windows against the same org.`,
      );
    }
    const records: RunRecord[] = new Array(requests.length);
    const errors: unknown[] = [];
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < requests.length) {
        const index = next++;
        try {
          records[index] = await this.#execute(requests[index]);
        } catch (error) {
          errors.push(error);
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(concurrency, requests.length) }, worker),
    );
    if (errors.length > 0) throw errors[0];
    return records;
  }

  /** Execute one test, applying retries and flaky marking. */
  async #execute(request: RunRequest): Promise<RunRecord> {
    validateRunRequest(request);
    const session = await this.#deps.session();
    if (!session) {
      throw new Error('No Salesforce org is connected. Open Connections and sign in before running a test.');
    }
    const runId = `run-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    this.#activeRunIds.add(runId);
    const maxAttempts = 1 + (request.retryCount ?? DEFAULT_RUNNER_OPTIONS.retryCount);
    const attemptStatuses: Array<'passed' | 'failed' | 'aborted'> = [];
    try {
      // Loaded once per run (retries reuse it); an invalid
      // page-objects.json fails the run before any browser opens.
      const pageObjects = await loadPageObjects(this.#deps.projectRoot?.());
      let record: RunRecord | undefined;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        if (attempt > 1) {
          this.#deps.onEvent({
            type: 'retry',
            runId,
            testName: request.testCase.name,
            attempt,
            maxAttempts,
          });
        }
        try {
          record = await this.#executeOnce(request, session, runId, attempt, attempt === 1, pageObjects);
        } catch (error) {
          attemptStatuses.push('failed');
          if (attempt === maxAttempts || this.#abortRequestedIds.has(runId)) throw error;
          continue;
        }
        attemptStatuses.push(record.status);
        if (record.status !== 'failed' || attempt === maxAttempts) break;
      }
      const final = record as RunRecord;
      final.attempts = attemptStatuses.length;
      final.attemptStatuses = attemptStatuses;
      final.flaky = final.status === 'passed' && attemptStatuses.length > 1;
      this.#saveHistory([final, ...this.history()].slice(0, MAX_HISTORY));
      this.#deps.onEvent({ type: 'finished', runId, record: final });
      return final;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'The run failed to start.';
      this.#deps.onEvent({ type: 'failed', runId, error: message });
      throw error;
    } finally {
      this.#activeRunIds.delete(runId);
      this.#pauseDecisions.delete(runId);
      this.#abortRequestedIds.delete(runId);
    }
  }

  async #executeOnce(
    request: RunRequest,
    session: RunnerSession,
    runId: string,
    attempt: number,
    firstAttempt: boolean,
    pageObjects?: PageObjectFile,
  ): Promise<RunRecord> {
    const runDir = path.join(this.#runsDir(), runId);
    const screenshotDir = attempt === 1 ? runDir : path.join(runDir, `attempt-${attempt}`);
    fs.mkdirSync(screenshotDir, { recursive: true });
    const totalSteps = countSteps(request.testCase.steps as Array<Record<string, unknown>>);
    if (firstAttempt) {
      this.#deps.onEvent({ type: 'started', runId, testName: request.testCase.name, totalSteps });
    }

    let drivers: RunnerDrivers | undefined;
    let driversClosed = false;
    let recorder: FrameRecorder | undefined;
    let screenshotWarning: string | undefined;
    try {
      drivers = this.#deps.createDrivers
        ? await this.#deps.createDrivers(session, screenshotDir, screenshotDir)
        : await this.#defaultDrivers(session, screenshotDir, request.recordVideo !== false);
      if (request.screenshotOnFailure === false && !request.screenshotEveryStep) {
        // Settings default off: failure screenshots are not captured.
        delete drivers.ui.screenshot;
      }
      const recordVideo = request.recordVideo ?? DEFAULT_RUNNER_OPTIONS.recordVideo;
      const frameIntervalMs =
        request.videoFrameIntervalMs ?? DEFAULT_RUNNER_OPTIONS.videoFrameIntervalMs;
      // Embedded-runner video: capture frames through the driver's own
      // screenshot() and assemble them afterwards. Drivers that record
      // video natively (videoPath already set, or set on close) win.
      if (recordVideo && drivers.ui.screenshot && !drivers.ui.videoPath) {
        recorder = new FrameRecorder(
          path.join(screenshotDir, 'video-frames'),
          () => (drivers as RunnerDrivers).ui.screenshot!(),
          frameIntervalMs,
        );
        recorder.start();
      }

      // Screenshot on every step: wrap UI actions so the page state is
      // captured right after each action, then attach the latest frame
      // to each step result that has no screenshot of its own.
      let latestScreenshot: string | undefined;
      let engineDrivers = drivers;
      if (request.screenshotEveryStep && drivers.ui.screenshot) {
        const ui = drivers.ui;
        const wrapped = new Proxy(ui, {
          get(target, prop, receiver) {
            const value = Reflect.get(target, prop, receiver);
            if (typeof value !== 'function' || prop === 'screenshot' || prop === 'close') {
              return typeof value === 'function' ? value.bind(target) : value;
            }
            return async (...args: unknown[]) => {
              const result = await (value as (...a: unknown[]) => unknown).apply(target, args);
              try {
                latestScreenshot = await ui.screenshot!();
              } catch {
                screenshotWarning =
                  'Some per-step screenshots could not be captured; the run itself was not affected.';
              }
              return result;
            };
          },
        });
        engineDrivers = { ...drivers, ui: wrapped };
      } else if (request.screenshotEveryStep && !drivers.ui.screenshot) {
        screenshotWarning =
          'Screenshot on every step was requested, but this runner cannot capture screenshots, so none were taken.';
      }

      const breakpoints = new Set(request.breakpointStepIds ?? []);
      const projectRoot = this.#deps.projectRoot?.() ?? null;
      const options: Record<string, unknown> = {
        ...(pageObjects ? { pageObjects } : {}),
        // Setup/teardown and Call Test steps load linked tests from
        // the open project (by test name or project-relative path);
        // CSV/JSON/Excel/SQLite data steps read files from the
        // project folder. Without an open project these fail with a
        // clear message instead of being silently skipped.
        loadTest: (name: string) => loadProjectTest(projectRoot, name),
        readFile: (filePath: string) => readProjectDataFile(projectRoot, filePath),
        readBinaryFile: (filePath: string) =>
          readProjectDataFileBinary(projectRoot, filePath),
        resolveDataPath: (filePath: string) =>
          resolveProjectDataPath(projectRoot, filePath),
        pauseOnError: Boolean(request.pauseOnError) || breakpoints.size > 0,
        initialVariables: { ...(request.variables ?? {}) },
        onStepResult: (result: StepResult) => {
          if (request.screenshotEveryStep && !result.screenshot && latestScreenshot) {
            result.screenshot = latestScreenshot;
          }
          this.#deps.onEvent({ type: 'step', runId, result });
        },
        onPause: async (result: StepResult) => {
          if (this.#abortRequestedIds.has(runId)) return 'abort';
          const isBreakpoint = breakpoints.has(result.stepId) || breakpoints.has(result.path);
          if (!isBreakpoint && !request.pauseOnError) return 'continue';
          this.#deps.onEvent({
            type: 'paused',
            runId,
            reason: isBreakpoint ? 'breakpoint' : 'error',
            result,
          });
          return new Promise<'continue' | 'abort'>((resolve) => {
            this.#pauseDecisions.set(runId, resolve);
          });
        },
      };
      const report = this.#deps.runEngine
        ? await this.#deps.runEngine(request.testCase, engineDrivers, options)
        : await this.#defaultEngine(request.testCase, engineDrivers, options);
      const frames = recorder ? await recorder.stop() : 0;
      // Close before recording history: closing finalises a natively
      // recorded video and makes drivers.ui.videoPath available.
      await drivers.ui.close?.().catch(() => undefined);
      driversClosed = true;

      let videoPath: string | undefined;
      let videoWarning: string | undefined;
      let framesPath: string | undefined;
      if (recordVideo) {
        if (drivers.ui.videoPath) {
          videoPath = drivers.ui.videoPath;
          if (recorder) fs.rmSync(recorder.dir, { recursive: true, force: true });
        } else if (recorder && frames > 0) {
          const assembled = await this.#assembleVideo(recorder, screenshotDir, frameIntervalMs);
          videoPath = assembled.videoPath;
          videoWarning = assembled.warning;
          framesPath = assembled.framesPath;
        } else {
          videoWarning =
            drivers.ui.videoWarning ??
            'Run video was not recorded because the runner captured no frames (screenshots unavailable).';
        }
      }
      return {
        id: runId,
        testName: report.testName,
        status: this.#abortRequestedIds.has(runId) ? 'aborted' : report.status,
        startedAt: report.startedAt,
        finishedAt: report.finishedAt,
        durationMs: report.durationMs,
        summary: report.summary,
        results: report.results,
        instanceUrl: session.instanceUrl,
        ...(videoPath ? { videoPath } : {}),
        ...(videoWarning ? { videoWarning } : {}),
        ...(framesPath ? { framesPath } : {}),
        ...(screenshotWarning ? { screenshotWarning } : {}),
      };
    } finally {
      if (recorder) await recorder.stop().catch(() => undefined);
      if (!driversClosed) await drivers?.ui.close?.().catch(() => undefined);
    }
  }

  /**
   * Assemble captured frames into a WebM (MP4 fallback) with ffmpeg.
   * When ffmpeg is missing or assembly fails, the frames are kept and
   * a meaningful warning is returned — a video is never faked.
   */
  async #assembleVideo(
    recorder: FrameRecorder,
    screenshotDir: string,
    frameIntervalMs: number,
  ): Promise<{ videoPath?: string; warning?: string; framesPath?: string }> {
    const fps = Math.max(1, Math.round(1000 / frameIntervalMs));
    const attempts: Array<{ file: string; args: string[] }> = [
      {
        file: path.join(screenshotDir, 'run.webm'),
        args: ['-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '35', '-pix_fmt', 'yuv420p'],
      },
      {
        file: path.join(screenshotDir, 'run.mp4'),
        args: ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart'],
      },
    ];
    let lastError = '';
    for (const attempt of attempts) {
      try {
        if (this.#deps.assembleVideo) {
          await this.#deps.assembleVideo(recorder.dir, attempt.file, fps);
        } else {
          await runFfmpeg(this.#deps.ffmpegPath ?? 'ffmpeg', [
            '-y',
            '-framerate', String(fps),
            '-i', path.join(recorder.dir, `frame-%06d.${recorder.extension}`),
            ...attempt.args,
            attempt.file,
          ]);
        }
        if (fs.existsSync(attempt.file) && fs.statSync(attempt.file).size > 0) {
          fs.rmSync(recorder.dir, { recursive: true, force: true });
          return { videoPath: attempt.file };
        }
        lastError = 'ffmpeg produced no video file';
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
        if (/not found|ENOENT/i.test(lastError)) break;
      }
    }
    const missing = /not found|ENOENT/i.test(lastError);
    return {
      framesPath: recorder.dir,
      warning: missing
        ? `Run video frames were captured (${recorder.count}) but ffmpeg was not found, so they could not be assembled into a video. ` +
          `Frames are kept in ${recorder.dir}; install ffmpeg (or bundle it with the app) to get WebM/MP4 recordings.`
        : `Run video frames were captured (${recorder.count}) but assembling them failed (${lastError}). ` +
          `Frames are kept in ${recorder.dir}.`,
    };
  }

  /**
   * Continue or abort a paused run (pause-on-error / breakpoint).
   * With parallel runs, pass runId; without it, the decision applies
   * when exactly one run is paused.
   */
  decide(decision: 'continue' | 'abort', runId?: string): boolean {
    const id =
      runId ??
      (this.#pauseDecisions.size === 1 ? [...this.#pauseDecisions.keys()][0] : undefined);
    if (!id) return false;
    const resolve = this.#pauseDecisions.get(id);
    if (!resolve) return false;
    this.#pauseDecisions.delete(id);
    if (decision === 'abort') this.#abortRequestedIds.add(id);
    resolve(decision);
    return true;
  }

  /** Request abort; takes effect at the next pause point. */
  abort(runId?: string): boolean {
    const ids = runId ? [runId] : [...this.#activeRunIds];
    if (ids.length === 0) return false;
    let acted = false;
    for (const id of ids) {
      if (!this.#activeRunIds.has(id)) continue;
      this.#abortRequestedIds.add(id);
      acted = true;
      this.decide('abort', id);
    }
    return acted;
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
    const runnerModule = await importEsm('@orgsaathi/runner');
    const salesforceModule = await importEsm('@orgsaathi/salesforce');
    // The Runner's own API driver covers every API step type (CRUD,
    // SOQL, composite, Tooling query, SOSL search, limits, Apex,
    // metadata deployment check, ...), so desktop runs execute the
    // same steps the CLI does.
    const createSalesforceApiDriver = runnerModule.createSalesforceApiDriver as (
      client: unknown,
    ) => Record<string, unknown>;
    const SalesforceRestClient = salesforceModule.SalesforceRestClient as new (
      options: Record<string, unknown>,
    ) => unknown;
    // Desktop runs use the embedded Electron browser (same engine and
    // session handling as Step Builder capture); the CLI uses Playwright.
    // Packaging note: because the desktop Runner drives Electron's own
    // Chromium, no Playwright Chromium extraResources bundle is needed
    // (or shipped) for the desktop app; the playwright-driver package
    // serves the CLI and Cloud Runner, not the desktop Runner.
    const ui = new ElectronUiDriver({
      baseUrl: session.instanceUrl,
      frontDoorUrl: session.frontDoorUrl,
      screenshotDir,
    }) as unknown as RunnerDrivers['ui'];
    // Frame-capture video in #executeOnce supersedes the embedded
    // driver's preset "not recorded yet" warning.
    delete (ui as { videoWarning?: string }).videoWarning;
    void recordVideo;
    const api = createSalesforceApiDriver(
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

/* ------------------------------------------------------------------ */
/* Project-folder resolution for linked tests and data files           */
/* ------------------------------------------------------------------ */

/**
 * Resolve a step's file reference inside the open project folder.
 * Relative paths are taken from the project root; absolute paths are
 * accepted only when they already point inside the project, so a
 * test file can never read arbitrary files from the machine.
 */
export function resolveInsideProject(
  projectRoot: string | null | undefined,
  filePath: string,
  kind: 'data file' | 'linked test',
): string {
  if (!projectRoot) {
    throw new Error(
      kind === 'linked test'
        ? `Linked test "${filePath}" cannot be loaded because no project is open. ` +
          'Open the project that contains the setup, teardown, or called test, then run again.'
        : `Data file "${filePath}" cannot be read because no project is open. ` +
          'Open the project that contains the data file, then run again.',
    );
  }
  const root = path.resolve(projectRoot);
  const resolved = path.resolve(root, filePath);
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
    throw new Error(
      `The ${kind} path "${filePath}" points outside the project folder. ` +
        'Use a path relative to the project folder so the test stays portable.',
    );
  }
  return resolved;
}

/** Resolve a SQLite/data path for the Runner, with a clear not-found error. */
export function resolveProjectDataPath(
  projectRoot: string | null | undefined,
  filePath: string,
): string {
  const resolved = resolveInsideProject(projectRoot, filePath, 'data file');
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    throw new Error(
      `Data file "${filePath}" was not found in the project folder (looked for ${resolved}). ` +
        'Add the file to the project or fix the path in the step.',
    );
  }
  return resolved;
}

/** Read a text data file (CSV/JSON) from the project folder. */
export function readProjectDataFile(
  projectRoot: string | null | undefined,
  filePath: string,
): string {
  return fs.readFileSync(resolveProjectDataPath(projectRoot, filePath), 'utf8');
}

/** Read a binary data file (Excel) from the project folder. */
export function readProjectDataFileBinary(
  projectRoot: string | null | undefined,
  filePath: string,
): Buffer {
  return fs.readFileSync(resolveProjectDataPath(projectRoot, filePath));
}

function listProjectTestFiles(root: string): string[] {
  const files: string[] = [];
  const walk = (dir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.testcase.json')) files.push(full);
    }
  };
  walk(root);
  return files.sort();
}

function readLinkedTestFile(file: string, displayName: string): TestCase {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new Error(
      `Linked test "${displayName}" (${file}) is not valid JSON. Fix the file, then run again.`,
    );
  }
  const validation = validateTestCase(parsed);
  if (!validation.valid || !validation.value) {
    throw new Error(
      `Linked test "${displayName}" (${file}) is invalid: ${validation.errors.join('; ')}`,
    );
  }
  return validation.value as unknown as TestCase;
}

/**
 * Load a linked test (setup, teardown, or Call Test) from the open
 * project. The reference may be the test's name as shown in Studio,
 * its project-relative path, or the file name with or without the
 * .testcase.json suffix. Ambiguous names fail with the matching
 * paths so the user can switch to a path reference.
 */
export function loadProjectTest(
  projectRoot: string | null | undefined,
  name: string,
): TestCase {
  const reference = String(name ?? '').trim();
  if (!reference) {
    throw new Error(
      'A linked test reference is empty. Choose a setup, teardown, or called test from the project.',
    );
  }
  if (!projectRoot) {
    // Reuse the shared no-project message.
    resolveInsideProject(projectRoot, reference, 'linked test');
  }
  const root = path.resolve(projectRoot as string);

  // Path-like reference first: "folder/seed", "seed.testcase.json", ...
  const normalized = reference.replace(/\\/g, '/');
  for (const candidate of [normalized, `${normalized}.testcase.json`]) {
    const resolved = resolveInsideProject(root, candidate, 'linked test');
    if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
      return readLinkedTestFile(resolved, reference);
    }
  }

  // Otherwise match by test name or file name anywhere in the project.
  const wanted = reference.toLowerCase();
  const matches: string[] = [];
  const available: string[] = [];
  for (const file of listProjectTestFiles(root)) {
    const rel = path.relative(root, file).replace(/\\/g, '/');
    const base = path.basename(file);
    const baseNoSuffix = base.replace(/\.testcase\.json$/, '');
    let testName = '';
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { name?: unknown };
      if (typeof parsed.name === 'string') testName = parsed.name;
    } catch {
      // A broken file can still match by file name below; reading it
      // then reports the JSON problem with its path.
    }
    available.push(testName || baseNoSuffix);
    if (
      testName.toLowerCase() === wanted ||
      base.toLowerCase() === wanted ||
      baseNoSuffix.toLowerCase() === wanted ||
      rel.toLowerCase() === wanted ||
      rel.replace(/\.testcase\.json$/, '').toLowerCase() === wanted
    ) {
      matches.push(file);
    }
  }
  if (matches.length === 1) return readLinkedTestFile(matches[0], reference);
  if (matches.length > 1) {
    const paths = matches
      .map((file) => path.relative(root, file).replace(/\\/g, '/'))
      .join(', ');
    throw new Error(
      `Linked test "${reference}" matches more than one test in the project (${paths}). ` +
        'Use the project-relative path, for example "folder/name", to pick one.',
    );
  }
  const listed = [...new Set(available)].slice(0, 20).join(', ');
  throw new Error(
    `Linked test "${reference}" was not found in the project folder ${root}.` +
      (listed
        ? ` Available tests: ${listed}. Check the setup, teardown, or Call Test reference.`
        : ' The project has no .testcase.json test files yet.'),
  );
}

function validateRunRequest(request: RunRequest): void {
  const retryCount = request.retryCount ?? DEFAULT_RUNNER_OPTIONS.retryCount;
  if (!Number.isInteger(retryCount) || retryCount < 0 || retryCount > 5) {
    throw new Error(
      `Retry count must be a whole number between 0 and 5 (got ${retryCount}).`,
    );
  }
  const interval =
    request.videoFrameIntervalMs ?? DEFAULT_RUNNER_OPTIONS.videoFrameIntervalMs;
  if (!Number.isFinite(interval) || interval < 100 || interval > 5000) {
    throw new Error(
      `Video frame interval must be between 100 and 5000 ms (got ${interval}).`,
    );
  }
}

/**
 * Captures screenshot frames on an interval for later assembly into a
 * video. A frame source may return a file path (copied) or a data URL
 * (decoded). Capture failures are skipped, never fatal to the run.
 */
class FrameRecorder {
  readonly dir: string;
  extension = 'png';
  count = 0;
  #timer: ReturnType<typeof setInterval> | undefined;
  #inFlight: Promise<void> | undefined;
  #stopped = false;
  readonly #capture: () => Promise<string>;
  readonly #intervalMs: number;

  constructor(dir: string, capture: () => Promise<string>, intervalMs: number) {
    this.dir = dir;
    this.#capture = capture;
    this.#intervalMs = intervalMs;
  }

  start(): void {
    fs.mkdirSync(this.dir, { recursive: true });
    void this.#tick();
    this.#timer = setInterval(() => void this.#tick(), this.#intervalMs);
    this.#timer.unref?.();
  }

  async #tick(): Promise<void> {
    if (this.#stopped || this.#inFlight) return;
    this.#inFlight = (async () => {
      try {
        const shot = await this.#capture();
        if (this.#stopped || !shot) return;
        const next = this.count + 1;
        if (shot.startsWith('data:')) {
          const match = /^data:image\/(\w+);base64,(.*)$/s.exec(shot);
          if (!match) return;
          this.extension = match[1] === 'jpeg' ? 'jpg' : match[1];
          fs.writeFileSync(
            path.join(this.dir, `frame-${String(next).padStart(6, '0')}.${this.extension}`),
            Buffer.from(match[2], 'base64'),
          );
        } else {
          if (!fs.existsSync(shot)) return;
          const ext = path.extname(shot).replace('.', '').toLowerCase() || 'png';
          this.extension = ext;
          fs.copyFileSync(
            shot,
            path.join(this.dir, `frame-${String(next).padStart(6, '0')}.${ext}`),
          );
        }
        this.count = next;
      } catch {
        // A missed frame is not a run failure.
      }
    })();
    try {
      await this.#inFlight;
    } finally {
      this.#inFlight = undefined;
    }
  }

  /** Stop capturing; returns the number of frames kept. Idempotent. */
  async stop(): Promise<number> {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
    if (this.#inFlight) await this.#inFlight.catch(() => undefined);
    this.#stopped = true;
    return this.count;
  }
}

function runFfmpeg(ffmpegPath: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, args, { windowsHide: true });
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('ffmpeg timed out after 120 seconds'));
    }, 120_000);
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-2000);
    });
    child.on('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(
        error.code === 'ENOENT'
          ? new Error(`ffmpeg not found at "${ffmpegPath}"`)
          : error,
      );
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else {
        const tail = stderr.trim().split('\n').at(-1) ?? `exit code ${code}`;
        reject(new Error(`ffmpeg failed: ${tail}`));
      }
    });
  });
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
  const flaky = record.flaky
    ? `<p class="meta"><strong>Flaky:</strong> passed on attempt ${record.attempts ?? '?'} ` +
      `after earlier failure(s) (${(record.attemptStatuses ?? []).join(', ')}). Investigate the earlier failure.</p>`
    : '';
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
${flaky}
${video}
</body></html>`;
}

/**
 * Resolve the ffmpeg executable for assembling run-video frames.
 * Order: ORGSAATHI_FFMPEG_PATH, a bundled copy shipped through
 * electron-builder extraResources (resources/ffmpeg/ffmpeg[.exe],
 * present only when vendor/ffmpeg was populated at packaging time),
 * then plain "ffmpeg" on PATH. A missing ffmpeg is not an error
 * here: frame assembly reports it and keeps the frames.
 */
export function resolveFfmpegPath(
  env: NodeJS.ProcessEnv = process.env,
  resourcesPath: string | undefined = (process as { resourcesPath?: string }).resourcesPath,
  platform: string = process.platform,
  exists: (candidate: string) => boolean = fs.existsSync,
): string {
  const fromEnv = env.ORGSAATHI_FFMPEG_PATH?.trim();
  if (fromEnv) return fromEnv;
  if (resourcesPath) {
    const bundled = path.join(
      resourcesPath,
      'ffmpeg',
      platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg',
    );
    if (exists(bundled)) return bundled;
  }
  return 'ffmpeg';
}
