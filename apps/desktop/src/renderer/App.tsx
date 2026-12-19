import { useEffect, useMemo, useState } from 'react';
import { stepWording, type Step as CoreStep, type TestCase } from '@orgsaathi/core';
import {
  STEP_CATEGORIES,
  stepTypesInCategory,
  type StepTypeDefinition,
} from '@orgsaathi/palette';
import {
  buildDraftStep,
  resolveField,
  type DraftResult,
  type ElementSnapshot,
  type FieldResolution,
} from '@orgsaathi/capture';
import {
  apiCreateStepFromObject,
  draftStepFromPalette,
  draftToUiStep,
  toOrgMetadata,
  toUiSteps,
  uiStepFromCore,
  type CaptureInteraction,
  type Connection,
  type UiStep,
} from './data';
import {
  CALL_TEST_DEFINITION,
  applyStepOperation,
  collectVariables,
  definitionFor,
  groupSteps,
  insertStepAfter,
  insertStepAt,
  patchStep,
  referencedTests,
  siblingInfo,
  stepAncestors,
  ungroupStep,
  type StepOperation,
} from './authoring';
import { DataFactoryPanel } from './StudioPanels';
import StepEditor from './StepEditor';
import { TestSettingsPanel, VariablesPanel, type TestExtras } from './AuthoringPanels';
import './authoring.css';
import TestManagementView from './TestManagementView';
import GitView from './GitView';
import ExecutionsView, { type LiveRun, type PausedRun } from './ExecutionsView';
import RunModePanel, { type RunMode } from './RunModePanel';
import AiAssistantPanel from './AiAssistantPanel';
import SettingsView from './SettingsView';
import {
  CUSTOM_APP_VALUE,
  SALESFORCE_APPS,
  salesforceAppTargetPath,
  validateSalesforceApp,
} from './salesforce-apps';
import './studio.css';

/* ---------- small inline icons (original, stroke style) ---------- */
const I = {
  flask: 'M10 3h4M11 3v5l-4.5 8A2 2 0 0 0 8.2 19h7.6a2 2 0 0 0 1.7-3L13 8V3',
  files: 'M4 4a1 1 0 0 1 1-1h5l2 3h7a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z',
  plans: 'M5 4h14v16H5zM9 9h6M9 13h6M9 17h4',
  play: 'M7 5l12 7-12 7z',
  explorer: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM15 9l-2 6-4-2 2-6z',
  gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1',
  sparkle: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9z',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  chevron: 'M9 6l6 6-6 6',
  search: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.3-4.3',
  plus: 'M12 5v14M5 12h14',
  grip: 'M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01',
  pencil: 'M17 3l4 4L8 20l-5 1 1-5z',
  copy: 'M9 9h11v11H9zM5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  prev: 'M6 5v14M18 5l-9 7 9 7z',
  next: 'M18 5v14M6 5l9 7-9 7z',
  stop: 'M7 7h10v10H7z',
  pause: 'M8 5v14M16 5v14',
  branch: 'M6 4v6a4 4 0 0 0 4 4h8M6 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM18 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  cloud: 'M7 18a4 4 0 1 1 .6-7.96A5.5 5.5 0 0 1 18.3 12 3.5 3.5 0 0 1 17.5 18z',
  x: 'M6 6l12 12M18 6L6 18',
  wand: 'M6 21L21 6l-3-3L3 18zM14 4l.6 1.8L16.5 6.5l-1.9.7L14 9l-.6-1.8L11.5 6.5l1.9-.7z',
};

function Icon({ d, size = 18 }: { d: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

const railItems = [
  { id: 'tests', label: 'Tests', icon: I.flask },
  { id: 'files', label: 'Files', icon: I.files },
  { id: 'plans', label: 'Plans', icon: I.plans },
  { id: 'executions', label: 'Executions', icon: I.play },
  { id: 'explorer', label: 'Explorer', icon: I.explorer },
  { id: 'git', label: 'Git', icon: I.branch },
  { id: 'settings', label: 'Settings', icon: I.gear },
];

function flatten(steps: UiStep[]): UiStep[] {
  return steps.flatMap((s) => [s, ...(s.children ? flatten(s.children) : [])]);
}

function kindOf(step: UiStep): string {
  if (step.core.type === 'ui.screen') return 'screen';
  if (step.core.type.startsWith('api.')) return 'api';
  if (step.core.type.startsWith('assert.') || step.core.type === 'ui.readAssert') return 'assert';
  return 'action';
}

function TreeRows({ nodes, depth, selected, onSelect, onAction }: {
  nodes: ProjectTreeNode[]; depth: number; selected: string;
  onSelect: (node: ProjectTreeNode) => void;
  onAction: (action: 'rename' | 'duplicate' | 'delete' | 'new-test' | 'new-folder', node: ProjectTreeNode) => void;
}) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const isOpen = (node: ProjectTreeNode) => open[node.path] !== false;
  return (
    <>
      {nodes.map((n) => (
        <div key={n.path}>
          <div className="tree-row-wrap">
            <button
              className={`tree-row ${selected === n.path ? 'selected' : ''}`}
              style={{ paddingLeft: 10 + depth * 16 }}
              onClick={() => (n.kind === 'folder' ? setOpen((o) => ({ ...o, [n.path]: !isOpen(n) })) : onSelect(n))}
            >
              {n.kind === 'folder' ? (
                <span className={`chev ${isOpen(n) ? 'open' : ''}`}><Icon d={I.chevron} size={13} /></span>
              ) : (
                <span className="tree-flask"><Icon d={I.flask} size={14} /></span>
              )}
              {n.kind === 'folder' && <span className="tree-folder"><Icon d={I.folder} size={15} /></span>}
              <span className="tree-label">{n.label}</span>
              {n.invalid && <span className="tree-invalid" title="This file has validation problems">!</span>}
              {n.badge && <span className="tree-badge">{n.badge}</span>}
            </button>
            <span className="tree-actions">
              {n.kind === 'folder' && (
                <>
                  <button className="tree-action" title="New test in folder" aria-label={`New test in ${n.label}`} onClick={() => onAction('new-test', n)}><Icon d={I.plus} size={12} /></button>
                  <button className="tree-action" title="New folder" aria-label={`New folder in ${n.label}`} onClick={() => onAction('new-folder', n)}><Icon d={I.folder} size={12} /></button>
                </>
              )}
              <button className="tree-action" title="Rename" aria-label={`Rename ${n.label}`} onClick={() => onAction('rename', n)}><Icon d={I.pencil} size={12} /></button>
              {n.kind === 'test' && (
                <button className="tree-action" title="Duplicate" aria-label={`Duplicate ${n.label}`} onClick={() => onAction('duplicate', n)}><Icon d={I.copy} size={12} /></button>
              )}
              <button className="tree-action" title="Delete" aria-label={`Delete ${n.label}`} onClick={() => onAction('delete', n)}><Icon d={I.trash} size={12} /></button>
            </span>
          </div>
          {n.children && isOpen(n) && (
            <TreeRows nodes={n.children} depth={depth + 1} selected={selected} onSelect={onSelect} onAction={onAction} />
          )}
        </div>
      ))}
    </>
  );
}

export type StepAction = StepOperation | 'rename' | 'toggleDisabled';

export interface DropTarget {
  stepId: string;
  position: 'before' | 'after';
}

function StepRows({
  steps, depth, selectedId, checkedIds, dropTarget,
  onSelect, onAction, onContextMenu, onToggleChecked, onRowDragOver, onRowDrop,
}: {
  steps: UiStep[]; depth: number; selectedId: string;
  checkedIds: string[];
  dropTarget: DropTarget | null;
  onSelect: (s: UiStep) => void;
  onAction: (action: StepAction, step: UiStep) => void;
  onContextMenu: (step: UiStep, x: number, y: number) => void;
  onToggleChecked: (step: UiStep, checked: boolean) => void;
  onRowDragOver: (step: UiStep, event: React.DragEvent) => void;
  onRowDrop: (step: UiStep, event: React.DragEvent) => void;
}) {
  return (
    <>
      {steps.map((s, index) => {
        const disabled = (s.core as unknown as Record<string, unknown>).disabled === true;
        const actionBtn = (
          action: StepAction, label: string, icon: string,
          opts: { disabled?: boolean; title?: string } = {},
        ) => (
          <button
            className="step-action"
            data-step-action={action}
            aria-label={`${label} step`}
            title={opts.title ?? `${label} step`}
            disabled={opts.disabled}
            onClick={(e) => { e.stopPropagation(); onSelect(s); onAction(action, s); }}
          >
            <Icon d={icon} size={13} />
          </button>
        );
        const dropClass =
          dropTarget?.stepId === s.id
            ? dropTarget.position === 'before' ? ' drop-before' : ' drop-after'
            : '';
        return (
        <div key={s.id}>
          <div
            className={`step-row ${kindOf(s) === 'screen' ? 'screen' : ''} ${selectedId === s.id ? 'selected' : ''} ${disabled ? 'disabled-step' : ''}${checkedIds.includes(s.id) ? ' checked-step' : ''}${dropClass}`}
            style={{ paddingLeft: 12 + depth * 20 }}
            onClick={() => onSelect(s)}
            onContextMenu={(e) => { e.preventDefault(); onSelect(s); onContextMenu(s, e.clientX, e.clientY); }}
            onDragOver={(e) => onRowDragOver(s, e)}
            onDrop={(e) => onRowDrop(s, e)}
            role="button"
            tabIndex={0}
            data-step-id={s.id}
            data-step-type={s.core.type}
          >
            <input
              type="checkbox"
              className="step-group-check"
              data-group-check={s.id}
              aria-label={`Select step for grouping: ${stepWording(s.core)}`}
              title="Select this step for grouping (pick two or more at the same level, then Group)"
              checked={checkedIds.includes(s.id)}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => onToggleChecked(s, e.target.checked)}
            />
            {disabled ? (
              <span className="status skipped" title="Disabled step">–</span>
            ) : s.status === 'passed' ? (
              <span className="status passed"><Icon d={I.check} size={11} /></span>
            ) : s.status === 'failed' ? (
              <span className="status failed">✕</span>
            ) : s.status === 'skipped' ? (
              <span className="status skipped">–</span>
            ) : s.status === 'running' ? (
              <span className="status running" />
            ) : (
              <span className="status pending" />
            )}
            <span className="step-label">
              {stepWording(s.core)}
              {disabled && <span className="step-disabled-badge">Disabled</span>}
            </span>
            <span className="step-actions">
              {actionBtn('moveUp', 'Move up', I.prev, {
                disabled: index === 0,
                title: index === 0 ? 'Already the first step here' : 'Move step up',
              })}
              {actionBtn('moveDown', 'Move down', I.next, {
                disabled: index === steps.length - 1,
                title: index === steps.length - 1 ? 'Already the last step here' : 'Move step down',
              })}
              {actionBtn('rename', 'Rename', I.pencil)}
              {actionBtn('clone', 'Clone', I.copy)}
              {actionBtn('toggleDisabled', disabled ? 'Enable' : 'Disable', I.pause, {
                title: disabled ? 'Enable step (Runner will run it)' : 'Disable step (Runner skips it)',
              })}
              {actionBtn('delete', 'Delete', I.trash)}
            </span>
          </div>
          {s.children && (
            <StepRows steps={s.children} depth={depth + 1} selectedId={selectedId}
              checkedIds={checkedIds} dropTarget={dropTarget}
              onSelect={onSelect} onAction={onAction} onContextMenu={onContextMenu}
              onToggleChecked={onToggleChecked} onRowDragOver={onRowDragOver}
              onRowDrop={onRowDrop} />
          )}
        </div>
        );
      })}
    </>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}

function StepBuilderPanel({ draft, metadataNote, notice, pageLabel, captureActive, recording, recordedCount, orgConnected, onClose, onAdd, onAddAndDo, onPrevStep, onNextStep, onRun, onStop, onSavePageObject, onToggleRecord, onReloadCapture }: {
  draft?: DraftResult | undefined;
  metadataNote?: string;
  notice?: string;
  pageLabel?: string;
  captureActive: boolean | null;
  recording: boolean;
  recordedCount: number;
  orgConnected: boolean;
  onClose: () => void;
  onAdd: (value: string, interaction: CaptureInteraction, matchMode: 'equals' | 'contains') => void;
  /** Add the step and run just that step now; resolves with the result. */
  onAddAndDo: (
    value: string,
    interaction: CaptureInteraction,
    matchMode: 'equals' | 'contains',
  ) => Promise<{ ok: boolean; message: string }>;
  onToggleRecord: () => void;
  onReloadCapture: () => void;
  onPrevStep: () => void;
  onNextStep: () => void;
  onRun: () => void;
  onStop: () => void;
  /** Save the captured field to page-objects.json; resolves with a user notice. */
  onSavePageObject: () => Promise<{ ok: boolean; message: string }>;
}) {
  const [doing, setDoing] = useState(false);
  const [doNotice, setDoNotice] = useState('');
  const [doError, setDoError] = useState('');
  useEffect(() => {
    setDoNotice('');
    setDoError('');
  }, [draft]);
  const addAndDo = async (value: string, interaction: CaptureInteraction, matchMode: 'equals' | 'contains') => {
    if (doing) return;
    setDoing(true);
    setDoNotice('');
    setDoError('');
    try {
      const result = await onAddAndDo(value, interaction, matchMode);
      if (result.ok) setDoNotice(result.message);
      else setDoError(result.message);
    } catch (error) {
      setDoError(
        error instanceof Error
          ? error.message
          : 'Add & Do failed before the step could run.',
      );
    } finally {
      setDoing(false);
    }
  };
  const [pageObjectNotice, setPageObjectNotice] = useState('');
  const [pageObjectError, setPageObjectError] = useState('');
  const [savingPageObject, setSavingPageObject] = useState(false);
  useEffect(() => {
    setPageObjectNotice('');
    setPageObjectError('');
  }, [draft]);
  const saveToPageObject = async () => {
    if (!draft || savingPageObject) return;
    setSavingPageObject(true);
    setPageObjectNotice('');
    setPageObjectError('');
    try {
      const result = await onSavePageObject();
      if (result.ok) setPageObjectNotice(result.message);
      else setPageObjectError(result.message);
    } catch (error) {
      setPageObjectError(error instanceof Error ? error.message : 'Saving to the page object failed.');
    } finally {
      setSavingPageObject(false);
    }
  };
  const [value, setValue] = useState(draft?.form.interaction.value || '');
  const isReference = draft?.form.fieldDetails.valueType === 'reference';
  const [interaction, setInteraction] = useState<CaptureInteraction>(
    draft?.form.interaction.type ?? 'set',
  );
  useEffect(() => {
    setValue(draft?.form.interaction.value || draft?.form.fieldDetails.picklistValues?.[0] || '');
    // Reference fields are lookups: search, then select the record.
    setInteraction(
      draft?.form.fieldDetails.valueType === 'reference' &&
        draft?.form.interaction.type === 'set'
        ? 'lookup'
        : (draft?.form.interaction.type ?? 'set'),
    );
  }, [draft]);
  const valueError =
    interaction === 'lookup' && !value.trim()
      ? 'Search text is required: type what to search for, then the matching record is selected.'
      : interaction === 'assert' && !value.trim()
        ? 'Expected value is required for a Read / Assert step.'
        : interaction === 'set' && !value.trim()
          ? 'Value is required, or choose Clear to empty the field.'
          : '';
  const [matchMode, setMatchMode] = useState<'equals' | 'contains'>('equals');
  const [aiFields, setAiFields] = useState(false);
  // AI Steps only ever lists the field actually captured — never a
  // hard-coded example field list.
  const fields = draft?.form.fieldDetails.label ? [draft.form.fieldDetails.label] : [];
  return (
    <div className="builder-overlay">
      <aside className="builder">
        <div className="builder-head">
          <div>
            <strong>Step Builder</strong>
            <span>Record steps from your org</span>
          </div>
          <button
            className={`record-toggle ${recording ? 'on' : ''}`}
            aria-pressed={recording}
            title={recording
              ? 'Recording clicks: every button/link click adds a step. Click to stop.'
              : 'Turn on to record navigation: every button/link click adds a step.'}
            onClick={onToggleRecord}
          >
            {recording ? `● Recording (${recordedCount})` : 'Record clicks'}
          </button>
          <button className="icon-btn" onClick={onClose} aria-label="Close Step Builder"><Icon d={I.x} size={16} /></button>
        </div>

        <ol className="builder-guide">
          <li>1 Navigate</li>
          <li>2 Right-click a field</li>
          <li>3 Set value or assertion</li>
          <li>4 Add to test</li>
        </ol>
        <div className="capture-status" role="status">
          {captureActive === null
            ? 'Checking capture on this page…'
            : captureActive
              ? `Capture ready on this page${pageLabel ? ` — ${pageLabel}` : ''}`
              : 'Capture not active on this page.'}
          {captureActive === false && (
            <button className="btn secondary small" onClick={onReloadCapture}>Reload</button>
          )}
        </div>
        {notice && <p className="capture-notice" role="status">{notice}</p>}

        <div className="transport">
          <button aria-label="Previous step" title="Select previous step" onClick={onPrevStep}><Icon d={I.prev} size={15} /></button>
          <button className="transport-play" aria-label="Run" title="Run test" onClick={onRun}><Icon d={I.play} size={15} /></button>
          <button aria-label="Next step" title="Select next step" onClick={onNextStep}><Icon d={I.next} size={15} /></button>
          <button aria-label="Stop" title="Stop run / close Step Builder" onClick={onStop}><Icon d={I.stop} size={13} /></button>
        </div>

        <div className="builder-body">
          {!draft && (
            <section className="card">
              <h3>Capture a step</h3>
              <p className="hint">
                Right-click a field, button, or text in the org to capture a step.
              </p>
              <ul className="hint capture-help">
                <li><strong>Field</strong> — set its value, or read &amp; assert it.</li>
                <li><strong>Button / link</strong> — adds a Click step.</li>
                <li><strong>Text</strong> — adds a check that the text is shown.</li>
                <li><strong>Navigation</strong> — turn on <em>Record clicks</em> above, then
                  click through the app (tabs, New, Save); each click becomes a step.</li>
              </ul>
              {metadataNote && <p className="hint">{metadataNote}</p>}
            </section>
          )}
          {draft && (
          <>
          <section className="card">
            <h3>Captured from</h3>
            <Field label="Main Page">
              <input value={[draft.form.pageStructure.mainPage, draft.form.pageStructure.screen].filter(Boolean).join(' ')} readOnly />
            </Field>
            {draft.form.pageStructure.modalTitle && (
              <Field label="Dialog"><input value={draft.form.pageStructure.modalTitle} readOnly /></Field>
            )}
          </section>

          <section className="card">
            <div className="card-head">
              <h3>Field</h3>
              <button
                className={`ai-pill ${aiFields ? 'on' : ''}`}
                title="Show the captured field for AI step drafting"
                onClick={() => setAiFields((v) => !v)}
              >
                <Icon d={I.wand} size={13} /> AI Steps
              </button>
            </div>
            {aiFields ? (
              <>
                <label className="check-row"><input type="checkbox" defaultChecked /> Select all fields</label>
                <div className="ai-grid">
                  {fields.map((f) => (
                    <label key={f} className="check-row"><input type="checkbox" defaultChecked /> {f}</label>
                  ))}
                </div>
                <p className="hint">AI drafts steps and realistic test data for the selected fields.</p>
              </>
            ) : (
              <>
                <Field label="Field">
                  <input value={`${draft.form.fieldDetails.label ?? ''} (${draft.form.fieldDetails.fieldApiName ?? 'unresolved'})`} readOnly />
                </Field>
                <Field label="Value Type">
                  <select
                    value={
                      draft?.form.fieldDetails.valueType === 'picklist'
                        ? 'Picklist'
                        : isReference
                          ? 'Lookup (reference)'
                          : 'Text'
                    }
                    disabled
                  >
                    <option>Text</option><option>Picklist</option><option>Variable</option>
                    <option>Lookup (reference)</option>
                  </select>
                </Field>
                {isReference && (
                  <p className="hint">
                    This is a lookup field. The step searches by the text below and selects
                    the matching record.
                  </p>
                )}
                <p className="hint metadata">
                  {`Identified from org metadata — ${draft.resolution.object}.${draft.resolution.fieldApiName} (${Math.round(draft.resolution.confidence * 100)}% confidence)`}
                </p>
                <p className="hint">{draft.description}</p>
                {metadataNote && <p className="hint">{metadataNote}</p>}
              </>
            )}
          </section>

          <section className="card">
            <h3>Action</h3>
            <Field label="Action">
              <select aria-label="Action" value={interaction} onChange={(e) => setInteraction(e.target.value as CaptureInteraction)}>
                <option value="set">Set value</option>
                {isReference && <option value="lookup">Set value (lookup search)</option>}
                <option value="clear">Clear value</option>
                <option value="click">Click</option>
                <option value="assert">Read &amp; Assert (check value)</option>
              </select>
            </Field>
            {interaction === 'assert' && (
              <>
                <Field label="Check">
                  <select aria-label="Match" value={matchMode} onChange={(e) => setMatchMode(e.target.value as 'equals' | 'contains')}>
                    <option value="equals">Equals</option>
                    <option value="contains">Contains</option>
                  </select>
                </Field>
                <p className="hint">
                  Assertion: the run fails if the value does not {matchMode === 'equals' ? 'equal' : 'contain'} the expected value below.
                </p>
              </>
            )}
            <Field label={interaction === 'assert' ? 'Expected value' : interaction === 'lookup' ? 'Search text / select value' : 'Value'}>
              {draft?.form.fieldDetails.picklistValues?.length ? (
                <select value={value} onChange={(e) => setValue(e.target.value)}>
                  {draft.form.fieldDetails.picklistValues.map((option) => (
                    <option key={option}>{option}</option>
                  ))}
                </select>
              ) : (
                <input aria-label={interaction === 'assert' ? 'Expected value' : 'Value'} value={value} onChange={(e) => setValue(e.target.value)} />
              )}
            </Field>
            {valueError && <p className="field-error" role="alert">{valueError}</p>}
          </section>

          </>
          )}
          <section className="card">
            <h3>Page Object</h3>
            <p className="hint">
              Save this captured field to page-objects.json in the project folder, so
              steps can reference it by screen and field name.
            </p>
            <button
              className="btn secondary"
              disabled={!draft || savingPageObject}
              title={
                !draft
                  ? 'Capture a field first: right-click a field in your org'
                  : 'Save this field to page-objects.json in the project folder'
              }
              onClick={() => void saveToPageObject()}
            >
              {savingPageObject ? 'Saving…' : 'Save field to Page Object'}
            </button>
            {!draft && (
              <p className="hint">No field captured yet. Right-click a field in your org first.</p>
            )}
            {pageObjectNotice && <p className="hint metadata" role="status">{pageObjectNotice}</p>}
            {pageObjectError && <p className="field-error" role="alert">{pageObjectError}</p>}
          </section>

        </div>

        {(doNotice || doError) && (
          <div className="builder-do-result">
            {doNotice && <p className="hint metadata" role="status">{doNotice}</p>}
            {doError && <p className="field-error" role="alert">{doError}</p>}
          </div>
        )}
        <p className="hint builder-foot-hint">
          <strong>Add to test</strong> puts the step in your checklist.
          <strong> Add &amp; Do</strong> also runs just this step in the org now, so you can see it work.
        </p>
        <div className="builder-foot">
          <button className="btn ghost" title="Close Step Builder without adding" onClick={onClose}>Cancel</button>
          <button
            className="btn secondary"
            disabled={!draft || Boolean(valueError) || doing}
            title={
              !draft
                ? 'Capture a field first: right-click a field in your org'
                : valueError || 'Add this step to the checklist'
            }
            onClick={() => onAdd(value, interaction, matchMode)}
          >
            Add to test
          </button>
          <button
            className="btn primary"
            disabled={!draft || Boolean(valueError) || doing}
            title={
              !draft
                ? 'Capture a field first: right-click a field in your org'
                : valueError ||
                  (orgConnected
                    ? 'Add this step and run just this step in your org now'
                    : 'Add this step and run it — needs a connected org')
            }
            onClick={() => void addAndDo(value, interaction, matchMode)}
          >
            {doing ? 'Running step…' : 'Add & Do'}
          </button>
        </div>
      </aside>
    </div>
  );
}

function PalettePanel({ onClose, onPick }: {
  onClose: () => void;
  onPick: (definition: StepTypeDefinition) => void;
}) {
  return (
    <div className="builder-overlay palette-overlay">
      <aside className="builder palette" aria-label="Step palette">
        <div className="builder-head">
          <div>
            <strong>Step Palette</strong>
            <span>Click a step type to add it, or drag it onto the Steps checklist</span>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close palette"><Icon d={I.x} size={16} /></button>
        </div>
        <div className="builder-body">
          {STEP_CATEGORIES.map((category) => (
            <section key={category} className="palette-group">
              <h3>{category}</h3>
              <div className="palette-grid">
                {(() => {
                  const definitions = stepTypesInCategory(category);
                  return category === 'Utility' &&
                    !definitions.some((definition) => definition.id === 'test.call')
                    ? [...definitions, CALL_TEST_DEFINITION]
                    : definitions;
                })().map((definition) => (
                  <button
                    key={definition.id}
                    className="palette-tile"
                    data-step-type={definition.id}
                    draggable
                    onDragStart={(event) => {
                      event.dataTransfer.setData(
                        'text/orgsaathi-step-type',
                        definition.id,
                      );
                      event.dataTransfer.setData('text/plain', definition.label);
                      event.dataTransfer.effectAllowed = 'copy';
                    }}
                    onClick={() => onPick(definition)}
                    title={`${definition.description} Click to add it, or drag it onto the Steps checklist.`}
                  >
                    <span className="palette-tile-label">{definition.label}</span>
                    <span className="palette-tile-desc">{definition.description}</span>
                    {definition.status === 'planned' && <span className="planned-badge">Planned</span>}
                  </button>
                ))}
              </div>
            </section>
          ))}
        </div>
      </aside>
    </div>
  );
}

function ConnectionsPanel({ connections, personas, defaultName, defaultEnvironment, onClose, onAdd, onActivatePersona, onRemovePersona }: {
  connections: Connection[];
  personas: PersonaSummary[];
  defaultName: string;
  defaultEnvironment: 'production' | 'sandbox';
  onClose: () => void;
  onAdd: (connection: Connection) => void;
  onActivatePersona: (id: string) => Promise<string>;
  onRemovePersona: (id: string) => void;
}) {
  const [name, setName] = useState(defaultName);
  const [clientId, setClientId] = useState('');
  const [environment, setEnvironment] = useState<'Production' | 'Sandbox'>(
    defaultEnvironment === 'production' ? 'Production' : 'Sandbox',
  );
  const [notice, setNotice] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [status, setStatus] = useState<SalesforceConnectionStatus | null>(null);

  useEffect(() => {
    let cancelled = false;
    void window.orgsaathi?.salesforceStatus().then((result) => {
      if (!cancelled && result.ok) setStatus(result.value);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const connect = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setNotice('Give the connection a name first, for example QA Org.');
      return;
    }
    if (!clientId.trim()) {
      setNotice('Enter the Consumer Key (client ID) from your External Client App.');
      return;
    }
    if (!window.orgsaathi) {
      setNotice('Sign-in runs in the desktop app; this browser preview cannot connect.');
      return;
    }
    setConnecting(true);
    setNotice('Opening the Salesforce login page in your browser…');
    try {
      const result = await window.orgsaathi.salesforceConnect({
        name: trimmed,
        clientId: clientId.trim(),
        environment: environment === 'Production' ? 'production' : 'sandbox',
      });
      if (!result.ok) {
        setNotice(result.error);
        return;
      }
      setStatus(result.value);
      onAdd({
        id: `conn-${Date.now()}`,
        name: trimmed,
        environment,
        status: 'Connected',
        ...(result.value.instanceUrl ? { instanceUrl: result.value.instanceUrl } : {}),
      });
      setName('');
      setNotice(
        `Connected to ${result.value.instanceUrl ?? 'your org'}.` +
          (result.value.warning ? ` ${result.value.warning}` : ''),
      );
    } finally {
      setConnecting(false);
    }
  };

  // Closing the panel (or cancelling) must release the local
  // callback server, or the next Connect fails on the busy port.
  const cancelConnect = async () => {
    await window.orgsaathi?.salesforceCancelConnect().catch(() => undefined);
  };
  const handleClose = () => {
    if (connecting) void cancelConnect();
    onClose();
  };

  const disconnect = async () => {
    if (!window.orgsaathi) return;
    const result = await window.orgsaathi.salesforceDisconnect();
    if (result.ok) {
      setStatus(result.value);
      setNotice('Disconnected. The stored sign-in has been removed from this computer.');
    } else {
      setNotice(result.error);
    }
  };

  return (
    <div className="builder-overlay">
      <aside className="builder connections" aria-label="Connections">
        <div className="builder-head">
          <div>
            <strong>Connections</strong>
            <span>Salesforce orgs this project can sign in to</span>
          </div>
          <button className="icon-btn" onClick={handleClose} aria-label="Close connections"><Icon d={I.x} size={16} /></button>
        </div>
        <div className="builder-body">
          <section className="card">
            <h3>Personas</h3>
            <p className="hint">Each persona is a saved sign-in. Switching makes that org and user active for capture, metadata and runs.</p>
            {personas.length === 0 && <p className="hint">No personas yet. Connect an org below and it is saved here.</p>}
            {personas.map((persona) => (
              <div key={persona.id} className="connection-row">
                <span className={`dot ${persona.active ? '' : 'dot-off'}`} />
                <span className="connection-name">{persona.name}</span>
                <span className="connection-env">{persona.instanceUrl ?? persona.environment}</span>
                <span className="connection-status">{persona.active ? 'Active' : persona.tokenStored === 'none' ? 'Not signed in' : 'Saved'}</span>
                <span className="persona-actions">
                  {!persona.active && (
                    <button className="btn secondary" onClick={() => void onActivatePersona(persona.id).then(setNotice)}>Switch</button>
                  )}
                  <button className="btn ghost" onClick={() => onRemovePersona(persona.id)}>Remove</button>
                </span>
              </div>
            ))}
          </section>

          <section className="card">
            <h3>Saved connections</h3>
            {connections.map((connection) => (
              <div key={connection.id} className="connection-row">
                <span className={`dot ${connection.status === 'Connected' ? '' : 'dot-off'}`} />
                <span className="connection-name">{connection.name}</span>
                <span className="connection-env">{connection.instanceUrl ?? connection.environment}</span>
                <span className="connection-status">{connection.status}</span>
              </div>
            ))}
            {status?.connected && (
              <p className="hint metadata">
                Signed in to {status.instanceUrl} ({status.environment}). Refresh token:{' '}
                {status.refreshTokenStored === 'safe-storage'
                  ? 'stored OS-encrypted'
                  : 'kept in memory only'}
                .
              </p>
            )}
          </section>

          <section className="card">
            <h3>Connect org</h3>
            <Field label="Connection name">
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="For example QA Org"
              />
            </Field>
            <Field label="Consumer Key (client ID)">
              <input
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
                placeholder="From your External Client App"
                autoComplete="off"
                spellCheck={false}
              />
            </Field>
            <Field label="Environment">
              <select
                value={environment}
                onChange={(e) => setEnvironment(e.target.value as 'Production' | 'Sandbox')}
              >
                <option>Sandbox</option>
                <option>Production</option>
              </select>
            </Field>
            <p className="hint">
              Connecting opens the Salesforce login page in your browser and signs in with
              OAuth and PKCE. Your password, multi-factor codes and single sign-on stay with
              Salesforce — OrgSaathi only receives a revocable access token. The app callback
              list must include http://localhost:1717/callback.
            </p>
            {notice && <p className="hint metadata">{notice}</p>}
          </section>
        </div>
        <div className="builder-foot">
          <button className="btn ghost" onClick={handleClose}>Close</button>
          {connecting && (
            <button
              className="btn secondary"
              onClick={() => {
                void cancelConnect();
                setNotice('Sign-in cancelled. You can connect again.');
              }}
            >
              Cancel sign-in
            </button>
          )}
          {status?.connected && (
            <button className="btn secondary" onClick={() => void disconnect()}>Disconnect</button>
          )}
          <button className="btn primary" onClick={() => void connect()} disabled={connecting}>
            {connecting ? 'Waiting for sign-in…' : 'Connect org'}
          </button>
        </div>
      </aside>
    </div>
  );
}


function OrgExplorer({ metadata, status, onRefresh, onAddApiCreate }: {
  metadata: MetadataObjectPayload[];
  status: MetadataStatus | null;
  onRefresh: () => void;
  onAddApiCreate: (object: MetadataObjectPayload) => void;
}) {
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({ Lead: true });
  const query = search.trim().toLowerCase();
  const visible = metadata.filter(
    (object) =>
      !query ||
      object.apiName.toLowerCase().includes(query) ||
      object.label.toLowerCase().includes(query) ||
      object.fields.some(
        (field) =>
          field.apiName.toLowerCase().includes(query) ||
          field.label.toLowerCase().includes(query),
      ),
  );
  const fetching = status?.phase === 'fetching';
  return (
    <main className="editor explorer">
      <div className="editor-head">
        <div>
          <h1>Org Explorer</h1>
          <p>
            {status && status.objectCount > 0
              ? `${status.objectCount} objects · ${status.fieldCount} fields` +
                (status.instanceUrl ? ` · ${status.instanceUrl}` : '') +
                (status.fetchedAt
                  ? ` · fetched ${new Date(status.fetchedAt).toLocaleString()}`
                  : '') +
                (status.stale ? ' · stale, refresh recommended' : '')
              : 'Connect an org and its metadata is fetched automatically.'}
          </p>
        </div>
        <button className="btn secondary" onClick={onRefresh} disabled={fetching}>
          <Icon d={I.cloud} size={14} /> {fetching ? 'Fetching…' : 'Refresh Metadata'}
        </button>
      </div>

      {fetching && status && (
        <section className="editor-card metadata-progress">
          <strong>Fetching org metadata… {status.fetched} of {status.total} objects</strong>
          <div className="progress explorer-progress">
            <span style={{ width: `${status.total ? (status.fetched / status.total) * 100 : 0}%` }} />
          </div>
          <p className="hint">Capture and the Explorer already work with the objects fetched so far.</p>
        </section>
      )}
      {status?.phase === 'error' && (
        <section className="validation-errors" role="alert">
          <strong>Metadata fetch failed</strong>
          <p>{status.error}</p>
        </section>
      )}
      {status && status.failures.length > 0 && (
        <p className="hint">
          {status.failures.length} objects could not be described and were skipped:{' '}
          {status.failures.slice(0, 6).join(', ')}
          {status.failures.length > 6 ? '…' : ''}
        </p>
      )}

      <div className="search explorer-search">
        <Icon d={I.search} size={14} />
        <input
          placeholder="Search objects and fields"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      {visible.length === 0 ? (
        <section className="editor-card">
          <p className="hint">
            {metadata.length === 0
              ? 'No metadata yet. Connect an org from Connections and OrgSaathi fetches it automatically.'
              : 'No objects or fields match that search.'}
          </p>
        </section>
      ) : (
        <div className="explorer-tree">
          {visible.map((object) => (
            <section key={object.apiName} className="explorer-object">
              <div
                className="explorer-object-head"
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData('text/orgsaathi-object', object.apiName);
                  e.dataTransfer.effectAllowed = 'copy';
                }}
                title="Drag onto the step checklist, or use Add API Create step"
              >
                <button
                  className="explorer-toggle"
                  onClick={() => setExpanded((cur) => ({ ...cur, [object.apiName]: !cur[object.apiName] }))}
                  aria-label={`${expanded[object.apiName] ? 'Collapse' : 'Expand'} ${object.apiName}`}
                >
                  <span className={`chev ${expanded[object.apiName] ? 'open' : ''}`}>
                    <Icon d={I.chevron} size={13} />
                  </span>
                  <strong>{object.label}</strong>
                  <span className="explorer-api">{object.apiName}</span>
                  {object.custom && <span className="planned-badge">Custom</span>}
                  <span className="tree-badge">{object.fields.length} fields</span>
                </button>
                <button className="btn secondary explorer-add" onClick={() => onAddApiCreate(object)}>
                  <Icon d={I.plus} size={13} /> Add API Create step
                </button>
              </div>
              {expanded[object.apiName] && (
                <table className="field-table">
                  <thead>
                    <tr><th>Field</th><th>API name</th><th>Type</th><th>Values / references</th></tr>
                  </thead>
                  <tbody>
                    {object.fields
                      .filter(
                        (field) =>
                          !query ||
                          object.apiName.toLowerCase().includes(query) ||
                          field.apiName.toLowerCase().includes(query) ||
                          field.label.toLowerCase().includes(query),
                      )
                      .map((field) => (
                        <tr key={field.apiName}>
                          <td>
                            {field.label}
                            {field.required && <span className="required-mark" title="Required"> *</span>}
                          </td>
                          <td className="explorer-api">{field.apiName}</td>
                          <td>{field.type}</td>
                          <td className="field-values">
                            {field.picklistValues.length > 0
                              ? field.picklistValues.join(', ')
                              : field.referenceTo.join(', ')}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              )}
            </section>
          ))}
        </div>
      )}
    </main>
  );
}



function FilesView({ tree, root, notice, running, orgConnected, concurrency, onOpenTest, onAction, onNewTest, onNewFolder, onRunMany }: {
  tree: ProjectTreeNode[];
  root: string;
  notice: string;
  running: boolean;
  orgConnected: boolean;
  concurrency: number;
  onOpenTest: (node: ProjectTreeNode) => void;
  onAction: (action: 'rename' | 'duplicate' | 'delete' | 'new-test' | 'new-folder', node: ProjectTreeNode) => void;
  onNewTest: () => void;
  onNewFolder: () => void;
  onRunMany: (nodes: ProjectTreeNode[]) => void;
}) {
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const rows: { node: ProjectTreeNode; depth: number }[] = [];
  const walk = (nodes: ProjectTreeNode[], depth: number) => {
    for (const node of nodes) {
      rows.push({ node, depth });
      if (node.children) walk(node.children, depth + 1);
    }
  };
  walk(tree, 0);
  const testNodes = rows.filter(({ node }) => node.kind === 'test').map(({ node }) => node);
  const selectedNodes = testNodes.filter((node) => selectedPaths.has(node.path));
  const allSelected = testNodes.length > 0 && selectedNodes.length === testNodes.length;
  const runAllHint = running
    ? 'A run is already in progress'
    : testNodes.length === 0
      ? 'Create a test first'
      : !orgConnected
        ? 'Connect an org first (Connections)'
        : `Run all ${testNodes.length} tests, ${concurrency} at a time`;
  const runSelectedHint = running
    ? 'A run is already in progress'
    : selectedNodes.length === 0
      ? 'Select at least one test with its checkbox'
      : !orgConnected
        ? 'Connect an org first (Connections)'
        : `Run the ${selectedNodes.length} selected tests, ${concurrency} at a time`;
  const toggleSelected = (node: ProjectTreeNode, checked: boolean) =>
    setSelectedPaths((cur) => {
      const next = new Set(cur);
      if (checked) next.add(node.path);
      else next.delete(node.path);
      return next;
    });
  return (
    <main className="editor files-view">
      <div className="editor-head">
        <div>
          <h1>Project files</h1>
          <p>{root || 'Project folder'}</p>
        </div>
        <div className="welcome-actions">
          <button
            className="btn primary"
            disabled={running || testNodes.length === 0 || !orgConnected}
            title={runAllHint}
            onClick={() => onRunMany(testNodes)}
          >
            <Icon d={I.play} size={14} /> Run all tests
          </button>
          <button
            className="btn secondary"
            disabled={running || selectedNodes.length === 0 || !orgConnected}
            title={runSelectedHint}
            onClick={() => onRunMany(selectedNodes)}
          >
            Run selected ({selectedNodes.length})
          </button>
          <button className="btn secondary" onClick={onNewTest}><Icon d={I.plus} size={14} /> New test</button>
          <button className="btn secondary" onClick={onNewFolder}><Icon d={I.folder} size={14} /> New folder</button>
        </div>
      </div>
      {notice && <p className="hint metadata" role="status">{notice}</p>}
      <section className="editor-card">
        {rows.length === 0 ? (
          <p className="hint">No files yet. Create a test or folder to start this project.</p>
        ) : (
          <table className="files-table">
            <thead><tr>
              <th>
                <input
                  type="checkbox"
                  aria-label="Select all tests"
                  checked={allSelected}
                  disabled={testNodes.length === 0}
                  title={testNodes.length === 0 ? 'No tests to select' : 'Select every test in the project'}
                  onChange={(e) =>
                    setSelectedPaths(e.target.checked ? new Set(testNodes.map((n) => n.path)) : new Set())
                  }
                />
              </th>
              <th>Name</th><th>Path</th><th>Type</th><th>Actions</th>
            </tr></thead>
            <tbody>
              {rows.map(({ node, depth }) => (
                <tr key={node.path}>
                  <td>
                    {node.kind === 'test' && (
                      <input
                        type="checkbox"
                        aria-label={`Select ${node.label} to run`}
                        checked={selectedPaths.has(node.path)}
                        onChange={(e) => toggleSelected(node, e.target.checked)}
                      />
                    )}
                  </td>
                  <td style={{ paddingLeft: 12 + depth * 18 }}>
                    <Icon d={node.kind === 'folder' ? I.folder : I.flask} size={14} /> {node.label}
                    {node.badge ? ` (${node.badge})` : ''}
                  </td>
                  <td className="hint">{node.path}</td>
                  <td>{node.kind === 'folder' ? 'Folder' : 'Test case'}</td>
                  <td>
                    {node.kind === 'test' && (
                      <button className="btn secondary" onClick={() => onOpenTest(node)}>Open</button>
                    )}{' '}
                    <button className="btn ghost" onClick={() => onAction('rename', node)}>Rename</button>{' '}
                    {node.kind === 'test' && (
                      <button className="btn ghost" onClick={() => onAction('duplicate', node)}>Duplicate</button>
                    )}{' '}
                    <button className="btn ghost" onClick={() => onAction('delete', node)}>Delete</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </main>
  );
}

function WelcomeScreen({ projectName, projectRoot, recentTests, orgConnected, hasTest, hasSteps, hasRun, onCreateTest, onConnect, onOpenFile, onOpenTest }: {
  projectName: string;
  projectRoot: string;
  recentTests: ProjectTreeNode[];
  orgConnected: boolean;
  hasTest: boolean;
  hasSteps: boolean;
  hasRun: boolean;
  onCreateTest: () => void;
  onConnect: () => void;
  onOpenFile: () => void;
  onOpenTest: (node: ProjectTreeNode) => void;
}) {
  const checklist = [
    { label: 'Create a connection', detail: 'Connections live inside this project. Sign in with OAuth — no password is stored.', done: orgConnected },
    { label: 'Metadata fetched', detail: 'Org metadata downloads automatically after connecting.', done: orgConnected },
    { label: 'Create a test', detail: 'Start a test case in this project.', done: hasTest },
    { label: 'Record with Step Builder', detail: 'Right-click fields in your org to add steps.', done: hasSteps },
    { label: 'Run and review', detail: 'Execute the test and read plain-language results.', done: hasRun },
  ];
  return (
    <main className="editor welcome">
      <div className="welcome-hero">
        <span className="welcome-logo"><Icon d={I.check} size={26} /></span>
        <div>
          <h1>Welcome to OrgSaathi</h1>
          <p>Metadata-first Salesforce test automation. Record tests against your org, run them anywhere, and read results in plain language.</p>
        </div>
      </div>
      <div className="welcome-actions">
        <button className="btn primary welcome-cta" onClick={onCreateTest}>
          <Icon d={I.plus} size={15} /> Create your first test
        </button>
        <button className="btn secondary welcome-cta" onClick={onConnect}>
          <Icon d={I.cloud} size={15} /> Create a connection
        </button>
        <button className="btn ghost welcome-cta" onClick={onOpenFile}>
          <Icon d={I.files} size={15} /> Open a test file…
        </button>
      </div>
      <div className="welcome-grid">
        <section className="editor-card welcome-card">
          <h2>Getting started</h2>
          <ol className="welcome-checklist">
            {checklist.map((item, i) => (
              <li key={item.label} className={item.done ? 'done' : ''}>
                <span className="welcome-step">{item.done ? <Icon d={I.check} size={12} /> : i + 1}</span>
                <span>
                  <strong>{item.label}</strong>
                  <span className="hint">{item.detail}</span>
                </span>
              </li>
            ))}
          </ol>
        </section>
        <section className="editor-card welcome-card">
          <h2>{projectName}</h2>
          {projectRoot && <p className="hint welcome-root" title={projectRoot}>{projectRoot}</p>}
          {recentTests.length > 0 ? (
            <>
              <p className="hint">Recent tests in this project</p>
              <div className="welcome-recent">
                {recentTests.slice(0, 6).map((node) => (
                  <button key={node.path} className="welcome-recent-row" onClick={() => onOpenTest(node)}>
                    <span className="tree-flask"><Icon d={I.flask} size={14} /></span>
                    <span className="tree-label">{node.label}</span>
                    {node.badge && <span className="tree-badge">{node.badge}</span>}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <p className="hint">No tests yet. Your test cases are stored as JSON files in the project folder, ready to version in git.</p>
          )}
        </section>
      </div>
    </main>
  );
}


function ProjectsHome({ workspace, notice, onCreate, onOpen, onRemoveRecent }: {
  workspace: WorkspaceState | null;
  notice: string;
  onCreate: (name: string, folder: string) => void;
  onOpen: (folder?: string) => void;
  onRemoveRecent: (path: string) => void;
}) {
  const [name, setName] = useState('');
  const [folder, setFolder] = useState('');
  const recents = workspace?.recents ?? [];
  const pickFolder = async () => {
    const result = await window.orgsaathi?.workspacePickFolder();
    if (result?.ok && result.value) setFolder(result.value);
  };
  return (
    <main className="projects-home">
      <div className="welcome-hero">
        <span className="welcome-logo"><Icon d={I.check} size={26} /></span>
        <div>
          <h1>OrgSaathi</h1>
          <p>Metadata-first Salesforce test automation. Open a project to create connections, record tests against your org, and run them anywhere.</p>
        </div>
      </div>
      {notice && <p className="hint metadata projects-notice" role="alert">{notice}</p>}
      <div className="welcome-grid projects-grid">
        <section className="editor-card welcome-card">
          <h2>Create project</h2>
          <p className="hint">A project holds its connections, Environment Profiles, settings and tests in one folder.</p>
          <Field label="Project name">
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="For example Sales Regression" autoFocus />
          </Field>
          <Field label="Project folder (optional)">
            <span className="folder-row">
              <input
                value={folder}
                onChange={(e) => setFolder(e.target.value)}
                placeholder={workspace ? `Default: ${workspace.defaultProjectsDir}` : 'Default location'}
              />
              <button className="btn secondary" onClick={() => void pickFolder()}>Browse…</button>
            </span>
          </Field>
          <button
            className="btn primary welcome-cta"
            disabled={!name.trim()}
            onClick={() => onCreate(name.trim(), folder.trim())}
          >
            <Icon d={I.plus} size={15} /> Create project
          </button>
          <button className="btn ghost welcome-cta" onClick={() => onOpen()}>
            <Icon d={I.files} size={15} /> Open existing project…
          </button>
          <p className="hint">
            Joining a shared project? Clone it first with{' '}
            <code>git clone &lt;repository-url&gt;</code>, then open the cloned folder with
            Open existing project.
          </p>
        </section>
        <section className="editor-card welcome-card">
          <h2>Recent projects</h2>
          {recents.length === 0 ? (
            <p className="hint">No projects yet. Create your first project to get started — connections and tests are created inside it.</p>
          ) : (
            <div className="welcome-recent">
              {recents.map((recent) => (
                <div key={recent.path} className="recent-row">
                  <button className="welcome-recent-row recent-open" onClick={() => onOpen(recent.path)}>
                    <span className="tree-folder"><Icon d={I.folder} size={16} /></span>
                    <span className="recent-text">
                      <strong>{recent.name}</strong>
                      <span className="hint">{recent.path}</span>
                    </span>
                  </button>
                  <button
                    className="icon-btn"
                    aria-label={`Remove ${recent.name} from recent projects`}
                    title="Remove from recent projects"
                    onClick={() => onRemoveRecent(recent.path)}
                  >
                    <Icon d={I.x} size={14} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}


/* Electron does not implement window.prompt (it returns null without
   showing anything), so name entry must be an in-app dialog. */

type CreateTestDialogState = {
  id?: number;
  folders: string[];
  initialFolder: string;
  onSubmit: (name: string, folder: string, salesforceApp: string) => Promise<string | null>;
};

/**
 * New test case dialog: name, folder, and the Salesforce app the
 * Step Builder opens for this test (Sales / Service / Marketing /
 * custom app developer name / org home).
 */
function CreateTestDialog({ dialog, onClose }: {
  dialog: CreateTestDialogState;
  onClose: (id?: number) => void;
}) {
  const dialogId = dialog.id;
  const [name, setName] = useState('');
  const [folder, setFolder] = useState(dialog.initialFolder);
  const [appChoice, setAppChoice] = useState('');
  const [customApp, setCustomApp] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!name.trim()) { setError('Test case name is required.'); return; }
    const app = appChoice === CUSTOM_APP_VALUE ? customApp.trim() : appChoice;
    if (appChoice === CUSTOM_APP_VALUE && !app) {
      setError('Custom app developer name is required, or choose a standard app.');
      return;
    }
    const appError = validateSalesforceApp(app);
    if (appError) { setError(appError); return; }
    setBusy(true);
    const err = await dialog.onSubmit(name.trim(), folder, app);
    setBusy(false);
    if (err) setError(err); else onClose(dialogId);
  };
  return (
    <div className="builder-overlay dialog-overlay" role="dialog" aria-modal="true" aria-label="New test case">
      <form className="name-dialog" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <div className="builder-head">
          <div><strong>New test case</strong></div>
          <button type="button" className="icon-btn" aria-label="Close dialog" onClick={() => onClose(dialogId)}>
            <Icon d={I.x} size={16} />
          </button>
        </div>
        <div className="name-dialog-body">
          <Field label="Test case name">
            <input value={name} onChange={(e) => setName(e.target.value)} autoFocus aria-label="Test case name" />
          </Field>
          <Field label="Folder">
            <select value={folder} onChange={(e) => setFolder(e.target.value)} aria-label="Folder">
              <option value="">Project root</option>
              {dialog.folders.map((f) => <option key={f} value={f}>{f}</option>)}
            </select>
          </Field>
          <Field label="Salesforce app">
            <select value={appChoice} onChange={(e) => setAppChoice(e.target.value)} aria-label="Salesforce app">
              {SALESFORCE_APPS.map((option) => (
                <option key={option.value || 'home'} value={option.value}>{option.label}</option>
              ))}
              <option value={CUSTOM_APP_VALUE}>Custom app…</option>
            </select>
          </Field>
          {appChoice === CUSTOM_APP_VALUE && (
            <Field label="Custom app developer name">
              <input
                value={customApp}
                onChange={(e) => setCustomApp(e.target.value)}
                placeholder="For example My_Console"
                aria-label="Custom app developer name"
              />
            </Field>
          )}
          <p className="hint">
            The Step Builder opens directly in this app when you record this test.
            You can change it later in Test Settings.
          </p>
          {error && <p className="hint dialog-error" role="alert">{error}</p>}
        </div>
        <div className="builder-foot">
          <button type="button" className="btn ghost" onClick={() => onClose(dialogId)}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy}>
            {busy ? 'Working…' : 'Create test'}
          </button>
        </div>
      </form>
    </div>
  );
}

type NameDialogState = {
  id?: number;
  title: string;
  label: string;
  initial: string;
  confirmLabel: string;
  danger?: boolean;
  message?: string;
  onSubmit: (name: string) => Promise<string | null>;
};

function NameDialog({ dialog, onClose }: { dialog: NameDialogState; onClose: (id?: number) => void }) {
  const dialogId = dialog.id;
  const [name, setName] = useState(dialog.initial);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (dialog.message) {
      setBusy(true);
      const err = await dialog.onSubmit(name);
      setBusy(false);
      if (err) setError(err); else onClose(dialogId);
      return;
    }
    if (!name.trim()) { setError(`${dialog.label} is required.`); return; }
    setBusy(true);
    const err = await dialog.onSubmit(name.trim());
    setBusy(false);
    if (err) setError(err); else onClose(dialogId);
  };
  return (
    <div className="builder-overlay dialog-overlay" role="dialog" aria-modal="true" aria-label={dialog.title}>
      <form
        className="name-dialog"
        onSubmit={(e) => { e.preventDefault(); void submit(); }}
      >
        <div className="builder-head">
          <div><strong>{dialog.title}</strong></div>
          <button type="button" className="icon-btn" aria-label="Close dialog" onClick={() => onClose(dialogId)}>
            <Icon d={I.x} size={16} />
          </button>
        </div>
        <div className="name-dialog-body">
          {dialog.message ? (
            <p>{dialog.message}</p>
          ) : (
            <Field label={dialog.label}>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoFocus
                aria-label={dialog.label}
              />
            </Field>
          )}
          {error && <p className="hint dialog-error" role="alert">{error}</p>}
        </div>
        <div className="builder-foot">
          <button type="button" className="btn ghost" onClick={() => onClose(dialogId)}>Cancel</button>
          <button type="submit" className={`btn ${dialog.danger ? 'danger' : 'primary'}`} disabled={busy}>
            {busy ? 'Working…' : dialog.confirmLabel}
          </button>
        </div>
      </form>
    </div>
  );
}

export default function App() {
  const query = new URLSearchParams(window.location.search);
  const [rail, setRail] = useState(() =>
    query.get('plans') === '1' ? 'plans' : query.get('explorer') === '1' ? 'explorer' : query.get('executions') === '1' ? 'executions' : query.get('settings') === '1' ? 'settings' : 'tests',
  );
  const [steps, setSteps] = useState<UiStep[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [builderOpen, setBuilderOpen] = useState(() => query.get('builder') === '1');
  const [paletteOpen, setPaletteOpen] = useState(() => query.get('palette') === '1');
  const [connectionsOpen, setConnectionsOpen] = useState(() => query.get('connections') === '1');
  const [aiOpen, setAiOpen] = useState(() => query.get('ai') === '1');
  const [connections, setConnections] = useState<Connection[]>([]);
  const [activeRunIds, setActiveRunIds] = useState<string[]>([]);
  const [startingRun, setStartingRun] = useState(false);
  const [runMode, setRunMode] = useState<RunMode>('run');
  const [debugState, setDebugState] = useState<DebugSessionState | null>(null);
  const [debugBusy, setDebugBusy] = useState(false);
  const [selectedPersonaIds, setSelectedPersonaIds] = useState<string[]>([]);
  const [multiOrgBusy, setMultiOrgBusy] = useState(false);
  const [multiOrgResult, setMultiOrgResult] = useState<MultiOrgRunResult | null>(null);
  const debugActive =
    debugState !== null && (debugState.status === 'running' || debugState.status === 'paused');
  const running = startingRun || activeRunIds.length > 0 || debugActive || multiOrgBusy;
  const [currentTest, setCurrentTest] = useState<TestCase | null>(null);
  const [currentPath, setCurrentPath] = useState<string | undefined>(undefined);
  const [projectErrors, setProjectErrors] = useState<string[]>([]);
  const [projectNotice, setProjectNotice] = useState('');
  const [captureDraft, setCaptureDraft] = useState<DraftResult | undefined>(undefined);
  const [captureSnapshot, setCaptureSnapshot] = useState<ElementSnapshot | undefined>(undefined);
  const [captureResolution, setCaptureResolution] = useState<FieldResolution | undefined>(undefined);
  const [metadata, setMetadata] = useState<MetadataObjectPayload[]>([]);
  const [metadataStatus, setMetadataStatus] = useState<MetadataStatus | null>(null);
  const [captureMetadataNote, setCaptureMetadataNote] = useState('');
  const [captureNotice, setCaptureNotice] = useState('');
  const [capturePageLabel, setCapturePageLabel] = useState('');
  const [captureActive, setCaptureActive] = useState<boolean | null>(null);
  const [recording, setRecording] = useState(false);
  const [recordedCount, setRecordedCount] = useState(0);
  const [runHistory, setRunHistory] = useState<RunRecord[]>([]);
  const [liveRuns, setLiveRuns] = useState<LiveRun[]>([]);
  const [pausedRuns, setPausedRuns] = useState<PausedRun[]>([]);
  const [pauseOnError, setPauseOnError] = useState(true);
  const [runNotice, setRunNotice] = useState('');
  const [settings, setSettings] = useState<AppSettings>({
    density: 'comfortable',
    defaultEnvironment: 'sandbox',
    defaultConnectionName: '',
    runner: {
      pauseOnError: true,
      screenshotOnFailure: true,
      recordVideo: true,
      screenshotEveryStep: false,
      concurrency: 2,
      retryCount: 0,
    },
  });
  const [profiles, setProfiles] = useState<EnvironmentProfile[]>([]);
  const [activeProfileId, setActiveProfileId] = useState<string | null>(null);
  const [personas, setPersonas] = useState<PersonaSummary[]>([]);
  const [projectTree, setProjectTree] = useState<ProjectTreeNode[]>([]);
  const [projectRoot, setProjectRoot] = useState('');
  const [selectedTreePath, setSelectedTreePath] = useState('');
  const [workspace, setWorkspace] = useState<WorkspaceState | null>(null);
  const [workspaceNotice, setWorkspaceNotice] = useState('');
  const [gitStatus, setGitStatus] = useState<GitStatusView | null>(null);
  const [nameDialog, setNameDialog] = useState<NameDialogState | null>(null);
  const openNameDialog = (dialog: NameDialogState) =>
    setNameDialog({ ...dialog, id: Date.now() + Math.random() });
  const [createTestDialog, setCreateTestDialog] = useState<CreateTestDialogState | null>(null);
  const [treeTab, setTreeTab] = useState<'all' | 'recent' | 'favourites'>('all');
  const [treeSearch, setTreeSearch] = useState('');
  const [editorTab, setEditorTab] = useState<'settings' | 'assertions' | 'data' | 'variables' | 'testSettings' | 'dataFactory'>('settings');
  const [checkedStepIds, setCheckedStepIds] = useState<string[]>([]);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  const [runningSingleStep, setRunningSingleStep] = useState(false);
  const [insertRequest, setInsertRequest] = useState<{ name: string; nonce: number } | null>(null);
  const [referenceGraph, setReferenceGraph] = useState<Record<string, string[]>>({});
  const [stepMenu, setStepMenu] = useState<{ stepId: string; x: number; y: number } | null>(null);
  const projectTestNodes = (() => {
    const found: ProjectTreeNode[] = [];
    const walk = (nodes: ProjectTreeNode[]) => {
      for (const node of nodes) {
        if (node.kind === 'test') found.push(node);
        if (node.children) walk(node.children);
      }
    };
    walk(projectTree);
    return found;
  })();
  const projectTestNames = projectTestNodes.map((node) => node.label);

  // Reference graph (who calls / sets up whom) for cycle warnings.
  useEffect(() => {
    if (!window.orgsaathi || projectTestNodes.length === 0) return;
    let cancelled = false;
    void (async () => {
      const graph: Record<string, string[]> = {};
      for (const node of projectTestNodes) {
        const result = await window.orgsaathi!.treeRead(node.path);
        if (result.ok) {
          graph[node.label] = referencedTests(
            result.value.testCase as Record<string, unknown>,
          );
        }
      }
      if (!cancelled) setReferenceGraph(graph);
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectTree, currentTest?.name]);
  const projectOpen = Boolean(workspace?.open);
  const activeProfile = profiles.find((p) => p.id === activeProfileId) ?? null;

  useEffect(() => {
    if (!window.orgsaathi) return;
    let cancelled = false;
    const loadMetadata = async () => {
      const result = await window.orgsaathi?.metadataGet();
      if (!cancelled && result?.ok) {
        setMetadata(result.value.objects);
        setMetadataStatus(result.value.status);
      }
    };
    void loadMetadata();
    const offProgress = window.orgsaathi.onMetadataProgress((status) => {
      setMetadataStatus(status);
      if (status.phase === 'ready') void loadMetadata();
    });
    return () => {
      cancelled = true;
      offProgress();
    };
  }, []);

  const loadStudio = async () => {
    if (!window.orgsaathi) return;
    const [settingsResult, profilesResult, personasResult, treeResult, metadataResult, historyResult] =
      await Promise.all([
        window.orgsaathi.settingsGet(),
        window.orgsaathi.profilesList(),
        window.orgsaathi.personasList(),
        window.orgsaathi.treeList(),
        window.orgsaathi.metadataGet(),
        window.orgsaathi.runnerHistory(),
      ]);
    if (settingsResult.ok) {
      setSettings(settingsResult.value);
      setPauseOnError(settingsResult.value.runner.pauseOnError);
    }
    if (profilesResult.ok) {
      setProfiles(profilesResult.value.profiles);
      setActiveProfileId(profilesResult.value.activeId);
    }
    if (personasResult.ok) setPersonas(personasResult.value);
    if (treeResult.ok) {
      setProjectTree(treeResult.value.nodes);
      setProjectRoot(treeResult.value.root);
    }
    if (metadataResult.ok) {
      setMetadata(metadataResult.value.objects);
      setMetadataStatus(metadataResult.value.status);
    }
    if (historyResult.ok) setRunHistory(historyResult.value);
    const gitResult = await window.orgsaathi.gitStatus();
    setGitStatus(gitResult.ok ? gitResult.value : null);
  };

  const refreshRunHistory = async (): Promise<string | null> => {
    if (!window.orgsaathi) return 'Runner history is unavailable in this build.';
    const result = await window.orgsaathi.runnerHistory();
    if (!result.ok) return result.error;
    setRunHistory(result.value);
    return null;
  };

  const applyWorkspace = (result: IpcResult<WorkspaceState>) => {
    if (!result.ok) {
      setWorkspaceNotice(result.error);
      return;
    }
    setWorkspaceNotice('');
    setWorkspace(result.value);
    if (result.value.open) {
      setRail('tests');
      {
        setCurrentTest(null);
        setSteps([]);
        setSelectedId('');
        setCurrentPath(undefined);
        setConnections([]);
        setProjectErrors([]);
        setProjectNotice('');
      }
      void loadStudio();
    } else {
      setCurrentTest(null);
      setSteps([]);
      setPersonas([]);
      setProfiles([]);
      setActiveProfileId(null);
      setProjectTree([]);
      setProjectRoot('');
      setMetadata([]);
      setMetadataStatus(null);
      setRunHistory([]);
      setGitStatus(null);
    }
  };

  useEffect(() => {
    if (!window.orgsaathi) {
      setWorkspace({ open: null, recents: [], defaultProjectsDir: '' });
      setWorkspaceNotice('Projects run in the desktop app; this browser preview cannot create or open them.');
      return;
    }
    void window.orgsaathi.workspaceState().then(applyWorkspace);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const applyProfiles = (result: IpcResult<ProfilesState>) => {
    if (result.ok) {
      setProfiles(result.value.profiles);
      setActiveProfileId(result.value.activeId);
    } else setProjectNotice(result.error);
  };

  const updateSettings = (patch: Partial<AppSettings>) => {
    setSettings((cur) => ({ ...cur, ...patch, runner: { ...cur.runner, ...(patch.runner ?? {}) } }));
    if (patch.runner?.pauseOnError !== undefined) setPauseOnError(patch.runner.pauseOnError);
    void window.orgsaathi?.settingsUpdate(patch).then((result) => {
      if (result.ok) setSettings(result.value);
    });
  };

  const activatePersona = async (id: string): Promise<string> => {
    if (!window.orgsaathi) return 'Switching personas runs in the desktop app.';
    const result = await window.orgsaathi.personasActivate(id);
    if (!result.ok) return result.error;
    setPersonas(result.value.personas);
    const persona = result.value.personas.find((p) => p.active);
    return `Active persona: ${persona?.name ?? 'switched'} (${result.value.status.instanceUrl ?? ''}). Metadata is refreshing.`;
  };

  const openTreeTest = async (node: ProjectTreeNode) => {
    setSelectedTreePath(node.path);
    if (!window.orgsaathi) return;
    const result = await window.orgsaathi.treeRead(node.path);
    if (!result.ok) {
      setProjectErrors(result.error.split('\n'));
      return;
    }
    const loaded = result.value.testCase as TestCase;
    const loadedSteps = toUiSteps(loaded);
    setCurrentTest(loaded);
    setCurrentPath(result.value.path);
    setSteps(loadedSteps);
    setEditorTab('settings');
    if (loadedSteps[0]) setSelectedId(flatten(loadedSteps)[0]!.id);
    setProjectErrors([]);
    setProjectNotice(`Opened ${node.path}`);
  };


  const findTreeNode = (nodes: ProjectTreeNode[], label: string): ProjectTreeNode | undefined => {
    for (const node of nodes) {
      if (node.kind === 'test' && node.label === label) return node;
      const found = node.children ? findTreeNode(node.children, label) : undefined;
      if (found) return found;
    }
    return undefined;
  };

  const createTestIn = async (folder: string, name: string, salesforceApp = ''): Promise<string | null> => {
    if (!window.orgsaathi) return 'Creating tests runs in the desktop app.';
    const result = await window.orgsaathi.treeCreateTest(
      folder, name,
      activeProfile?.connection || settings.defaultConnectionName ||
        personas.find((persona) => persona.active)?.name || '',
      salesforceApp,
    );
    if (!result.ok) return result.error;
    setProjectTree(result.value);
    const created = findTreeNode(result.value, name);
    if (created) {
      await openTreeTest(created);
      setProjectNotice(`Created ${name}. Record steps with the Step Builder or add them from the palette.`);
    } else {
      setProjectNotice(`Created ${name}.`);
    }
    return null;
  };

  const createFolderIn = async (folder: string, name: string): Promise<string | null> => {
    if (!window.orgsaathi) return 'Creating folders runs in the desktop app.';
    const result = await window.orgsaathi.treeCreateFolder(folder, name);
    if (!result.ok) return result.error;
    setProjectTree(result.value);
    setProjectNotice(`Created folder ${name}.`);
    return null;
  };

  const projectFolders = (): string[] => {
    const out: string[] = [];
    const walk = (nodes: ProjectTreeNode[]) => {
      for (const node of nodes) {
        if (node.kind === 'folder') {
          out.push(node.path);
          if (node.children) walk(node.children);
        }
      }
    };
    walk(projectTree);
    return out;
  };

  const openCreateTest = (initialFolder: string) => {
    setCreateTestDialog({
      id: Date.now() + Math.random(),
      folders: projectFolders(),
      initialFolder,
      onSubmit: (name, folder, salesforceApp) => createTestIn(folder, name, salesforceApp),
    });
  };

  const treeAction = async (
    action: 'rename' | 'duplicate' | 'delete' | 'new-test' | 'new-folder',
    node: ProjectTreeNode,
  ) => {
    if (!window.orgsaathi) { setProjectNotice('Project actions run in the desktop app.'); return; }
    if (action === 'new-test') {
      openCreateTest(node.path);
      return;
    }
    if (action === 'new-folder') {
      openNameDialog({
        title: 'New folder', label: 'Folder name', initial: '',
        confirmLabel: 'Create folder',
        onSubmit: (name) => createFolderIn(node.path, name),
      });
      return;
    }
    if (action === 'rename') {
      openNameDialog({
        title: 'Rename', label: 'New name', initial: node.label,
        confirmLabel: 'Rename',
        onSubmit: async (name) => {
          if (name === node.label) return null;
          const result = await window.orgsaathi!.treeRename(node.path, name);
          if (!result.ok) return result.error;
          setProjectTree(result.value);
          setProjectNotice('Project updated.');
          return null;
        },
      });
      return;
    }
    if (action === 'delete') {
      openNameDialog({
        title: 'Delete', label: '', initial: '', confirmLabel: 'Delete', danger: true,
        message: `Delete ${node.label}? This removes it from the project folder.`,
        onSubmit: async () => {
          const result = await window.orgsaathi!.treeRemove(node.path);
          if (!result.ok) return result.error;
          setProjectTree(result.value);
          setProjectNotice('Project updated.');
          return null;
        },
      });
      return;
    }
    const result = await window.orgsaathi.treeDuplicate(node.path);
    if (result.ok) {
      setProjectTree(result.value);
      setProjectNotice('Project updated.');
    } else setProjectNotice(result.error);
  };

  const newRootTest = () => {
    openCreateTest('');
  };

  const newRootFolder = () => {
    openNameDialog({
      title: 'New folder', label: 'Folder name', initial: '',
      confirmLabel: 'Create folder',
      onSubmit: (name) => createFolderIn('', name),
    });
  };

  useEffect(() => {
    if (!window.orgsaathi) return;
    void window.orgsaathi.runnerHistory().then((result) => {
      if (result.ok) setRunHistory(result.value);
    });
    return window.orgsaathi.onRunEvent((event) => {
      // Parallel runs: every event carries its runId, and live state is
      // kept per run so concurrent tests never overwrite each other.
      if (event.type === 'started') {
        setStartingRun(false);
        setActiveRunIds((cur) => (cur.includes(event.runId) ? cur : [...cur, event.runId]));
        setLiveRuns((cur) => {
          const fresh: LiveRun = {
            runId: event.runId,
            testName: event.testName,
            totalSteps: event.totalSteps,
            results: [],
            status: 'running',
            attempt: 1,
          };
          // A new batch replaces finished cards; running cards stay.
          return [...cur.filter((run) => run.status === 'running' && run.runId !== event.runId), fresh];
        });
        setRunNotice(`Running ${event.testName} (${event.totalSteps} steps)…`);
        setSteps((cur) => {
          const reset = (list: UiStep[]): UiStep[] =>
            list.map((s) => ({ ...s, status: 'pending' as const, ...(s.children ? { children: reset(s.children) } : {}) }));
          return reset(cur);
        });
      } else if (event.type === 'step') {
        setLiveRuns((cur) =>
          cur.map((run) =>
            run.runId === event.runId
              ? { ...run, results: [...run.results, event.result] }
              : run,
          ),
        );
        setSteps((cur) => {
          const apply = (list: UiStep[]): UiStep[] =>
            list.map((s) => ({
              ...s,
              status: s.id === event.result.stepId ? event.result.status : s.status,
              ...(s.children ? { children: apply(s.children) } : {}),
            }));
          return apply(cur);
        });
      } else if (event.type === 'retry') {
        setLiveRuns((cur) =>
          cur.map((run) =>
            run.runId === event.runId
              ? { ...run, attempt: event.attempt, maxAttempts: event.maxAttempts, results: [] }
              : run,
          ),
        );
        setRunNotice(
          `Retrying ${event.testName}: attempt ${event.attempt} of ${event.maxAttempts}…`,
        );
      } else if (event.type === 'paused') {
        setPausedRuns((cur) => [
          ...cur.filter((paused) => paused.runId !== event.runId),
          { runId: event.runId, reason: event.reason, result: event.result },
        ]);
        setRail('executions');
      } else if (event.type === 'finished') {
        setActiveRunIds((cur) => cur.filter((id) => id !== event.runId));
        setPausedRuns((cur) => cur.filter((paused) => paused.runId !== event.runId));
        setLiveRuns((cur) =>
          cur.map((run) =>
            run.runId === event.runId
              ? {
                  ...run,
                  status: event.record.status,
                  results: event.record.results,
                  attempts: event.record.attempts,
                  flaky: event.record.flaky,
                  attempt: event.record.attempts ?? run.attempt,
                }
              : run,
          ),
        );
        setRunHistory((cur) => [event.record, ...cur.filter((r) => r.id !== event.record.id)]);
        setRunNotice(
          `${event.record.testName} ${event.record.status}` +
            `${event.record.flaky ? ` (flaky, passed on attempt ${event.record.attempts})` : ''}: ` +
            `${event.record.summary.passed}/${event.record.summary.total} steps passed.`,
        );
      } else if (event.type === 'failed') {
        setStartingRun(false);
        setActiveRunIds((cur) => cur.filter((id) => id !== event.runId));
        setPausedRuns((cur) => cur.filter((paused) => paused.runId !== event.runId));
        setLiveRuns((cur) =>
          cur.map((run) =>
            run.runId === event.runId ? { ...run, status: 'failed', error: event.error } : run,
          ),
        );
        setRunNotice(event.error);
      }
    });
  }, []);

  useEffect(() => {
    if (!window.orgsaathi) return;
    return window.orgsaathi.onDebugState((state) => {
      setDebugState(state);
      // Reflect step results and the current step in the checklist.
      const statusById = new Map(state.results.map((r) => [r.stepId, r.status]));
      setSteps((cur) => {
        const apply = (list: UiStep[]): UiStep[] =>
          list.map((entry) => ({
            ...entry,
            status: statusById.get(entry.id) ?? entry.status,
            ...(entry.children ? { children: apply(entry.children) } : {}),
          }));
        return apply(cur);
      });
      if (state.currentStep) setSelectedId(state.currentStep.stepId);
      if (state.record) {
        const record = state.record;
        setRunHistory((cur) => [record, ...cur.filter((r) => r.id !== record.id)]);
      }
      if (state.error) setRunNotice(state.error);
    });
  }, []);

  useEffect(() => {
    const handleSnapshot = (raw: unknown) => {
      const snapshot = raw as ElementSnapshot;
      setBuilderOpen(true);
      if (snapshot.captureKind === 'empty') {
        // Never silent: tell the user what to right-click instead.
        setCaptureDraft(undefined);
        setCaptureNotice(
          'Nothing captured there. Right-click a field, button, or text to capture a step.',
        );
        return;
      }
      setCaptureNotice('');
      // Only real fetched org metadata is used; before the first
      // connect/fetch the field stays unresolved rather than guessing
      // from bundled dummy metadata.
      const usingFetched = metadata.length > 0;
      const orgMetadata = toOrgMetadata(metadata);
      setCaptureMetadataNote(
        usingFetched
          ? `Resolved against fetched org metadata (${metadata.length} objects).`
          : 'No org metadata fetched yet. Connect an org so fields resolve against real metadata.',
      );
      const resolution = resolveField(snapshot, orgMetadata);
      setCaptureSnapshot(snapshot);
      setCaptureResolution(resolution);
      setCaptureDraft(buildDraftStep(snapshot, resolution, orgMetadata));
      const ctx = snapshot.pageContext;
      setCapturePageLabel(
        [ctx.objectApiName, ctx.screen].filter(Boolean).join(' ') || ctx.title || '',
      );
    };
    const offSnapshot = window.orgsaathi?.onCaptureSnapshot(handleSnapshot);
    // Same seam for mock pages / smoke tests driving capture directly.
    const onDomSnapshot = (event: Event) =>
      handleSnapshot((event as CustomEvent<unknown>).detail);
    window.addEventListener('orgsaathi:capture-snapshot', onDomSnapshot);
    const offContext = window.orgsaathi?.onCapturePageContext((raw) => {
      const ctx = raw as { objectApiName?: string; screen?: string; title?: string };
      setCapturePageLabel(
        [ctx.objectApiName, ctx.screen].filter(Boolean).join(' ') || ctx.title || '',
      );
      setCaptureActive(true);
    });
    return () => {
      offSnapshot?.();
      offContext?.();
      window.removeEventListener('orgsaathi:capture-snapshot', onDomSnapshot);
    };
  }, [metadata]);

  // Capture status: poll the embedded page while the builder is open.
  useEffect(() => {
    if (!builderOpen || !window.orgsaathi) return;
    let live = true;
    const ping = () => {
      void window.orgsaathi!.capturePing().then((result) => {
        if (live && result.ok) setCaptureActive(result.value.active);
      });
    };
    ping();
    const timer = setInterval(ping, 3000);
    return () => { live = false; clearInterval(timer); };
  }, [builderOpen]);

  const toggleRecording = async () => {
    const next = !recording;
    setRecording(next);
    if (next) setRecordedCount(0);
    setCaptureNotice(
      next
        ? 'Recording clicks: click through the org (tabs, New, Save) and each click becomes a step.'
        : 'Recording stopped.',
    );
    await window.orgsaathi?.captureSetRecord(next);
  };

  // Recorded navigation clicks append ui.click steps immediately.
  useEffect(() => {
    if (!recording) return;
    const handle = (raw: unknown) => {
      const detail = raw as { label?: string };
      const label = (detail.label ?? '').trim();
      if (!label) return;
      ensureTest();
      const id = `record-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const step: UiStep = {
        id,
        core: { id, type: 'ui.click', label } as CoreStep,
        status: 'pending',
      };
      setSteps((cur) => [...cur, step]);
      setSelectedId(id);
      setRecordedCount((cur) => cur + 1);
      setCaptureNotice(`Recorded step: Click "${label}"`);
      setBuilderOpen(true);
    };
    const off = window.orgsaathi?.onRecordClick(handle);
    const onDom = (event: Event) => handle((event as CustomEvent<unknown>).detail);
    window.addEventListener('orgsaathi:record-click', onDom);
    return () => {
      off?.();
      window.removeEventListener('orgsaathi:record-click', onDom);
    };
    // ensureTest is stable enough for this subscription's lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording]);

  const refreshMetadata = async () => {
    if (!window.orgsaathi) return;
    const result = await window.orgsaathi.metadataRefresh();
    if (result.ok) {
      setMetadataStatus(result.value);
      const payload = await window.orgsaathi.metadataGet();
      if (payload.ok) setMetadata(payload.value.objects);
    } else {
      setMetadataStatus((cur) =>
        cur ? { ...cur, phase: 'error', error: result.error } : cur,
      );
    }
  };

  const ensureTest = () => {
    if (!currentTest) {
      setCurrentTest({ formatVersion: 1, name: 'Untitled test', steps: [] });
    }
  };

  const moveStepSelection = (delta: number) => {
    const flatSteps = flatten(steps);
    if (flatSteps.length === 0) { setProjectNotice('No steps yet. Add a step from the palette or record one with the Step Builder.'); return; }
    const idx = flatSteps.findIndex((s) => s.id === selectedId);
    const next = flatSteps[Math.min(flatSteps.length - 1, Math.max(0, (idx < 0 ? 0 : idx) + delta))]!;
    setSelectedId(next.id);
    setProjectNotice(`Selected step: ${stepWording(next.core)}`);
  };

  const stopRun = async () => {
    if (!running) { setRunNotice('No run in progress.'); setProjectNotice('No run in progress.'); return; }
    await window.orgsaathi?.runnerAbort();
    setRunNotice('Stopping run…');
  };

  const openBuilder = async () => {
    setBuilderOpen(true);
    if (!window.orgsaathi) return;
    const result = await window.orgsaathi.openCaptureOrg(salesforceAppTargetPath(currentTest?.salesforceApp));
    if (!result.ok) setProjectNotice(result.error);
  };

  const closeBuilder = () => {
    setBuilderOpen(false);
    void window.orgsaathi?.stopCapture();
  };

  const addApiCreateStep = (object: MetadataObjectPayload) => {
    ensureTest();
    const step = apiCreateStepFromObject(object);
    setSteps((cur) => [...cur, step]);
    setSelectedId(step.id);
    setProjectNotice(`Added API Create step for ${object.apiName}.`);
  };

  /**
   * Add the captured draft to the checklist. Returns the new step and
   * its screen-context core step (for Add & Do), or null when there
   * is no capture draft. The step starts pending — only a real run
   * may mark it passed.
   */
  const addCaptureDraft = (
    value: string,
    interaction: CaptureInteraction,
    matchMode: 'equals' | 'contains' = 'equals',
  ): { step: UiStep; screenCore: CoreStep; saved: Promise<boolean> } | null => {
    ensureTest();
    if (!captureDraft) return null;
    const step = draftToUiStep(captureDraft, value, false, interaction, matchMode);
    const existingScreen = steps.find((s) => s.core.type === 'ui.screen');
    const object =
      captureDraft.form.pageStructure.mainPage ??
      captureDraft.resolution.object ??
      'Lead';
    const screen = captureDraft.form.pageStructure.screen ?? 'New';
    const screenCore = (existingScreen?.core ?? {
      id: `screen-${Date.now()}`,
      type: 'ui.screen',
      object,
      screen,
    }) as CoreStep;
    // Captured field steps need their screen context so the runner
    // navigates to the form first. Create the parent screen step
    // from the capture's page structure when none exists yet, and
    // nest later captures under it.
    const nextSteps: UiStep[] = existingScreen
      ? steps.map((s) =>
          s.id === existingScreen.id
            ? { ...s, children: [...(s.children ?? []), step] }
            : s,
        )
      : [
          ...steps,
          {
            id: screenCore.id ?? `screen-${Date.now()}`,
            core: screenCore,
            status: 'pending' as const,
            children: [step],
          },
        ];
    setSteps(nextSteps);
    // Persist immediately when the test already has a file: a
    // captured step must land in the saved test even if the
    // single-step run then fails or times out (previously the step
    // only existed in memory and a hung run + manual save could
    // leave the file with just the connect step).
    const saved: Promise<boolean> =
      window.orgsaathi && currentTest && currentPath
        ? window.orgsaathi
            .projectSave(
              {
                ...currentTest,
                steps: nextSteps.map(
                  (entry) =>
                    ({
                      ...entry.core,
                      ...(entry.children
                        ? {
                            children: entry.children.map((child) => ({
                              ...child.core,
                              ...(child.children
                                ? { children: child.children.map((c) => c.core) }
                                : {}),
                            })),
                          }
                        : {}),
                    }) as CoreStep,
                ),
              },
              currentPath,
            )
            .then((result) => {
              if (!result.ok) {
                setProjectErrors(result.error.split('\n'));
                return false;
              }
              setProjectErrors([]);
              return true;
            })
            .catch(() => false)
        : Promise.resolve(false);
    setSelectedId(step.id);
    setCaptureDraft(undefined);
    setCaptureSnapshot(undefined);
    setCaptureResolution(undefined);
    setProjectNotice(
      interaction === 'assert'
        ? `Assertion step added: check the field equals "${value}". Right-click the next field to keep recording.`
        : step.core.type === 'ui.lookup'
          ? `Lookup step added: search "${value}" and select the matching record. Right-click the next field to keep recording.`
          : 'Step added. Right-click the next field in your org to keep recording, or close the Step Builder.',
    );
    return { step, screenCore, saved };
  };

  /**
   * Run exactly one step through the Runner (Add & Do / Run step):
   * a one-step test case, wrapped in its screen context when it has
   * one, sent over the same runner:start IPC as a full run. The
   * step's checklist status comes from the returned run record.
   */
  const runSingleStep = async (
    step: UiStep,
    screenCore?: CoreStep,
  ): Promise<{ ok: boolean; message: string }> => {
    const wording = stepWording(step.core);
    // Fail fast on an unidentified capture instead of sending an
    // invalid step to the Runner: the step stays in the checklist
    // (and in the saved file) for repair, with a clear notice.
    const core = step.core as unknown as Record<string, unknown>;
    const needsField = [
      'ui.setField', 'ui.lookup', 'ui.select', 'ui.readAssert',
      'ui.datePicker', 'ui.multiSelect', 'ui.clearField', 'ui.typeText',
    ].includes(String(core.type));
    if (needsField && (!core.object || !core.field) && !core.pageObject) {
      return {
        ok: false,
        message:
          `Add & Do failed: the captured field was not identified ` +
          `(object/field unresolved), so "${wording}" was added but not run. ` +
          'Refresh metadata, set Object and Field in Step Settings, then use Run step.',
      };
    }
    if (!window.orgsaathi) {
      return {
        ok: false,
        message:
          `Add & Do failed: step added but not run — running needs the desktop app and a ` +
          `connected org; this browser preview cannot run "${wording}".`,
      };
    }
    const status = await window.orgsaathi.salesforceStatus();
    if (!status.ok || !status.value.connected) {
      return {
        ok: false,
        message:
          `Add & Do failed: step added but not run — no Salesforce org is connected. ` +
          `Open Connections and sign in, then use Run step on "${wording}".`,
      };
    }
    const rebuild = (entry: UiStep): CoreStep =>
      ({
        ...entry.core,
        ...(entry.children ? { children: entry.children.map(rebuild) } : {}),
      }) as CoreStep;
    // Include the test's connect step (or one for its connection):
    // the Runner window starts with no Salesforce session, so a
    // screen step alone navigates to a login page and times out
    // waiting for the field (live proof 2026-12-19).
    const connectStep = steps.find((s) => s.core.type === 'salesforce.connect');
    const connectCore: CoreStep | null = connectStep
      ? rebuild(connectStep)
      : currentTest?.connection
        ? ({
            id: 'connect-single-step',
            type: 'salesforce.connect',
            connection: currentTest.connection,
          } as CoreStep)
        : null;
    const singleStepCase: TestCase = {
      formatVersion: 1,
      name: `${currentTest?.name ?? 'Untitled test'} — single step`,
      ...(currentTest?.connection ? { connection: currentTest.connection } : {}),
      ...(currentTest?.variables ? { variables: currentTest.variables } : {}),
      steps: [
        ...(connectCore ? [connectCore] : []),
        ...(screenCore
          ? [{ ...screenCore, children: [rebuild(step)] } as CoreStep]
          : [rebuild(step)]),
      ],
    };
    setRunningSingleStep(true);
    try {
      // Hard timeout: a single step must never spin forever (for
      // example behind an unanswered production-guard dialog or a
      // stuck page load). On timeout, request abort and report a
      // meaningful failure; the step itself stays in the test.
      const SINGLE_STEP_TIMEOUT_MS = 120_000;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timedOut = new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => resolve('timeout'), SINGLE_STEP_TIMEOUT_MS);
      });
      const result = await Promise.race([
        window.orgsaathi.runnerStart({
          testCase: singleStepCase,
          pauseOnError: false,
          variables: activeProfile?.variables ?? {},
          recordVideo: false,
          screenshotOnFailure: settings.runner.screenshotOnFailure,
          screenshotEveryStep: false,
          retryCount: 0,
        }),
        timedOut,
      ]);
      if (timer) clearTimeout(timer);
      if (result === 'timeout') {
        void window.orgsaathi.runnerAbort().catch(() => undefined);
        return {
          ok: false,
          message:
            `Add & Do failed: "${wording}" timed out after ` +
            `${SINGLE_STEP_TIMEOUT_MS / 1000} seconds and was aborted. ` +
            'The step stays in the test; check for an unanswered confirmation ' +
            'dialog or a page that did not finish loading, then use Run step.',
        };
      }
      if (!result.ok) {
        return {
          ok: false,
          message: `Add & Do failed: step added, but the run failed to start — ${result.error}`,
        };
      }
      const stepResult =
        result.value.results.find((entry) => entry.stepId === step.id) ??
        result.value.results[result.value.results.length - 1];
      const passedStep = stepResult?.status === 'passed';
      const setStatus = (list: UiStep[]): UiStep[] =>
        list.map((entry) =>
          entry.id === step.id
            ? { ...entry, status: passedStep ? 'passed' as const : 'failed' as const }
            : { ...entry, ...(entry.children ? { children: setStatus(entry.children) } : {}) },
        );
      setSteps((cur) => setStatus(cur));
      if (passedStep) {
        return { ok: true, message: `Add & Do passed: ${wording}.` };
      }
      return {
        ok: false,
        message:
          `Add & Do failed: ${wording}` +
          (stepResult?.error ? ` — ${stepResult.error}` : '. See Executions for the run record.'),
      };
    } finally {
      setRunningSingleStep(false);
    }
  };

  const addCaptureDraftAndDo = async (
    value: string,
    interaction: CaptureInteraction,
    matchMode: 'equals' | 'contains' = 'equals',
  ): Promise<{ ok: boolean; message: string }> => {
    const added = addCaptureDraft(value, interaction, matchMode);
    if (!added) {
      return {
        ok: false,
        message: 'Add & Do failed: capture a field first — right-click a field in your org, then Add & Do.',
      };
    }
    // The step is in the saved test before it runs, so a failed or
    // timed-out run can never lose the capture.
    await added.saved;
    try {
      const result = await runSingleStep(added.step, added.screenCore);
      setProjectNotice(result.message);
      return result;
    } catch (error) {
      const message =
        `Add & Do failed: step added, but running it errored — ` +
        (error instanceof Error ? error.message : String(error));
      setProjectNotice(message);
      return { ok: false, message };
    }
  };

  /** Run step toolbar action for the selected checklist step. */
  const runSelectedStep = async () => {
    const step = flatten(steps).find((entry) => entry.id === selectedId);
    if (!step || runningSingleStep) return;
    const ancestors = stepAncestors(steps, step.id);
    const screen = ancestors.find((entry) => entry.core.type === 'ui.screen');
    const result = await runSingleStep(step, screen?.core);
    setProjectNotice(result.message);
    if (!result.ok) setRunNotice(result.message);
  };

  const openProject = async () => {
    if (!window.orgsaathi) {
      setProjectNotice('Opening files runs in the desktop app; this browser preview cannot.');
      return;
    }
    const result = await window.orgsaathi.projectOpen();
    if (!result.ok) {
      setProjectErrors(result.error.split('\n'));
      return;
    }
    if (!result.value) return;
    const loaded = result.value.testCase as TestCase;
    const loadedSteps = toUiSteps(loaded);
    setCurrentTest(loaded);
    setCurrentPath(result.value.path);
    setSteps(loadedSteps);
    setSelectedId((flatten(loadedSteps)[0] ?? loadedSteps[0])!.id);
    setProjectErrors([]);
    setProjectNotice(`Opened ${result.value.path}`);
  };

  const saveProject = async () => {
    if (!window.orgsaathi) {
      setProjectNotice('Saving files runs in the desktop app; this browser preview cannot.');
      return;
    }
    const rebuild = (step: UiStep): CoreStep =>
      ({
        ...step.core,
        ...(step.children ? { children: step.children.map(rebuild) } : {}),
      }) as CoreStep;
    if (!currentTest) {
      setProjectNotice('Create or open a test before saving.');
      return;
    }
    const toSave: TestCase = { ...currentTest, steps: steps.map(rebuild) };
    const result = await window.orgsaathi.projectSave(toSave, currentPath);
    if (!result.ok) {
      setProjectErrors(result.error.split('\n'));
      return;
    }
    if (!result.value) return;
    setCurrentTest(toSave);
    setCurrentPath(result.value.path);
    setProjectErrors([]);
    setProjectNotice(`Saved ${result.value.path}`);
  };

  const flat = useMemo(() => flatten(steps), [steps]);
  const passed = flat.filter((s) => s.status === 'passed').length;

  const runAll = async () => {
    if (running) return;
    if (!currentTest) {
      setRunNotice('Create or open a test before running.');
      setProjectNotice('Create or open a test before running.');
      return;
    }
    if (flat.length === 0) {
      setRunNotice('This test has no steps yet. Add a step from the palette or record one with the Step Builder.');
      setProjectNotice('This test has no steps yet. Add a step first.');
      return;
    }
    if (!window.orgsaathi) {
      setRunNotice('Running tests needs the desktop app and a connected org; this browser preview cannot run.');
      setRail('executions');
      return;
    }
    const status = await window.orgsaathi.salesforceStatus();
    if (!status.ok || !status.value.connected) {
      setRunNotice('No Salesforce org is connected. Open Connections and sign in before running a test.');
      setRail('executions');
      return;
    }
    const rebuild = (step: UiStep): CoreStep =>
      ({
        ...step.core,
        ...(step.children ? { children: step.children.map(rebuild) } : {}),
      }) as CoreStep;
    const breakpointStepIds = flat
      .filter((s) => (s.core as unknown as Record<string, unknown>).breakpoint === true)
      .map((s) => s.id);
    setRail('executions');
    setStartingRun(true);
    const result = await window.orgsaathi.runnerStart({
      testCase: { ...currentTest!, steps: steps.map(rebuild) },
      pauseOnError,
      breakpointStepIds,
      variables: activeProfile?.variables ?? {},
      recordVideo: settings.runner.recordVideo,
      screenshotOnFailure: settings.runner.screenshotOnFailure,
      screenshotEveryStep: settings.runner.screenshotEveryStep,
      retryCount: settings.runner.retryCount,
    });
    setStartingRun(false);
    if (!result.ok) setRunNotice(result.error);
  };

  const rebuildSteps = (list: UiStep[]): CoreStep[] =>
    list.map((step) => ({
      ...step.core,
      ...(step.children ? { children: rebuildSteps(step.children) } : {}),
    }) as CoreStep);
  const breakpointIds = (): string[] =>
    flat
      .filter((step) => (step.core as unknown as Record<string, unknown>).breakpoint === true)
      .map((step) => step.id);

  /** Shared guard for Run / Debug / Builder / multi-org starts. */
  const runGuardError = (): string | null => {
    if (!currentTest) return 'Create or open a test before running.';
    if (flat.length === 0) {
      return 'This test has no steps yet. Add a step from the palette or record one with the Step Builder.';
    }
    if (!window.orgsaathi) {
      return 'Running tests needs the desktop app and a connected org; this browser preview cannot run.';
    }
    return null;
  };

  /** Header start button: behaviour follows the selected mode. */
  const startByMode = async () => {
    if (runMode === 'run') {
      await runAll();
      return;
    }
    if (running) return;
    const guard = runGuardError();
    if (guard) {
      setRunNotice(guard);
      setProjectNotice(guard);
      return;
    }
    const status = await window.orgsaathi!.salesforceStatus();
    if (!status.ok || !status.value.connected) {
      const message = 'No Salesforce org is connected. Open Connections and sign in before starting a session.';
      setRunNotice(message);
      setProjectNotice(message);
      return;
    }
    setDebugBusy(true);
    try {
      const request = {
        testCase: { ...currentTest!, steps: rebuildSteps(steps) },
        breakpointStepIds: breakpointIds(),
        variables: activeProfile?.variables ?? {},
        screenshotOnFailure: settings.runner.screenshotOnFailure,
        screenshotEveryStep: settings.runner.screenshotEveryStep,
      };
      const result = runMode === 'builder'
        ? await window.orgsaathi!.builderStart(request)
        : await window.orgsaathi!.debugStart({ ...request, mode: 'debug' as const });
      if (!result.ok) {
        setRunNotice(result.error);
        setProjectNotice(result.error);
        return;
      }
      setDebugState(result.value);
      setProjectNotice(
        result.value.currentStep
          ? `${runMode === 'builder' ? 'Builder' : 'Debug'} session paused at step ${result.value.currentStep.path}: ${result.value.currentStep.label}. Use Step forward to continue.`
          : `${runMode === 'builder' ? 'Builder' : 'Debug'} session ${result.value.status}.`,
      );
    } finally {
      setDebugBusy(false);
    }
  };

  const debugAction = async (
    action: 'stepForward' | 'stepBack' | 'pause' | 'resume' | 'abort',
  ) => {
    if (!window.orgsaathi || !debugState) {
      setProjectNotice('No debug session is active. Choose Debug or Builder mode and start a session first.');
      return;
    }
    setDebugBusy(true);
    try {
      const bridge = window.orgsaathi;
      const sessionId = debugState.sessionId;
      const result =
        action === 'stepForward' ? await bridge.debugStepForward(sessionId)
        : action === 'stepBack' ? await bridge.debugStepBack(sessionId)
        : action === 'pause' ? await bridge.debugPause(sessionId)
        : action === 'resume' ? await bridge.debugResume(sessionId)
        : await bridge.debugAbort(sessionId);
      if (!result.ok) {
        setRunNotice(result.error);
        setProjectNotice(result.error);
        return;
      }
      setDebugState(result.value);
      if (result.value.record) {
        const record = result.value.record;
        setRunHistory((cur) => [record, ...cur.filter((r) => r.id !== record.id)]);
      }
      setProjectNotice(
        result.value.currentStep
          ? `Session ${result.value.status} at step ${result.value.currentStep.path}: ${result.value.currentStep.label}.`
          : `Session ${result.value.status}.`,
      );
    } finally {
      setDebugBusy(false);
    }
  };

  const runAcrossConnections = async () => {
    if (multiOrgBusy) return;
    const guard = runGuardError();
    if (guard) {
      setRunNotice(guard);
      setProjectNotice(guard);
      return;
    }
    const targets = personas
      .filter((persona) => selectedPersonaIds.includes(persona.id) && persona.tokenStored !== 'none')
      .map((persona) => ({ personaId: persona.id, name: persona.name }));
    if (targets.length < 2) {
      const message = 'A multi-org run needs at least two signed-in personas. Pick two or more above, or connect another org in Connections.';
      setRunNotice(message);
      setProjectNotice(message);
      return;
    }
    setMultiOrgBusy(true);
    setMultiOrgResult(null);
    setProjectNotice(`Running ${currentTest!.name} across ${targets.length} connections…`);
    try {
      const result = await window.orgsaathi!.runnerRunAcrossConnections({
        testCase: { ...currentTest!, steps: rebuildSteps(steps) },
        targets,
        variables: activeProfile?.variables ?? {},
        parallel: settings.runner.concurrency > 1,
        concurrency: Math.min(settings.runner.concurrency, targets.length),
        screenshotOnFailure: settings.runner.screenshotOnFailure,
        screenshotEveryStep: settings.runner.screenshotEveryStep,
      });
      if (!result.ok) {
        setRunNotice(result.error);
        setProjectNotice(result.error);
        return;
      }
      setMultiOrgResult(result.value);
      const message =
        `Multi-org run ${result.value.status}: ${result.value.summary.passed}/${result.value.summary.executed} connections passed ` +
        `(${result.value.results.map((entry) => `${entry.connection}: ${entry.record.status}`).join(', ')}).`;
      setRunNotice(message);
      setProjectNotice(message);
      const history = await window.orgsaathi!.runnerHistory();
      if (history.ok) setRunHistory(history.value);
    } finally {
      setMultiOrgBusy(false);
    }
  };

  /** Run all / Run selected: parallel batch through runner:start-many. */
  const runManyTests = async (nodes: ProjectTreeNode[]) => {
    if (running) return;
    if (nodes.length === 0) {
      setProjectNotice('Select at least one test to run.');
      setRunNotice('Select at least one test to run.');
      return;
    }
    if (!window.orgsaathi) {
      setRunNotice('Running tests needs the desktop app and a connected org; this browser preview cannot run.');
      setRail('executions');
      return;
    }
    const status = await window.orgsaathi.salesforceStatus();
    if (!status.ok || !status.value.connected) {
      setRunNotice('No Salesforce org is connected. Open Connections and sign in before running tests.');
      setRail('executions');
      return;
    }
    const requests = [];
    const unreadable: string[] = [];
    for (const node of nodes) {
      const read = await window.orgsaathi.treeRead(node.path);
      if (!read.ok) {
        unreadable.push(`${node.label}: ${read.error.split('\n')[0]}`);
        continue;
      }
      const testCase = read.value.testCase as TestCase;
      if (!testCase.steps || testCase.steps.length === 0) {
        unreadable.push(`${node.label}: this test has no steps yet`);
        continue;
      }
      requests.push({
        testCase,
        pauseOnError,
        variables: activeProfile?.variables ?? {},
        recordVideo: settings.runner.recordVideo,
        screenshotOnFailure: settings.runner.screenshotOnFailure,
        screenshotEveryStep: settings.runner.screenshotEveryStep,
        retryCount: settings.runner.retryCount,
      });
    }
    if (requests.length === 0) {
      setRunNotice(
        `None of the selected tests could run. ${unreadable.join(' · ')}`,
      );
      setRail('executions');
      return;
    }
    setRail('executions');
    setStartingRun(true);
    setRunNotice(
      `Running ${requests.length} test${requests.length === 1 ? '' : 's'}, ` +
        `${settings.runner.concurrency} at a time…` +
        (unreadable.length > 0 ? ` Skipped: ${unreadable.join(' · ')}` : ''),
    );
    const result = await window.orgsaathi.runnerStartMany(requests, {
      concurrency: settings.runner.concurrency,
    });
    setStartingRun(false);
    if (!result.ok) {
      setRunNotice(result.error);
      return;
    }
    const passedCount = result.value.filter((record) => record.status === 'passed').length;
    const flakyCount = result.value.filter((record) => record.flaky).length;
    setRunNotice(
      `Batch finished: ${passedCount}/${result.value.length} tests passed` +
        (flakyCount > 0 ? `, ${flakyCount} flaky (passed after retry)` : '') +
        '.',
    );
    const history = await window.orgsaathi.runnerHistory();
    if (history.ok) setRunHistory(history.value);
  };

  const saveCaptureToPageObject = async (): Promise<{ ok: boolean; message: string }> => {
    if (!captureDraft || !captureSnapshot || !captureResolution) {
      return {
        ok: false,
        message: 'Capture a field first: right-click a field in your org, then save it.',
      };
    }
    if (!window.orgsaathi) {
      return {
        ok: false,
        message: 'Saving page objects runs in the desktop app; this browser preview cannot write project files.',
      };
    }
    const result = await window.orgsaathi.pageObjectSaveField(
      captureSnapshot,
      captureResolution,
    );
    if (!result.ok) return { ok: false, message: result.error };
    return {
      ok: true,
      message:
        `Saved "${result.value.label}" as ${result.value.fieldName} on the ` +
        `"${result.value.screenName}" page object in page-objects.json.`,
    };
  };

  const decideRun = async (decision: 'continue' | 'abort', runId: string) => {
    setPausedRuns((cur) => cur.filter((paused) => paused.runId !== runId));
    await window.orgsaathi?.runnerDecide(decision, runId);
  };

  const abortRun = async (runId?: string) => {
    await window.orgsaathi?.runnerAbort(runId);
    setRunNotice(runId ? 'Stopping that run…' : 'Stopping all runs…');
  };

  const exportReport = async (runId: string) => {
    if (!window.orgsaathi) {
      setRunNotice('Exporting a report needs the desktop app; this browser preview cannot save files.');
      return;
    }
    const result = await window.orgsaathi.runnerExportReport(runId);
    if (result.ok && result.value) setRunNotice(`Report saved to ${result.value.path}`);
    else if (result.ok) setRunNotice('HTML report export cancelled; no file was saved.');
    else setRunNotice(result.error);
  };

  const exportPdfReport = async (runId: string) => {
    if (!window.orgsaathi) {
      setRunNotice('Exporting a PDF report needs the desktop app; this browser preview cannot save files.');
      return;
    }
    const result = await window.orgsaathi.runnerExportPdfReport(runId);
    if (result.ok && result.value) setRunNotice(`PDF report saved to ${result.value.path}`);
    else if (result.ok) setRunNotice('PDF report export cancelled; no file was saved.');
    else setRunNotice(result.error);
  };

  const selected = flat.find((s) => s.id === selectedId) ?? flat[0];
  const definition = selected ? definitionFor(selected.core.type) : undefined;
  const orgConnected =
    personas.some((persona) => persona.active && persona.tokenStored !== 'none') ||
    connections.some((connection) => connection.status === 'Connected') ||
    (metadataStatus?.objectCount ?? 0) > 0;
  const projectDisplayName = workspace?.open?.name ?? 'Untitled Project';
  // Dependency/state logic: a button that cannot work in the current
  // state is disabled with a tooltip saying what is needed first.
  const hasTest = Boolean(currentTest);
  const hasSteps = flat.length > 0;
  const saveHint = !hasTest ? 'Create or open a test first' : 'Save this test';
  const paletteHint = !hasTest ? 'Create or open a test first' : 'Add a step from the palette';
  const builderHint = !hasTest
    ? 'Create or open a test first'
    : !orgConnected
      ? 'Connect an org first (Connections)'
      : 'Record steps in your org';
  const runHint = running
    ? 'A run is already in progress'
    : !hasTest
      ? 'Create or open a test first'
      : !hasSteps
        ? 'Add at least one step first'
        : !orgConnected
          ? 'Connect an org first (Connections)'
          : runMode === 'debug'
            ? 'Start a debug session: pause before each step'
            : runMode === 'builder'
              ? 'Start a builder session: step through with screenshots'
              : 'Run this test';
  const multiOrgHint = multiOrgBusy
    ? 'The multi-org run is in progress'
    : running
      ? 'A run or debug session is already in progress'
      : !hasTest
        ? 'Create or open a test first'
        : !hasSteps
          ? 'Add at least one step first'
          : personas.filter((persona) => persona.tokenStored !== 'none').length < 2
            ? 'Connect at least two signed-in personas in Connections first'
            : selectedPersonaIds.filter((id) =>
                  personas.some((persona) => persona.id === id && persona.tokenStored !== 'none'),
                ).length < 2
              ? 'Pick at least two personas to run across'
              : null;
  const visibleTree = (() => {
    const filterNodes = (nodes: ProjectTreeNode[]): ProjectTreeNode[] =>
      nodes.flatMap((node) => {
        const children = node.children ? filterNodes(node.children) : undefined;
        const matches = !treeSearch || node.label.toLowerCase().includes(treeSearch.toLowerCase());
        if (matches || (children && children.length > 0)) {
          return [{ ...node, ...(children ? { children } : {}) }];
        }
        return [];
      });
    const searched = filterNodes(projectTree);
    return treeTab === 'recent' ? searched.slice(0, 10) : searched;
  })();
  const recentTests = (() => {
    const found: ProjectTreeNode[] = [];
    const walk = (nodes: ProjectTreeNode[]) => {
      for (const node of nodes) {
        if (node.kind === 'test') found.push(node);
        if (node.children) walk(node.children);
      }
    };
    walk(projectTree);
    return found;
  })();

  const addFromPalette = (picked: StepTypeDefinition) => {
    ensureTest();
    const draft = draftStepFromPalette(picked);
    setSteps((cur) => [...cur, draft]);
    setSelectedId(draft.id);
    setEditorTab('settings');
    setPaletteOpen(false);
    setProjectNotice(`Added step: ${stepWording(draft.core)}. Edit it in Step Settings.`);
  };

  /** Palette drag-and-drop: insert at the drop indicator position. */
  const dropPaletteStep = (typeId: string, target: DropTarget | null) => {
    const definition = definitionFor(typeId);
    if (!definition) {
      setProjectNotice(`That step type ("${typeId}") is not in the palette, so nothing was added.`);
      return;
    }
    if (!currentTest) {
      setProjectNotice('Create or open a test first, then drag steps onto its checklist.');
      return;
    }
    const draft = draftStepFromPalette(definition);
    setSteps((cur) =>
      target ? insertStepAt(cur, draft, target.stepId, target.position) : [...cur, draft],
    );
    setSelectedId(draft.id);
    setEditorTab('settings');
    setDropTarget(null);
    setProjectNotice(
      `Added step ${target ? target.position : 'at the end'}: ${stepWording(draft.core)}. ` +
        'Drag another step type or close the palette.',
    );
  };

  const rowDragOver = (step: UiStep, event: React.DragEvent) => {
    if (!event.dataTransfer.types.includes('text/orgsaathi-step-type')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const position = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
    setDropTarget((current) =>
      current?.stepId === step.id && current.position === position
        ? current
        : { stepId: step.id, position },
    );
  };

  const rowDrop = (step: UiStep, event: React.DragEvent) => {
    const typeId = event.dataTransfer.getData('text/orgsaathi-step-type');
    if (!typeId) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const position = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
    dropPaletteStep(typeId, { stepId: step.id, position });
  };

  const validationContext = {
    projectTests: projectTestNames,
    currentTestName: currentTest?.name,
    referenceGraph,
  };
  const variableUses = collectVariables(
    steps,
    (currentTest?.variables ?? {}) as Record<string, unknown>,
    activeProfile?.variables ?? {},
  );
  const variableNames = variableUses.map((use) => use.name);
  const connectionNames = [
    ...new Set([
      ...personas.map((persona) => persona.name),
      ...connections.map((connection) => connection.name),
      ...(activeProfile ? [activeProfile.connection] : []),
      ...(settings.defaultConnectionName ? [settings.defaultConnectionName] : []),
    ].filter(Boolean)),
  ];

  const updateStepById = (id: string, updater: (step: UiStep) => UiStep) => {
    const apply = (list: UiStep[]): UiStep[] =>
      list.map((step) =>
        step.id === id
          ? updater(step)
          : { ...step, ...(step.children ? { children: apply(step.children) } : {}) },
      );
    setSteps((cur) => apply(cur));
  };

  const stepAction = (action: StepAction, step: UiStep) => {
    setStepMenu(null);
    if (action === 'rename') {
      const core = step.core as unknown as Record<string, unknown>;
      openNameDialog({
        title: 'Rename step', label: 'Step name', initial: String(core.name ?? stepWording(step.core)),
        confirmLabel: 'Rename step',
        onSubmit: async (name) => {
          setSteps((cur) => patchStep(cur, step.id, (record) => {
            record.name = name;
            return record;
          }));
          setProjectNotice(`Renamed step to "${name}".`);
          return null;
        },
      });
      return;
    }
    if (action === 'toggleDisabled') {
      const wasDisabled = (step.core as unknown as Record<string, unknown>).disabled === true;
      setSteps((cur) => patchStep(cur, step.id, (record) => {
        if (wasDisabled) delete record.disabled;
        else record.disabled = true;
        return record;
      }));
      setProjectNotice(
        wasDisabled
          ? `Enabled step: ${stepWording(step.core)}`
          : `Disabled step (the Runner will skip it): ${stepWording(step.core)}`,
      );
      return;
    }
    const result = applyStepOperation(steps, step.id, action, (core) =>
      uiStepFromCore(core, `step-${Date.now()}`),
    );
    if (!result) {
      setProjectNotice(
        action === 'moveUp'
          ? 'This step is already the first step here.'
          : action === 'moveDown'
            ? 'This step is already the last step here.'
            : 'That step operation is not available here.',
      );
      return;
    }
    setSteps(result.steps);
    if (result.selectId) setSelectedId(result.selectId);
    else if (action === 'delete') setSelectedId('');
    setProjectNotice(result.message);
  };

  const addCommentStep = () => {
    if (!currentTest) {
      setProjectNotice('Create or open a test before adding a comment.');
      return;
    }
    const comment = uiStepFromCore(
      { id: `comment-${Date.now()}`, type: 'utility.comment', text: 'Comment' } as CoreStep,
      `comment-${Date.now()}`,
    );
    setSteps((cur) => insertStepAfter(cur, selected?.id ?? '', comment));
    setSelectedId(comment.id);
    setEditorTab('settings');
    setProjectNotice('Comment step added. Edit its text in Step Settings.');
  };

  const selectedSibling = selected ? siblingInfo(steps, selected.id) : null;

  // Group authoring: checkbox-select steps at one level, then Group.
  const validCheckedIds = checkedStepIds.filter((id) =>
    flat.some((step) => step.id === id),
  );
  const groupCheckedSteps = () => {
    if (validCheckedIds.length < 2) {
      setProjectNotice(
        'Select at least two steps with their checkboxes (same checklist level), then Group.',
      );
      return;
    }
    openNameDialog({
      title: 'Group steps',
      label: 'Group name',
      initial: '',
      confirmLabel: 'Group steps',
      onSubmit: async (name) => {
        const result = groupSteps(steps, validCheckedIds, name);
        if (!result) {
          return (
            'Those steps are not all at the same checklist level, so they ' +
            'cannot be grouped together. Pick steps under the same parent.'
          );
        }
        setSteps(result.steps);
        setSelectedId(result.groupId);
        setCheckedStepIds([]);
        setProjectNotice(result.message);
        return null;
      },
    });
  };

  const ungroupSelectedStep = () => {
    if (!selected) return;
    const result = ungroupStep(steps, selected.id);
    if (!result) {
      setProjectNotice(
        'Only a group step can be ungrouped. Select a group in the checklist first.',
      );
      return;
    }
    setSteps(result.steps);
    if (result.selectId) setSelectedId(result.selectId);
    setCheckedStepIds([]);
    setProjectNotice(result.message);
  };

  return (
    <div className={`app density-${settings.density}`}>
      <header className="header">
        <div className="brand">
          <span className="logo"><Icon d={I.check} size={15} /></span>
          <strong>OrgSaathi</strong>
          <span className="brand-sub">{projectOpen ? 'Studio' : 'Projects'}</span>
        </div>
        {projectOpen && (
        <div className="header-context">
          <input
            key={projectDisplayName}
            className="project project-name"
            aria-label="Project name"
            defaultValue={projectDisplayName}
            size={Math.max(10, projectDisplayName.length)}
            onBlur={(e) => {
              const name = e.target.value.trim();
              if (name && name !== projectDisplayName) {
                void window.orgsaathi?.workspaceRename(name).then(applyWorkspace);
              }
              else e.target.value = projectDisplayName;
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            }}
          />
          {activeProfile ? (
            <span className="header-profile" title={orgConnected ? 'Org connected' : 'No org connected'}>
              <span className={`dot ${orgConnected ? '' : 'dot-off'}`} />
              <select
                aria-label="Active Environment Profile"
                value={activeProfileId ?? ''}
                onChange={(e) => void window.orgsaathi?.profilesSetActive(e.target.value).then(applyProfiles)}
              >
                {profiles.map((profile) => (
                  <option key={profile.id} value={profile.id}>
                    {profile.name} · {profile.connection}
                  </option>
                ))}
              </select>
            </span>
          ) : (
            <button className={`env-pill ${orgConnected ? '' : 'env-pill-off'}`} onClick={() => setConnectionsOpen(true)}>
              <span className={`dot ${orgConnected ? '' : 'dot-off'}`} />{' '}
              {orgConnected
                ? (personas.find((p) => p.active)?.name ?? 'Org connected')
                : 'No connection yet'}
            </button>
          )}
        </div>
        )}
        {projectOpen && (
        <div className="header-actions">
          <button
            className="btn ghost"
            title="Close project and return to Projects home"
            onClick={() => void window.orgsaathi?.workspaceClose().then(applyWorkspace)}
          >
            <Icon d={I.folder} size={14} /> Projects
          </button>
          <button className="btn secondary" onClick={() => void openProject()}>
            <Icon d={I.files} size={14} /> Open
          </button>
          <button className="btn secondary" onClick={() => void saveProject()} disabled={!hasTest} title={saveHint}>
            <Icon d={I.check} size={14} /> Save
          </button>
          <button className="btn secondary" onClick={() => setConnectionsOpen(true)}>
            <Icon d={I.cloud} size={14} /> Connections
          </button>
          <button className="btn secondary" onClick={() => setPaletteOpen(true)} disabled={!hasTest} title={paletteHint}>
            <Icon d={I.plus} size={14} /> Palette
          </button>
          <button className="btn secondary" onClick={() => void openBuilder()} disabled={!hasTest || !orgConnected} title={builderHint}>
            <Icon d={I.wand} size={14} /> Step Builder
          </button>
          <button className="btn primary" onClick={() => void startByMode()} disabled={running || debugBusy || !hasTest || !hasSteps || !orgConnected} title={runHint}>
            <Icon d={running ? I.pause : I.play} size={14} /> {running ? 'Running…' : runMode === 'debug' ? 'Start debug' : runMode === 'builder' ? 'Start builder' : 'Run test'}
          </button>
        </div>
        )}
      </header>

      {!projectOpen ? (
        <ProjectsHome
          workspace={workspace}
          notice={workspaceNotice}
          onCreate={(name, folder) =>
            void window.orgsaathi?.workspaceCreate({ name, ...(folder ? { folder } : {}) }).then(applyWorkspace)
          }
          onOpen={(folder) => void window.orgsaathi?.workspaceOpen(folder).then(applyWorkspace)}
          onRemoveRecent={(path) =>
            void window.orgsaathi?.workspaceRemoveRecent(path).then(applyWorkspace)
          }
        />
      ) : (
      <div className="workspace">
        <nav className="rail" aria-label="Main">
          {railItems.map((item) => (
            <button key={item.id} className={`rail-item ${rail === item.id ? 'active' : ''}`}
              onClick={() => setRail(item.id)}>
              <Icon d={item.icon} size={19} />
              <span>{item.label}</span>
            </button>
          ))}
          <div className="rail-spacer" />
          <button className="rail-item ai" onClick={() => setAiOpen(true)}>
            <Icon d={I.sparkle} size={19} />
            <span>AI Assistant</span>
          </button>
        </nav>

        {rail === 'files' ? (
          <FilesView
            tree={projectTree}
            root={projectRoot}
            notice={projectNotice}
            running={running}
            orgConnected={orgConnected}
            concurrency={settings.runner.concurrency}
            onOpenTest={(node) => { void openTreeTest(node); setRail('tests'); }}
            onAction={(action, node) => void treeAction(action, node)}
            onNewTest={newRootTest}
            onNewFolder={newRootFolder}
            onRunMany={(nodes) => void runManyTests(nodes)}
          />
        ) : rail === 'plans' ? (
          <TestManagementView
            demo={query.get('demoTm') === '1'}
            history={runHistory}
            onOpenExecutions={() => setRail('executions')}
            onRefreshHistory={refreshRunHistory}
          />
        ) : rail === 'executions' ? (
          <ExecutionsView
            history={runHistory}
            liveRuns={liveRuns}
            running={running}
            pausedRuns={pausedRuns}
            pauseOnError={pauseOnError}
            notice={runNotice}
            onTogglePauseOnError={setPauseOnError}
            onDecide={(decision, runId) => void decideRun(decision, runId)}
            onAbort={(runId) => void abortRun(runId)}
            onExport={(runId) => void exportReport(runId)}
            onExportPdf={(runId) => void exportPdfReport(runId)}
          />
        ) : rail === 'git' ? (
          <GitView
            projectOpen={projectOpen}
            projectName={projectDisplayName}
            onStatusChange={setGitStatus}
          />
        ) : rail === 'settings' ? (
          <SettingsView
            settings={settings}
            profiles={profiles}
            activeProfileId={activeProfileId}
            personas={personas}
            onSettings={updateSettings}
            onSaveProfile={(profile) => void window.orgsaathi?.profilesSave(profile).then(applyProfiles)}
            onRemoveProfile={(id) => void window.orgsaathi?.profilesRemove(id).then(applyProfiles)}
            onSetActiveProfile={(id) => void window.orgsaathi?.profilesSetActive(id).then(applyProfiles)}
          />
        ) : rail === 'explorer' ? (
          <OrgExplorer
            metadata={metadata}
            status={metadataStatus}
            onRefresh={() => void refreshMetadata()}
            onAddApiCreate={addApiCreateStep}
          />
        ) : (
          <>
        <aside className="tree-pane">
          <div className="pane-head">
            <div className="tabs">
              <button className={`tab ${treeTab === 'all' ? 'active' : ''}`} onClick={() => setTreeTab('all')}>All Tests</button>
              <button className={`tab ${treeTab === 'recent' ? 'active' : ''}`} onClick={() => setTreeTab('recent')}>Recent</button>
              <button className={`tab ${treeTab === 'favourites' ? 'active' : ''}`} onClick={() => setTreeTab('favourites')}>Favourites</button>
            </div>
            <button className="icon-btn" aria-label="New test" onClick={() => void newRootTest()}><Icon d={I.plus} size={15} /></button>
          </div>
          <div className="search">
            <Icon d={I.search} size={14} />
            <input placeholder="Search tests" value={treeSearch} onChange={(e) => setTreeSearch(e.target.value)} aria-label="Search tests" />
          </div>
          <div className="tree-toolbar">
            <button className="btn secondary" onClick={() => void newRootTest()}><Icon d={I.plus} size={12} /> New test</button>
            <button className="btn secondary" onClick={() => void newRootFolder()}><Icon d={I.folder} size={12} /> New folder</button>
            <button
              className="btn secondary"
              disabled={running || projectTestNodes.length === 0 || !orgConnected}
              title={
                running
                  ? 'A run is already in progress'
                  : projectTestNodes.length === 0
                    ? 'Create a test first'
                    : !orgConnected
                      ? 'Connect an org first (Connections)'
                      : `Run all ${projectTestNodes.length} tests, ${settings.runner.concurrency} at a time. Use Files to run a selected subset.`
              }
              onClick={() => void runManyTests(projectTestNodes)}
            >
              <Icon d={I.play} size={12} /> Run all tests
            </button>
          </div>
          {projectRoot && <div className="tree-root-note" title={projectRoot}>{projectRoot}</div>}
          {projectNotice && <p className="hint metadata tree-notice" role="status">{projectNotice}</p>}
          <div className="tree">
            {treeTab === 'favourites' ? (
              <p className="hint" style={{ padding: '0 12px' }}>No favourites yet. Star a test from Files to pin it here.</p>
            ) : visibleTree.length > 0 ? (
              <TreeRows nodes={visibleTree} depth={0} selected={selectedTreePath} onSelect={(node) => void openTreeTest(node)} onAction={(action, node) => void treeAction(action, node)} />
            ) : (
              <p className="hint" style={{ padding: '0 12px' }}>{treeSearch ? `No tests match “${treeSearch}”.` : 'No tests in the project folder yet. Create the first test case.'}</p>
            )}
          </div>
          <div className="tree-foot">
            <strong>Test Management</strong>
            <span>Plans, suites and cycles live in the app — nothing to install in your org.</span>
          </div>
        </aside>

        {!currentTest ? (
          <WelcomeScreen
            projectName={projectDisplayName}
            projectRoot={projectRoot}
            recentTests={recentTests}
            orgConnected={orgConnected}
            hasTest={recentTests.length > 0}
            hasSteps={steps.length > 0}
            hasRun={runHistory.length > 0}
            onCreateTest={() => void newRootTest()}
            onConnect={() => setConnectionsOpen(true)}
            onOpenFile={() => void openProject()}
            onOpenTest={(node) => void openTreeTest(node)}
          />
        ) : (
        <main className="editor">
          <div className="editor-head">
            <div>
              <h1>{currentTest.name}</h1>
              <p>Connection {currentTest.connection ?? 'not set'} · Environment Profile: {activeProfile?.name ?? 'none'}{currentPath ? ` · ${currentPath}` : ''}</p>
            </div>
            <div className="editor-tabs">
              <button className={`tab ${editorTab === 'settings' ? 'active' : ''}`} onClick={() => setEditorTab('settings')}>Step Settings</button>
              <button className={`tab ${editorTab === 'assertions' ? 'active' : ''}`} onClick={() => setEditorTab('assertions')}>Result Assertions</button>
              <button className={`tab ${editorTab === 'data' ? 'active' : ''}`} onClick={() => setEditorTab('data')}>Data Sources</button>
              <button className={`tab ${editorTab === 'variables' ? 'active' : ''}`} onClick={() => setEditorTab('variables')}>Variables</button>
              <button className={`tab ${editorTab === 'dataFactory' ? 'active' : ''}`} onClick={() => setEditorTab('dataFactory')}>Data Factory</button>
              <button className={`tab ${editorTab === 'testSettings' ? 'active' : ''}`} onClick={() => setEditorTab('testSettings')}>Test Settings</button>
            </div>
          </div>

          {projectNotice && <p className="hint metadata">{projectNotice}</p>}
          {projectErrors.length > 0 && (
            <section className="validation-errors" role="alert">
              <strong>This test file has problems</strong>
              <ul>
                {projectErrors.map((error) => (
                  <li key={error}>{error}</li>
                ))}
              </ul>
            </section>
          )}

          {editorTab === 'dataFactory' ? (
            <DataFactoryPanel metadata={metadata} orgConnected={orgConnected} />
          ) : editorTab === 'variables' ? (
            <VariablesPanel
              key={`${currentPath ?? ''}-${currentTest.name}`}
              testVariables={(currentTest.variables ?? {}) as Record<string, unknown>}
              uses={variableUses}
              profileName={activeProfile?.name ?? null}
              profileVariables={activeProfile?.variables ?? {}}
              hasSelectedStep={Boolean(selected)}
              onChange={(variables) =>
                setCurrentTest((cur) => (cur ? { ...cur, variables: variables as Record<string, string> } : cur))
              }
              onInsert={(name) => {
                setInsertRequest({ name, nonce: Date.now() });
                setEditorTab('settings');
                setProjectNotice(`Inserted {${name}} into the selected step.`);
              }}
              onOpenSettings={() => setRail('settings')}
            />
          ) : editorTab === 'testSettings' ? (
            <TestSettingsPanel
              description={currentTest.description ?? ''}
              connection={currentTest.connection ?? ''}
              salesforceApp={currentTest.salesforceApp ?? ''}
              connectionNames={connectionNames}
              extras={currentTest as unknown as TestExtras}
              validation={validationContext}
              onChange={(patch) =>
                setCurrentTest((cur) => (cur ? ({ ...cur, ...patch } as TestCase) : cur))
              }
            />
          ) : editorTab !== 'settings' ? (
            <section className="editor-card">
              <h2>{editorTab === 'assertions' ? 'Result Assertions' : 'Data Sources'}</h2>
              {(() => {
                const relevant = flat.filter((step) =>
                  editorTab === 'assertions'
                    ? step.core.type.startsWith('assert.') || step.core.type === 'api.soql' || step.core.type === 'ui.readAssert'
                    : step.core.type.startsWith('data.'));
                return relevant.length > 0 ? (
                  <ul className="welcome-checklist">
                    {relevant.map((step) => (
                      <li key={step.id}>
                        <button className="welcome-recent-row" onClick={() => { setSelectedId(step.id); setEditorTab('settings'); }}>
                          {stepWording(step.core)}
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="hint">
                    {editorTab === 'assertions'
                      ? 'No assertion steps yet. Add one from the palette (Assert category) or a SOQL step with checks.'
                      : 'No data steps yet. Add Read CSV, Read Excel or Set Variable from the palette (Data category).'}
                  </p>
                );
              })()}
              <button className="btn secondary" onClick={() => setPaletteOpen(true)}>
                <Icon d={I.plus} size={14} /> Add from palette
              </button>
            </section>
          ) : !selected ? (
            <section className="editor-card editor-empty">
              <span className="welcome-logo small"><Icon d={I.flask} size={20} /></span>
              <h2>No steps yet</h2>
              <p className="hint">Record steps with the Step Builder by right-clicking fields in your org, or add steps from the palette.</p>
              <div className="welcome-actions">
                <button className="btn primary" onClick={() => void openBuilder()}>
                  <Icon d={I.wand} size={14} /> Open Step Builder
                </button>
                <button className="btn secondary" onClick={() => setPaletteOpen(true)}>
                  <Icon d={I.plus} size={14} /> Add from palette
                </button>
              </div>
            </section>
          ) : (
          <section className="editor-card">
            <div className="editor-card-head">
              <h2>{stepWording(selected.core)}</h2>
              <span className={`kind-badge ${kindOf(selected)}`}>
                {definition?.label ?? selected.core.type}
              </span>
            </div>
            {definition && <p className="hint step-description">{definition.description}</p>}
            <StepEditor
              key={selected.id}
              step={selected}
              metadata={metadata}
              variableNames={variableNames}
              connectionNames={connectionNames}
              validation={validationContext}
              insertRequest={insertRequest}
              onUpdate={(updater) => updateStepById(selected.id, updater)}
            />
            {kindOf(selected) === 'screen' && (
              <p className="hint">Screen context step. The Runner auto-navigates here before child steps run.</p>
            )}
            <p className="hint metadata">Metadata-first identification: object and field API name are stored, never a CSS selector.</p>
          </section>
          )}

          <section className="modules-strip">
            {['Runner', 'Test Management', 'AI Authoring', 'AI Agent Testing', 'Org Explorer'].map((m) => (
              <span key={m} className="module-chip">{m}</span>
            ))}
          </section>
        </main>
        )}

          </>
        )}

        <aside
          className="checklist"
          style={rail === 'plans' || rail === 'executions' || rail === 'settings' || rail === 'files' || rail === 'explorer' || rail === 'git' ? { display: 'none' } : undefined}
          onDragOver={(e) => {
            if (
              e.dataTransfer.types.includes('text/orgsaathi-object') ||
              e.dataTransfer.types.includes('text/orgsaathi-step-type')
            ) {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'copy';
            }
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropTarget(null);
          }}
          onDrop={(e) => {
            const typeId = e.dataTransfer.getData('text/orgsaathi-step-type');
            if (typeId) {
              e.preventDefault();
              dropPaletteStep(typeId, dropTarget);
              return;
            }
            const apiName = e.dataTransfer.getData('text/orgsaathi-object');
            const object = metadata.find((o) => o.apiName === apiName);
            if (object) {
              e.preventDefault();
              addApiCreateStep(object);
            }
          }}
        >
          <div className="pane-head">
            <div>
              <strong>Steps</strong>
              <span className="checklist-sub">{flat.length > 0 ? `${passed} of ${flat.length} passed` : 'No steps yet'}</span>
            </div>
            <div className="transport small">
              <button aria-label="Previous step" title={hasSteps ? 'Select previous step' : 'Add a step first'} disabled={!hasSteps} onClick={() => moveStepSelection(-1)}><Icon d={I.prev} size={13} /></button>
              <button className="transport-play" onClick={() => void startByMode()} aria-label="Run" title={runHint} disabled={running || debugBusy || !hasTest || !hasSteps || !orgConnected}><Icon d={I.play} size={13} /></button>
              <button aria-label="Next step" title={hasSteps ? 'Select next step' : 'Add a step first'} disabled={!hasSteps} onClick={() => moveStepSelection(1)}><Icon d={I.next} size={13} /></button>
              <button aria-label="Stop" title={running ? 'Stop run' : 'No run in progress'} disabled={!running} onClick={() => void stopRun()}><Icon d={I.stop} size={11} /></button>
            </div>
          </div>
          <div className="progress"><span style={{ width: `${flat.length > 0 ? (passed / flat.length) * 100 : 0}%` }} /></div>
          <div className="checklist-toolbar">
            <button
              className="btn secondary"
              disabled={!selected}
              title={selected ? 'Clone the selected step' : 'Select a step first'}
              onClick={() => selected && stepAction('clone', selected)}
            >
              Clone
            </button>
            <button
              className="btn secondary"
              disabled={!selected}
              title={selected ? 'Rename the selected step' : 'Select a step first'}
              onClick={() => selected && stepAction('rename', selected)}
            >
              Rename
            </button>
            <button
              className="btn secondary"
              disabled={!selected || !selectedSibling || selectedSibling.index === 0}
              title={!selected ? 'Select a step first' : selectedSibling && selectedSibling.index === 0 ? 'Already the first step here' : 'Move the selected step up'}
              onClick={() => selected && stepAction('moveUp', selected)}
            >
              Move up
            </button>
            <button
              className="btn secondary"
              disabled={!selected || !selectedSibling || selectedSibling.index === selectedSibling.count - 1}
              title={!selected ? 'Select a step first' : selectedSibling && selectedSibling.index === selectedSibling.count - 1 ? 'Already the last step here' : 'Move the selected step down'}
              onClick={() => selected && stepAction('moveDown', selected)}
            >
              Move down
            </button>
            <button
              className="btn secondary"
              disabled={!hasTest}
              title={hasTest ? 'Add a comment step after the selected step' : 'Create or open a test first'}
              onClick={addCommentStep}
            >
              Add comment
            </button>
            <button
              className="btn secondary"
              disabled={!selected}
              title={selected ? 'Delete the selected step' : 'Select a step first'}
              onClick={() => selected && stepAction('delete', selected)}
            >
              Delete
            </button>
            <button
              className="btn secondary"
              disabled={validCheckedIds.length < 2}
              title={
                validCheckedIds.length < 2
                  ? 'Tick the checkbox on at least two steps at the same level, then Group'
                  : `Group the ${validCheckedIds.length} selected steps`
              }
              onClick={groupCheckedSteps}
            >
              Group{validCheckedIds.length > 0 ? ` (${validCheckedIds.length})` : ''}
            </button>
            <button
              className="btn secondary"
              disabled={selected?.core.type !== 'control.group'}
              title={
                selected?.core.type === 'control.group'
                  ? 'Ungroup: put the group children back into the checklist'
                  : 'Select a group step to ungroup it'
              }
              onClick={ungroupSelectedStep}
            >
              Ungroup
            </button>
            <button
              className="btn secondary"
              disabled={!selected || running || runningSingleStep || !orgConnected}
              title={
                !selected
                  ? 'Select a step first'
                  : running || runningSingleStep
                    ? 'A run is already in progress'
                    : !orgConnected
                      ? 'Connect an org first (Connections), then run just this step'
                      : 'Run only the selected step in your org now'
              }
              onClick={() => void runSelectedStep()}
            >
              {runningSingleStep ? 'Running step…' : 'Run step'}
            </button>
            {validCheckedIds.length > 0 && (
              <button
                className="btn ghost"
                title="Clear the step selection for grouping"
                onClick={() => setCheckedStepIds([])}
              >
                Clear selection
              </button>
            )}
          </div>
          <RunModePanel
            mode={runMode}
            onModeChange={setRunMode}
            busy={running}
            debugState={debugState}
            debugBusy={debugBusy}
            onDebugAction={(action) => void debugAction(action)}
            personas={personas}
            selectedPersonaIds={selectedPersonaIds}
            onTogglePersona={(id, selected) =>
              setSelectedPersonaIds((cur) =>
                selected ? [...new Set([...cur, id])] : cur.filter((entry) => entry !== id),
              )
            }
            multiOrgBusy={multiOrgBusy}
            multiOrgResult={multiOrgResult}
            multiOrgHint={multiOrgHint}
            onRunAcrossConnections={() => void runAcrossConnections()}
          />
          <div className="steps">
            {steps.length === 0 && (
              <div className="steps-empty">
                <strong>{currentTest ? 'This test has no steps yet' : 'No test open'}</strong>
                <p className="hint">
                  {currentTest
                    ? 'Add your first step from the palette, or record one with the Step Builder.'
                    : 'Create a test, then add steps here from the palette or by recording in your org.'}
                </p>
              </div>
            )}
            <StepRows
              steps={steps} depth={0} selectedId={selected?.id ?? ''}
              checkedIds={validCheckedIds} dropTarget={dropTarget}
              onSelect={(s) => setSelectedId(s.id)}
              onAction={stepAction}
              onContextMenu={(step, x, y) => setStepMenu({ stepId: step.id, x, y })}
              onToggleChecked={(step, checked) =>
                setCheckedStepIds((current) =>
                  checked
                    ? [...new Set([...current, step.id])]
                    : current.filter((id) => id !== step.id),
                )
              }
              onRowDragOver={rowDragOver}
              onRowDrop={rowDrop}
            />
            <button className="add-step" onClick={() => setPaletteOpen(true)} disabled={!hasTest} title={paletteHint}>
              <Icon d={I.plus} size={13} /> Add Step
            </button>
          </div>
        </aside>
      </div>
      )}

      <footer className="statusbar">
        <span className="status-item"><span className={`dot ${projectOpen && orgConnected ? '' : 'dot-off'}`} /> {!projectOpen ? 'No project open' : orgConnected && activeProfile ? `${activeProfile.name} · ${activeProfile.connection}` : orgConnected ? 'Org connected' : 'No connection yet'}</span>
        <button
          className="status-item status-git"
          disabled={!projectOpen}
          title={
            !projectOpen
              ? 'Open or create a project first. Git sharing works on the open project folder.'
              : gitStatus?.isRepo
                ? `Git branch ${gitStatus.branch ?? 'detached HEAD'}${gitStatus.clean ? ', clean' : `, ${gitStatus.changedFiles.length} changed file(s)`}. Open Git sharing.`
                : 'This project is not a git repository yet. Open Git sharing to initialise it.'
          }
          onClick={() => setRail('git')}
        >
          <Icon d={I.branch} size={13} />{' '}
          {!projectOpen
            ? 'Git: no project'
            : gitStatus?.isRepo
              ? `${gitStatus.branch ?? 'detached'}${gitStatus.clean ? '' : ` · ${gitStatus.changedFiles.length} changed`}`
              : 'Git: not a repository'}
        </button>
        <span className="status-item">
          {projectErrors.length === 0 ? '0 problems' : `${projectErrors.length} problems`}
        </span>
        <span className="status-item">
          <Icon d={I.explorer} size={13} />{' '}
          {metadataStatus?.phase === 'fetching'
            ? `Metadata: fetching ${metadataStatus.fetched}/${metadataStatus.total} objects…`
            : metadataStatus && metadataStatus.objectCount > 0
              ? `Metadata: ${metadataStatus.objectCount} objects · ${metadataStatus.fieldCount} fields${metadataStatus.stale ? ' · stale' : ''}`
              : 'Metadata: not fetched'}
        </span>
        <span className="status-spacer" />
        <span className="status-item ai"><Icon d={I.sparkle} size={13} /> AI Assistant</span>
      </footer>

      {stepMenu && (() => {
        const menuStep = flat.find((step) => step.id === stepMenu.stepId);
        if (!menuStep) return null;
        const menuSibling = siblingInfo(steps, menuStep.id);
        const menuDisabled = (menuStep.core as unknown as Record<string, unknown>).disabled === true;
        const item = (action: StepAction, label: string, disabled = false, title = '') => (
          <button
            key={action}
            disabled={disabled}
            title={title}
            onClick={() => stepAction(action, menuStep)}
          >
            {label}
          </button>
        );
        return (
          <div
            className="step-context-menu"
            role="menu"
            aria-label="Step actions"
            style={{ left: stepMenu.x, top: stepMenu.y }}
            onMouseLeave={() => setStepMenu(null)}
          >
            {item('clone', 'Clone step')}
            {item('rename', 'Rename step…')}
            {item('toggleDisabled', menuDisabled ? 'Enable step' : 'Disable step')}
            {item('moveUp', 'Move up', !menuSibling || menuSibling.index === 0,
              menuSibling && menuSibling.index === 0 ? 'Already the first step here' : '')}
            {item('moveDown', 'Move down',
              !menuSibling || menuSibling.index === menuSibling.count - 1,
              menuSibling && menuSibling.index === menuSibling.count - 1
                ? 'Already the last step here' : '')}
            <button onClick={() => { setStepMenu(null); addCommentStep(); }}>
              Add comment after
            </button>
            <button
              disabled={validCheckedIds.length < 2}
              title={
                validCheckedIds.length < 2
                  ? 'Tick the checkbox on at least two steps at the same level first'
                  : `Group the ${validCheckedIds.length} selected steps`
              }
              onClick={() => { setStepMenu(null); groupCheckedSteps(); }}
            >
              Group selected steps
            </button>
            {menuStep.core.type === 'control.group' && (
              <button onClick={() => { setStepMenu(null); ungroupSelectedStep(); }}>
                Ungroup group
              </button>
            )}
            {item('delete', 'Delete step')}
          </div>
        );
      })()}
      {nameDialog && <NameDialog key={nameDialog.id} dialog={nameDialog} onClose={(id) => setNameDialog((cur) => (cur && cur.id === id ? null : cur))} />}
      {createTestDialog && <CreateTestDialog key={createTestDialog.id} dialog={createTestDialog} onClose={(id) => setCreateTestDialog((cur) => (cur && cur.id === id ? null : cur))} />}
      {builderOpen && (
        <StepBuilderPanel
          draft={captureDraft}
          metadataNote={captureMetadataNote}
          notice={captureNotice}
          pageLabel={capturePageLabel}
          captureActive={captureActive}
          recording={recording}
          recordedCount={recordedCount}
          orgConnected={orgConnected}
          onClose={closeBuilder}
          onToggleRecord={() => void toggleRecording()}
          onReloadCapture={() => void window.orgsaathi?.captureReload()}
          onAdd={(value, interaction, matchMode) => { addCaptureDraft(value, interaction, matchMode); }}
          onAddAndDo={addCaptureDraftAndDo}
          onPrevStep={() => moveStepSelection(-1)}
          onNextStep={() => moveStepSelection(1)}
          onRun={() => void runAll()}
          onStop={() => { void stopRun(); closeBuilder(); }}
          onSavePageObject={saveCaptureToPageObject}
        />
      )}
      {paletteOpen && (
        <PalettePanel onClose={() => setPaletteOpen(false)} onPick={addFromPalette} />
      )}
      {connectionsOpen && (
        <ConnectionsPanel
          connections={connections}
          personas={personas}
          defaultName={settings.defaultConnectionName}
          defaultEnvironment={settings.defaultEnvironment}
          onClose={() => setConnectionsOpen(false)}
          onAdd={(connection) => {
            setConnections((cur) => [...cur, connection]);
            void window.orgsaathi?.personasList().then((result) => {
              if (result.ok) setPersonas(result.value);
            });
          }}
          onActivatePersona={activatePersona}
          onRemovePersona={(id) => void window.orgsaathi?.personasRemove(id).then((result) => {
            if (result.ok) setPersonas(result.value);
          })}
        />
      )}
      {aiOpen && (
        <AiAssistantPanel
          metadata={toOrgMetadata(metadata)}
          connection={currentTest?.connection ?? settings.defaultConnectionName}
          demo={query.get('demoAi') === '1'}
          onClose={() => setAiOpen(false)}
          onAddSteps={(generated) => {
            ensureTest();
            const added = toUiSteps({
              formatVersion: 1,
              name: 'AI Authoring draft',
              steps: generated,
            });
            setSteps((cur) => [...cur, ...added]);
            if (added[0]) setSelectedId(added[0].id);
            setProjectNotice(`Added ${added.length} AI-drafted step(s) for review.`);
            setAiOpen(false);
          }}
        />
      )}
    </div>
  );
}
