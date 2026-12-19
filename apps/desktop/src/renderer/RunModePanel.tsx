import './run-mode.css';

export type RunMode = 'run' | 'debug' | 'builder';

export interface RunModePanelProps {
  mode: RunMode;
  onModeChange: (mode: RunMode) => void;
  /** True while a normal run, debug session, or multi-org run is active. */
  busy: boolean;
  debugState: DebugSessionState | null;
  debugBusy: boolean;
  onDebugAction: (
    action: 'stepForward' | 'stepBack' | 'pause' | 'resume' | 'abort',
  ) => void;
  personas: PersonaSummary[];
  selectedPersonaIds: string[];
  onTogglePersona: (id: string, selected: boolean) => void;
  multiOrgBusy: boolean;
  multiOrgResult: MultiOrgRunResult | null;
  /** Why "Run across connections" cannot run yet, or null when it can. */
  multiOrgHint: string | null;
  onRunAcrossConnections: () => void;
}

const MODES: Array<{ id: RunMode; label: string; hint: string }> = [
  { id: 'run', label: 'Run', hint: 'Run the whole test without pausing' },
  { id: 'debug', label: 'Debug', hint: 'Pause before each step and step through the test' },
  { id: 'builder', label: 'Builder', hint: 'Step through with a screenshot after every step' },
];

const PAUSE_REASON_TEXT: Record<string, string> = {
  step: 'Paused before the next step',
  breakpoint: 'Paused at a breakpoint',
  error: 'Paused after an error',
};

export default function RunModePanel(props: RunModePanelProps) {
  const state = props.debugState;
  const active = state !== null && (state.status === 'running' || state.status === 'paused');
  const paused = state?.status === 'paused';
  const runningSession = state?.status === 'running';

  const noSessionHint = state?.status === 'finished'
    ? 'This session has finished. Start a new Debug or Builder session to step again.'
    : 'Start a Debug or Builder session first (choose the mode above, then press the start button).';
  const controlHint = (action: string): string => {
    if (props.debugBusy) return 'Working on the last debug action…';
    if (!active) return noSessionHint;
    if (action === 'stepForward' || action === 'stepBack') {
      return paused
        ? action === 'stepForward'
          ? 'Run the current step, then pause before the next one'
          : 'Go back one step (replays the test up to the previous step)'
        : 'Pause the session first, then step forward or back';
    }
    if (action === 'pause') {
      return runningSession ? 'Pause before the next step' : 'The session is already paused';
    }
    if (action === 'resume') {
      return paused ? 'Continue running until the next breakpoint or the end' : 'The session is not paused';
    }
    return 'Abort this session';
  };
  const controlDisabled = (action: string): boolean => {
    if (props.debugBusy || !active) return true;
    if (action === 'stepForward' || action === 'stepBack' || action === 'resume') return !paused;
    if (action === 'pause') return !runningSession;
    return false; // abort: any active session
  };

  const signedInPersonas = props.personas.filter((p) => p.tokenStored !== 'none');

  return (
    <section className="run-mode-panel" aria-label="Run mode and debug controls">
      <div className="run-mode-row">
        <span className="run-mode-label">Mode</span>
        <div className="run-mode-selector" role="group" aria-label="Run mode">
          {MODES.map((entry) => (
            <button
              key={entry.id}
              type="button"
              className={props.mode === entry.id ? 'active' : ''}
              aria-pressed={props.mode === entry.id}
              disabled={props.busy && props.mode !== entry.id}
              title={
                props.busy && props.mode !== entry.id
                  ? 'Finish or abort the current run before changing mode'
                  : entry.hint
              }
              onClick={() => props.onModeChange(entry.id)}
            >
              {entry.label}
            </button>
          ))}
        </div>
      </div>
      <p className="hint run-mode-hint">
        {MODES.find((entry) => entry.id === props.mode)?.hint}. Set a breakpoint on any
        step in Step Settings to pause there.
      </p>

      <div className="debug-controls" role="group" aria-label="Debug controls">
        <button
          type="button" className="btn secondary"
          disabled={controlDisabled('stepBack')} title={controlHint('stepBack')}
          onClick={() => props.onDebugAction('stepBack')}
        >
          Step back
        </button>
        <button
          type="button" className="btn secondary"
          disabled={controlDisabled('stepForward')} title={controlHint('stepForward')}
          onClick={() => props.onDebugAction('stepForward')}
        >
          Step forward
        </button>
        <button
          type="button" className="btn secondary"
          disabled={controlDisabled('pause')} title={controlHint('pause')}
          onClick={() => props.onDebugAction('pause')}
        >
          Pause
        </button>
        <button
          type="button" className="btn secondary"
          disabled={controlDisabled('resume')} title={controlHint('resume')}
          onClick={() => props.onDebugAction('resume')}
        >
          Resume
        </button>
        <button
          type="button" className="btn secondary"
          disabled={controlDisabled('abort')} title={controlHint('abort')}
          onClick={() => props.onDebugAction('abort')}
        >
          Abort
        </button>
      </div>

      {state ? (
        <div className="debug-state" role="status">
          <strong>
            {state.mode === 'builder' ? 'Builder' : 'Debug'} session: {state.status}
            {state.pauseReason ? ` — ${PAUSE_REASON_TEXT[state.pauseReason] ?? state.pauseReason}` : ''}
          </strong>
          {state.currentStep ? (
            <span>
              Current step {state.currentStep.path}: {state.currentStep.label}
              {' '}({state.currentStep.type})
            </span>
          ) : (
            <span>
              {state.status === 'finished'
                ? `Finished: ${state.results.filter((r) => r.status === 'passed').length}/${state.results.length} steps passed.`
                : 'Waiting for the first step…'}
            </span>
          )}
          {state.lastResult && (
            <span>
              Last step {state.lastResult.path} {state.lastResult.status}
              {state.lastResult.error ? `: ${state.lastResult.error}` : ''}
              {state.lastResult.status === 'failed' && !state.lastResult.screenshotDataUrl && state.lastResult.screenshotError
                ? ` No screenshot: ${state.lastResult.screenshotError}`
                : ''}
            </span>
          )}
          {state.replayWarning && <span>{state.replayWarning}</span>}
          {state.error && <span role="alert">{state.error}</span>}
        </div>
      ) : (
        <p className="hint">No debug session yet. Choose Debug or Builder, then start it from the header.</p>
      )}

      <div className="multi-org">
        <strong>Run across connections</strong>
        {props.personas.length === 0 ? (
          <p className="hint">
            No personas yet. Connect two or more orgs in Connections, then pick them here
            to run this test against each one.
          </p>
        ) : (
          <>
            <p className="hint">Pick at least two signed-in personas ({props.selectedPersonaIds.length} selected).</p>
            <ul className="multi-org-personas">
              {props.personas.map((persona) => {
                const signedIn = persona.tokenStored !== 'none';
                return (
                  <li key={persona.id}>
                    <label
                      className="check-row"
                      title={signedIn
                        ? `Run against ${persona.instanceUrl ?? persona.environment}`
                        : 'This persona is not signed in. Connect it in Connections first.'}
                    >
                      <input
                        type="checkbox"
                        aria-label={`Run across connections: ${persona.name}`}
                        checked={props.selectedPersonaIds.includes(persona.id)}
                        disabled={!signedIn || props.multiOrgBusy}
                        onChange={(e) => props.onTogglePersona(persona.id, e.target.checked)}
                      />
                      {persona.name}
                      <span className="multi-org-env">
                        {persona.instanceUrl ?? persona.environment}
                        {signedIn ? '' : ' · not signed in'}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
            {signedInPersonas.length < 2 && (
              <p className="hint">A multi-org run needs at least two signed-in personas.</p>
            )}
          </>
        )}
        <button
          type="button"
          className="btn secondary"
          disabled={props.multiOrgHint !== null || props.multiOrgBusy}
          title={props.multiOrgBusy
            ? 'The multi-org run is in progress'
            : props.multiOrgHint ?? 'Run this test against every selected connection'}
          onClick={props.onRunAcrossConnections}
        >
          {props.multiOrgBusy ? 'Running across connections…' : 'Run across connections'}
        </button>
        {props.multiOrgResult && (
          <div className="multi-org-results" role="status">
            <strong>
              {props.multiOrgResult.testName}: {props.multiOrgResult.status} —{' '}
              {props.multiOrgResult.summary.passed}/{props.multiOrgResult.summary.executed} connections passed
              {' '}({props.multiOrgResult.summary.steps.passed}/{props.multiOrgResult.summary.steps.total} steps)
            </strong>
            <ul>
              {props.multiOrgResult.results.map((entry) => (
                <li key={entry.personaId ?? entry.connection}>
                  <span className={`exec-mark ${entry.record.status}`}>
                    {entry.record.status === 'passed' ? '✓' : '✕'}
                  </span>{' '}
                  {entry.connection}: {entry.record.status} ·{' '}
                  {entry.record.summary.passed}/{entry.record.summary.total} steps passed
                  {entry.instanceUrl ? ` · ${entry.instanceUrl}` : ''}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}
