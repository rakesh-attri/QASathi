/**
 * Interactive run sessions: the pause / step / resume API behind
 * Studio's Run, Debug, and Step Builder execution.
 *
 * Modes:
 * - "run": straight through. pause() still works (it takes effect
 *   before the next step) and breakpoints pause the run.
 * - "debug": pauses before the first step. stepForward() executes
 *   exactly one step and pauses before the next; resume() runs to
 *   the next breakpoint or the end; pause() stops before the next
 *   step; abort() stops the run (teardown and Finally steps still
 *   run). A failure also pauses, with resume() continuing past it
 *   and abort() stopping.
 * - "builder": runs continuously with a screenshot after every step
 *   and pauses on failure so the author can inspect variables, then
 *   resume() (continue), stepForward() (continue one step), or
 *   abort(). Breakpoints pause as in debug.
 *
 * Step backward is honest replay, not time travel: the current
 * attempt is halted and the test is re-run from the start, pausing
 * before the previous step. Variables and results therefore match
 * that point exactly, but side effects of the first attempt (org
 * records created, clicks already made) are not undone, and the
 * replayed steps execute again. Pass a driver factory so each
 * attempt gets a fresh browser session; with a single drivers
 * object the same session is reused for the replay.
 *
 * Pause and abort take effect between steps; a step already running
 * (for example a long wait) is not interrupted.
 */

import { runTestCase } from "./engine.js";
import type {
  DebugGateDecision,
  DebugGateInfo,
  Drivers,
  RunMode,
  RunOptions,
  RunReport,
  StepResult,
  TestCase,
} from "./types.js";

export interface RunSessionOptions extends RunOptions {
  /** Called with a fresh state snapshot on every state change. */
  onStateChange?: (state: RunSessionState) => void;
}

export type RunSessionStatus = "idle" | "running" | "paused" | "finished";
export type RunSessionPauseReason = "step" | "breakpoint" | "error";

export interface RunSessionState {
  mode: RunMode;
  status: RunSessionStatus;
  /** Why the session is paused, when paused. */
  pauseReason?: RunSessionPauseReason;
  /** Step the session is paused before, or last step started. */
  currentStep?: DebugGateInfo;
  /** Most recent step result in the current attempt. */
  lastResult?: StepResult;
  /** Results of the current attempt, in execution order. */
  results: StepResult[];
  /** Variable snapshot at the current pause point. */
  variables: Record<string, string>;
  /** 1 for the first attempt, +1 per step-backward replay. */
  attempt: number;
  /** Final report, once finished. */
  report?: RunReport;
  /** Set when a replay diverged from the original step sequence. */
  replayWarning?: string;
  /** Set when the session itself failed to run (bad options etc.). */
  error?: string;
}

export type DriversOrFactory = Drivers | (() => Drivers | Promise<Drivers>);

export class RunSession {
  private readonly test: TestCase;
  private readonly driversInput: DriversOrFactory;
  private readonly options: RunSessionOptions;
  private readonly mode: RunMode;

  private status: RunSessionStatus = "idle";
  private pauseReason: RunSessionPauseReason | undefined;
  private currentStep: DebugGateInfo | undefined;
  private lastResult: StepResult | undefined;
  private results: StepResult[] = [];
  private variables: Record<string, string> = {};
  private history: DebugGateInfo[] = [];
  private attempt = 1;
  private report: RunReport | undefined;
  private replayWarning: string | undefined;
  private error: string | undefined;

  private stepping: boolean;
  private pauseRequested = false;
  private abortRequested = false;
  private haltRequested = false;
  private replayTarget: number | undefined;
  private replayExpectedPath: string | undefined;
  private suppressForward = false;
  private discardCompletion = false;

  private pendingGate: ((decision: DebugGateDecision) => void) | undefined;
  private pendingPause: ((decision: "continue" | "abort") => void) | undefined;
  private attemptPromise: Promise<void> | undefined;
  private outerPromise: Promise<RunReport> | undefined;
  private outerResolve: ((report: RunReport) => void) | undefined;
  private outerReject: ((error: unknown) => void) | undefined;
  private waiters = new Set<() => void>();

  constructor(test: TestCase, drivers: DriversOrFactory, options: RunSessionOptions = {}) {
    this.test = test;
    this.driversInput = drivers;
    this.options = options;
    this.mode = options.mode ?? "run";
    this.stepping = this.mode === "debug";
  }

  /** Current state snapshot. Safe to call at any time. */
  getState(): RunSessionState {
    return {
      mode: this.mode,
      status: this.status,
      pauseReason: this.pauseReason,
      currentStep: this.currentStep ? { ...this.currentStep } : undefined,
      lastResult: this.lastResult,
      results: [...this.results],
      variables: { ...this.variables },
      attempt: this.attempt,
      report: this.report,
      replayWarning: this.replayWarning,
      error: this.error,
    };
  }

  /**
   * Start the run. The returned promise resolves with the final
   * report when the run truly finishes (step-backward replays do
   * not resolve it). Calling start() again returns the same promise.
   */
  start(): Promise<RunReport> {
    if (this.outerPromise) return this.outerPromise;
    this.outerPromise = new Promise<RunReport>((resolve, reject) => {
      this.outerResolve = resolve;
      this.outerReject = reject;
    });
    this.status = "running";
    this.notify();
    this.startAttempt();
    return this.outerPromise;
  }

  /** Execute one step from a pause, then pause before the next. */
  stepForward(): boolean {
    if (this.pendingGate) {
      this.stepping = true;
      this.pauseRequested = false;
      this.releaseGate("run");
      return true;
    }
    if (this.pendingPause) {
      this.stepping = true;
      this.releasePause("continue");
      return true;
    }
    return false;
  }

  /** Continue running until the next breakpoint, failure, or end. */
  resume(): boolean {
    if (this.pendingGate) {
      this.stepping = false;
      this.pauseRequested = false;
      this.releaseGate("run");
      return true;
    }
    if (this.pendingPause) {
      this.stepping = false;
      this.pauseRequested = false;
      this.releasePause("continue");
      return true;
    }
    return false;
  }

  /** Pause before the next step. No-op when idle or finished. */
  pause(): boolean {
    if (this.status !== "running" && this.status !== "paused") return false;
    this.pauseRequested = true;
    this.notify();
    return true;
  }

  /**
   * Stop the run. Teardown and Finally steps still run. Takes
   * effect immediately from a pause, otherwise before the next step.
   */
  abort(): boolean {
    if (this.status === "idle" || this.status === "finished") return false;
    this.stepping = false;
    if (this.pendingGate) {
      // Delivered directly to the waiting gate; do not also block
      // the teardown steps that follow.
      this.abortRequested = false;
      this.releaseGate("abort");
    } else if (this.pendingPause) {
      this.abortRequested = false;
      this.releasePause("abort");
    } else {
      this.abortRequested = true;
    }
    this.notify();
    return true;
  }

  /**
   * Go back one step by replaying from the start and pausing before
   * the previous step. From an error pause this replays to before
   * the failed step; from finished, to before the last step.
   * Resolves true when paused at the earlier step, false when there
   * is no earlier step or the session is running (pause first).
   */
  async stepBackward(): Promise<boolean> {
    if (this.status === "running" || this.status === "idle") return false;
    let target: number;
    if (this.status === "finished") {
      target = this.history.length - 1;
    } else if (this.pauseReason === "error") {
      target = this.history.length - 1;
    } else {
      target = (this.currentStep?.index ?? 0) - 1;
    }
    if (target < 0 || this.history.length === 0) return false;

    if (this.status === "finished") {
      // A fresh outer promise for the replayed run; anyone holding
      // the previous start() promise keeps the previous report.
      this.outerPromise = new Promise<RunReport>((resolve, reject) => {
        this.outerResolve = resolve;
        this.outerReject = reject;
      });
    }
    this.replayExpectedPath = this.history[target]?.path;
    this.attempt += 1;
    this.results = [];
    this.history = [];
    this.currentStep = undefined;
    this.lastResult = undefined;
    this.report = undefined;
    this.replayWarning = undefined;
    this.stepping = true;
    this.pauseRequested = false;
    this.abortRequested = false;
    this.replayTarget = target;
    this.suppressForward = true;
    this.status = "running";
    this.pauseReason = undefined;
    this.notify();

    if (this.attemptPromise) {
      // Halt the paused attempt without teardown/Finally, discard
      // its report, then replay. The outer promise stays pending.
      this.discardCompletion = true;
      this.haltRequested = true;
      if (this.pendingGate) this.releaseGate("halt");
      else if (this.pendingPause) this.releasePause("continue");
      await this.attemptPromise;
      this.haltRequested = false;
    }
    this.startAttempt();
    await this.waitUntilPausedOrFinished();
    return this.getState().status === "paused";
  }

  /** Replace the breakpoint list (step paths or step ids). */
  setBreakpoints(breakpoints: string[]): void {
    if (
      !Array.isArray(breakpoints) ||
      breakpoints.some((b) => typeof b !== "string" || !b.trim())
    ) {
      throw new Error("Breakpoints must be a list of step paths or step ids.");
    }
    this.options.breakpoints = [...breakpoints];
    this.notify();
  }

  /* -------------------------------------------------------------- */

  private notify(): void {
    for (const waiter of [...this.waiters]) waiter();
    try {
      this.options.onStateChange?.(this.getState());
    } catch {
      // A broken listener must not break the run.
    }
  }

  private waitUntilPausedOrFinished(): Promise<void> {
    if (this.status === "paused" || this.status === "finished") return Promise.resolve();
    return new Promise((resolve) => {
      const check = () => {
        if (this.status === "paused" || this.status === "finished") {
          this.waiters.delete(check);
          resolve();
        }
      };
      this.waiters.add(check);
    });
  }

  private releaseGate(decision: DebugGateDecision): void {
    const resolve = this.pendingGate;
    this.pendingGate = undefined;
    this.status = "running";
    this.pauseReason = undefined;
    this.notify();
    resolve?.(decision);
  }

  private releasePause(decision: "continue" | "abort"): void {
    const resolve = this.pendingPause;
    this.pendingPause = undefined;
    this.status = "running";
    this.pauseReason = undefined;
    this.notify();
    resolve?.(decision);
  }

  private gate = async (info: DebugGateInfo): Promise<DebugGateDecision> => {
    this.history[info.index] = info;
    this.currentStep = info;
    this.variables = { ...info.variables };
    if (this.haltRequested) return "halt";
    if (this.abortRequested) {
      // Consume the abort once: teardown and Finally steps that run
      // after it must not be gated off by the same abort.
      this.abortRequested = false;
      return "abort";
    }
    if (this.replayTarget !== undefined) {
      if (info.index < this.replayTarget) {
        this.suppressForward = true;
        return "run";
      }
      this.replayTarget = undefined;
      this.suppressForward = false;
      if (this.replayExpectedPath && info.path !== this.replayExpectedPath) {
        this.replayWarning =
          `Replay reached step ${info.path} ("${info.label}") where the original attempt ` +
          `had step ${this.replayExpectedPath}. The test took a different path this time, ` +
          "so the pause point may not match the original run.";
      }
      return this.waitAtGate("step");
    }
    const breakpoints = this.options.breakpoints ?? [];
    const isBreakpoint = breakpoints.includes(info.path) || breakpoints.includes(info.stepId);
    if (isBreakpoint || this.pauseRequested || this.stepping) {
      this.pauseRequested = false;
      return this.waitAtGate(isBreakpoint ? "breakpoint" : "step");
    }
    this.status = "running";
    this.notify();
    return "run";
  };

  private waitAtGate(reason: RunSessionPauseReason): Promise<DebugGateDecision> {
    this.status = "paused";
    this.pauseReason = reason;
    this.notify();
    return new Promise((resolve) => {
      this.pendingGate = resolve;
    });
  }

  private pauseHandler = async (
    result: StepResult,
    variables: Readonly<Record<string, string>>,
  ): Promise<"continue" | "abort"> => {
    // A caller-supplied onPause owns the decision; the session then
    // does not pause on error itself.
    if (this.options.onPause) return this.options.onPause(result, variables);
    if (this.haltRequested) return "continue";
    if (this.abortRequested) return "abort";
    this.lastResult = result;
    this.variables = { ...variables };
    this.status = "paused";
    this.pauseReason = "error";
    this.notify();
    return new Promise((resolve) => {
      this.pendingPause = resolve;
    });
  };

  private startAttempt(): void {
    this.attemptPromise = (async () => {
      try {
        const drivers =
          typeof this.driversInput === "function"
            ? await (this.driversInput as () => Drivers | Promise<Drivers>)()
            : this.driversInput;
        const { onStateChange: _ignored, ...runOptions } = this.options;
        const report = await runTestCase(this.test, drivers, {
          ...runOptions,
          mode: this.mode,
          debugGate: this.gate,
          onPause: this.pauseHandler,
          onStepResult: (result) => {
            this.results.push(result);
            this.lastResult = result;
            if (!this.suppressForward) this.options.onStepResult?.(result);
            this.notify();
          },
        });
        if (this.discardCompletion) {
          this.discardCompletion = false;
          return;
        }
        if (this.replayTarget !== undefined) {
          this.replayWarning =
            "Replay finished before reaching the step to pause at. The test took a " +
            "shorter path this time, so there was no earlier step to return to.";
          this.replayTarget = undefined;
          this.suppressForward = false;
        }
        this.report = report;
        this.variables = { ...report.variables };
        this.status = "finished";
        this.pauseReason = undefined;
        this.notify();
        this.outerResolve?.(report);
      } catch (error) {
        if (this.discardCompletion) {
          this.discardCompletion = false;
          return;
        }
        this.error = error instanceof Error ? error.message : String(error);
        this.status = "finished";
        this.pauseReason = undefined;
        this.notify();
        this.outerReject?.(error);
      } finally {
        this.attemptPromise = undefined;
      }
    })();
  }
}

/** Create an interactive session in run, debug, or builder mode. */
export function createRunSession(
  test: TestCase,
  drivers: DriversOrFactory,
  options: RunSessionOptions = {},
): RunSession {
  return new RunSession(test, drivers, options);
}

/** Create a debug session: pauses before the first step. */
export function createDebugSession(
  test: TestCase,
  drivers: DriversOrFactory,
  options: Omit<RunSessionOptions, "mode"> = {},
): RunSession {
  return new RunSession(test, drivers, { ...options, mode: "debug" });
}

/** Create a builder session: screenshot each step, pause on failure. */
export function createBuilderSession(
  test: TestCase,
  drivers: DriversOrFactory,
  options: Omit<RunSessionOptions, "mode"> = {},
): RunSession {
  return new RunSession(test, drivers, { ...options, mode: "builder" });
}
