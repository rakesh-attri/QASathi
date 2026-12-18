import { useState } from 'react';
import './executions.css';

export interface ExecutionsViewProps {
  history: RunRecord[];
  liveResults: RunStepResult[];
  running: boolean;
  paused: { reason: 'error' | 'breakpoint'; result: RunStepResult } | null;
  pauseOnError: boolean;
  notice: string;
  onTogglePauseOnError: (value: boolean) => void;
  onDecide: (decision: 'continue' | 'abort') => void;
  onAbort: () => void;
  onExport: (runId: string) => void;
}

function statusMark(status: string): string {
  return status === 'passed' ? '✓' : status === 'failed' ? '✕' : '–';
}

function StepResultRows({ results }: { results: RunStepResult[] }) {
  return (
    <ol className="exec-steps">
      {results.map((result) => (
        <li key={`${result.path}-${result.stepId}`} className={`exec-step ${result.status}`}>
          <span className={`exec-mark ${result.status}`}>{statusMark(result.status)}</span>
          <span className="exec-step-label">
            <strong>{result.path}</strong> {result.label}
            {result.explanation && <span className="exec-explanation">{result.explanation}</span>}
            {!result.explanation && result.error && (
              <span className="exec-explanation">{result.error}</span>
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
            <button className="btn secondary" onClick={props.onAbort}>
              Stop run
            </button>
          )}
        </div>
      </div>

      {props.notice && <p className="hint metadata">{props.notice}</p>}

      {props.paused && (
        <section className="exec-paused" role="alert">
          <strong>
            Paused {props.paused.reason === 'breakpoint' ? 'at a breakpoint' : 'on error'} — step{' '}
            {props.paused.result.path}: {props.paused.result.label}
          </strong>
          {props.paused.result.explanation && <p>{props.paused.result.explanation}</p>}
          <div className="exec-paused-actions">
            <button className="btn primary" onClick={() => props.onDecide('continue')}>
              Continue
            </button>
            <button className="btn secondary" onClick={() => props.onDecide('abort')}>
              Abort run
            </button>
          </div>
        </section>
      )}

      {(props.running || props.liveResults.length > 0) && (
        <section className="exec-card">
          <h2>{props.running ? 'Running now…' : 'Latest run'}</h2>
          <StepResultRows results={props.liveResults} />
        </section>
      )}

      <section className="exec-card">
        <h2>Run history</h2>
        {props.history.length === 0 ? (
          <p className="hint">
            No runs yet. Connect an org, then press Run test in Studio — results will appear here.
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
                      <small>
                        {new Date(record.startedAt).toLocaleString()} · {record.summary.passed}/
                        {record.summary.total} passed · {(record.durationMs / 1000).toFixed(0)}s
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
                  </strong>
                  <button className="btn secondary" onClick={() => props.onExport(selected.id)}>
                    Export HTML report
                  </button>
                </div>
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
                  <p className="hint">{selected.videoWarning}</p>
                ) : null}
              </div>
            )}
          </div>
        )}
      </section>
    </main>
  );
}
