import { useMemo, useState } from 'react';
import { initialSteps, testTree, type Step, type TreeNode } from './data';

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

function flatten(steps: Step[]): Step[] {
  return steps.flatMap((s) => [s, ...(s.children ? flatten(s.children) : [])]);
}

function TreeRows({ nodes, depth, selected, onSelect }: {
  nodes: TreeNode[]; depth: number; selected: string; onSelect: (id: string) => void;
}) {
  const [open, setOpen] = useState<Record<string, boolean>>({ sales: true, service: true, api: true });
  return (
    <>
      {nodes.map((n) => (
        <div key={n.id}>
          <button
            className={`tree-row ${selected === n.id ? 'selected' : ''}`}
            style={{ paddingLeft: 10 + depth * 16 }}
            onClick={() => (n.kind === 'folder' ? setOpen((o) => ({ ...o, [n.id]: !o[n.id] })) : onSelect(n.id))}
          >
            {n.kind === 'folder' ? (
              <span className={`chev ${open[n.id] ? 'open' : ''}`}><Icon d={I.chevron} size={13} /></span>
            ) : (
              <span className="tree-flask"><Icon d={I.flask} size={14} /></span>
            )}
            {n.kind === 'folder' && <span className="tree-folder"><Icon d={I.folder} size={15} /></span>}
            <span className="tree-label">{n.label}</span>
            {n.badge && <span className="tree-badge">{n.badge}</span>}
          </button>
          {n.children && open[n.id] && (
            <TreeRows nodes={n.children} depth={depth + 1} selected={selected} onSelect={onSelect} />
          )}
        </div>
      ))}
    </>
  );
}

function StepRows({ steps, depth, selectedId, onSelect }: {
  steps: Step[]; depth: number; selectedId: string; onSelect: (s: Step) => void;
}) {
  return (
    <>
      {steps.map((s) => (
        <div key={s.id}>
          <div
            className={`step-row ${s.kind === 'screen' ? 'screen' : ''} ${selectedId === s.id ? 'selected' : ''}`}
            style={{ paddingLeft: 12 + depth * 20 }}
            onClick={() => onSelect(s)}
            role="button"
            tabIndex={0}
          >
            {s.status === 'passed' ? (
              <span className="status passed"><Icon d={I.check} size={11} /></span>
            ) : s.status === 'running' ? (
              <span className="status running" />
            ) : (
              <span className="status pending" />
            )}
            <span className="step-label">{s.label}</span>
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

function StepBuilderPanel({ onClose }: { onClose: () => void }) {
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
          <button aria-label="Previous step"><Icon d={I.prev} size={15} /></button>
          <button className="transport-play" aria-label="Run"><Icon d={I.play} size={15} /></button>
          <button aria-label="Next step"><Icon d={I.next} size={15} /></button>
          <button aria-label="Stop"><Icon d={I.stop} size={13} /></button>
        </div>

        <div className="builder-body">
          <section className="card">
            <h3>Page Structure</h3>
            <Field label="Main Page"><input value="Lead New" readOnly /></Field>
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
                <Field label="Field Name"><input value="Lead Status (Status)" readOnly /></Field>
                <Field label="Value Type">
                  <select defaultValue="Text"><option>Text</option><option>Picklist</option><option>Variable</option></select>
                </Field>
                <p className="hint metadata">Identified from org metadata — Lead.Status</p>
              </>
            )}
          </section>

          <section className="card">
            <h3>Interaction Type</h3>
            <Field label="Interaction">
              <select defaultValue="Set"><option>Set</option><option>Clear</option><option>Click</option><option>Read / Assert</option></select>
            </Field>
            <Field label="Value"><input defaultValue="New" /></Field>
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
          <button className="btn secondary">Add</button>
          <button className="btn primary">Add &amp; Do</button>
        </div>
      </aside>
    </div>
  );
}

export default function App() {
  const [rail, setRail] = useState('tests');
  const [testId, setTestId] = useState('lead-convert');
  const [steps, setSteps] = useState<Step[]>(initialSteps);
  const [selected, setSelected] = useState<Step>(() => flatten(initialSteps)[2] ?? initialSteps[0]!);
  const [builderOpen, setBuilderOpen] = useState(
    () => new URLSearchParams(window.location.search).get('builder') === '1',
  );
  const [running, setRunning] = useState(false);

  const flat = useMemo(() => flatten(steps), [steps]);
  const passed = flat.filter((s) => s.status === 'passed').length;

  const runAll = () => {
    if (running) return;
    setRunning(true);
    const pending = flat.filter((s) => s.status !== 'passed').map((s) => s.id);
    const mark = (ids: string[], status: Step['status'], list: Step[]): Step[] =>
      list.map((s) => ({
        ...s,
        status: ids.includes(s.id) ? status : s.status,
        ...(s.children ? { children: mark(ids, status, s.children) } : {}),
      }));
    pending.forEach((id, i) => {
      window.setTimeout(() => setSteps((cur) => mark([id], 'running', cur)), i * 650);
      window.setTimeout(() => {
        setSteps((cur) => mark([id], 'passed', cur));
        if (i === pending.length - 1) setRunning(false);
      }, i * 650 + 600);
    });
    if (pending.length === 0) setRunning(false);
  };

  const detail = selected.detail;

  return (
    <div className="app">
      <header className="header">
        <div className="brand">
          <span className="logo"><Icon d={I.check} size={15} /></span>
          <strong>OrgSaathi</strong>
          <span className="brand-sub">Studio</span>
        </div>
        <div className="header-context">
          <span className="project">Sales Regression Suite</span>
          <span className="env-pill"><span className="dot" /> DemoEnv · Sandbox</span>
        </div>
        <div className="header-actions">
          <button className="btn secondary" onClick={() => setBuilderOpen(true)}>
            <Icon d={I.wand} size={14} /> Step Builder
          </button>
          <button className="btn primary" onClick={runAll} disabled={running}>
            <Icon d={running ? I.pause : I.play} size={14} /> {running ? 'Running…' : 'Run test'}
          </button>
        </div>
      </header>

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
          <button className="rail-item ai" onClick={() => setBuilderOpen(true)}>
            <Icon d={I.sparkle} size={19} />
            <span>AI Assistant</span>
          </button>
        </nav>

        <aside className="tree-pane">
          <div className="pane-head">
            <div className="tabs">
              <button className="tab active">All Tests</button>
              <button className="tab">Recent</button>
              <button className="tab">Favourites</button>
            </div>
            <button className="icon-btn" aria-label="New test"><Icon d={I.plus} size={15} /></button>
          </div>
          <div className="search">
            <Icon d={I.search} size={14} />
            <input placeholder="Search tests" />
          </div>
          <div className="tree">
            <TreeRows nodes={testTree} depth={0} selected={testId} onSelect={setTestId} />
          </div>
          <div className="tree-foot">
            <strong>Test Management</strong>
            <span>Plans, suites and cycles live in the app — nothing to install in your org.</span>
          </div>
        </aside>

        <main className="editor">
          <div className="editor-head">
            <div>
              <h1>Create and Convert Lead</h1>
              <p>Sales · Connection DemoEnv · Environment Profile: Sandbox</p>
            </div>
            <div className="editor-tabs">
              <button className="tab active">Step Settings</button>
              <button className="tab">Result Assertions</button>
              <button className="tab">Data Sources</button>
            </div>
          </div>

          <section className="editor-card">
            <div className="editor-card-head">
              <h2>{selected.label}</h2>
              <span className={`kind-badge ${selected.kind}`}>{selected.kind}</span>
            </div>
            {detail ? (
              <div className="form-grid">
                <Field label="Connection">
                  <select defaultValue={detail.connection} key={`c-${selected.id}`}>
                    <option>DemoEnv (Sandbox)</option><option>QA Org (Sandbox)</option><option>Production (guarded)</option>
                  </select>
                </Field>
                <Field label="Object"><input defaultValue={detail.object} key={`o-${selected.id}`} /></Field>
                <Field label="Field (API name)"><input defaultValue={detail.field} key={`f-${selected.id}`} /></Field>
                <Field label="Interaction">
                  <select defaultValue={detail.interaction} key={`i-${selected.id}`}>
                    <option>Set</option><option>Clear</option><option>Click</option>
                    <option>Read / Assert</option><option>Connect</option><option>SOQL Query</option>
                  </select>
                </Field>
                <Field label="Value">
                  <input defaultValue={detail.value} key={`v-${selected.id}`} placeholder="Value or {Variable}" />
                </Field>
                <Field label="Wait for">
                  <select defaultValue="Component ready"><option>Component ready</option><option>Page load</option><option>Toast message</option></select>
                </Field>
              </div>
            ) : (
              <p className="hint">Screen context step. The Runner auto-navigates here before child steps run.</p>
            )}
            <div className="editor-options">
              <label className="check-row"><input type="checkbox" defaultChecked /> Screenshot after step</label>
              <label className="check-row"><input type="checkbox" /> Skip on error</label>
              <label className="check-row"><input type="checkbox" /> Breakpoint</label>
            </div>
            <p className="hint metadata">Metadata-first identification: object and field API name are stored, never a CSS selector.</p>
          </section>

          <section className="modules-strip">
            {['Runner', 'Test Management', 'Cloud Runner', 'AI Authoring', 'AI Agent Testing', 'Org Explorer'].map((m) => (
              <span key={m} className="module-chip">{m}</span>
            ))}
          </section>
        </main>

        <aside className="checklist">
          <div className="pane-head">
            <div>
              <strong>Steps</strong>
              <span className="checklist-sub">{passed} of {flat.length} passed</span>
            </div>
            <div className="transport small">
              <button aria-label="Previous step"><Icon d={I.prev} size={13} /></button>
              <button className="transport-play" onClick={runAll} aria-label="Run"><Icon d={I.play} size={13} /></button>
              <button aria-label="Next step"><Icon d={I.next} size={13} /></button>
              <button aria-label="Stop"><Icon d={I.stop} size={11} /></button>
            </div>
          </div>
          <div className="progress"><span style={{ width: `${(passed / flat.length) * 100}%` }} /></div>
          <div className="steps">
            <StepRows steps={steps} depth={0} selectedId={selected.id} onSelect={setSelected} />
            <button className="add-step" onClick={() => setBuilderOpen(true)}>
              <Icon d={I.plus} size={13} /> Add Step
            </button>
          </div>
        </aside>
      </div>

      <footer className="statusbar">
        <span className="status-item"><span className="dot" /> DemoEnv · Sandbox</span>
        <span className="status-item"><Icon d={I.branch} size={13} /> main</span>
        <span className="status-item">0 problems</span>
        <span className="status-spacer" />
        <span className="status-item"><Icon d={I.cloud} size={14} /> Cloud Runner: not connected</span>
        <span className="status-item ai"><Icon d={I.sparkle} size={13} /> AI Assistant</span>
      </footer>

      {builderOpen && <StepBuilderPanel onClose={() => setBuilderOpen(false)} />}
    </div>
  );
}
