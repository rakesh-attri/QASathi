import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  analyticsRunsFromState,
  durationStats,
  emptyState,
  flakyTests,
  passRateTrendFromRuns,
  recentRuns,
  type AnalyticsRun,
} from '../src/index.js';

const run = (partial: Partial<AnalyticsRun> & { id: string }): AnalyticsRun => ({
  testId: partial.testName ?? partial.id,
  testName: partial.id,
  status: 'passed',
  startedAt: '2026-12-19T10:00:00.000Z',
  finishedAt: '2026-12-19T10:01:00.000Z',
  source: 'runner',
  ...partial,
});

test('trend from runs: aborted counted in total, not in pass rate', () => {
  const trend = passRateTrendFromRuns([
    run({ id: 'a', status: 'passed' }),
    run({ id: 'b', status: 'failed' }),
    run({ id: 'c', status: 'aborted' }),
    run({ id: 'd', status: 'passed', finishedAt: '2026-12-20T10:01:00.000Z' }),
  ]);
  assert.deepEqual(
    trend.map((b) => [b.bucketStart, b.total, b.passed, b.failed, b.aborted, b.passRate]),
    [
      ['2026-12-19', 3, 1, 1, 1, 0.5],
      ['2026-12-20', 1, 1, 0, 0, 1],
    ],
  );
  assert.deepEqual(passRateTrendFromRuns([]), []);
});

test('flaky tests: mixed verdicts and retry passes, always-failing excluded', () => {
  const flaky = flakyTests([
    run({ id: '1', testName: 'Lead', status: 'passed' }),
    run({ id: '2', testName: 'Lead', status: 'failed', finishedAt: '2026-12-19T11:00:00.000Z' }),
    run({ id: '3', testName: 'Broken', status: 'failed' }),
    run({ id: '4', testName: 'Broken', status: 'failed' }),
    run({ id: '5', testName: 'Retry', status: 'passed', flaky: true, attempts: 2 }),
    run({ id: '6', testName: 'Stable', status: 'passed' }),
  ]);
  assert.deepEqual(flaky.map((f) => f.testName).sort(), ['Lead', 'Retry']);
  const lead = flaky.find((f) => f.testName === 'Lead')!;
  assert.equal(lead.flakiness, 0.5);
  assert.equal(lead.lastStatus, 'failed');
  assert.equal(flaky.find((f) => f.testName === 'Retry')!.flakyRuns, 1);
  assert.deepEqual(flakyTests([]), []);
});

test('duration stats: average, median, p95, slowest; untimed runs ignored', () => {
  const stats = durationStats([
    run({ id: '1', testName: 'Slow', durationMs: 10_000 }),
    run({ id: '2', testName: 'Slow', durationMs: 20_000 }),
    run({ id: '3', testName: 'Fast', durationMs: 1_000 }),
    run({ id: '4', testName: 'Fast', durationMs: 3_000 }),
    run({ id: '5', testName: 'Untimed' }),
  ]);
  assert.equal(stats.count, 4);
  assert.equal(stats.averageMs, 8_500);
  assert.equal(stats.medianMs, 3_000);
  assert.equal(stats.p95Ms, 20_000);
  assert.equal(stats.maxMs, 20_000);
  assert.deepEqual(stats.slowest.map((s) => s.testName), ['Slow', 'Fast']);
  assert.equal(stats.slowest[0]!.averageMs, 15_000);
  assert.deepEqual(durationStats([]), {
    count: 0, averageMs: 0, medianMs: 0, p95Ms: 0, maxMs: 0, slowest: [],
  });
});

test('recent runs are newest first and limited', () => {
  const recent = recentRuns([
    run({ id: 'old', finishedAt: '2026-12-18T10:00:00.000Z' }),
    run({ id: 'new', finishedAt: '2026-12-20T10:00:00.000Z' }),
    run({ id: 'mid', finishedAt: '2026-12-19T10:00:00.000Z' }),
  ], 2);
  assert.deepEqual(recent.map((r) => r.id), ['new', 'mid']);
});

test('analytics runs from state resolve test names', () => {
  const state = emptyState();
  state.items.push({
    id: 'item-1', cycleId: 'cycle-1', testId: 'lead', testName: 'Create Lead',
    status: 'passed', updatedAt: '2026-12-19T10:00:00.000Z',
  });
  state.runs.push({
    id: 'run-1', cycleItemId: 'item-1', testId: 'lead', status: 'passed',
    startedAt: '2026-12-19T10:00:00.000Z', durationMs: 5_000,
  });
  const runs = analyticsRunsFromState(state);
  assert.equal(runs[0]!.testName, 'Create Lead');
  assert.equal(runs[0]!.source, 'test-management');
  assert.equal(runs[0]!.durationMs, 5_000);
});
