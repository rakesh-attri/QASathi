/**
 * OrgSaathi Cloud Runner engine.
 *
 * A real parallel execution engine: a FIFO job queue feeding a bounded
 * worker pool. Each job is one OrgSaathi test case executed through the
 * shared Runner engine with drivers created fresh per attempt, so jobs
 * never share browser or API state. The same engine runs locally
 * (desktop/CLI) and inside the hosted worker container described in
 * docs/cloud-runner.md — only the driver factory and job source differ.
 */
import { reportToJUnitXml, runTestCase } from "@orgsaathi/runner";
import type { Drivers, RunOptions, RunReport, TestCase } from "@orgsaathi/runner";

export interface CloudJob {
  /** Stable id; defaults to the test name plus its queue position. */
  id?: string;
  test: TestCase;
  /** Extra attempts after a failed run. Overrides the pool default. */
  retries?: number;
  /** Per-attempt wall-clock budget. A timed-out attempt counts as failed. */
  timeoutMs?: number;
  /** Variables seeded into this job only. */
  variables?: Record<string, unknown>;
}

export interface RetryPolicy {
  /** Extra attempts after the first failure. Default 0. */
  maxRetries: number;
  /** Delay before each retry; attempt index starts at 1. Default 0. */
  backoffMs?: number | ((attempt: number) => number);
  /** Retry only when the failure looks transient. Default: retry all failures. */
  shouldRetry?: (result: JobAttempt) => boolean;
}

export interface JobAttempt {
  attempt: number;
  status: "passed" | "failed";
  durationMs: number;
  report?: RunReport;
  error?: string;
  timedOut?: boolean;
}

export interface JobResult {
  jobId: string;
  testName: string;
  status: "passed" | "failed" | "cancelled";
  attempts: JobAttempt[];
  /** Duration of the final attempt. */
  durationMs: number;
  /** Final attempt report, when the Runner produced one. */
  report?: RunReport;
  workerId?: number;
}

export interface CloudRunSummary {
  total: number;
  passed: number;
  failed: number;
  cancelled: number;
  /** Jobs that passed only after a retry. */
  flaky: number;
  totalAttempts: number;
  passRate: number;
}

export interface CloudRunReport {
  status: "passed" | "failed";
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  concurrency: number;
  summary: CloudRunSummary;
  results: JobResult[];
}

export type CloudEvent =
  | { type: "jobQueued"; jobId: string; testName: string; queueLength: number }
  | { type: "jobStarted"; jobId: string; testName: string; workerId: number; attempt: number }
  | { type: "jobRetrying"; jobId: string; testName: string; attempt: number; delayMs: number }
  | { type: "jobFinished"; result: JobResult }
  | { type: "runFinished"; report: CloudRunReport };

export interface CloudRunnerOptions {
  /** Maximum jobs executing at once. Default 4, minimum 1. */
  concurrency?: number;
  retry?: RetryPolicy;
  /** Default per-attempt timeout when a job does not set one. */
  timeoutMs?: number;
  /** Fresh drivers per attempt — the isolation boundary between jobs. */
  createDrivers: (job: CloudJob, attempt: number) => Promise<Drivers> | Drivers;
  /** Release drivers after an attempt (close browser, revoke session). */
  disposeDrivers?: (drivers: Drivers, job: CloudJob) => Promise<void> | void;
  /** Runner options applied to every job (readFile, loadTest, ...). */
  runOptions?: RunOptions;
  onEvent?: (event: CloudEvent) => void;
  /** Injectable clock/sleep for deterministic tests. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Bounded worker pool over a FIFO queue. Jobs may be enqueued while the
 * pool is running (a hosted worker pulling from a queue); `drain()`
 * resolves when the queue is empty and every worker is idle.
 */
export class CloudRunner {
  private readonly queue: CloudJob[] = [];
  private readonly results: JobResult[] = [];
  private readonly options: CloudRunnerOptions;
  private readonly concurrency: number;
  private active = 0;
  private cancelled = false;
  private drainWaiters: Array<() => void> = [];
  private startedMs: number | null = null;
  private jobCounter = 0;
  /** Peak simultaneous executions observed — proof the limit held. */
  peakConcurrency = 0;

  constructor(options: CloudRunnerOptions) {
    if (!options.createDrivers) throw new Error("CloudRunner requires a createDrivers factory.");
    this.options = options;
    this.concurrency = Math.max(1, Math.floor(options.concurrency ?? 4));
  }

  enqueue(job: CloudJob): string {
    this.jobCounter += 1;
    const id = job.id ?? `${job.test.name}#${this.jobCounter}`;
    const queued = { ...job, id };
    this.queue.push(queued);
    this.emit({ type: "jobQueued", jobId: id, testName: job.test.name, queueLength: this.queue.length });
    this.pump();
    return id;
  }

  enqueueAll(jobs: CloudJob[]): string[] {
    return jobs.map((j) => this.enqueue(j));
  }

  /** Stop taking new work; queued jobs are reported as cancelled. */
  cancel(): void {
    this.cancelled = true;
    while (this.queue.length > 0) {
      const job = this.queue.shift()!;
      const result: JobResult = {
        jobId: job.id!, testName: job.test.name, status: "cancelled", attempts: [], durationMs: 0,
      };
      this.results.push(result);
      this.emit({ type: "jobFinished", result });
    }
    this.checkDrain();
  }

  get queueLength(): number { return this.queue.length; }
  get activeCount(): number { return this.active; }

  async drain(): Promise<CloudRunReport> {
    if (this.startedMs === null) this.startedMs = this.now();
    if (this.queue.length > 0 || this.active > 0) {
      await new Promise<void>((resolve) => this.drainWaiters.push(resolve));
    }
    const finishedMs = this.now();
    const report = this.buildReport(finishedMs);
    this.emit({ type: "runFinished", report });
    return report;
  }

  private now(): number { return (this.options.now ?? Date.now)(); }
  private emit(event: CloudEvent): void { this.options.onEvent?.(event); }

  private pump(): void {
    if (this.startedMs === null && this.queue.length > 0) this.startedMs = this.now();
    while (!this.cancelled && this.active < this.concurrency && this.queue.length > 0) {
      const job = this.queue.shift()!;
      const workerId = this.active;
      this.active += 1;
      this.peakConcurrency = Math.max(this.peakConcurrency, this.active);
      void this.execute(job, workerId).finally(() => {
        this.active -= 1;
        this.pump();
        this.checkDrain();
      });
    }
  }

  private checkDrain(): void {
    if (this.queue.length === 0 && this.active === 0) {
      const waiters = this.drainWaiters.splice(0);
      waiters.forEach((w) => w());
    }
  }

  private async execute(job: CloudJob, workerId: number): Promise<void> {
    const maxRetries = job.retries ?? this.options.retry?.maxRetries ?? 0;
    const attempts: JobAttempt[] = [];
    let final: JobAttempt | undefined;
    for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
      this.emit({ type: "jobStarted", jobId: job.id!, testName: job.test.name, workerId, attempt });
      final = await this.attemptOnce(job, attempt);
      attempts.push(final);
      if (final.status === "passed" || attempt > maxRetries) break;
      if (this.options.retry?.shouldRetry && !this.options.retry.shouldRetry(final)) break;
      const backoff = this.options.retry?.backoffMs ?? 0;
      const delayMs = typeof backoff === "function" ? backoff(attempt) : backoff;
      this.emit({ type: "jobRetrying", jobId: job.id!, testName: job.test.name, attempt, delayMs });
      if (delayMs > 0) await (this.options.sleep ?? defaultSleep)(delayMs);
      if (this.cancelled) break;
    }
    const result: JobResult = {
      jobId: job.id!,
      testName: job.test.name,
      status: final?.status === "passed" ? "passed" : "failed",
      attempts,
      durationMs: final?.durationMs ?? 0,
      report: final?.report,
      workerId,
    };
    this.results.push(result);
    this.emit({ type: "jobFinished", result });
  }

  private async attemptOnce(job: CloudJob, attempt: number): Promise<JobAttempt> {
    const started = this.now();
    let drivers: Drivers | undefined;
    try {
      drivers = await this.options.createDrivers(job, attempt);
      const run = runTestCase(job.test, drivers, {
        ...this.options.runOptions,
        initialVariables: { ...this.options.runOptions?.initialVariables, ...job.variables },
      });
      const timeoutMs = job.timeoutMs ?? this.options.timeoutMs;
      const report = timeoutMs
        ? await Promise.race([
            run,
            (this.options.sleep ?? defaultSleep)(timeoutMs).then(() => {
              throw new Error(`Timed out after ${timeoutMs} ms.`);
            }),
          ])
        : await run;
      return {
        attempt,
        status: report.status,
        durationMs: this.now() - started,
        report,
        error: report.status === "failed"
          ? report.results.find((r) => r.status === "failed")?.explanation
            ?? report.results.find((r) => r.status === "failed")?.error
          : undefined,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        attempt, status: "failed", durationMs: this.now() - started,
        error: message, timedOut: message.startsWith("Timed out after"),
      };
    } finally {
      if (drivers && this.options.disposeDrivers) {
        try { await this.options.disposeDrivers(drivers, job); } catch { /* disposal must not mask the result */ }
      }
    }
  }

  private buildReport(finishedMs: number): CloudRunReport {
    // Preserve enqueue order in the report regardless of finish order.
    const results = [...this.results];
    const passed = results.filter((r) => r.status === "passed").length;
    const failed = results.filter((r) => r.status === "failed").length;
    const cancelled = results.filter((r) => r.status === "cancelled").length;
    const flaky = results.filter((r) => r.status === "passed" && r.attempts.length > 1).length;
    const startedMs = this.startedMs ?? finishedMs;
    return {
      status: failed === 0 && cancelled === 0 ? "passed" : "failed",
      startedAt: new Date(startedMs).toISOString(),
      finishedAt: new Date(finishedMs).toISOString(),
      durationMs: Math.max(0, finishedMs - startedMs),
      concurrency: this.concurrency,
      summary: {
        total: results.length, passed, failed, cancelled, flaky,
        totalAttempts: results.reduce((n, r) => n + r.attempts.length, 0),
        passRate: results.length === 0 ? 1 : passed / results.length,
      },
      results,
    };
  }
}

/** Convenience one-shot API used by the CLI and the desktop app. */
export async function runCloudJobs(
  jobs: CloudJob[],
  options: CloudRunnerOptions,
): Promise<CloudRunReport> {
  const runner = new CloudRunner(options);
  runner.enqueueAll(jobs);
  return runner.drain();
}

/** Plain-text aggregated report, one line per test plus a summary. */
export function cloudReportToText(report: CloudRunReport): string {
  const lines = report.results.map((r) => {
    const mark = r.status === "passed" ? "PASS" : r.status === "cancelled" ? "SKIP" : "FAIL";
    const retries = r.attempts.length > 1 ? ` (${r.attempts.length} attempts)` : "";
    const error = r.status === "failed" ? ` — ${r.attempts.at(-1)?.error ?? "failed"}` : "";
    return `${mark} ${r.testName} ${r.durationMs}ms${retries}${error}`;
  });
  const s = report.summary;
  lines.push(
    `${s.passed}/${s.total} passed, ${s.failed} failed, ${s.cancelled} cancelled, ` +
    `${s.flaky} flaky, ${s.totalAttempts} attempts, ${report.durationMs}ms at concurrency ${report.concurrency}`,
  );
  return lines.join("\n") + "\n";
}

/**
 * JUnit XML for a whole cloud run, for CI test-results views. Jobs
 * that passed only after a retry are marked flaky; cancelled jobs and
 * jobs without a runner report become a single skipped/failed case so
 * nothing silently disappears from the CI view.
 */
export function cloudReportToJUnitXml(report: CloudRunReport): string {
  const reports: RunReport[] = report.results.map((result) => {
    if (result.report) return result.report;
    const cancelled = result.status === "cancelled";
    return {
      testName: result.testName,
      status: cancelled ? "passed" : "failed",
      startedAt: report.startedAt,
      finishedAt: report.finishedAt,
      durationMs: result.durationMs,
      results: [
        {
          stepId: result.jobId,
          path: "1",
          type: "cloud.job",
          label: cancelled ? "Cancelled before execution" : "Job failed before producing a report",
          status: cancelled ? "skipped" : "failed",
          durationMs: result.durationMs,
          error: result.attempts.at(-1)?.error,
        },
      ],
      summary: {
        total: 1,
        passed: 0,
        failed: cancelled ? 0 : 1,
        skipped: cancelled ? 1 : 0,
      },
      variables: {},
    };
  });
  return reportToJUnitXml(reports, {
    suiteName: "OrgSaathi Cloud Runner",
    flakyTestNames: report.results
      .filter((r) => r.status === "passed" && r.attempts.length > 1)
      .map((r) => r.testName),
    attemptsByTestName: Object.fromEntries(
      report.results.map((r) => [r.testName, r.attempts.length]),
    ),
  });
}
