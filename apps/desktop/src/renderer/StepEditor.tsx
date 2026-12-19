import { useEffect, useRef, useState } from 'react';
import { stepWording, type Step as CoreStep } from '@orgsaathi/core';
import type { StepParameter } from '@orgsaathi/palette';
import {
  asRecord,
  definitionFor,
  validateStep,
  type CoreRecord,
  type ValidationContext,
} from './authoring';
import { uiStepFromCore, type UiStep } from './data';

/**
 * Per-type step editor form. Every palette parameter gets a proper
 * control (text, number, select, checkbox, textarea, row editors for
 * field values / output mappings / assertions, case editor for
 * Switch) with inline validation — never read-only JSON.
 */

const TEXTAREA_PARAMS = new Set(['query', 'code', 'condition', 'expression', 'text', 'message']);
/**
 * Value written for a boolean parameter the step does not carry yet,
 * so the checkbox the user sees is the value that gets saved (for
 * example a new Set Checkbox step is saved with checked: false and
 * passes validation untouched instead of failing as missing).
 */
const BOOLEAN_DEFAULTS: Record<string, boolean> = {
  createOpportunity: true,
  shouldExist: true,
};

const VARIABLE_VALUE_PARAMS = new Set([
  'value', 'expected', 'contains', 'actual', 'equals', 'searchText', 'recordId',
  'leadId', 'condition', 'expression', 'message', 'query', 'items', 'url',
]);

export interface StepEditorProps {
  step: UiStep;
  metadata: MetadataObjectPayload[];
  variableNames: string[];
  connectionNames: string[];
  validation: ValidationContext;
  insertRequest: { name: string; nonce: number } | null;
  onUpdate: (updater: (step: UiStep) => UiStep) => void;
}

export default function StepEditor(props: StepEditorProps) {
  const { step, metadata, variableNames, connectionNames, validation, insertRequest, onUpdate } = props;
  const core = asRecord(step.core);
  const definition = definitionFor(step.core.type);
  const errors = validateStep(step.core, validation);
  const [focusedParam, setFocusedParam] = useState<string>('');
  const lastInsert = useRef(0);

  const patchCore = (patch: (record: CoreRecord) => CoreRecord) =>
    onUpdate((current) => ({
      ...current,
      core: patch({ ...asRecord(current.core) }) as unknown as CoreStep,
    }));

  const setParam = (name: string, value: unknown) =>
    patchCore((record) => {
      if (value === undefined || value === '') {
        const param = definition?.parameters.find((p) => p.name === name);
        if (param && !param.required) {
          delete record[name];
          return record;
        }
      }
      record[name] = value;
      return record;
    });

  // Variables panel "Insert" lands in the last focused value field.
  useEffect(() => {
    if (!insertRequest || insertRequest.nonce === lastInsert.current) return;
    lastInsert.current = insertRequest.nonce;
    const params = definition?.parameters ?? [];
    const target =
      params.find((p) => p.name === focusedParam && VARIABLE_VALUE_PARAMS.has(p.name)) ??
      params.find((p) => p.name === 'value') ??
      params.find((p) => VARIABLE_VALUE_PARAMS.has(p.name));
    if (!target) return;
    const current = core[target.name] === undefined ? '' : String(core[target.name]);
    setParam(target.name, `${current}{${insertRequest.name}}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [insertRequest]);

  // Default-write boolean parameters: when a step is opened without
  // a boolean value (fresh from the palette, or an older test file),
  // write the shown default into the step right away. A required
  // boolean saved as missing/empty would fail core validation even
  // though the editor displayed a definite checked state.
  useEffect(() => {
    const params = (definition?.parameters ?? []).filter(
      (param) => param.type === 'boolean',
    );
    if (params.length === 0) return;
    onUpdate((current) => {
      const record = { ...asRecord(current.core) };
      let changed = false;
      for (const param of params) {
        const value = record[param.name];
        if (value === undefined || (param.required && typeof value !== 'boolean')) {
          record[param.name] = BOOLEAN_DEFAULTS[param.name] ?? false;
          changed = true;
        }
      }
      return changed
        ? { ...current, core: record as unknown as CoreStep }
        : current;
    });
    // Runs when a different step is opened in the editor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step.id, step.core.type]);

  const objectMeta = metadata.find((o) => o.apiName === core.object);
  const fieldMeta = objectMeta?.fields.find((f) => f.apiName === core.field);

  const variablePicker = (param: StepParameter) =>
    variableNames.length > 0 && VARIABLE_VALUE_PARAMS.has(param.name) ? (
      <select
        className="var-picker"
        aria-label={`Insert variable into ${param.name}`}
        title="Insert a variable reference"
        value=""
        onChange={(e) => {
          if (!e.target.value) return;
          const current = core[param.name] === undefined ? '' : String(core[param.name]);
          setParam(param.name, `${current}{${e.target.value}}`);
        }}
      >
        <option value="">Insert {'{Variable}'}</option>
        {variableNames.map((name) => (
          <option key={name} value={name}>{`{${name}}`}</option>
        ))}
      </select>
    ) : null;

  const errorFor = (name: string) =>
    errors[name] ? (
      <span className="field-error" role="alert">{errors[name]}</span>
    ) : null;

  const renderScalar = (param: StepParameter) => {
    const raw = core[param.name];
    const value = raw === undefined || raw === null ? '' : String(raw);
    const label = param.required ? param.name : `${param.name} (optional)`;
    let control: React.ReactNode;

    if (param.type === 'boolean') {
      control = (
        <label className="check-row">
          <input
            type="checkbox"
            aria-label={param.name}
            checked={typeof raw === 'boolean' ? raw : (BOOLEAN_DEFAULTS[param.name] ?? false)}
            onChange={(e) => setParam(param.name, e.target.checked)}
          />{' '}
          {param.description}
        </label>
      );
    } else if (param.name === 'test' && step.core.type === 'test.call') {
      const tests = validation.projectTests ?? [];
      control = (
        <select
          aria-label="test"
          value={value}
          onChange={(e) => setParam('test', e.target.value)}
          onFocus={() => setFocusedParam('test')}
        >
          <option value="">Choose a callable test…</option>
          {value && !tests.includes(value) && <option value={value}>{value} (not in project)</option>}
          {tests.map((name) => (
            <option key={name} value={name}>
              {name}{name === validation.currentTestName ? ' (this test)' : ''}
            </option>
          ))}
        </select>
      );
    } else if (param.name === 'operation' && step.core.type === 'data.transform') {
      control = (
        <select
          aria-label="operation"
          value={value || 'uppercase'}
          onChange={(e) => setParam('operation', e.target.value)}
        >
          {[
            'uppercase', 'lowercase', 'trim', 'length', 'reverse',
            'substring', 'replace', 'append', 'prepend',
          ].map((operation) => (
            <option key={operation} value={operation}>{operation}</option>
          ))}
        </select>
      );
    } else if (param.name === 'match' && step.core.type === 'ui.lookup') {
      control = (
        <select
          aria-label="match"
          value={value || 'exact'}
          onChange={(e) => setParam('match', e.target.value)}
        >
          <option value="exact">exact</option>
          <option value="contains">contains</option>
        </select>
      );
    } else if (param.name === 'screen') {
      control = (
        <>
          <input
            aria-label="screen"
            list={`screens-${step.id}`}
            value={value}
            onChange={(e) => setParam('screen', e.target.value)}
            onFocus={() => setFocusedParam('screen')}
            placeholder="New, Edit, Record Detail…"
          />
          <datalist id={`screens-${step.id}`}>
            {['New', 'Edit', 'Record Detail', 'List'].map((s) => <option key={s} value={s} />)}
          </datalist>
        </>
      );
    } else if (
      param.name === 'value' &&
      (step.core.type === 'ui.select' || step.core.type === 'ui.setField') &&
      fieldMeta && fieldMeta.picklistValues.length > 0
    ) {
      control = (
        <span className="value-with-picker">
          <select
            aria-label="value"
            value={value}
            onChange={(e) => setParam('value', e.target.value)}
            onFocus={() => setFocusedParam('value')}
          >
            <option value="">Choose a value…</option>
            {value && !fieldMeta.picklistValues.includes(value) && (
              <option value={value}>{value}</option>
            )}
            {fieldMeta.picklistValues.map((option) => (
              <option key={option} value={option}>{option}</option>
            ))}
          </select>
          {variablePicker(param)}
        </span>
      );
    } else if (param.type === 'number') {
      control = (
        <input
          type="number"
          aria-label={param.name}
          value={value}
          min={param.name === 'equals' && step.core.type === 'assert.count' ? 0 : undefined}
          onChange={(e) =>
            setParam(param.name, e.target.value === '' ? '' : Number(e.target.value))
          }
          onFocus={() => setFocusedParam(param.name)}
        />
      );
    } else if (TEXTAREA_PARAMS.has(param.name)) {
      control = (
        <span className="value-with-picker">
          <textarea
            aria-label={param.name}
            rows={param.name === 'query' || param.name === 'code' ? 4 : 2}
            value={value}
            spellCheck={false}
            onChange={(e) => setParam(param.name, e.target.value)}
            onFocus={() => setFocusedParam(param.name)}
            placeholder={
              param.name === 'query'
                ? "SELECT Id, Status FROM Lead WHERE Id = '{LeadId}'"
                : param.description
            }
          />
          {variablePicker(param)}
        </span>
      );
    } else {
      const listId =
        param.name === 'object' ? `objects-${step.id}`
        : param.name === 'field' ? `fields-${step.id}`
        : param.name === 'connection' ? `connections-${step.id}`
        : undefined;
      control = (
        <span className="value-with-picker">
          <input
            aria-label={param.name}
            list={listId}
            value={value}
            onChange={(e) => setParam(param.name, e.target.value)}
            onFocus={() => setFocusedParam(param.name)}
            placeholder={
              param.name === 'searchText'
                ? 'Search text typed into the lookup'
                : step.core.type === 'ui.lookup' && param.name === 'value'
                  ? 'Record name to select from the results'
                  : param.description
            }
          />
          {listId && param.name === 'object' && (
            <datalist id={listId}>
              {metadata.map((o) => <option key={o.apiName} value={o.apiName}>{o.label}</option>)}
            </datalist>
          )}
          {listId && param.name === 'field' && (
            <datalist id={listId}>
              {(objectMeta?.fields ?? []).map((f) => (
                <option key={f.apiName} value={f.apiName}>{f.label} ({f.type})</option>
              ))}
            </datalist>
          )}
          {listId && param.name === 'connection' && (
            <datalist id={listId}>
              {connectionNames.map((name) => <option key={name} value={name} />)}
            </datalist>
          )}
          {variablePicker(param)}
        </span>
      );
    }

    return (
      <label key={param.name} className="field">
        <span>{label}</span>
        {control}
        <span className="field-hint">{param.description}</span>
        {param.name === 'field' && fieldMeta && (
          <span className="field-hint">
            {fieldMeta.label} · {fieldMeta.type}
            {fieldMeta.referenceTo.length > 0
              ? ` · references ${fieldMeta.referenceTo.join(', ')}`
              : ''}
            {fieldMeta.picklistValues.length > 0
              ? ` · values: ${fieldMeta.picklistValues.join(', ')}`
              : ''}
          </span>
        )}
        {errorFor(param.name)}
      </label>
    );
  };

  const renderParam = (param: StepParameter): React.ReactNode => {
    if (param.type === 'field-values' || param.type === 'output-mapping') {
      return (
        <RowsEditor
          key={`${step.id}-${param.name}`}
          param={param}
          value={(core[param.name] ?? {}) as CoreRecord}
          error={errors[param.name]}
          keySuggestions={
            param.name === 'fields' ? (objectMeta?.fields.map((f) => f.apiName) ?? []) : []
          }
          keyLabel={
            param.type === 'output-mapping'
              ? step.core.type === 'test.call' ? 'Called-test variable' : 'Result field'
              : step.core.type === 'test.call' ? 'Input variable' : 'Field API name'
          }
          valueLabel={param.type === 'output-mapping' ? 'Variable in this test' : 'Value or {Variable}'}
          onChange={(rows) => setParam(param.name, rows)}
        />
      );
    }
    if (param.type === 'composite-requests') {
      return (
        <CompositeRequestsEditor
          key={`${step.id}-${param.name}`}
          param={param}
          value={Array.isArray(core[param.name]) ? (core[param.name] as CoreRecord[]) : []}
          error={errors[param.name]}
          onChange={(rows) => setParam(param.name, rows)}
        />
      );
    }
    if (param.type === 'assertions') {
      return (
        <AssertionsEditor
          key={`${step.id}-${param.name}`}
          param={param}
          value={Array.isArray(core[param.name]) ? (core[param.name] as CoreRecord[]) : []}
          error={errors[param.name]}
          fieldSuggestions={objectMeta?.fields.map((f) => f.apiName) ?? []}
          onChange={(rows) => setParam(param.name, rows.length > 0 ? rows : undefined)}
        />
      );
    }
    if (param.type === 'string-list') {
      return (
        <StringListEditor
          key={`${step.id}-${param.name}`}
          param={param}
          value={Array.isArray(core[param.name]) ? (core[param.name] as string[]) : []}
          error={errors[param.name]}
          suggestions={objectMeta?.fields.map((f) => f.apiName) ?? []}
          onChange={(list) => setParam(param.name, list.length > 0 ? list : undefined)}
        />
      );
    }
    if (param.type === 'step-list') {
      if (param.name === 'children') {
        const count = step.children?.length ?? 0;
        return (
          <div key={param.name} className="field nested-note">
            <span>children</span>
            <p className="hint">
              {count} child step{count === 1 ? '' : 's'} — edit them in the Steps checklist.
              {count === 0 && ' This step needs at least one child step to run.'}
            </p>
            <button
              className="btn secondary"
              onClick={() => {
                const childId = `comment-${Date.now()}`;
                const child = uiStepFromCore(
                  { id: childId, type: 'utility.comment', text: 'Comment' } as CoreStep,
                  childId,
                );
                onUpdate((current) => ({
                  ...current,
                  children: [...(current.children ?? []), child],
                }));
              }}
            >
              Add comment as child step
            </button>
            {errorFor(param.name)}
          </div>
        );
      }
      if (param.name === 'cases') {
        return (
          <CasesEditor
            key={`${step.id}-cases`}
            cases={Array.isArray(core.cases) ? (core.cases as CoreRecord[]) : []}
            error={errors.cases}
            onChange={(cases) => setParam('cases', cases)}
          />
        );
      }
      // elseChildren / defaultChildren
      const nested = Array.isArray(core[param.name]) ? (core[param.name] as CoreStep[]) : [];
      return (
        <div key={param.name} className="field nested-note">
          <span>{param.name} (optional)</span>
          <p className="hint">{param.description}</p>
          {nested.map((child, i) => (
            <div key={child.id ?? i} className="nested-row">
              <span>{stepWording(child)}</span>
              <button
                className="btn ghost"
                aria-label={`Delete ${param.name} step ${i + 1}`}
                onClick={() =>
                  setParam(param.name, nested.filter((_, j) => j !== i).length
                    ? nested.filter((_, j) => j !== i)
                    : undefined)
                }
              >
                Delete
              </button>
            </div>
          ))}
          <button
            className="btn secondary"
            onClick={() =>
              setParam(param.name, [
                ...nested,
                { id: `comment-${Date.now()}`, type: 'utility.comment', text: 'Comment' },
              ])
            }
          >
            Add comment to {param.name.replace(/Children$/, '')} branch
          </button>
          {errorFor(param.name)}
        </div>
      );
    }
    return renderScalar(param);
  };

  const known = new Set((definition?.parameters ?? []).map((p) => p.name));
  const extras = Object.entries(core).filter(
    ([name, value]) =>
      !known.has(name) &&
      !['id', 'type', 'name', 'disabled', 'breakpoint', 'screenshotAfter', 'skipOnError', 'children'].includes(name) &&
      ['string', 'number', 'boolean'].includes(typeof value),
  );

  return (
    <div className="step-editor" data-step-type={step.core.type}>
      {errors._general && (
        <p className="field-error general" role="alert">{errors._general}</p>
      )}
      <div className="form-grid">
        <label className="field">
          <span>Step name (optional)</span>
          <input
            aria-label="Step name"
            value={typeof core.name === 'string' ? core.name : ''}
            placeholder={stepWording({ ...step.core, name: undefined } as unknown as CoreStep)}
            onChange={(e) =>
              patchCore((record) => {
                if (e.target.value.trim()) record.name = e.target.value;
                else delete record.name;
                return record;
              })
            }
          />
          <span className="field-hint">Shown in the checklist instead of the generated wording.</span>
        </label>
        {(definition?.parameters ?? []).map(renderParam)}
        {extras.map(([name, value]) => (
          <label key={name} className="field">
            <span>{name} (optional)</span>
            <input
              aria-label={name}
              value={String(value)}
              onChange={(e) => setParam(name, e.target.value)}
            />
          </label>
        ))}
      </div>
      {(definition?.parameters.length ?? 0) === 0 && (
        <p className="hint">This step has no parameters. Rename it above or disable it below.</p>
      )}
      <div className="editor-options">
        <label className="check-row">
          <input
            type="checkbox"
            checked={core.disabled === true}
            onChange={(e) =>
              patchCore((record) => {
                if (e.target.checked) record.disabled = true;
                else delete record.disabled;
                return record;
              })
            }
          />{' '}
          Disabled (skipped by the Runner)
        </label>
        <label className="check-row">
          <input
            type="checkbox"
            aria-label="Breakpoint"
            title="Pause a Debug/Builder session (or a run with breakpoints) before this step"
            checked={core.breakpoint === true}
            onChange={(e) =>
              patchCore((record) => {
                if (e.target.checked) record.breakpoint = true;
                else delete record.breakpoint;
                return record;
              })
            }
          />{' '}
          Breakpoint
        </label>
        <label className="check-row">
          <input
            type="checkbox"
            checked={core.screenshotAfter === true}
            onChange={(e) =>
              patchCore((record) => {
                if (e.target.checked) record.screenshotAfter = true;
                else delete record.screenshotAfter;
                return record;
              })
            }
          />{' '}
          Screenshot after step
        </label>
        <label className="check-row">
          <input
            type="checkbox"
            checked={core.skipOnError === true}
            onChange={(e) =>
              patchCore((record) => {
                if (e.target.checked) record.skipOnError = true;
                else delete record.skipOnError;
                return record;
              })
            }
          />{' '}
          Skip on error
        </label>
      </div>
    </div>
  );
}

function RowsEditor({ param, value, error, keySuggestions, keyLabel, valueLabel, onChange }: {
  param: StepParameter;
  value: CoreRecord;
  error?: string | undefined;
  keySuggestions: string[];
  keyLabel: string;
  valueLabel: string;
  onChange: (rows: CoreRecord) => void;
}) {
  const [rows, setRows] = useState<[string, string][]>(() =>
    Object.entries(value).map(([k, v]) => [k, v === undefined || v === null ? '' : String(v)]),
  );
  const emit = (next: [string, string][]) => {
    setRows(next);
    const out: CoreRecord = {};
    for (const [k, v] of next) out[k] = v;
    onChange(out);
  };
  const keys = rows.map(([k]) => k.trim()).filter(Boolean);
  const duplicate = keys.find((k, i) => keys.indexOf(k) !== i);
  const listId = `rows-${param.name}-${keyLabel.replace(/\W+/g, '-')}`;
  return (
    <div className="field rows-editor">
      <span>{param.required ? param.name : `${param.name} (optional)`}</span>
      <span className="field-hint">{param.description}</span>
      {rows.length === 0 && <p className="hint">No rows yet.</p>}
      {rows.map(([key, val], i) => (
        <div key={i} className="row-editor-row">
          <input
            aria-label={`${param.name} name ${i + 1}`}
            list={keySuggestions.length > 0 ? listId : undefined}
            value={key}
            placeholder={keyLabel}
            onChange={(e) => emit(rows.map((r, j) => (j === i ? [e.target.value, r[1]] : r)))}
          />
          <input
            aria-label={`${param.name} value ${i + 1}`}
            value={val}
            placeholder={valueLabel}
            onChange={(e) => emit(rows.map((r, j) => (j === i ? [r[0], e.target.value] : r)))}
          />
          <button
            className="btn ghost"
            aria-label={`Remove ${param.name} row ${i + 1}`}
            onClick={() => emit(rows.filter((_, j) => j !== i))}
          >
            Remove
          </button>
        </div>
      ))}
      {keySuggestions.length > 0 && (
        <datalist id={listId}>
          {keySuggestions.map((s) => <option key={s} value={s} />)}
        </datalist>
      )}
      <button
        className="btn secondary"
        onClick={() => emit([...rows, ['', '']])}
      >
        Add {param.name} row
      </button>
      {duplicate && (
        <span className="field-error" role="alert">
          "{duplicate}" appears twice — the later row wins. Keep one row per name.
        </span>
      )}
      {error && <span className="field-error" role="alert">{error}</span>}
    </div>
  );
}

function CompositeRequestsEditor({ param, value, error, onChange }: {
  param: StepParameter;
  value: CoreRecord[];
  error?: string | undefined;
  onChange: (rows: CoreRecord[]) => void;
}) {
  type Row = { method: string; url: string; referenceId: string; body: string };
  const [rows, setRows] = useState<Row[]>(() =>
    value.map((row) => ({
      method: String(row.method ?? 'GET'),
      url: String(row.url ?? ''),
      referenceId: String(row.referenceId ?? ''),
      body: row.body === undefined ? '' : JSON.stringify(row.body, null, 2),
    })),
  );
  const [bodyError, setBodyError] = useState('');
  const emit = (next: Row[]) => {
    setRows(next);
    const out: CoreRecord[] = [];
    let problem = '';
    for (const row of next) {
      const request: CoreRecord = { method: row.method, url: row.url };
      if (row.referenceId.trim()) request.referenceId = row.referenceId.trim();
      if (row.body.trim()) {
        try {
          request.body = JSON.parse(row.body) as unknown;
        } catch {
          problem = 'A request body is not valid JSON. Fix it, for example { "Name": "Acme" }.';
          request.body = row.body;
        }
      }
      out.push(request);
    }
    setBodyError(problem);
    onChange(out);
  };
  return (
    <div className="field rows-editor">
      <span>{param.required ? param.name : `${param.name} (optional)`}</span>
      <span className="field-hint">{param.description}</span>
      {rows.length === 0 && (
        <p className="hint">No requests yet. Add at least one request with a method and url.</p>
      )}
      {rows.map((row, i) => (
        <div key={i} className="case-editor">
          <div className="row-editor-row">
            <select
              aria-label={`request method ${i + 1}`}
              value={row.method}
              onChange={(e) => emit(rows.map((r, j) => (j === i ? { ...r, method: e.target.value } : r)))}
            >
              {['GET', 'POST', 'PATCH', 'PUT', 'DELETE'].map((method) => (
                <option key={method} value={method}>{method}</option>
              ))}
            </select>
            <input
              aria-label={`request url ${i + 1}`}
              value={row.url}
              placeholder="/services/data/v62.0/sobjects/Account"
              onChange={(e) => emit(rows.map((r, j) => (j === i ? { ...r, url: e.target.value } : r)))}
            />
            <button
              className="btn ghost"
              aria-label={`Remove request ${i + 1}`}
              onClick={() => emit(rows.filter((_, j) => j !== i))}
            >
              Remove
            </button>
          </div>
          <input
            aria-label={`request referenceId ${i + 1}`}
            value={row.referenceId}
            placeholder="Reference id (optional), for @{referenceId} links"
            onChange={(e) => emit(rows.map((r, j) => (j === i ? { ...r, referenceId: e.target.value } : r)))}
          />
          <textarea
            aria-label={`request body ${i + 1}`}
            rows={3}
            value={row.body}
            spellCheck={false}
            placeholder={'Body JSON (optional), for example { "Name": "Acme" }'}
            onChange={(e) => emit(rows.map((r, j) => (j === i ? { ...r, body: e.target.value } : r)))}
          />
        </div>
      ))}
      <button
        className="btn secondary"
        onClick={() => emit([...rows, { method: 'GET', url: '', referenceId: '', body: '' }])}
      >
        Add request
      </button>
      {bodyError && <span className="field-error" role="alert">{bodyError}</span>}
      {error && <span className="field-error" role="alert">{error}</span>}
    </div>
  );
}

function AssertionsEditor({ param, value, error, fieldSuggestions, onChange }: {
  param: StepParameter;
  value: CoreRecord[];
  error?: string | undefined;
  fieldSuggestions: string[];
  onChange: (rows: CoreRecord[]) => void;
}) {
  type Row = { field: string; op: 'equals' | 'notEquals' | 'contains'; expected: string };
  const [rows, setRows] = useState<Row[]>(() =>
    value.map((row) => {
      const op = (['equals', 'notEquals', 'contains'] as const).find((k) => row[k] !== undefined) ?? 'equals';
      return { field: String(row.field ?? ''), op, expected: String(row[op] ?? '') };
    }),
  );
  const emit = (next: Row[]) => {
    setRows(next);
    onChange(next.map((row) => ({ field: row.field, [row.op]: row.expected })));
  };
  return (
    <div className="field rows-editor">
      <span>{param.required ? param.name : `${param.name} (optional)`}</span>
      <span className="field-hint">{param.description}</span>
      {rows.length === 0 && <p className="hint">No assertions yet.</p>}
      {rows.map((row, i) => (
        <div key={i} className="row-editor-row assertion-row">
          <input
            aria-label={`assert field ${i + 1}`}
            list={fieldSuggestions.length > 0 ? 'assert-fields' : undefined}
            value={row.field}
            placeholder="Field API name"
            onChange={(e) => emit(rows.map((r, j) => (j === i ? { ...r, field: e.target.value } : r)))}
          />
          <select
            aria-label={`assert operator ${i + 1}`}
            value={row.op}
            onChange={(e) =>
              emit(rows.map((r, j) => (j === i ? { ...r, op: e.target.value as Row['op'] } : r)))
            }
          >
            <option value="equals">equals</option>
            <option value="notEquals">not equals</option>
            <option value="contains">contains</option>
          </select>
          <input
            aria-label={`assert expected ${i + 1}`}
            value={row.expected}
            placeholder="Expected value or {Variable}"
            onChange={(e) => emit(rows.map((r, j) => (j === i ? { ...r, expected: e.target.value } : r)))}
          />
          <button
            className="btn ghost"
            aria-label={`Remove assert row ${i + 1}`}
            onClick={() => emit(rows.filter((_, j) => j !== i))}
          >
            Remove
          </button>
        </div>
      ))}
      {fieldSuggestions.length > 0 && (
        <datalist id="assert-fields">
          {fieldSuggestions.map((s) => <option key={s} value={s} />)}
        </datalist>
      )}
      <button
        className="btn secondary"
        onClick={() => emit([...rows, { field: '', op: 'equals', expected: '' }])}
      >
        Add assert row
      </button>
      {error && <span className="field-error" role="alert">{error}</span>}
    </div>
  );
}

function StringListEditor({ param, value, error, suggestions, onChange }: {
  param: StepParameter;
  value: string[];
  error?: string | undefined;
  suggestions: string[];
  onChange: (list: string[]) => void;
}) {
  const [textValue, setTextValue] = useState(value.join(', '));
  return (
    <label className="field">
      <span>{param.required ? param.name : `${param.name} (optional)`}</span>
      <input
        aria-label={param.name}
        list={suggestions.length > 0 ? `list-${param.name}` : undefined}
        value={textValue}
        placeholder="Comma-separated, for example Id, Status, OwnerId"
        onChange={(e) => {
          setTextValue(e.target.value);
          onChange(e.target.value.split(',').map((s) => s.trim()).filter(Boolean));
        }}
      />
      {suggestions.length > 0 && (
        <datalist id={`list-${param.name}`}>
          {suggestions.map((s) => <option key={s} value={s} />)}
        </datalist>
      )}
      <span className="field-hint">{param.description} Separate entries with commas.</span>
      {error && <span className="field-error" role="alert">{error}</span>}
    </label>
  );
}

function CasesEditor({ cases, error, onChange }: {
  cases: CoreRecord[];
  error?: string | undefined;
  onChange: (cases: CoreRecord[]) => void;
}) {
  return (
    <div className="field rows-editor">
      <span>cases</span>
      <span className="field-hint">Each case runs its child steps when the expression matches its value.</span>
      {cases.map((switchCase, i) => {
        const children = Array.isArray(switchCase.children) ? (switchCase.children as CoreStep[]) : [];
        return (
          <div key={i} className="case-editor">
            <div className="row-editor-row">
              <input
                aria-label={`case value ${i + 1}`}
                value={String(switchCase.value ?? '')}
                placeholder="Case value"
                onChange={(e) =>
                  onChange(cases.map((c, j) => (j === i ? { ...c, value: e.target.value } : c)))
                }
              />
              <span className="hint">{children.length} step{children.length === 1 ? '' : 's'}</span>
              <button
                className="btn ghost"
                aria-label={`Remove case ${i + 1}`}
                onClick={() => onChange(cases.filter((_, j) => j !== i))}
              >
                Remove case
              </button>
            </div>
            {children.map((child, j) => (
              <div key={child.id ?? j} className="nested-row">
                <span>{stepWording(child)}</span>
                <button
                  className="btn ghost"
                  aria-label={`Delete case ${i + 1} step ${j + 1}`}
                  onClick={() =>
                    onChange(cases.map((c, k) =>
                      k === i ? { ...c, children: children.filter((_, m) => m !== j) } : c))
                  }
                >
                  Delete
                </button>
              </div>
            ))}
            <button
              className="btn secondary"
              onClick={() =>
                onChange(cases.map((c, k) =>
                  k === i
                    ? {
                        ...c,
                        children: [
                          ...children,
                          { id: `comment-${Date.now()}`, type: 'utility.comment', text: 'Comment' },
                        ],
                      }
                    : c))
              }
            >
              Add comment to case {i + 1}
            </button>
          </div>
        );
      })}
      <button
        className="btn secondary"
        onClick={() =>
          onChange([
            ...cases,
            {
              value: '',
              // A case needs at least one child step to save/run.
              children: [
                { id: `comment-${Date.now()}`, type: 'utility.comment', text: 'Comment' },
              ],
            },
          ])
        }
      >
        Add case
      </button>
      {error && <span className="field-error" role="alert">{error}</span>}
    </div>
  );
}
