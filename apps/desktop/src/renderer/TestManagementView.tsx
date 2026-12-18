import { useEffect, useMemo, useRef, useState } from 'react';
import {
  TestManagementService,
  dashboard,
  demoState,
  emptyState,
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

/**
 * Test Management: plans, suites, cycles, defects and dashboards,
 * entirely in-app. State persists through the main-process JSON store
 * over IPC; demo data only appears behind ORGSAATHI_DEMO_TM=1.
 */
export default function TestManagementView({ demo }: { demo: boolean }) {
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
