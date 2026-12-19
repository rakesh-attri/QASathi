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
  /** 0..1 share of executed runs that passed; 0 when none executed. */
  passRate: number;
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
  const bucket = options.bucket ?? 'day';
  const itemCycle = new Map(state.items.map((i) => [i.id, i.cycleId]));
  const cyclePlan = new Map(state.cycles.map((c) => [c.id, c.planId]));
  const buckets = new Map<string, TrendBucket>();
  for (const run of state.runs) {
    if (options.planId) {
      const cycleId = itemCycle.get(run.cycleItemId);
      if (!cycleId || cyclePlan.get(cycleId) !== options.planId) continue;
    }
    const at = run.finishedAt ?? run.startedAt;
    if (options.from && at < options.from) continue;
    if (options.to && at > options.to) continue;
    const when = new Date(at);
    if (Number.isNaN(when.getTime())) continue;
    const key = bucketStartOf(when, bucket);
    let entry = buckets.get(key);
    if (!entry) {
      entry = { bucketStart: key, total: 0, passed: 0, failed: 0, blocked: 0, skipped: 0, passRate: 0 };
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
