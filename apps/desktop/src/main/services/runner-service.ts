import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { RunReport, StepResult, TestCase } from '@orgsaathi/runner';
import { validateTestCase } from '@orgsaathi/core';
import { ElectronUiDriver } from './electron-ui-driver';
import { importEsmPackage } from './dynamic-import';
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
  /** Connection/persona name this session belongs to (multi-org runs). */
  connectionName?: string;
  environment?: 'production' | 'sandbox';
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
  /**
   * True when the user already confirmed running against production
   * (admin guards). Without it, main asks through a native dialog
   * when the production guard is on.
   */
  confirmProduction?: boolean;
}

/** Debug pauses before each step; Builder runs with per-step screenshots and pauses on failure. */
export type DebugMode = 'debug' | 'builder';

export interface DebugStartRequest extends RunRequest {
  mode?: DebugMode;
}

/** Renderer-facing snapshot of a debug/builder session. */
export interface DebugSessionState {
  sessionId: string;
  mode: DebugMode;
  status: 'idle' | 'running' | 'paused' | 'finished';
  pauseReason?: 'step' | 'breakpoint' | 'error';
  currentStep?: {
    index: number;
    path: string;
    stepId: string;
    type: string;
    label: string;
    variables: Record<string, string>;
  };
  lastResult?: StepResult;
  results: StepResult[];
  variables: Record<string, string>;
  attempt: number;
  replayWarning?: string;
  error?: string;
  /** Final run record once the session finishes (also in history). */
  record?: RunRecord;
}

/** One connection target for a multi-org run. */
export interface MultiOrgTargetRequest {
  /** Persona id to sign in as; omit to use the active connection. */
  personaId?: string;
  /** Display name; results are separated under this name. Must be unique. */
  name: string;
  /** Variables only this connection's run starts with. */
  variables?: Record<string, string>;
}

export interface MultiOrgRunRequest extends RunRequest {
  targets: MultiOrgTargetRequest[];
  /** Run connections in parallel instead of one after another. */
  parallel?: boolean;
  concurrency?: number;
  stopOnFailure?: boolean;
}

export interface MultiOrgRunResult {
  testName: string;
  status: 'passed' | 'failed';
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  parallel: boolean;
  summary: {
    connections: number;
    executed: number;
    passed: number;
    failed: number;
    steps: { total: number; passed: number; failed: number; skipped: number };
  };
  /** One entry per executed connection, in target order. */
  results: Array<{
    connection: string;
    personaId?: string;
    instanceUrl?: string;
    record: RunRecord;
  }>;
}

/** Structural shape of the runner package's interactive session. */
export interface RunSessionLike {
  start(): Promise<RunReport>;
  stepForward(): boolean;
  stepBackward(): Promise<boolean>;
  pause(): boolean;
  resume(): boolean;
  abort(): boolean;
  getState(): {
    mode: string;
    status: DebugSessionState['status'];
    pauseReason?: DebugSessionState['pauseReason'];
    currentStep?: DebugSessionState['currentStep'];
    lastResult?: StepResult;
    results: StepResult[];
    variables: Record<string, string>;
    attempt: number;
    report?: RunReport;
    replayWarning?: string;
    error?: string;
  };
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
  /** Connection/persona name the run executed against (multi-org). */
  connection?: string;
  /** Run mode: straight run, debug stepping, or builder authoring. */
  mode?: 'run' | DebugMode;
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
  /** Debug/builder session state snapshots, streamed to the renderer. */
  onDebugState?: (state: DebugSessionState) => void;
  /** Called with every finished record (run/debug/multi-org), for audit. */
  onRecordFinished?: (
    record: RunRecord,
    kind: 'run' | DebugMode | 'multi-org',
  ) => void | Promise<void>;
  /**
   * Session for one multi-org target (signs in as that persona), or
   * null when the target has no stored sign-in. Defaults to the
   * active session for every target.
   */
  sessionForTarget?: (target: MultiOrgTargetRequest) => Promise<RunnerSession | null>;
  /** Injectable session factory for tests; defaults to the runner package. */
  createSession?: (
    mode: DebugMode,
    testCase: TestCase,
    driversFactory: () => Promise<RunnerDrivers>,
    options: Record<string, unknown>,
  ) => Promise<RunSessionLike>;
  /** Injectable multi-connection engine for tests. */
  runAcrossConnections?: (
    testCase: TestCase,
    targets: Array<{
      name: string;
      drivers: () => Promise<RunnerDrivers>;
      initialVariables?: Record<string, unknown>;
    }>,
    options: Record<string, unknown>,
  ) => Promise<{
    testName: string;
    status: 'passed' | 'failed';
    startedAt: string;
    finishedAt: string;
    durationMs: number;
    parallel: boolean;
    summary: MultiOrgRunResult['summary'];
    results: Array<{ connection: string; report: RunReport }>;
  }>;
  /** Injectable PDF renderer for tests; defaults to reportToPdf. */
  reportToPdf?: (report: RunReport) => Promise<Uint8Array> | Uint8Array;
}

const HISTORY_FILE = 'run-history.json';
const MAX_HISTORY = 50;

async function importEsm(packageName: string): Promise<Record<string, unknown>> {
  return importEsmPackage(packageName);
}

interface DebugContext {
  id: string;
  mode: DebugMode;
  session: RunSessionLike;
  request: DebugStartRequest;
  runnerSession: RunnerSession;
  drivers: RunnerDrivers[];
  record?: RunRecord;
  recordedAttempt: number;
}

export class RunnerService {
  readonly #deps: RunnerServiceDeps;
  #activeRunIds = new Set<string>();
  #pauseDecisions = new Map<string, (decision: 'continue' | 'abort') => void>();
  #abortRequestedIds = new Set<string>();
  #debug: DebugContext | null = null;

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
      await this.#deps.onRecordFinished?.(final, 'run');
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
        : await this.#defaultDrivers(session, screenshotDir, request.recordVideo !== false, request.testCase.salesforceApp);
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
        // Failure screenshots are guaranteed by the engine unless the
        // user turned them off; when capture is impossible the step
        // result carries screenshotError saying why.
        screenshotOnFailure: request.screenshotOnFailure !== false,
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
      // Tests recorded with Record clicks may have no explicit
      // Connect step; sign the UI driver in before UI steps run
      // instead of clicking on a blank page until timeout.
      const flatTypes: string[] = [];
      const collect = (list: Array<Record<string, unknown>>) => {
        for (const s of list) {
          flatTypes.push(String(s.type));
          if (Array.isArray(s.children)) collect(s.children as Array<Record<string, unknown>>);
        }
      };
      collect(request.testCase.steps as Array<Record<string, unknown>>);
      if (!flatTypes.includes('salesforce.connect') &&
          flatTypes.some((t) => t.startsWith('ui.') || t === 'assert.message')) {
        await drivers.ui.connect?.(request.testCase.connection ?? session.connectionName ?? '');
      }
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
      ensureFailureScreenshotErrors(report.results, request.screenshotOnFailure !== false);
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
        mode: 'run' as const,
        ...(session.connectionName ? { connection: session.connectionName } : {}),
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


  /* ---------------------------------------------------------------- */
  /* Debug / Builder sessions                                          */
  /* ---------------------------------------------------------------- */

  /**
   * Start an interactive debug or builder session through the runner
   * package's createDebugSession / createBuilderSession. Debug pauses
   * before the first step; Builder runs with a screenshot after every
   * step and pauses on failure. State snapshots stream through
   * onDebugState (and the debug:state IPC channel); the finished
   * record lands in history and onRecordFinished like a normal run.
   * Step-backward is replay: fresh drivers per attempt, side effects
   * of the earlier attempt are not undone (the runner documents this).
   */
  async startDebug(request: DebugStartRequest): Promise<DebugSessionState> {
    if (this.#activeRunIds.size > 0) {
      throw new Error('A run is already in progress. Stop it before starting another.');
    }
    validateRunRequest(request);
    if ((request.retryCount ?? 0) > 0) {
      throw new Error(
        'Retries do not apply to debug/builder sessions: you control each step. ' +
          'Set retry count to 0, or use a normal run for retry/flaky detection.',
      );
    }
    const mode: DebugMode = request.mode === 'builder' ? 'builder' : 'debug';
    const session = await this.#deps.session();
    if (!session) {
      throw new Error('No Salesforce org is connected. Open Connections and sign in before running a test.');
    }
    const pageObjects = await loadPageObjects(this.#deps.projectRoot?.());
    const sessionId = `debug-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const drivers: RunnerDrivers[] = [];
    let attempt = 0;
    const driversFactory = async (): Promise<RunnerDrivers> => {
      attempt += 1;
      const dir = path.join(this.#runsDir(), sessionId, `attempt-${attempt}`);
      fs.mkdirSync(dir, { recursive: true });
      // Close the previous attempt's browser before replaying.
      const previous = drivers[drivers.length - 1];
      if (previous) await previous.ui.close?.().catch(() => undefined);
      const created = this.#deps.createDrivers
        ? await this.#deps.createDrivers(session, dir, dir)
        : await this.#defaultDrivers(session, dir, false);
      if (request.screenshotOnFailure === false && mode !== 'builder' && !request.screenshotEveryStep) {
        delete created.ui.screenshot;
      }
      drivers.push(created);
      return created;
    };
    const projectRoot = this.#deps.projectRoot?.() ?? null;
    const options: Record<string, unknown> = {
      ...(pageObjects ? { pageObjects } : {}),
      loadTest: (name: string) => loadProjectTest(projectRoot, name),
      readFile: (filePath: string) => readProjectDataFile(projectRoot, filePath),
      readBinaryFile: (filePath: string) => readProjectDataFileBinary(projectRoot, filePath),
      resolveDataPath: (filePath: string) => resolveProjectDataPath(projectRoot, filePath),
      breakpoints: [...(request.breakpointStepIds ?? [])],
      screenshotOnFailure: request.screenshotOnFailure !== false,
      screenshotEachStep: mode === 'builder' || Boolean(request.screenshotEveryStep),
      initialVariables: { ...(request.variables ?? {}) },
      ...(session.connectionName ? { connectionName: session.connectionName } : {}),
      onStepResult: (result: StepResult) => {
        this.#deps.onEvent({ type: 'step', runId: sessionId, result });
      },
      onStateChange: () => {
        if (this.#debug?.id === sessionId) {
          this.#deps.onDebugState?.(this.#debugState());
        }
      },
    };
    const runSession = this.#deps.createSession
      ? await this.#deps.createSession(mode, request.testCase, driversFactory, options)
      : await this.#defaultSession(mode, request.testCase, driversFactory, options);
    this.#debug = {
      id: sessionId,
      mode,
      session: runSession,
      request,
      runnerSession: session,
      drivers,
      recordedAttempt: 0,
    };
    this.#activeRunIds.add(sessionId);
    this.#deps.onEvent({
      type: 'started',
      runId: sessionId,
      testName: request.testCase.name,
      totalSteps: countSteps(request.testCase.steps as Array<Record<string, unknown>>),
    });
    this.#watchDebugCompletion();
    runSession.start();
    // Let the session reach its first pause (debug) or first steps
    // (builder) so the caller gets a meaningful initial state.
    await new Promise((resolve) => setTimeout(resolve, 0));
    const state = this.#debugState();
    this.#deps.onDebugState?.(state);
    return state;
  }

  async #defaultSession(
    mode: DebugMode,
    testCase: TestCase,
    driversFactory: () => Promise<RunnerDrivers>,
    options: Record<string, unknown>,
  ): Promise<RunSessionLike> {
    const runnerModule = await importEsm('@orgsaathi/runner');
    const create = (mode === 'builder'
      ? runnerModule.createBuilderSession
      : runnerModule.createDebugSession) as (
      tc: TestCase,
      drivers: () => Promise<RunnerDrivers>,
      opts: Record<string, unknown>,
    ) => RunSessionLike;
    return create(testCase, driversFactory, options);
  }

  #debugState(): DebugSessionState {
    const debug = this.#debug as DebugContext;
    const state = debug.session.getState();
    return {
      sessionId: debug.id,
      mode: debug.mode,
      status: state.status,
      ...(state.pauseReason ? { pauseReason: state.pauseReason } : {}),
      ...(state.currentStep ? { currentStep: state.currentStep } : {}),
      ...(state.lastResult ? { lastResult: state.lastResult } : {}),
      results: state.results,
      variables: state.variables,
      attempt: state.attempt,
      ...(state.replayWarning ? { replayWarning: state.replayWarning } : {}),
      ...(state.error ? { error: state.error } : {}),
      ...(debug.record ? { record: debug.record } : {}),
    };
  }

  /** Current debug/builder state, or null when no session exists. */
  debugState(sessionId?: string): DebugSessionState | null {
    if (!this.#debug) return null;
    if (sessionId && sessionId !== this.#debug.id) return null;
    return this.#debugState();
  }

  #requireDebug(sessionId?: string): DebugContext {
    if (!this.#debug || (sessionId && sessionId !== this.#debug.id)) {
      throw new Error(
        'No debug session is active. Start a debug or builder session first, then step, resume, or abort it.',
      );
    }
    return this.#debug;
  }

  #watchDebugCompletion(): void {
    const debug = this.#debug as DebugContext;
    const attemptAtWatch = debug.session.getState().attempt;
    debug.session
      .start()
      .then(async (report) => {
        if (this.#debug?.id !== debug.id) return;
        if (debug.recordedAttempt >= attemptAtWatch && debug.record) return;
        debug.recordedAttempt = attemptAtWatch;
        ensureFailureScreenshotErrors(
          report.results,
          debug.request.screenshotOnFailure !== false,
        );
        const record: RunRecord = {
          id: debug.id,
          testName: report.testName,
          status: report.aborted ? 'aborted' : report.status,
          startedAt: report.startedAt,
          finishedAt: report.finishedAt,
          durationMs: report.durationMs,
          summary: report.summary,
          results: report.results,
          instanceUrl: debug.runnerSession.instanceUrl,
          mode: debug.mode,
          ...(debug.runnerSession.connectionName
            ? { connection: debug.runnerSession.connectionName }
            : {}),
          videoWarning:
            'Run video is not recorded in debug/builder mode; step screenshots are captured instead.',
        };
        debug.record = record;
        const history = this.history().filter((entry) => entry.id !== record.id);
        this.#saveHistory([record, ...history].slice(0, MAX_HISTORY));
        this.#activeRunIds.delete(debug.id);
        for (const drivers of debug.drivers) {
          await drivers.ui.close?.().catch(() => undefined);
        }
        this.#deps.onEvent({ type: 'finished', runId: debug.id, record });
        await this.#deps.onRecordFinished?.(record, debug.mode);
        this.#deps.onDebugState?.(this.#debugState());
      })
      .catch((error: unknown) => {
        if (this.#debug?.id !== debug.id) return;
        this.#activeRunIds.delete(debug.id);
        const message = error instanceof Error ? error.message : 'The debug session failed.';
        this.#deps.onEvent({ type: 'failed', runId: debug.id, error: message });
        this.#deps.onDebugState?.(this.#debugState());
      });
  }

  debugStepForward(sessionId?: string): DebugSessionState {
    const debug = this.#requireDebug(sessionId);
    if (!debug.session.stepForward()) {
      throw new Error(
        `The ${debug.mode} session is not paused (status: ${debug.session.getState().status}), ` +
          'so there is no step to step forward from. Pause it first, or wait for it to finish.',
      );
    }
    return this.#debugState();
  }

  async debugStepBack(sessionId?: string): Promise<DebugSessionState> {
    const debug = this.#requireDebug(sessionId);
    const wasFinished = debug.session.getState().status === 'finished';
    const moved = await debug.session.stepBackward();
    if (!moved) {
      throw new Error(
        'There is no earlier step to go back to. Step back works from a pause or a ' +
          'finished session with at least two steps; pause a running session first.',
      );
    }
    if (wasFinished) {
      // Replay after finish: the session has a fresh completion
      // promise and the run counts as active again.
      delete debug.record;
      this.#activeRunIds.add(debug.id);
      this.#watchDebugCompletion();
    }
    const state = this.#debugState();
    this.#deps.onDebugState?.(state);
    return state;
  }

  debugPause(sessionId?: string): DebugSessionState {
    const debug = this.#requireDebug(sessionId);
    if (!debug.session.pause()) {
      throw new Error(
        `The ${debug.mode} session cannot pause now (status: ${debug.session.getState().status}). ` +
          'Pause takes effect before the next step of a running session.',
      );
    }
    return this.#debugState();
  }

  debugResume(sessionId?: string): DebugSessionState {
    const debug = this.#requireDebug(sessionId);
    if (!debug.session.resume()) {
      throw new Error(
        `The ${debug.mode} session is not paused (status: ${debug.session.getState().status}), ` +
          'so there is nothing to resume.',
      );
    }
    return this.#debugState();
  }

  debugAbort(sessionId?: string): DebugSessionState {
    const debug = this.#requireDebug(sessionId);
    if (!debug.session.abort()) {
      throw new Error(
        `The ${debug.mode} session cannot be aborted now (status: ${debug.session.getState().status}). ` +
          'It may already have finished.',
      );
    }
    return this.#debugState();
  }

  /* ---------------------------------------------------------------- */
  /* Multi-org runs                                                    */
  /* ---------------------------------------------------------------- */

  /**
   * Run one test against several connections (personas) through the
   * runner package's runTestAcrossConnections, keeping results
   * separated per connection. The same org may appear twice under
   * two persona names; each target gets its own session, drivers,
   * screenshot folder, variables, and run record in history.
   */
  async runAcrossConnections(request: MultiOrgRunRequest): Promise<MultiOrgRunResult> {
    if (this.#activeRunIds.size > 0) {
      throw new Error('A run is already in progress. Stop it before starting another.');
    }
    validateRunRequest(request);
    if (!Array.isArray(request.targets) || request.targets.length < 2) {
      throw new Error(
        'A multi-org run needs at least two connections. Choose two or more personas, ' +
          'or use a normal run for a single org.',
      );
    }
    if (request.pauseOnError || (request.breakpointStepIds?.length ?? 0) > 0) {
      throw new Error(
        'Pause-on-error and breakpoints do not apply to multi-org runs, because several ' +
          'orgs execute under one request. Use a debug session on one org to step through it.',
      );
    }
    if ((request.retryCount ?? 0) > 0) {
      throw new Error(
        'Retries do not apply to multi-org runs. Set retry count to 0, or run each org ' +
          'separately for retry/flaky detection.',
      );
    }
    const names = request.targets.map((target) => target.name?.trim());
    if (names.some((name) => !name)) {
      throw new Error('Every connection target needs a name so results can be told apart per org.');
    }
    const duplicate = names.find((name, i) => names.indexOf(name) !== i);
    if (duplicate) {
      throw new Error(
        `Connection name "${duplicate}" is used twice. Give each org a unique name so its results stay separated.`,
      );
    }
    // Sessions are resolved lazily per target, just before its run:
    // minting every access token up front lets refresh-token
    // rotation invalidate the earlier targets' front-door sessions
    // (live proof 2026-12-19: first org hit the login page, second
    // passed). A target with no sign-in fails its own run with a
    // clear error.
    const sessions: Array<RunnerSession | undefined> = request.targets.map(
      () => undefined,
    );
    const resolveSession = async (
      target: MultiOrgTargetRequest,
      index: number,
    ): Promise<RunnerSession> => {
      const targetSession = this.#deps.sessionForTarget
        ? await this.#deps.sessionForTarget(target)
        : await this.#deps.session();
      if (!targetSession) {
        throw new Error(
          `"${target.name}" has no stored sign-in on this computer, so the multi-org run ` +
            'cannot include it. Connect that persona once, or remove it from the selection.',
        );
      }
      const session = { ...targetSession, connectionName: target.name };
      sessions[index] = session;
      return session;
    };
    const pageObjects = await loadPageObjects(this.#deps.projectRoot?.());
    const runId = `multi-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    this.#activeRunIds.add(runId);
    const createdDrivers: RunnerDrivers[] = [];
    try {
      const targets = request.targets.map((target, index) => ({
        name: target.name,
        initialVariables: { ...(target.variables ?? {}) },
        drivers: async (): Promise<RunnerDrivers> => {
          const session = await resolveSession(target, index);
          const dir = path.join(this.#runsDir(), runId, slugForPath(target.name));
          fs.mkdirSync(dir, { recursive: true });
          const drivers = this.#deps.createDrivers
            ? await this.#deps.createDrivers(session, dir, dir)
            : await this.#defaultDrivers(session, dir, false);
          if (request.screenshotOnFailure === false && !request.screenshotEveryStep) {
            delete drivers.ui.screenshot;
          }
          createdDrivers.push(drivers);
          return drivers;
        },
      }));
      const projectRoot = this.#deps.projectRoot?.() ?? null;
      const options: Record<string, unknown> = {
        ...(pageObjects ? { pageObjects } : {}),
        loadTest: (name: string) => loadProjectTest(projectRoot, name),
        readFile: (filePath: string) => readProjectDataFile(projectRoot, filePath),
        readBinaryFile: (filePath: string) => readProjectDataFileBinary(projectRoot, filePath),
        resolveDataPath: (filePath: string) => resolveProjectDataPath(projectRoot, filePath),
        parallel: Boolean(request.parallel),
        ...(request.concurrency !== undefined ? { concurrency: request.concurrency } : {}),
        ...(request.stopOnFailure !== undefined
          ? { stopOnFailure: request.stopOnFailure }
          : {}),
        screenshotOnFailure: request.screenshotOnFailure !== false,
        screenshotEachStep: Boolean(request.screenshotEveryStep),
        initialVariables: { ...(request.variables ?? {}) },
        onStepResult: (result: StepResult) => {
          this.#deps.onEvent({ type: 'step', runId, result });
        },
      };
      this.#deps.onEvent({
        type: 'started',
        runId,
        testName: request.testCase.name,
        totalSteps:
          countSteps(request.testCase.steps as Array<Record<string, unknown>>) *
          request.targets.length,
      });
      const report = this.#deps.runAcrossConnections
        ? await this.#deps.runAcrossConnections(request.testCase, targets, options)
        : await this.#defaultAcrossConnections(request.testCase, targets, options);
      const results = report.results.map((entry) => {
        const index = request.targets.findIndex((t) => t.name === entry.connection);
        const target = request.targets[index];
        ensureFailureScreenshotErrors(
          entry.report.results,
          request.screenshotOnFailure !== false,
        );
        const record: RunRecord = {
          id: `${runId}-${slugForPath(entry.connection)}`,
          testName: entry.report.testName,
          status: entry.report.aborted ? 'aborted' : entry.report.status,
          startedAt: entry.report.startedAt,
          finishedAt: entry.report.finishedAt,
          durationMs: entry.report.durationMs,
          summary: entry.report.summary,
          results: entry.report.results,
          ...(sessions[index]?.instanceUrl
            ? { instanceUrl: sessions[index].instanceUrl }
            : {}),
          connection: entry.connection,
          mode: 'run',
          videoWarning:
            'Run video is not recorded for multi-org runs; failure screenshots are captured per org.',
        };
        return {
          connection: entry.connection,
          ...(target?.personaId ? { personaId: target.personaId } : {}),
          ...(sessions[index]?.instanceUrl
            ? { instanceUrl: sessions[index].instanceUrl }
            : {}),
          record,
        };
      });
      const records = results.map((entry) => entry.record);
      this.#saveHistory([...records, ...this.history()].slice(0, MAX_HISTORY));
      for (const record of records) {
        this.#deps.onEvent({ type: 'finished', runId: record.id, record });
        await this.#deps.onRecordFinished?.(record, 'multi-org');
      }
      return {
        testName: report.testName,
        status: report.status,
        startedAt: report.startedAt,
        finishedAt: report.finishedAt,
        durationMs: report.durationMs,
        parallel: report.parallel,
        summary: report.summary,
        results,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'The multi-org run failed.';
      this.#deps.onEvent({ type: 'failed', runId, error: message });
      throw error;
    } finally {
      this.#activeRunIds.delete(runId);
      for (const drivers of createdDrivers) {
        await drivers.ui.close?.().catch(() => undefined);
      }
    }
  }

  async #defaultAcrossConnections(
    testCase: TestCase,
    targets: Array<{
      name: string;
      drivers: () => Promise<RunnerDrivers>;
      initialVariables?: Record<string, unknown>;
    }>,
    options: Record<string, unknown>,
  ): Promise<{
    testName: string;
    status: 'passed' | 'failed';
    startedAt: string;
    finishedAt: string;
    durationMs: number;
    parallel: boolean;
    summary: MultiOrgRunResult['summary'];
    results: Array<{ connection: string; report: RunReport }>;
  }> {
    const runnerModule = await importEsm('@orgsaathi/runner');
    const run = runnerModule.runTestAcrossConnections as (
      tc: TestCase,
      t: typeof targets,
      o: Record<string, unknown>,
    ) => Promise<never>;
    return run(testCase, targets, options);
  }

  /* ---------------------------------------------------------------- */
  /* PDF report                                                        */
  /* ---------------------------------------------------------------- */

  /** PDF bytes for one run record, via the runner's reportToPdf. */
  async reportPdf(record: RunRecord): Promise<Uint8Array> {
    const report: RunReport = {
      testName: record.testName,
      status: record.status === 'passed' ? 'passed' : 'failed',
      startedAt: record.startedAt,
      finishedAt: record.finishedAt,
      durationMs: record.durationMs,
      results: record.results,
      summary: record.summary,
      variables: {},
      ...(record.connection ? { connection: record.connection } : {}),
      ...(record.mode ? { mode: record.mode } : {}),
      ...(record.status === 'aborted' ? { aborted: true } : {}),
    };
    if (this.#deps.reportToPdf) return this.#deps.reportToPdf(report);
    const runnerModule = await importEsm('@orgsaathi/runner');
    const reportToPdf = runnerModule.reportToPdf as (r: RunReport) => Uint8Array;
    return reportToPdf(report);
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

  async #defaultDrivers(session: RunnerSession, screenshotDir: string, recordVideo = true, salesforceApp?: string): Promise<RunnerDrivers> {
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
    // serves the CLI, not the desktop Runner.
    // Open directly in the test's Salesforce app, like Step Builder.
    let frontDoorUrl = session.frontDoorUrl;
    if (salesforceApp && /^[A-Za-z][A-Za-z0-9_]*(__[A-Za-z][A-Za-z0-9_]*)?$/.test(salesforceApp)) {
      const url = new URL(frontDoorUrl);
      url.searchParams.set('retURL', `/lightning/app/${salesforceApp}`);
      frontDoorUrl = url.toString();
    }
    const ui = new ElectronUiDriver({
      baseUrl: session.instanceUrl,
      frontDoorUrl,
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
  if (!request || typeof request !== 'object' || !request.testCase) {
    throw new Error('No test was given to run. Open a test, then run again.');
  }
  const steps = (request.testCase as { steps?: unknown }).steps;
  if (!Array.isArray(steps) || steps.length === 0) {
    throw new Error(
      'This test has no steps, so there is nothing to run. ' +
        'Add a step with the Step Builder or the step palette, then run again.',
    );
  }
  const validation = validateTestCase(request.testCase);
  if (!validation.valid) {
    throw new Error(
      `This test cannot run because it has problems:\n${validation.errors.map((e) => `- ${e}`).join('\n')}`,
    );
  }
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
 * Failure screenshot guarantee at the desktop layer: every failed
 * step ends up with either a screenshot or a screenshotError saying
 * why none is attached (unless the user turned failure screenshots
 * off). The engine already does this; this covers injected engines
 * and older reports so the renderer can always explain a missing
 * thumbnail instead of showing a silent gap.
 */
export function ensureFailureScreenshotErrors(
  results: StepResult[],
  screenshotOnFailure: boolean,
): void {
  if (!screenshotOnFailure) return;
  for (const result of results) {
    if (result.status === 'failed' && !result.screenshot && !result.screenshotError) {
      result.screenshotError =
        'No screenshot is attached because capture was unavailable for this step ' +
        '(the runner driver provided no screenshot). The step error above is the ' +
        'original failure.';
    }
  }
}

function slugForPath(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'connection';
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
