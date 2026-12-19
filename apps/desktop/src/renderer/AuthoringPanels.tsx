import { useState } from 'react';
import {
  VARIABLE_NAME,
  validateTestReference,
  type ValidationContext,
  type VariableUse,
} from './authoring';
import {
  CUSTOM_APP_VALUE,
  SALESFORCE_APPS,
  validateSalesforceApp,
} from './salesforce-apps';

/** Extra test-file authoring fields Studio stores alongside the steps. */
export interface CallableParameter {
  name: string;
  defaultValue?: string | undefined;
}
export interface TestExtras {
  setupTest?: string | undefined;
  teardownTest?: string | undefined;
  callable?: { inputs: CallableParameter[]; outputs: string[] };
}

/**
 * Variables panel: test variables (create / edit / delete), every
 * variable the steps use or define, and the active Environment
 * Profile's variables. Insert drops {Name} into the selected step.
 */
export function VariablesPanel({ testVariables, uses, profileName, profileVariables, hasSelectedStep, onChange, onInsert, onOpenSettings }: {
  testVariables: Record<string, unknown>;
  uses: VariableUse[];
  profileName: string | null;
  profileVariables: Record<string, string>;
  hasSelectedStep: boolean;
  onChange: (variables: Record<string, unknown>) => void;
  onInsert: (name: string) => void;
  onOpenSettings: () => void;
}) {
  const [rows, setRows] = useState<[string, string][]>(() =>
    Object.entries(testVariables).map(([k, v]) => [k, v === null || v === undefined ? '' : String(v)]),
  );
  const emit = (next: [string, string][]) => {
    setRows(next);
    const out: Record<string, unknown> = {};
    for (const [k, v] of next) if (k.trim()) out[k.trim()] = v;
    onChange(out);
  };
  const names = rows.map(([k]) => k.trim()).filter(Boolean);
  const duplicate = names.find((n, i) => names.indexOf(n) !== i);
  const invalid = names.find((n) => !VARIABLE_NAME.test(n));

  return (
    <section className="editor-card variables-panel">
      <h2>Variables</h2>
      <p className="hint">
        Test variables are saved in this test file and available to every step as {'{Name}'}.
        Environment Profile variables and step outputs add more at run time.
      </p>

      <h3>Test variables</h3>
      {rows.length === 0 && <p className="hint">No test variables yet. Add one below.</p>}
      {rows.map(([name, value], i) => (
        <div key={i} className="row-editor-row">
          <input
            aria-label={`Variable name ${i + 1}`}
            value={name}
            placeholder="Variable name, for example LeadStatus"
            onChange={(e) => emit(rows.map((r, j) => (j === i ? [e.target.value, r[1]] : r)))}
          />
          <input
            aria-label={`Variable value ${i + 1}`}
            value={value}
            placeholder="Initial value"
            onChange={(e) => emit(rows.map((r, j) => (j === i ? [r[0], e.target.value] : r)))}
          />
          <button
            className="btn secondary"
            disabled={!hasSelectedStep || !VARIABLE_NAME.test(name.trim())}
            title={
              !hasSelectedStep
                ? 'Select a step first, then insert the variable into it'
                : `Insert {${name.trim()}} into the selected step`
            }
            onClick={() => onInsert(name.trim())}
          >
            Insert
          </button>
          <button
            className="btn ghost"
            aria-label={`Delete variable ${name || i + 1}`}
            onClick={() => emit(rows.filter((_, j) => j !== i))}
          >
            Delete
          </button>
        </div>
      ))}
      <button className="btn secondary" onClick={() => emit([...rows, ['', '']])}>
        Add variable
      </button>
      {invalid && (
        <p className="field-error" role="alert">
          "{invalid}" is not a valid variable name. Use letters, digits and underscore,
          without braces, and do not start with a digit.
        </p>
      )}
      {duplicate && (
        <p className="field-error" role="alert">
          Variable "{duplicate}" is defined twice. Keep one row per variable.
        </p>
      )}

      <h3>Used and defined in this test</h3>
      {uses.length === 0 ? (
        <p className="hint">No variables yet. Steps that reference {'{Name}'} or store outputs will appear here.</p>
      ) : (
        <table className="field-table variables-table">
          <thead>
            <tr><th>Variable</th><th>Defined in</th><th>Used by</th><th /></tr>
          </thead>
          <tbody>
            {uses.map((use) => (
              <tr key={use.name}>
                <td>{`{${use.name}}`}</td>
                <td>
                  {use.definedIn === 'test' && 'This test'}
                  {use.definedIn === 'profile' && `Environment Profile${profileName ? ` (${profileName})` : ''}`}
                  {use.definedIn === 'step' && (use.definedBy ?? 'A step')}
                  {use.definedIn === 'undefined' && (
                    <span className="field-error">
                      Not defined — add it above, in the Environment Profile, or in an earlier step.
                    </span>
                  )}
                </td>
                <td>{use.usedBy.length > 0 ? use.usedBy.join('; ') : '—'}</td>
                <td>
                  <button
                    className="btn ghost"
                    disabled={!hasSelectedStep}
                    title={hasSelectedStep ? `Insert {${use.name}} into the selected step` : 'Select a step first'}
                    onClick={() => onInsert(use.name)}
                  >
                    Insert
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h3>Environment Profile variables</h3>
      {profileName ? (
        Object.keys(profileVariables).length > 0 ? (
          <ul className="welcome-checklist">
            {Object.entries(profileVariables).map(([name, value]) => (
              <li key={name}>{`{${name}}`} = {value} <span className="hint">from {profileName}</span></li>
            ))}
          </ul>
        ) : (
          <p className="hint">Profile "{profileName}" has no variables.</p>
        )
      ) : (
        <p className="hint">No Environment Profile is active.</p>
      )}
      <button className="btn secondary" onClick={onOpenSettings}>
        Manage Environment Profiles in Settings
      </button>
    </section>
  );
}

/**
 * Test settings: setup / teardown test pickers and the callable
 * parameters (inputs / outputs) other tests use when calling this one.
 */
export function TestSettingsPanel({ description, connection, salesforceApp, connectionNames, extras, validation, onChange }: {
  description: string;
  connection: string;
  salesforceApp: string;
  connectionNames: string[];
  extras: TestExtras;
  validation: ValidationContext;
  onChange: (patch: Partial<TestExtras> & { description?: string | undefined; connection?: string; salesforceApp?: string | undefined }) => void;
}) {
  const appIsCustom =
    salesforceApp !== '' && !SALESFORCE_APPS.some((option) => option.value === salesforceApp);
  const appError = validateSalesforceApp(salesforceApp);
  const tests = validation.projectTests ?? [];
  const setup = extras.setupTest ?? '';
  const teardown = extras.teardownTest ?? '';
  const setupError = setup ? validateTestReference(setup, 'setup test', validation) : undefined;
  const teardownError = teardown
    ? validateTestReference(teardown, 'teardown test', validation)
    : undefined;
  const inputs = extras.callable?.inputs ?? [];
  const outputs = extras.callable?.outputs ?? [];
  const setCallable = (nextInputs: CallableParameter[], nextOutputs: string[]) =>
    onChange({ callable: { inputs: nextInputs, outputs: nextOutputs } });
  const inputNames = inputs.map((i) => i.name.trim()).filter(Boolean);
  const outputNames = outputs.map((o) => o.trim()).filter(Boolean);
  const badInput = inputNames.find((n) => !VARIABLE_NAME.test(n));
  const badOutput = outputNames.find((n) => !VARIABLE_NAME.test(n));
  const dupInput = inputNames.find((n, i) => inputNames.indexOf(n) !== i);
  const dupOutput = outputNames.find((n, i) => outputNames.indexOf(n) !== i);

  const testPicker = (
    label: 'Setup test' | 'Teardown test',
    value: string,
    error: string | undefined,
    apply: (name: string) => void,
    hint: string,
  ) => (
    <label className="field">
      <span>{label} (optional)</span>
      <select aria-label={label} value={value} onChange={(e) => apply(e.target.value)}>
        <option value="">None</option>
        {value && !tests.includes(value) && <option value={value}>{value} (not in project)</option>}
        {tests.map((name) => (
          <option key={name} value={name}>
            {name}{name === validation.currentTestName ? ' (this test)' : ''}
          </option>
        ))}
      </select>
      <span className="field-hint">{hint}</span>
      {error && <span className="field-error" role="alert">{error}</span>}
    </label>
  );

  return (
    <section className="editor-card test-settings-panel">
      <h2>Test Settings</h2>
      <div className="form-grid">
        <label className="field">
          <span>Description (optional)</span>
          <textarea
            aria-label="Description"
            rows={2}
            value={description}
            placeholder="What this test proves, in plain English"
            onChange={(e) => onChange({ description: e.target.value })}
          />
        </label>
        <label className="field">
          <span>Connection (optional)</span>
          <input
            aria-label="Connection"
            list="test-connections"
            value={connection}
            placeholder="Default connection name"
            onChange={(e) => onChange({ connection: e.target.value })}
          />
          <datalist id="test-connections">
            {connectionNames.map((name) => <option key={name} value={name} />)}
          </datalist>
          <span className="field-hint">Used by steps that do not name a connection.</span>
        </label>
        <label className="field">
          <span>Salesforce app</span>
          <select
            aria-label="Salesforce app"
            value={appIsCustom ? CUSTOM_APP_VALUE : salesforceApp}
            onChange={(e) =>
              onChange({
                salesforceApp:
                  e.target.value === CUSTOM_APP_VALUE
                    ? salesforceApp && appIsCustom
                      ? salesforceApp
                      : ''
                    : e.target.value || undefined,
              })
            }
          >
            {SALESFORCE_APPS.map((option) => (
              <option key={option.value || 'home'} value={option.value}>{option.label}</option>
            ))}
            <option value={CUSTOM_APP_VALUE}>Custom app…</option>
          </select>
          <span className="field-hint">
            The Step Builder opens directly in this app when you record this test.
          </span>
        </label>
        {appIsCustom && (
          <label className="field">
            <span>Custom app developer name</span>
            <input
              aria-label="Custom app developer name"
              value={salesforceApp}
              placeholder="For example My_Console"
              onChange={(e) => onChange({ salesforceApp: e.target.value || undefined })}
            />
            {appError && <span className="field-error" role="alert">{appError}</span>}
          </label>
        )}
        {testPicker('Setup test', setup, setupError,
          (name) => onChange({ setupTest: name || undefined }),
          'Runs before this test, for example to seed data.')}
        {testPicker('Teardown test', teardown, teardownError,
          (name) => onChange({ teardownTest: name || undefined }),
          'Runs after this test, even when it fails, for example to clean up data.')}
      </div>
      {setup && teardown && setup === teardown && (
        <p className="field-error" role="alert">
          Setup and teardown both point at "{setup}". That is allowed, but usually they are
          different tests — check this is what you meant.
        </p>
      )}

      <h3>Callable parameters</h3>
      <p className="hint">
        When another test calls this one with a Call Test step, it passes these inputs and
        reads these outputs back. Inputs without a value from the caller use their default.
      </p>
      <h4>Inputs</h4>
      {inputs.length === 0 && <p className="hint">No inputs. Callers cannot pass values in yet.</p>}
      {inputs.map((input, i) => (
        <div key={i} className="row-editor-row">
          <input
            aria-label={`Callable input name ${i + 1}`}
            value={input.name}
            placeholder="Input variable, for example CompanyName"
            onChange={(e) =>
              setCallable(inputs.map((r, j) => (j === i ? { ...r, name: e.target.value } : r)), outputs)
            }
          />
          <input
            aria-label={`Callable input default ${i + 1}`}
            value={input.defaultValue ?? ''}
            placeholder="Default value (optional)"
            onChange={(e) =>
              setCallable(
                inputs.map((r, j) => (j === i ? { ...r, defaultValue: e.target.value } : r)),
                outputs,
              )
            }
          />
          <button
            className="btn ghost"
            aria-label={`Remove callable input ${i + 1}`}
            onClick={() => setCallable(inputs.filter((_, j) => j !== i), outputs)}
          >
            Remove
          </button>
        </div>
      ))}
      <button
        className="btn secondary"
        onClick={() => setCallable([...inputs, { name: '', defaultValue: '' }], outputs)}
      >
        Add input
      </button>
      {badInput && (
        <p className="field-error" role="alert">
          "{badInput}" is not a valid input variable name. Use letters, digits and underscore.
        </p>
      )}
      {dupInput && (
        <p className="field-error" role="alert">Input "{dupInput}" is listed twice.</p>
      )}

      <h4>Outputs</h4>
      {outputs.length === 0 && <p className="hint">No outputs. Callers cannot read values back yet.</p>}
      {outputs.map((output, i) => (
        <div key={i} className="row-editor-row">
          <input
            aria-label={`Callable output name ${i + 1}`}
            value={output}
            placeholder="Output variable, for example LeadId"
            onChange={(e) =>
              setCallable(inputs, outputs.map((r, j) => (j === i ? e.target.value : r)))
            }
          />
          <button
            className="btn ghost"
            aria-label={`Remove callable output ${i + 1}`}
            onClick={() => setCallable(inputs, outputs.filter((_, j) => j !== i))}
          >
            Remove
          </button>
        </div>
      ))}
      <button
        className="btn secondary"
        onClick={() => setCallable(inputs, [...outputs, ''])}
      >
        Add output
      </button>
      {badOutput && (
        <p className="field-error" role="alert">
          "{badOutput}" is not a valid output variable name. Use letters, digits and underscore.
        </p>
      )}
      {dupOutput && (
        <p className="field-error" role="alert">Output "{dupOutput}" is listed twice.</p>
      )}
    </section>
  );
}
