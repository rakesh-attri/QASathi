import { useEffect, useMemo, useState } from 'react';
import { stepWording, type Step as CoreStep, type TestCase } from '@orgsaathi/core';
import {
  STEP_CATEGORIES,
  getStepType,
  stepTypesInCategory,
  type StepTypeDefinition,
} from '@orgsaathi/palette';
import {
  buildDraftStep,
  resolveField,
  type DraftResult,
  type ElementSnapshot,
} from '@orgsaathi/capture';
import {
  apiCreateStepFromObject,
  draftStepFromPalette,
  draftToUiStep,
  toOrgMetadata,
  toUiSteps,
  type Connection,
  type UiStep,
} from './data';
import TestManagementView from './TestManagementView';
import ExecutionsView from './ExecutionsView';
import AiAssistantPanel from './AiAssistantPanel';
import SettingsView from './SettingsView';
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

function StepRows({ steps, depth, selectedId, onSelect }: {
  steps: UiStep[]; depth: number; selectedId: string; onSelect: (s: UiStep) => void;
}) {
  return (
    <>
      {steps.map((s) => (
        <div key={s.id}>
          <div
            className={`step-row ${kindOf(s) === 'screen' ? 'screen' : ''} ${selectedId === s.id ? 'selected' : ''}`}
            style={{ paddingLeft: 12 + depth * 20 }}
            onClick={() => onSelect(s)}
            role="button"
            tabIndex={0}
          >
            {s.status === 'passed' ? (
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
            <span className="step-label">{stepWording(s.core)}</span>
            <span className="step-actions">
              <Icon d={I.grip} size={14} /><Icon d={I.pencil} size={13} />
              <Icon d={I.copy} size={13} /><Icon d={I.trash} size={13} />
            </span>
          </div>
          {s.children && <StepRows steps={s.children} depth={depth + 1} selectedId={selectedId} onSelect={onSelect} />}
        </div>
      ))}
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

function StepBuilderPanel({ draft, metadataNote, onClose, onAdd, onPrevStep, onNextStep, onRun, onStop }: {
  draft?: DraftResult | undefined;
  metadataNote?: string;
  onClose: () => void;
  onAdd: (value: string, passed: boolean, interaction: 'set' | 'clear' | 'click' | 'assert') => void;
  onPrevStep: () => void;
  onNextStep: () => void;
  onRun: () => void;
  onStop: () => void;
}) {
  const [value, setValue] = useState(draft?.form.interaction.value || 'New');
  const [interaction, setInteraction] = useState<'set' | 'clear' | 'click' | 'assert'>(
    draft?.form.interaction.type ?? 'set',
  );
  useEffect(() => {
    setValue(draft?.form.interaction.value || 'New');
    setInteraction(draft?.form.interaction.type ?? 'set');
  }, [draft]);
  const [aiFields, setAiFields] = useState(false);
  const fields = ['Salutation', 'First Name', 'Last Name', 'Company', 'Email', 'Phone', 'Lead Status', 'Industry'];
  return (
    <div className="builder-overlay">
      <aside className="builder">
        <div className="builder-head">
          <div>
            <strong>Step Builder</strong>
            <span>Draft step from capture</span>
          </div>
          <span className="session-pill">Session 4</span>
          <span className="toggle on" aria-label="Capture on" />
          <button className="icon-btn" onClick={onClose} aria-label="Close Step Builder"><Icon d={I.x} size={16} /></button>
        </div>

        <div className="transport">
          <button aria-label="Previous step" title="Select previous step" onClick={onPrevStep}><Icon d={I.prev} size={15} /></button>
          <button className="transport-play" aria-label="Run" title="Run test" onClick={onRun}><Icon d={I.play} size={15} /></button>
          <button aria-label="Next step" title="Select next step" onClick={onNextStep}><Icon d={I.next} size={15} /></button>
          <button aria-label="Stop" title="Stop run / close Step Builder" onClick={onStop}><Icon d={I.stop} size={13} /></button>
        </div>

        <div className="builder-body">
          <section className="card">
            <h3>Page Structure</h3>
            <Field label="Main Page">
              <input value={draft ? `${draft.form.pageStructure.mainPage ?? 'Lead'} ${draft.form.pageStructure.screen ?? 'New'}` : 'Lead New'} readOnly />
            </Field>
            <Field label="Salesforce Layout"><input value="Lead Layout" readOnly /></Field>
          </section>

          <section className="card">
            <div className="card-head">
              <h3>Field Details</h3>
              <button className={`ai-pill ${aiFields ? 'on' : ''}`} onClick={() => setAiFields((v) => !v)}>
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
                <Field label="Field Name">
                  <input value={draft ? `${draft.form.fieldDetails.label ?? ''} (${draft.form.fieldDetails.fieldApiName ?? 'unresolved'})` : 'Lead Status (Status)'} readOnly />
                </Field>
                <Field label="Value Type">
                  <select value={draft?.form.fieldDetails.valueType === 'picklist' ? 'Picklist' : 'Text'} disabled>
                    <option>Text</option><option>Picklist</option><option>Variable</option>
                  </select>
                </Field>
                <p className="hint metadata">
                  {draft
                    ? `Identified from org metadata — ${draft.resolution.object}.${draft.resolution.fieldApiName} (${Math.round(draft.resolution.confidence * 100)}% confidence)`
                    : 'Identified from org metadata — Lead.Status'}
                </p>
                {draft && <p className="hint">{draft.description}</p>}
                {metadataNote && <p className="hint">{metadataNote}</p>}
              </>
            )}
          </section>

          <section className="card">
            <h3>Interaction Type</h3>
            <Field label="Interaction">
              <select value={interaction} onChange={(e) => setInteraction(e.target.value as typeof interaction)}>
                <option value="set">Set</option>
                <option value="clear">Clear</option>
                <option value="click">Click</option>
                <option value="assert">Read / Assert</option>
              </select>
            </Field>
            <Field label={interaction === 'assert' ? 'Expected value' : 'Value'}>
              {draft?.form.fieldDetails.picklistValues?.length ? (
                <select value={value} onChange={(e) => setValue(e.target.value)}>
                  {draft.form.fieldDetails.picklistValues.map((option) => (
                    <option key={option}>{option}</option>
                  ))}
                </select>
              ) : (
                <input value={value} onChange={(e) => setValue(e.target.value)} />
              )}
            </Field>
            <div className="radio-row">
              <label><input type="radio" name="after" defaultChecked /> Tab off field</label>
              <label><input type="radio" name="after" /> Press enter</label>
            </div>
          </section>

          <section className="card collapsed"><h3>Waits</h3><Icon d={I.chevron} size={14} /></section>
          <section className="card collapsed"><h3>Options</h3><Icon d={I.chevron} size={14} /></section>
        </div>

        <div className="builder-foot">
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn secondary" onClick={() => onAdd(value, false, interaction)}>Add</button>
          <button className="btn primary" onClick={() => onAdd(value, true, interaction)}>Add &amp; Do</button>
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
    <div className="builder-overlay">
      <aside className="builder palette" aria-label="Step palette">
        <div className="builder-head">
          <div>
            <strong>Step Palette</strong>
            <span>Click a step type to add it to the test</span>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close palette"><Icon d={I.x} size={16} /></button>
        </div>
        <div className="builder-body">
          {STEP_CATEGORIES.map((category) => (
            <section key={category} className="palette-group">
              <h3>{category}</h3>
              <div className="palette-grid">
                {stepTypesInCategory(category).map((definition) => (
                  <button
                    key={definition.id}
                    className="palette-tile"
                    onClick={() => onPick(definition)}
                    title={definition.description}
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
          <button className="icon-btn" onClick={onClose} aria-label="Close connections"><Icon d={I.x} size={16} /></button>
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
          <button className="btn ghost" onClick={onClose}>Close</button>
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



function FilesView({ tree, root, notice, onOpenTest, onAction, onNewTest, onNewFolder }: {
  tree: ProjectTreeNode[];
  root: string;
  notice: string;
  onOpenTest: (node: ProjectTreeNode) => void;
  onAction: (action: 'rename' | 'duplicate' | 'delete' | 'new-test' | 'new-folder', node: ProjectTreeNode) => void;
  onNewTest: () => void;
  onNewFolder: () => void;
}) {
  const rows: { node: ProjectTreeNode; depth: number }[] = [];
  const walk = (nodes: ProjectTreeNode[], depth: number) => {
    for (const node of nodes) {
      rows.push({ node, depth });
      if (node.children) walk(node.children, depth + 1);
    }
  };
  walk(tree, 0);
  return (
    <main className="editor files-view">
      <div className="editor-head">
        <div>
          <h1>Project files</h1>
          <p>{root || 'Project folder'}</p>
        </div>
        <div className="welcome-actions">
          <button className="btn primary" onClick={onNewTest}><Icon d={I.plus} size={14} /> New test</button>
          <button className="btn secondary" onClick={onNewFolder}><Icon d={I.folder} size={14} /> New folder</button>
        </div>
      </div>
      {notice && <p className="hint metadata" role="status">{notice}</p>}
      <section className="editor-card">
        {rows.length === 0 ? (
          <p className="hint">No files yet. Create a test or folder to start this project.</p>
        ) : (
          <table className="files-table">
            <thead><tr><th>Name</th><th>Path</th><th>Type</th><th>Actions</th></tr></thead>
            <tbody>
              {rows.map(({ node, depth }) => (
                <tr key={node.path}>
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
  const [running, setRunning] = useState(false);
  const [currentTest, setCurrentTest] = useState<TestCase | null>(null);
  const [currentPath, setCurrentPath] = useState<string | undefined>(undefined);
  const [projectErrors, setProjectErrors] = useState<string[]>([]);
  const [projectNotice, setProjectNotice] = useState('');
  const [captureDraft, setCaptureDraft] = useState<DraftResult | undefined>(undefined);
  const [metadata, setMetadata] = useState<MetadataObjectPayload[]>([]);
  const [metadataStatus, setMetadataStatus] = useState<MetadataStatus | null>(null);
  const [captureMetadataNote, setCaptureMetadataNote] = useState('');
  const [runHistory, setRunHistory] = useState<RunRecord[]>([]);
  const [liveResults, setLiveResults] = useState<RunStepResult[]>([]);
  const [pausedRun, setPausedRun] = useState<{ reason: 'error' | 'breakpoint'; result: RunStepResult } | null>(null);
  const [pauseOnError, setPauseOnError] = useState(true);
  const [runNotice, setRunNotice] = useState('');
  const [settings, setSettings] = useState<AppSettings>({
    density: 'comfortable',
    defaultEnvironment: 'sandbox',
    defaultConnectionName: '',
    runner: { pauseOnError: true, screenshotOnFailure: true, recordVideo: true },
  });
  const [profiles, setProfiles] = useState<EnvironmentProfile[]>([]);
  const [activeProfileId, setActiveProfileId] = useState<string | null>(null);
  const [personas, setPersonas] = useState<PersonaSummary[]>([]);
  const [projectTree, setProjectTree] = useState<ProjectTreeNode[]>([]);
  const [projectRoot, setProjectRoot] = useState('');
  const [selectedTreePath, setSelectedTreePath] = useState('');
  const [workspace, setWorkspace] = useState<WorkspaceState | null>(null);
  const [workspaceNotice, setWorkspaceNotice] = useState('');
  const [nameDialog, setNameDialog] = useState<NameDialogState | null>(null);
  const openNameDialog = (dialog: NameDialogState) =>
    setNameDialog({ ...dialog, id: Date.now() + Math.random() });
  const [treeTab, setTreeTab] = useState<'all' | 'recent' | 'favourites'>('all');
  const [treeSearch, setTreeSearch] = useState('');
  const [editorTab, setEditorTab] = useState<'settings' | 'assertions' | 'data'>('settings');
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

  const createTestIn = async (folder: string, name: string): Promise<string | null> => {
    if (!window.orgsaathi) return 'Creating tests runs in the desktop app.';
    const result = await window.orgsaathi.treeCreateTest(
      folder, name, activeProfile?.connection ?? settings.defaultConnectionName,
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

  const treeAction = async (
    action: 'rename' | 'duplicate' | 'delete' | 'new-test' | 'new-folder',
    node: ProjectTreeNode,
  ) => {
    if (!window.orgsaathi) { setProjectNotice('Project actions run in the desktop app.'); return; }
    if (action === 'new-test') {
      openNameDialog({
        title: 'New test case', label: 'Test case name', initial: 'Untitled test',
        confirmLabel: 'Create test',
        onSubmit: (name) => createTestIn(node.path, name),
      });
      return;
    }
    if (action === 'new-folder') {
      openNameDialog({
        title: 'New folder', label: 'Folder name', initial: 'New folder',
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
    openNameDialog({
      title: 'New test case', label: 'Test case name', initial: 'Untitled test',
      confirmLabel: 'Create test',
      onSubmit: (name) => createTestIn('', name),
    });
  };

  const newRootFolder = () => {
    openNameDialog({
      title: 'New folder', label: 'Folder name', initial: 'New folder',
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
      if (event.type === 'started') {
        setRunning(true);
        setLiveResults([]);
        setPausedRun(null);
        setRunNotice(`Running ${event.testName} (${event.totalSteps} steps)…`);
        setSteps((cur) => {
          const reset = (list: UiStep[]): UiStep[] =>
            list.map((s) => ({ ...s, status: 'pending' as const, ...(s.children ? { children: reset(s.children) } : {}) }));
          return reset(cur);
        });
      } else if (event.type === 'step') {
        setLiveResults((cur) => [...cur, event.result]);
        setSteps((cur) => {
          const apply = (list: UiStep[]): UiStep[] =>
            list.map((s) => ({
              ...s,
              status: s.id === event.result.stepId ? event.result.status : s.status,
              ...(s.children ? { children: apply(s.children) } : {}),
            }));
          return apply(cur);
        });
      } else if (event.type === 'paused') {
        setPausedRun({ reason: event.reason, result: event.result });
        setRail('executions');
      } else if (event.type === 'finished') {
        setRunning(false);
        setPausedRun(null);
        setRunHistory((cur) => [event.record, ...cur.filter((r) => r.id !== event.record.id)]);
        setRunNotice(
          `Run ${event.record.status}: ${event.record.summary.passed}/${event.record.summary.total} steps passed.`,
        );
      } else if (event.type === 'failed') {
        setRunning(false);
        setPausedRun(null);
        setRunNotice(event.error);
      }
    });
  }, []);

  useEffect(() => {
    if (!window.orgsaathi) return;
    return window.orgsaathi.onCaptureSnapshot((raw) => {
      const snapshot = raw as ElementSnapshot;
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
      setCaptureDraft(buildDraftStep(snapshot, resolution, orgMetadata));
      setBuilderOpen(true);
    });
  }, [metadata]);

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
    const result = await window.orgsaathi.openCaptureOrg('/lightning/page/home');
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

  const addCaptureDraft = (
    value: string,
    passed: boolean,
    interaction: 'set' | 'clear' | 'click' | 'assert',
  ) => {
    ensureTest();
    if (captureDraft) {
      const step = draftToUiStep(captureDraft, value, passed, interaction);
      setSteps((cur) => {
        // Captured field steps need their screen context so the runner
        // navigates to the form first. Create the parent screen step
        // from the capture's page structure when none exists yet, and
        // nest later captures under it.
        const screenStep = cur.find((s) => s.core.type === 'ui.screen');
        if (screenStep) {
          return cur.map((s) =>
            s.id === screenStep.id
              ? { ...s, children: [...(s.children ?? []), step] }
              : s,
          );
        }
        const object =
          captureDraft.form.pageStructure.mainPage ??
          captureDraft.resolution.object ??
          'Lead';
        const screen = captureDraft.form.pageStructure.screen ?? 'New';
        const parent: UiStep = {
          id: `screen-${Date.now()}`,
          core: {
            id: `screen-${Date.now()}`,
            type: 'ui.screen',
            object,
            screen,
          } as CoreStep,
          status: 'pending',
          children: [step],
        };
        return [...cur, parent];
      });
      setSelectedId(step.id);
      setCaptureDraft(undefined);
      setProjectNotice(interaction === 'assert' ? `Assertion step added: check the field equals "${value}". Right-click the next field to keep recording.` : 'Step added. Right-click the next field in your org to keep recording, or close the Step Builder.');
    }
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
    const result = await window.orgsaathi.runnerStart({
      testCase: { ...currentTest!, steps: steps.map(rebuild) },
      pauseOnError,
      breakpointStepIds,
      variables: activeProfile?.variables ?? {},
      recordVideo: settings.runner.recordVideo,
      screenshotOnFailure: settings.runner.screenshotOnFailure,
    });
    if (!result.ok) {
      setRunning(false);
      setRunNotice(result.error);
    }
  };

  const decideRun = async (decision: 'continue' | 'abort') => {
    setPausedRun(null);
    await window.orgsaathi?.runnerDecide(decision);
  };

  const exportReport = async (runId: string) => {
    const result = await window.orgsaathi?.runnerExportReport(runId);
    if (result?.ok && result.value) setRunNotice(`Report saved to ${result.value.path}`);
    else if (result && !result.ok) setRunNotice(result.error);
  };

  const selected = flat.find((s) => s.id === selectedId) ?? flat[0];
  const definition = selected ? getStepType(selected.core.type) : undefined;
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
          : 'Run this test';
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
    setPaletteOpen(false);
  };

  const updateSelectedParam = (name: string, value: string) => {
    const param = definition?.parameters.find((entry) => entry.name === name);
    const apply = (list: UiStep[]): UiStep[] =>
      list.map((s) => {
        if (s.id !== selectedId) {
          return { ...s, ...(s.children ? { children: apply(s.children) } : {}) };
        }
        const core = { ...(s.core as unknown as Record<string, unknown>) };
        if (value === '' && param && !param.required) delete core[name];
        else core[name] = param?.type === 'number' && value !== '' ? Number(value) : value;
        return { ...s, core: core as unknown as CoreStep, ...(s.children ? { children: apply(s.children) } : {}) };
      });
    setSteps((cur) => apply(cur));
  };

  // Editor fields come from the palette definition, not just keys already
  // on the step, so optional settings (an assertion's expected value,
  // equals/contains) are always configurable.
  const scalarParams: Array<[string, string, boolean]> = (() => {
    if (!selected) return [];
    const core = selected.core as unknown as Record<string, unknown>;
    const fromDefinition = (definition?.parameters ?? [])
      .filter((param) => ['string', 'number', 'value'].includes(param.type))
      .map((param): [string, string, boolean] => [
        param.name,
        core[param.name] === undefined ? '' : String(core[param.name]),
        param.required,
      ]);
    const known = new Set(fromDefinition.map(([name]) => name));
    const extras = Object.entries(core)
      .filter(([name, value]) => name !== 'id' && name !== 'type' && !known.has(name)
        && ['string', 'number', 'boolean'].includes(typeof value))
      .map(([name, value]): [string, string, boolean] => [name, String(value), false]);
    return [...fromDefinition, ...extras];
  })();
  const complexParams = Object.entries(selected?.core ?? {}).filter(
    ([name, value]) =>
      name !== 'id' && name !== 'type' && !['string', 'number', 'boolean'].includes(typeof value),
  );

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
          <button className="btn primary" onClick={() => void runAll()} disabled={running || !hasTest || !hasSteps || !orgConnected} title={runHint}>
            <Icon d={running ? I.pause : I.play} size={14} /> {running ? 'Running…' : 'Run test'}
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
            onOpenTest={(node) => { void openTreeTest(node); setRail('tests'); }}
            onAction={(action, node) => void treeAction(action, node)}
            onNewTest={newRootTest}
            onNewFolder={newRootFolder}
          />
        ) : rail === 'plans' ? (
          <TestManagementView demo={query.get('demoTm') === '1'} />
        ) : rail === 'executions' ? (
          <ExecutionsView
            history={runHistory}
            liveResults={liveResults}
            running={running}
            paused={pausedRun}
            pauseOnError={pauseOnError}
            notice={runNotice}
            onTogglePauseOnError={setPauseOnError}
            onDecide={(decision) => void decideRun(decision)}
            onAbort={() => void window.orgsaathi?.runnerAbort()}
            onExport={(runId) => void exportReport(runId)}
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

          {editorTab !== 'settings' ? (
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
            {scalarParams.length > 0 ? (
              <div className="form-grid">
                {scalarParams.map(([name, value, required]) => (
                  <Field key={`${selected.id}-${name}`} label={required ? name : `${name} (optional)`}>
                    <input
                      value={value}
                      onChange={(e) => updateSelectedParam(name, e.target.value)}
                      placeholder={name === 'expected' || name === 'expectedMessage' || name === 'expectedLabel'
                        ? 'Expected text, or {Variable}'
                        : 'Value or {Variable}'}
                    />
                  </Field>
                ))}
              </div>
            ) : (
              <p className="hint">This step has no editable settings.</p>
            )}
            {complexParams.map(([name, value]) => (
              <Field key={`${selected.id}-${name}`} label={name}>
                <input value={JSON.stringify(value)} readOnly />
              </Field>
            ))}
            {kindOf(selected) === 'screen' && (
              <p className="hint">Screen context step. The Runner auto-navigates here before child steps run.</p>
            )}
            <div className="editor-options">
              <label className="check-row"><input type="checkbox" defaultChecked /> Screenshot after step</label>
              <label className="check-row"><input type="checkbox" /> Skip on error</label>
              <label className="check-row"><input type="checkbox" checked={(selected.core as unknown as Record<string, unknown>).breakpoint === true} onChange={(e) => updateSelectedParam('breakpoint', e.target.checked as unknown as string)} /> Breakpoint</label>
            </div>
            <p className="hint metadata">Metadata-first identification: object and field API name are stored, never a CSS selector.</p>
          </section>
          )}

          <section className="modules-strip">
            {['Runner', 'Test Management', 'Cloud Runner', 'AI Authoring', 'AI Agent Testing', 'Org Explorer'].map((m) => (
              <span key={m} className="module-chip">{m}</span>
            ))}
          </section>
        </main>
        )}

          </>
        )}

        <aside
          className="checklist"
          style={rail === 'plans' || rail === 'executions' || rail === 'settings' || rail === 'files' || rail === 'explorer' ? { display: 'none' } : undefined}
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes('text/orgsaathi-object')) e.preventDefault();
          }}
          onDrop={(e) => {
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
              <button className="transport-play" onClick={() => void runAll()} aria-label="Run" title={runHint} disabled={running || !hasTest || !hasSteps || !orgConnected}><Icon d={I.play} size={13} /></button>
              <button aria-label="Next step" title={hasSteps ? 'Select next step' : 'Add a step first'} disabled={!hasSteps} onClick={() => moveStepSelection(1)}><Icon d={I.next} size={13} /></button>
              <button aria-label="Stop" title={running ? 'Stop run' : 'No run in progress'} disabled={!running} onClick={() => void stopRun()}><Icon d={I.stop} size={11} /></button>
            </div>
          </div>
          <div className="progress"><span style={{ width: `${flat.length > 0 ? (passed / flat.length) * 100 : 0}%` }} /></div>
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
            <StepRows steps={steps} depth={0} selectedId={selected?.id ?? ''} onSelect={(s) => setSelectedId(s.id)} />
            <button className="add-step" onClick={() => setPaletteOpen(true)} disabled={!hasTest} title={paletteHint}>
              <Icon d={I.plus} size={13} /> Add Step
            </button>
          </div>
        </aside>
      </div>
      )}

      <footer className="statusbar">
        <span className="status-item"><span className={`dot ${projectOpen && orgConnected ? '' : 'dot-off'}`} /> {!projectOpen ? 'No project open' : orgConnected && activeProfile ? `${activeProfile.name} · ${activeProfile.connection}` : orgConnected ? 'Org connected' : 'No connection yet'}</span>
        <span className="status-item"><Icon d={I.branch} size={13} /> main</span>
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
        <span className="status-item"><Icon d={I.cloud} size={14} /> Cloud Runner: not connected</span>
        <span className="status-item ai"><Icon d={I.sparkle} size={13} /> AI Assistant</span>
      </footer>

      {nameDialog && <NameDialog key={nameDialog.id} dialog={nameDialog} onClose={(id) => setNameDialog((cur) => (cur && cur.id === id ? null : cur))} />}
      {builderOpen && (
        <StepBuilderPanel
          draft={captureDraft}
          metadataNote={captureMetadataNote}
          onClose={closeBuilder}
          onAdd={addCaptureDraft}
          onPrevStep={() => moveStepSelection(-1)}
          onNextStep={() => moveStepSelection(1)}
          onRun={() => void runAll()}
          onStop={() => { void stopRun(); closeBuilder(); }}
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
