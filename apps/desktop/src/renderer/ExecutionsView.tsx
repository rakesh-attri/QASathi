import { useState } from 'react';
import './executions.css';

export interface LiveRun {
  runId: string;
  testName: string;
  totalSteps: number;
  results: RunStepResult[];
  status: 'running' | 'passed' | 'failed' | 'aborted';
  /** Current attempt (1-based) when retries are configured. */
  attempt: number;
  maxAttempts?: number | undefined;
  attempts?: number | undefined;
  flaky?: boolean | undefined;
  error?: string;
}

export interface PausedRun {
  runId: string;
  testName?: string;
  reason: 'error' | 'breakpoint';
  result: RunStepResult;
}

export interface ExecutionsViewProps {
  history: RunRecord[];
  liveRuns: LiveRun[];
  running: boolean;
  pausedRuns: PausedRun[];
  pauseOnError: boolean;
  notice: string;
  onTogglePauseOnError: (value: boolean) => void;
  onDecide: (decision: 'continue' | 'abort', runId: string) => void;
  onAbort: (runId?: string) => void;
  onExport: (runId: string) => void;
  onExportPdf: (runId: string) => void;
}

function statusMark(status: string): string {
  return status === 'passed' ? '✓' : status === 'failed' || status === 'aborted' ? '✕' : '–';
}

export function FlakyBadge({ attempts }: { attempts?: number | undefined }) {
  return (
    <span className="flaky-badge" title="Passed only after a retry; investigate the earlier failure">
      Flaky{attempts ? ` · ${attempts} attempts` : ''}
    </span>
  );
}

function StepResultRows({ results }: { results: RunStepResult[] }) {
  return (
    <ol className="exec-steps">
      {results.map((result, index) => (
        <li key={`${result.path}-${result.stepId}-${index}`} className={`exec-step ${result.status}`}>
          <span className={`exec-mark ${result.status}`}>{statusMark(result.status)}</span>
          <span className="exec-step-label">
            <strong>{result.path}</strong> {result.label}
            {result.explanation && <span className="exec-explanation">{result.explanation}</span>}
            {!result.explanation && result.error && (
              <span className="exec-explanation">{result.error}</span>
            )}
            {result.status === 'failed' && !result.screenshotDataUrl && result.screenshotError && (
              <span className="exec-screenshot-error">
                No screenshot: {result.screenshotError}
              </span>
            )}
          </span>
          {result.screenshotDataUrl && (
            <img
              className="exec-thumb"
              src={result.screenshotDataUrl}
              alt={`Screenshot at step ${result.path}`}
            />
          )}
          <span className="exec-duration">{(result.durationMs / 1000).toFixed(1)}s</span>
        </li>
      ))}
    </ol>
  );
}

export default function ExecutionsView(props: ExecutionsViewProps) {
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined);
  const selected =
    props.history.find((record) => record.id === selectedId) ?? props.history[0];
  const activeCount = props.liveRuns.filter((run) => run.status === 'running').length;

  return (
    <main className="executions">
      <div className="exec-head">
        <div>
          <h1>Executions</h1>
          <p>Live runs, history, and readable failures from the Runner.</p>
        </div>
        <div className="exec-controls">
          <label className="check-row">
            <input
              type="checkbox"
              checked={props.pauseOnError}
              onChange={(e) => props.onTogglePauseOnError(e.target.checked)}
            />
            Pause on error
          </label>
          {props.running && (
            <button className="btn secondary" onClick={() => props.onAbort()}>
              Stop {activeCount > 1 ? `all ${activeCount} runs` : 'run'}
            </button>
          )}
        </div>
      </div>

      {props.notice && <p className="hint metadata" role="status">{props.notice}</p>}

      {props.pausedRuns.map((paused) => (
        <section key={paused.runId} className="exec-paused" role="alert">
          <strong>
            Paused {paused.reason === 'breakpoint' ? 'at a breakpoint' : 'on error'}
            {(paused.testName ?? props.liveRuns.find((run) => run.runId === paused.runId)?.testName) ? ` in ${paused.testName ?? props.liveRuns.find((run) => run.runId === paused.runId)?.testName}` : ''} — step {paused.result.path}:{' '}
            {paused.result.label}
          </strong>
          {paused.result.explanation && <p>{paused.result.explanation}</p>}
          {paused.result.status === 'failed' && !paused.result.screenshotDataUrl && paused.result.screenshotError && (
            <p className="exec-screenshot-error">No screenshot: {paused.result.screenshotError}</p>
          )}
          <div className="exec-paused-actions">
            <button className="btn primary" onClick={() => props.onDecide('continue', paused.runId)}>
              Continue
            </button>
            <button className="btn secondary" onClick={() => props.onDecide('abort', paused.runId)}>
              Abort run
            </button>
          </div>
        </section>
      ))}

      {props.liveRuns.length > 0 && (
        <section className="exec-card">
          <h2>
            {activeCount > 0
              ? `Running now… (${activeCount} parallel ${activeCount === 1 ? 'run' : 'runs'})`
              : 'Latest runs'}
          </h2>
          {props.liveRuns.map((run) => (
            <div key={run.runId} className="exec-live-run">
              <div className="exec-detail-head">
                <strong>
                  {run.testName} — {run.status}
                  {run.attempt > 1 || (run.maxAttempts ?? 1) > 1
                    ? ` · attempt ${run.attempt}${run.maxAttempts ? ` of ${run.maxAttempts}` : ''}`
                    : ''}
                  {run.flaky ? <> <FlakyBadge attempts={run.attempts} /></> : null}
                </strong>
                {run.status === 'running' && (
                  <button
                    className="btn ghost"
                    aria-label={`Stop ${run.testName}`}
                    onClick={() => props.onAbort(run.runId)}
                  >
                    Stop
                  </button>
                )}
              </div>
              {run.error && <p className="hint" role="alert">{run.error}</p>}
              {run.results.length === 0 && run.status === 'running' ? (
                <p className="hint">Waiting for the first step result…</p>
              ) : (
                <StepResultRows results={run.results} />
              )}
            </div>
          ))}
        </section>
      )}

      <section className="exec-card">
        <h2>Run history</h2>
        {props.history.length === 0 ? (
          <p className="hint">
            No runs yet. Connect an org, then press Run test in Studio — or Run all in
            Files — and results will appear here.
          </p>
        ) : (
          <div className="exec-history">
            <ul className="exec-history-list">
              {props.history.map((record) => (
                <li key={record.id}>
                  <button
                    className={selected?.id === record.id ? 'active' : ''}
                    onClick={() => setSelectedId(record.id)}
                  >
                    <span className={`exec-mark ${record.status}`}>{statusMark(record.status)}</span>
                    <span>
                      <strong>{record.testName}</strong>
                      {record.flaky && <> <FlakyBadge attempts={record.attempts} /></>}
                      <small>
                        {new Date(record.startedAt).toLocaleString()} · {record.summary.passed}/
                        {record.summary.total} passed · {(record.durationMs / 1000).toFixed(0)}s
                        {record.attempts && record.attempts > 1
                          ? ` · ${record.attempts} attempts`
                          : ''}
                      </small>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {selected && (
              <div className="exec-detail">
                <div className="exec-detail-head">
                  <strong>
                    {selected.testName} — {selected.status}
                    {selected.flaky ? <> <FlakyBadge attempts={selected.attempts} /></> : null}
                  </strong>
                  <span className="exec-export-actions">
                    <button className="btn secondary" onClick={() => props.onExport(selected.id)}>
                      Export HTML report
                    </button>
                    <button
                      className="btn secondary"
                      title="Save this run report as a PDF file"
                      onClick={() => props.onExportPdf(selected.id)}
                    >
                      Export PDF report
                    </button>
                  </span>
                </div>
                {selected.attempts && selected.attempts > 1 && (
                  <p className="hint">
                    {selected.flaky
                      ? `Flaky: passed on attempt ${selected.attempts} after earlier failure(s) (${(selected.attemptStatuses ?? []).join(', ')}). Investigate the earlier failure.`
                      : `${selected.attempts} attempts (${(selected.attemptStatuses ?? []).join(', ')}).`}
                  </p>
                )}
                {selected.screenshotWarning && <p className="hint">{selected.screenshotWarning}</p>}
                <StepResultRows results={selected.results} />
                {selected.videoFileUrl || selected.videoPath ? (
                  <div className="exec-video">
                    <h3>Run video</h3>
                    <video
                      controls
                      preload="metadata"
                      style={{ maxWidth: '100%' }}
                      src={selected.videoFileUrl}
                    />
                    <p className="hint">
                      Saved at {selected.videoPath}.{' '}
                      {selected.videoFileUrl && (
                        <a href={selected.videoFileUrl} target="_blank" rel="noreferrer">
                          Open video file
                        </a>
                      )}
                    </p>
                  </div>
                ) : selected.videoWarning ? (
                  <p className="hint">
                    {selected.videoWarning}
                    {selected.framesPath ? ` Frames: ${selected.framesPath}` : ''}
                  </p>
                ) : null}
              </div>
            )}
          </div>
        )}
      </section>
    </main>
  );
}
