import type { RunStatus, TestManagementState, TestRef } from './types.js';

/**
 * Dashboard analytics data API: pass-rate trend over time and
 * coverage by Salesforce object. Pure functions over state, so the
 * desktop dashboard, CLI export, and tests all read the same numbers.
 * Everything is derived from recorded runs and suite membership;
 * nothing is estimated or filled in.
 */

export interface TrendBucket {
  /** Bucket start, ISO date (UTC). */
  bucketStart: string;
  total: number;
  passed: number;
  failed: number;
  blocked: number;
  skipped: number;
  /** Runs stopped before a verdict; counted in total, not in passRate. */
  aborted: number;
  /** 0..1 share of executed runs that passed; 0 when none executed. */
  passRate: number;
}

/**
 * One finished execution, normalised across sources: cycle runs
 * recorded in Test Management and Runner history records from the
 * desktop app. Analytics over this shape let the dashboard show
 * every real execution, not only runs linked to a cycle.
 */
export type AnalyticsRunStatus = RunStatus | 'aborted';

export interface AnalyticsRun {
  id: string;
  testId: string;
  testName: string;
  status: AnalyticsRunStatus;
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  /** Passed only after a retry (Runner history flag). */
  flaky?: boolean;
  attempts?: number;
  source: 'test-management' | 'runner';
  /** Cycle item the run was recorded against, when known. */
  cycleItemId?: string;
  message?: string;
}

/** Normalise the runs recorded in Test Management state. */
export function analyticsRunsFromState(state: TestManagementState): AnalyticsRun[] {
  const itemName = new Map(state.items.map((i) => [i.id, i.testName]));
  const suiteName = new Map<string, string>();
  for (const suite of state.suites) {
    for (const test of suite.tests) suiteName.set(test.testId, test.name);
  }
  return state.runs.map((run) => ({
    id: run.id,
    testId: run.testId,
    testName: itemName.get(run.cycleItemId) ?? suiteName.get(run.testId) ?? run.testId,
    status: run.status,
    startedAt: run.startedAt,
    ...(run.finishedAt ? { finishedAt: run.finishedAt } : {}),
    ...(run.durationMs !== undefined ? { durationMs: run.durationMs } : {}),
    source: 'test-management' as const,
    cycleItemId: run.cycleItemId,
    ...(run.message ? { message: run.message } : {}),
  }));
}

export interface PassRateTrendOptions {
  bucket?: 'day' | 'week';
  /** Only runs belonging to cycles of this plan. */
  planId?: string;
  /** ISO timestamp lower bound (inclusive). */
  from?: string;
  /** ISO timestamp upper bound (inclusive). */
  to?: string;
}

function bucketStartOf(date: Date, bucket: 'day' | 'week'): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  if (bucket === 'week') {
    // Weeks start Monday (UTC).
    const shift = (d.getUTCDay() + 6) % 7;
    d.setUTCDate(d.getUTCDate() - shift);
  }
  return d.toISOString().slice(0, 10);
}

/**
 * Pass rate over time, bucketed by day or week (UTC), oldest first.
 * Buckets with no runs are omitted rather than shown as 0% — a gap
 * means nothing ran, not that everything failed.
 */
export function passRateTrend(
  state: TestManagementState,
  options: PassRateTrendOptions = {},
): TrendBucket[] {
  const itemCycle = new Map(state.items.map((i) => [i.id, i.cycleId]));
  const cyclePlan = new Map(state.cycles.map((c) => [c.id, c.planId]));
  const runs = analyticsRunsFromState(state).filter((run) => {
    if (!options.planId) return true;
    const cycleId = run.cycleItemId ? itemCycle.get(run.cycleItemId) : undefined;
    return cycleId !== undefined && cyclePlan.get(cycleId) === options.planId;
  });
  return passRateTrendFromRuns(runs, options);
}

/** Pass-rate trend over normalised runs from any source. */
export function passRateTrendFromRuns(
  runs: readonly AnalyticsRun[],
  options: Omit<PassRateTrendOptions, 'planId'> = {},
): TrendBucket[] {
  const bucket = options.bucket ?? 'day';
  const buckets = new Map<string, TrendBucket>();
  for (const run of runs) {
    const at = run.finishedAt ?? run.startedAt;
    if (options.from && at < options.from) continue;
    if (options.to && at > options.to) continue;
    const when = new Date(at);
    if (Number.isNaN(when.getTime())) continue;
    const key = bucketStartOf(when, bucket);
    let entry = buckets.get(key);
    if (!entry) {
      entry = {
        bucketStart: key, total: 0, passed: 0, failed: 0,
        blocked: 0, skipped: 0, aborted: 0, passRate: 0,
      };
      buckets.set(key, entry);
    }
    entry.total += 1;
    entry[run.status] += 1;
  }
  const result = [...buckets.values()].sort((a, b) => a.bucketStart.localeCompare(b.bucketStart));
  for (const entry of result) {
    const executed = entry.passed + entry.failed + entry.blocked + entry.skipped;
    entry.passRate = executed === 0 ? 0 : entry.passed / executed;
  }
  return result;
}

export interface FlakyTest {
  testId: string;
  testName: string;
  totalRuns: number;
  passed: number;
  failed: number;
  aborted: number;
  /** Runs that passed only after a retry. */
  flakyRuns: number;
  /** 0..1 share of verdict runs on the minority side; higher = flakier. */
  flakiness: number;
  lastStatus: AnalyticsRunStatus;
  lastRunAt: string;
}

/**
 * Tests that do not give a stable verdict: they have both passed and
 * failed/aborted across history, or passed only after a retry.
 * A test that always fails is broken, not flaky, and is excluded.
 */
export function flakyTests(runs: readonly AnalyticsRun[]): FlakyTest[] {
  const byTest = new Map<string, AnalyticsRun[]>();
  for (const run of runs) {
    const list = byTest.get(run.testId) ?? [];
    list.push(run);
    byTest.set(run.testId, list);
  }
  const result: FlakyTest[] = [];
  for (const [testId, list] of byTest) {
    const passed = list.filter((r) => r.status === 'passed').length;
    const failed = list.filter((r) => r.status === 'failed').length;
    const aborted = list.filter((r) => r.status === 'aborted').length;
    const flakyRuns = list.filter((r) => r.flaky).length;
    if (flakyRuns === 0 && !(passed > 0 && failed + aborted > 0)) continue;
    const sorted = [...list].sort((a, b) =>
      (a.finishedAt ?? a.startedAt).localeCompare(b.finishedAt ?? b.startedAt));
    const last = sorted[sorted.length - 1]!;
    const verdicts = passed + failed + aborted;
    result.push({
      testId,
      testName: last.testName,
      totalRuns: list.length,
      passed,
      failed,
      aborted,
      flakyRuns,
      flakiness: verdicts === 0 ? 0 : Math.min(passed, failed + aborted) / verdicts,
      lastStatus: last.status,
      lastRunAt: last.finishedAt ?? last.startedAt,
    });
  }
  return result.sort(
    (a, b) => b.flakyRuns - a.flakyRuns || b.flakiness - a.flakiness || b.totalRuns - a.totalRuns,
  );
}

export interface DurationStats {
  /** Runs that carried a duration. */
  count: number;
  averageMs: number;
  medianMs: number;
  p95Ms: number;
  maxMs: number;
  /** Slowest tests by average duration, slowest first. */
  slowest: Array<{ testId: string; testName: string; runs: number; averageMs: number; maxMs: number }>;
}

/** Duration distribution over runs that recorded a duration. */
export function durationStats(runs: readonly AnalyticsRun[], slowestLimit = 5): DurationStats {
  const timed = runs.filter(
    (r): r is AnalyticsRun & { durationMs: number } =>
      typeof r.durationMs === 'number' && Number.isFinite(r.durationMs) && r.durationMs >= 0,
  );
  if (timed.length === 0) {
    return { count: 0, averageMs: 0, medianMs: 0, p95Ms: 0, maxMs: 0, slowest: [] };
  }
  const values = timed.map((r) => r.durationMs).sort((a, b) => a - b);
  const at = (fraction: number) =>
    values[Math.min(values.length - 1, Math.max(0, Math.ceil(fraction * values.length) - 1))]!;
  const byTest = new Map<string, { testName: string; runs: number; total: number; maxMs: number }>();
  for (const run of timed) {
    const entry = byTest.get(run.testId) ?? { testName: run.testName, runs: 0, total: 0, maxMs: 0 };
    entry.testName = run.testName;
    entry.runs += 1;
    entry.total += run.durationMs;
    entry.maxMs = Math.max(entry.maxMs, run.durationMs);
    byTest.set(run.testId, entry);
  }
  return {
    count: timed.length,
    averageMs: values.reduce((sum, v) => sum + v, 0) / values.length,
    medianMs: at(0.5),
    p95Ms: at(0.95),
    maxMs: values[values.length - 1]!,
    slowest: [...byTest.entries()]
      .map(([testId, e]) => ({
        testId, testName: e.testName, runs: e.runs,
        averageMs: e.total / e.runs, maxMs: e.maxMs,
      }))
      .sort((a, b) => b.averageMs - a.averageMs)
      .slice(0, Math.max(0, slowestLimit)),
  };
}

/** Most recent runs first, by finish (or start) time. */
export function recentRuns(runs: readonly AnalyticsRun[], limit = 8): AnalyticsRun[] {
  return [...runs]
    .sort((a, b) => (b.finishedAt ?? b.startedAt).localeCompare(a.finishedAt ?? a.startedAt))
    .slice(0, Math.max(0, limit));
}

export interface ObjectCoverage {
  /** Salesforce object API name, or "Unassigned" when unknown. */
  object: string;
  /** Distinct test cases covering this object. */
  testCases: number;
  /** Cases with at least one recorded run. */
  executedCases: number;
  /** Cases whose latest run passed. */
  passingCases: number;
  /** 0..1 share of cases executed at least once. */
  coverageRate: number;
  /** 0..1 share of executed cases whose latest run passed. */
  passRate: number;
}

export interface CoverageOptions {
  /**
   * Resolve a test reference to its Salesforce object when the
   * reference itself carries no objectApiName (the host may know it
   * from the test file). Return undefined for "Unassigned".
   */
  objectOf?: (test: TestRef) => string | undefined;
  planId?: string;
}

/**
 * Coverage by object: how many cases target each object, how many of
 * them have actually run, and how many currently pass. A case counts
 * once per object even if several suites reference it.
 */
export function coverageByObject(
  state: TestManagementState,
  options: CoverageOptions = {},
): ObjectCoverage[] {
  const latestByTest = new Map<string, { at: string; status: RunStatus }>();
  for (const run of state.runs) {
    const at = run.finishedAt ?? run.startedAt;
    const current = latestByTest.get(run.testId);
    if (!current || at >= current.at) latestByTest.set(run.testId, { at, status: run.status });
  }
  const byObject = new Map<string, Set<string>>();
  for (const suite of state.suites) {
    if (options.planId && suite.planId !== options.planId) continue;
    for (const test of suite.tests) {
      const object = test.objectApiName?.trim() || options.objectOf?.(test)?.trim() || 'Unassigned';
      let cases = byObject.get(object);
      if (!cases) {
        cases = new Set();
        byObject.set(object, cases);
      }
      cases.add(test.testId);
    }
  }
  return [...byObject.entries()]
    .map(([object, cases]) => {
      let executedCases = 0;
      let passingCases = 0;
      for (const testId of cases) {
        const latest = latestByTest.get(testId);
        if (latest) {
          executedCases += 1;
          if (latest.status === 'passed') passingCases += 1;
        }
      }
      return {
        object,
        testCases: cases.size,
        executedCases,
        passingCases,
        coverageRate: cases.size === 0 ? 0 : executedCases / cases.size,
        passRate: executedCases === 0 ? 0 : passingCases / executedCases,
      };
    })
    .sort((a, b) => a.object.localeCompare(b.object));
}
