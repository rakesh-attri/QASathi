import { useEffect, useMemo, useRef, useState } from 'react';
import {
  TestManagementService,
  analyticsRunsFromState,
  coverageByObject,
  dashboard,
  demoState,
  durationStats,
  emptyState,
  flakyTests,
  passRateTrendFromRuns,
  recentRuns,
  type AnalyticsRun,
  type CycleItemStatus,
  type DefectSeverity,
  type Suite,
  type TestManagementState,
} from '@orgsaathi/test-management';
import './test-management.css';

const STATUS_LABEL: Record<CycleItemStatus, string> = {
  'not-run': 'Not run',
  running: 'Running',
  passed: 'Passed',
  failed: 'Failed',
  blocked: 'Blocked',
  skipped: 'Skipped',
};

function Donut({ rate, label }: { rate: number; label: string }) {
  const radius = 34;
  const circumference = 2 * Math.PI * radius;
  return (
    <div className="tm-donut" role="img" aria-label={`${label} ${Math.round(rate * 100)} percent`}>
      <svg width="88" height="88" viewBox="0 0 88 88">
        <circle cx="44" cy="44" r={radius} className="tm-donut-track" />
        <circle
          cx="44"
          cy="44"
          r={radius}
          className="tm-donut-value"
          strokeDasharray={`${rate * circumference} ${circumference}`}
          transform="rotate(-90 44 44)"
        />
      </svg>
      <div className="tm-donut-centre">
        <strong>{Math.round(rate * 100)}%</strong>
        <span>{label}</span>
      </div>
    </div>
  );
}

function SuiteTree({ suites, parentId, depth }: { suites: Suite[]; parentId?: string; depth: number }) {
  const rows = suites.filter((s) => s.parentSuiteId === parentId);
  if (rows.length === 0) return null;
  return (
    <ul className="tm-suite-tree" style={{ marginLeft: depth * 16 }}>
      {rows.map((suite) => (
        <li key={suite.id}>
          <div className="tm-suite-row">
            <strong>{suite.name}</strong>
            <span className="tm-muted">{suite.tests.length} tests</span>
          </div>
          <ul className="tm-suite-tests">
            {suite.tests.map((test) => (
              <li key={test.testId}>{test.name}</li>
            ))}
          </ul>
          <SuiteTree suites={suites} parentId={suite.id} depth={depth + 1} />
        </li>
      ))}
    </ul>
  );
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60_000)} m ${Math.round((ms % 60_000) / 1000)} s`;
}

/**
 * Dashboard analytics from actual executions: runs recorded against
 * cycles plus the Runner history of this project. Nothing is
 * estimated — with no executions the section explains how to get
 * real data instead of showing invented numbers.
 */
function AnalyticsSection({
  state,
  history,
  onOpenExecutions,
  onRefreshHistory,
}: {
  state: TestManagementState;
  history: RunRecord[];
  onOpenExecutions?: () => void;
  onRefreshHistory?: () => Promise<string | null>;
}) {
  const [bucket, setBucket] = useState<'day' | 'week'>('day');
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState('');

  const runs = useMemo<AnalyticsRun[]>(() => {
    const seen = new Set<string>();
    const merged: AnalyticsRun[] = [];
    for (const run of analyticsRunsFromState(state)) {
      seen.add(run.id);
      merged.push(run);
    }
    for (const record of history) {
      if (seen.has(record.id)) continue;
      merged.push({
        id: record.id,
        testId: record.testName,
        testName: record.testName,
        status: record.status,
        startedAt: record.startedAt,
        finishedAt: record.finishedAt,
        durationMs: record.durationMs,
        ...(record.flaky ? { flaky: true } : {}),
        ...(record.attempts ? { attempts: record.attempts } : {}),
        source: 'runner',
      });
    }
    return merged;
  }, [state, history]);

  const trend = useMemo(() => passRateTrendFromRuns(runs, { bucket }), [runs, bucket]);
  const flaky = useMemo(() => flakyTests(runs), [runs]);
  const durations = useMemo(() => durationStats(runs), [runs]);
  const recent = useMemo(() => recentRuns(runs, 8), [runs]);
  const coverage = useMemo(() => coverageByObject(state), [state]);
  const hasRuns = runs.length > 0;

  const refresh = async () => {
    if (!onRefreshHistory) return;
    setRefreshing(true);
    setRefreshError('');
    const error = await onRefreshHistory();
    setRefreshing(false);
    if (error) setRefreshError(error);
  };

  return (
    <section className="tm-analytics" aria-label="Run analytics">
      <div className="tm-analytics-head">
        <div>
          <h2>Run analytics</h2>
          <p className="tm-muted">
            {hasRuns
              ? `From ${runs.length} actual execution${runs.length === 1 ? '' : 's'} in this project (Runner history and recorded cycle runs).`
              : 'Pass-rate trend, flaky tests, durations and recent runs from actual executions.'}
          </p>
        </div>
        <div className="tm-analytics-controls">
          <div className="tm-bucket-toggle" role="group" aria-label="Trend bucket">
            {(['day', 'week'] as const).map((option) => (
              <button
                key={option}
                className={bucket === option ? 'active' : ''}
                disabled={!hasRuns}
                title={
                  hasRuns
                    ? `Group the pass-rate trend by ${option}`
                    : 'Run a test first; the trend appears from real executions.'
                }
                onClick={() => setBucket(option)}
              >
                By {option}
              </button>
            ))}
          </div>
          <button
            className="btn secondary"
            disabled={!onRefreshHistory || refreshing}
            title={
              onRefreshHistory
                ? 'Re-read the Runner history for this project'
                : 'Runner history refresh is unavailable in this view.'
            }
            onClick={() => void refresh()}
          >
            {refreshing ? 'Refreshing…' : 'Refresh run history'}
          </button>
        </div>
      </div>
      {refreshError && <p className="tm-notice" role="alert">{refreshError}</p>}

      {!hasRuns ? (
        <div className="tm-empty tm-analytics-empty">
          <h3>No run history yet</h3>
          <p>
            Analytics come from actual executions, so there is nothing to show until a test runs.
            Connect an org and press <strong>Run test</strong> in Studio, or record cycle results
            here — pass-rate trend, flaky tests, durations and recent runs will appear from that
            real history.
          </p>
          {onOpenExecutions && (
            <button className="btn secondary" onClick={onOpenExecutions}>
              Open Executions
            </button>
          )}
        </div>
      ) : (
        <div className="tm-analytics-grid">
          <article className="tm-panel" aria-label="Pass rate trend">
            <h3>Pass rate trend (by {bucket})</h3>
            <ul className="tm-trend">
              {trend.map((entry) => (
                <li key={entry.bucketStart}>
                  <span className="tm-trend-date">{entry.bucketStart}</span>
                  <span className="tm-trend-bar" aria-hidden="true">
                    <span style={{ width: `${entry.passRate * 100}%` }} />
                  </span>
                  <span>
                    {Math.round(entry.passRate * 100)}% pass · {entry.passed}/{entry.total} passed
                    {entry.failed > 0 ? ` · ${entry.failed} failed` : ''}
                    {entry.aborted > 0 ? ` · ${entry.aborted} aborted` : ''}
                  </span>
                </li>
              ))}
            </ul>
          </article>

          <article className="tm-panel" aria-label="Flaky tests">
            <h3>Flaky tests</h3>
            {flaky.length === 0 ? (
              <p className="tm-muted">
                No flaky tests in this history: every test gives a stable verdict so far.
              </p>
            ) : (
              <ul className="tm-analytics-list">
                {flaky.map((entry) => (
                  <li key={entry.testId}>
                    <strong>{entry.testName}</strong>
                    <span className="tm-muted">
                      {entry.passed} passed · {entry.failed} failed
                      {entry.aborted > 0 ? ` · ${entry.aborted} aborted` : ''}
                      {entry.flakyRuns > 0
                        ? ` · passed after retry ${entry.flakyRuns} time${entry.flakyRuns === 1 ? '' : 's'}`
                        : ''}
                      {' '}· last run {entry.lastStatus}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </article>

          <article className="tm-panel" aria-label="Run durations">
            <h3>Durations</h3>
            {durations.count === 0 ? (
              <p className="tm-muted">No run in this history recorded a duration.</p>
            ) : (
              <>
                <p>
                  Average {formatDuration(durations.averageMs)} · median{' '}
                  {formatDuration(durations.medianMs)} · p95 {formatDuration(durations.p95Ms)} ·
                  slowest run {formatDuration(durations.maxMs)} ({durations.count} timed runs)
                </p>
                <ul className="tm-analytics-list">
                  {durations.slowest.map((entry) => (
                    <li key={entry.testId}>
                      <strong>{entry.testName}</strong>
                      <span className="tm-muted">
                        averages {formatDuration(entry.averageMs)} over {entry.runs} run
                        {entry.runs === 1 ? '' : 's'} · max {formatDuration(entry.maxMs)}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </article>

          <article className="tm-panel" aria-label="Recent runs">
            <h3>Recent runs</h3>
            <ul className="tm-analytics-list">
              {recent.map((run) => (
                <li key={`${run.source}-${run.id}`}>
                  <strong>{run.testName}</strong>
                  <span className={`tm-run-status tm-run-${run.status}`}>{run.status}</span>
                  {run.flaky && <span className="tm-run-flaky">Flaky</span>}
                  <span className="tm-muted">
                    {new Date(run.finishedAt ?? run.startedAt).toLocaleString()}
                    {run.durationMs !== undefined ? ` · ${formatDuration(run.durationMs)}` : ''}
                    {run.attempts && run.attempts > 1 ? ` · ${run.attempts} attempts` : ''}
                    {' '}· {run.source === 'runner' ? 'Runner' : 'Cycle'}
                  </span>
                </li>
              ))}
            </ul>
          </article>

          {coverage.length > 0 && (
            <article className="tm-panel" aria-label="Coverage by object">
              <h3>Coverage by object</h3>
              <ul className="tm-analytics-list">
                {coverage.map((entry) => (
                  <li key={entry.object}>
                    <strong>{entry.object}</strong>
                    <span className="tm-muted">
                      {entry.executedCases}/{entry.testCases} cases executed (
                      {Math.round(entry.coverageRate * 100)}%) · {entry.passingCases} currently
                      passing
                    </span>
                  </li>
                ))}
              </ul>
            </article>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * Test Management: plans, suites, cycles, defects and dashboards,
 * entirely in-app. State persists through the main-process JSON store
 * over IPC; demo data only appears behind ORGSAATHI_DEMO_TM=1.
 */
export default function TestManagementView({
  demo,
  history = [],
  onOpenExecutions,
  onRefreshHistory,
}: {
  demo: boolean;
  /** Runner history for the open project, for dashboard analytics. */
  history?: RunRecord[];
  onOpenExecutions?: () => void;
  onRefreshHistory?: () => Promise<string | null>;
}) {
  const serviceRef = useRef<TestManagementService | null>(null);
  if (!serviceRef.current) {
    serviceRef.current = new TestManagementService(demo ? demoState() : emptyState());
  }
  const service = serviceRef.current;
  const [, setRevision] = useState(0);
  const [loaded, setLoaded] = useState(demo);
  const [notice, setNotice] = useState('');
  const [planId, setPlanId] = useState<string | undefined>(() => service.state.plans[0]?.id);
  const [cycleId, setCycleId] = useState<string | undefined>(() => service.state.cycles[0]?.id);
  const [defectTitle, setDefectTitle] = useState('');
  const [defectSeverity, setDefectSeverity] = useState<DefectSeverity>('major');

  useEffect(() => {
    if (demo || !window.orgsaathi?.testManagementLoad) {
      setLoaded(true);
      return;
    }
    let cancelled = false;
    void window.orgsaathi.testManagementLoad().then((result) => {
      if (cancelled) return;
      if (result.ok) {
        serviceRef.current = new TestManagementService(result.value as TestManagementState);
        setPlanId(serviceRef.current.state.plans[0]?.id);
        setCycleId(serviceRef.current.state.cycles[0]?.id);
        setRevision((r) => r + 1);
      } else {
        setNotice(result.error);
      }
      setLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, [demo]);

  const mutate = (change: () => void) => {
    try {
      change();
      setNotice('');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Something went wrong.');
    }
    setRevision((r) => r + 1);
    if (!demo && window.orgsaathi?.testManagementSave) {
      void window.orgsaathi.testManagementSave(service.state).then((result) => {
        if (!result.ok) setNotice(result.error);
      });
    }
  };

  const state = service.state;
  const summary = useMemo(() => dashboard(state, planId), [state, planId, loaded]);
  const plan = state.plans.find((p) => p.id === planId) ?? state.plans[0];
  const suites = plan ? state.suites.filter((s) => s.planId === plan.id) : [];
  const cycles = plan ? state.cycles.filter((c) => c.planId === plan.id) : [];
  const cycle = cycles.find((c) => c.id === cycleId) ?? cycles[0];
  const items = cycle ? state.items.filter((i) => i.cycleId === cycle.id) : [];
  const progress = summary.cycles.find((c) => c.cycleId === cycle?.id);

  if (!loaded) return <main className="tm-view"><p className="tm-muted">Loading Test Management…</p></main>;

  return (
    <main className="tm-view" aria-label="Test Management">
      <div className="tm-head">
        <div>
          <h1>Test Management</h1>
          <p>Plans, suites, cycles and defects — inside OrgSaathi, nothing installed in your org.</p>
        </div>
        {demo && <span className="tm-demo-pill">Demo data</span>}
      </div>
      {notice && <p className="tm-notice" role="alert">{notice}</p>}

      <section className="tm-cards" aria-label="Dashboard">
        <article className="tm-card tm-card-donut">
          <Donut rate={summary.passRate} label="pass rate" />
          <div>
            <h2>Pass rate</h2>
            <p>{summary.passedItems} passed of {summary.executedItems} executed</p>
            <p className="tm-muted">{summary.failedItems} failed · {summary.blockedItems} blocked · {summary.notRunItems} not run</p>
          </div>
        </article>
        <article className="tm-card">
          <h2>Cycle progress</h2>
          <strong className="tm-big">{progress ? `${progress.executed}/${progress.total}` : '—'}</strong>
          <div className="tm-bar"><span style={{ width: `${(progress?.progress ?? 0) * 100}%` }} /></div>
          <p className="tm-muted">{cycle ? cycle.name : 'No cycle yet'}</p>
        </article>
        <article className="tm-card">
          <h2>Open defects</h2>
          <strong className="tm-big">{summary.openDefects}</strong>
          <p className="tm-muted">
            {summary.defectsBySeverity.critical} critical · {summary.defectsBySeverity.major} major ·{' '}
            {summary.defectsBySeverity.minor} minor
          </p>
        </article>
        <article className="tm-card">
          <h2>Plans</h2>
          <strong className="tm-big">{summary.activePlanCount} active</strong>
          <p className="tm-muted">
            {summary.planCount} {summary.planCount === 1 ? 'plan' : 'plans'} · {summary.cycleCount}{' '}
            {summary.cycleCount === 1 ? 'cycle' : 'cycles'}
          </p>
        </article>
      </section>

      <AnalyticsSection
        state={state}
        history={history}
        {...(onOpenExecutions ? { onOpenExecutions } : {})}
        {...(onRefreshHistory ? { onRefreshHistory } : {})}
      />

      {state.plans.length === 0 ? (
        <section className="tm-empty">
          <h2>No test plans yet</h2>
          <p>Create a plan to group suites, run cycles against an environment, and track defects.</p>
          <button
            className="btn primary"
            onClick={() =>
              mutate(() => {
                const created = service.createPlan({ name: 'New Test Plan', environment: 'Sandbox' });
                setPlanId(created.id);
              })
            }
          >
            Create test plan
          </button>
        </section>
      ) : (
        <div className="tm-columns">
          <section className="tm-panel" aria-label="Plans and suites">
            <h2>Plans</h2>
            {state.plans.map((p) => (
              <button
                key={p.id}
                className={`tm-plan-row ${plan?.id === p.id ? 'selected' : ''}`}
                onClick={() => {
                  setPlanId(p.id);
                  setCycleId(state.cycles.find((c) => c.planId === p.id)?.id);
                }}
              >
                <span>{p.name}</span>
                <span className={`tm-status tm-status-${p.status}`}>{p.status}</span>
              </button>
            ))}
            <h2 className="tm-panel-sub">Suites</h2>
            {suites.length === 0 ? (
              <p className="tm-muted">No suites in this plan yet.</p>
            ) : (
              <SuiteTree suites={suites} depth={0} />
            )}
          </section>

          <section className="tm-panel tm-panel-wide" aria-label="Cycle board">
            <div className="tm-panel-head">
              <h2>Cycle board</h2>
              <select
                value={cycle?.id ?? ''}
                onChange={(e) => setCycleId(e.target.value)}
                aria-label="Select cycle"
              >
                {cycles.map((c) => (
                  <option key={c.id} value={c.id}>{c.name} ({c.status})</option>
                ))}
              </select>
            </div>
            {items.length === 0 ? (
              <p className="tm-muted">No cycle items. Add tests to a suite, then start a cycle.</p>
            ) : (
              <table className="tm-table">
                <thead>
                  <tr><th>Test</th><th>Assignee</th><th>Status</th></tr>
                </thead>
                <tbody>
                  {items.map((item) => (
                    <tr key={item.id}>
                      <td>{item.testName}</td>
                      <td className="tm-muted">{item.assignee ?? 'Unassigned'}</td>
                      <td>
                        <select
                          className={`tm-item-status tm-item-${item.status}`}
                          value={item.status}
                          aria-label={`Status for ${item.testName}`}
                          onChange={(e) =>
                            mutate(() =>
                              service.setItemStatus(item.id, e.target.value as CycleItemStatus),
                            )
                          }
                        >
                          {(Object.keys(STATUS_LABEL) as CycleItemStatus[]).map((status) => (
                            <option key={status} value={status}>{STATUS_LABEL[status]}</option>
                          ))}
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          <section className="tm-panel" aria-label="Defects">
            <h2>Defects</h2>
            {state.defects.length === 0 && <p className="tm-muted">No defects recorded.</p>}
            {state.defects.map((defect) => (
              <div key={defect.id} className="tm-defect-row">
                <div>
                  <strong>{defect.title}</strong>
                  <span className="tm-muted">{defect.severity} · {defect.status}</span>
                </div>
                <span className={`tm-severity tm-severity-${defect.severity}`}>{defect.severity}</span>
              </div>
            ))}
            <form
              className="tm-defect-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (!defectTitle.trim()) return;
                mutate(() => service.createDefect({ title: defectTitle, severity: defectSeverity }));
                setDefectTitle('');
              }}
            >
              <h3>Raise defect</h3>
              <input
                value={defectTitle}
                onChange={(e) => setDefectTitle(e.target.value)}
                placeholder="What went wrong?"
                aria-label="Defect title"
              />
              <div className="tm-defect-form-row">
                <select
                  value={defectSeverity}
                  onChange={(e) => setDefectSeverity(e.target.value as DefectSeverity)}
                  aria-label="Defect severity"
                >
                  <option value="critical">Critical</option>
                  <option value="major">Major</option>
                  <option value="minor">Minor</option>
                  <option value="trivial">Trivial</option>
                </select>
                <button className="btn primary" type="submit">Add defect</button>
              </div>
            </form>
          </section>
        </div>
      )}
    </main>
  );
}
