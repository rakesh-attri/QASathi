import { useState } from 'react';
import { AdminGuardsPanel, AuditLogPanel, JiraConfigPanel } from './StudioPanels';

/**
 * Settings screen + Environment Profiles editor (P1 completion).
 * Settings persist in userData through IPC; profiles carry the
 * connection name and variables the Runner receives as {Name}.
 */
export default function SettingsView({
  settings,
  profiles,
  activeProfileId,
  personas,
  onSettings,
  onSaveProfile,
  onRemoveProfile,
  onSetActiveProfile,
}: {
  settings: AppSettings;
  profiles: EnvironmentProfile[];
  activeProfileId: string | null;
  personas: PersonaSummary[];
  onSettings: (patch: Partial<AppSettings>) => void;
  onSaveProfile: (profile: EnvironmentProfile) => void;
  onRemoveProfile: (id: string) => void;
  onSetActiveProfile: (id: string) => void;
}) {
  const [draft, setDraft] = useState<EnvironmentProfile | null>(null);
  const [variableRows, setVariableRows] = useState<[string, string][]>([]);
  const [profileError, setProfileError] = useState('');
  const [notice, setNotice] = useState('');

  const edit = (profile: EnvironmentProfile) => {
    setDraft({ ...profile });
    setProfileError('');
    setVariableRows(Object.entries(profile.variables));
  };

  const saveDraft = () => {
    if (!draft) return;
    const name = draft.name.trim();
    if (!name) {
      setProfileError('Profile name is required, for example QA Sandbox.');
      return;
    }
    if (profiles.some((p) => p.id !== draft.id && p.name.toLowerCase() === name.toLowerCase())) {
      setProfileError(`A profile named "${name}" already exists. Pick a different name.`);
      return;
    }
    const variables: Record<string, string> = {};
    for (const [key, value] of variableRows) {
      const varName = key.trim();
      if (!varName && !value.trim()) continue;
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(varName)) {
        setProfileError(
          `"${varName || '(blank)'}" is not a valid variable name. Use letters, digits ` +
            'and underscore, without braces.',
        );
        return;
      }
      if (varName in variables) {
        setProfileError(`Variable "${varName}" is listed twice. Keep one row per variable.`);
        return;
      }
      variables[varName] = value;
    }
    onSaveProfile({ ...draft, name, variables });
    setNotice(`Saved Environment Profile "${name}". It is stored in this project's file.`);
    setDraft(null);
  };

  return (
    <main className="editor settings-view">
      <div className="editor-head">
        <div>
          <h1>Settings</h1>
          <p>Saved on this computer. Nothing here leaves the app.</p>
        </div>
      </div>

      <section className="editor-card">
        <h2>General</h2>
        <div className="form-grid">
          <label className="field">
            <span>Density</span>
            <select
              value={settings.density}
              onChange={(e) => onSettings({ density: e.target.value as AppSettings['density'] })}
            >
              <option value="comfortable">Comfortable</option>
              <option value="compact">Compact</option>
            </select>
          </label>
          <label className="field">
            <span>Default environment</span>
            <select
              value={settings.defaultEnvironment}
              onChange={(e) =>
                onSettings({ defaultEnvironment: e.target.value as AppSettings['defaultEnvironment'] })
              }
            >
              <option value="sandbox">Sandbox</option>
              <option value="production">Production</option>
            </select>
          </label>
          <label className="field">
            <span>Default connection name</span>
            <input
              value={settings.defaultConnectionName}
              onChange={(e) => onSettings({ defaultConnectionName: e.target.value })}
            />
          </label>
        </div>
      </section>

      <section className="editor-card">
        <h2>Runner defaults</h2>
        <label className="check-row">
          <input
            type="checkbox"
            checked={settings.runner.pauseOnError}
            onChange={(e) => onSettings({ runner: { ...settings.runner, pauseOnError: e.target.checked } })}
          />{' '}
          Pause on error
        </label>
        <label className="check-row">
          <input
            type="checkbox"
            checked={settings.runner.screenshotOnFailure}
            onChange={(e) =>
              onSettings({ runner: { ...settings.runner, screenshotOnFailure: e.target.checked } })
            }
          />{' '}
          Screenshot on failure
        </label>
        <label className="check-row">
          <input
            type="checkbox"
            aria-label="Record run video"
            checked={settings.runner.recordVideo}
            onChange={(e) => onSettings({ runner: { ...settings.runner, recordVideo: e.target.checked } })}
          />{' '}
          Record run video
        </label>
        <label className="check-row">
          <input
            type="checkbox"
            aria-label="Screenshot on every step"
            checked={settings.runner.screenshotEveryStep}
            onChange={(e) =>
              onSettings({ runner: { ...settings.runner, screenshotEveryStep: e.target.checked } })
            }
          />{' '}
          Screenshot on every step
        </label>
        <div className="form-grid">
          <label className="field">
            <span>Parallel tests (concurrency)</span>
            <input
              type="number"
              aria-label="Parallel tests (concurrency)"
              min={1}
              max={8}
              step={1}
              value={settings.runner.concurrency}
              onChange={(e) => {
                const value = Number(e.target.value);
                if (Number.isInteger(value) && value >= 1 && value <= 8) {
                  onSettings({ runner: { ...settings.runner, concurrency: value } });
                }
              }}
            />
            <span className="field-hint">
              How many tests Run all / Run selected execute at once (1–8). Higher values
              open more browser windows against the same org.
            </span>
          </label>
          <label className="field">
            <span>Retry failed tests</span>
            <input
              type="number"
              aria-label="Retry failed tests"
              min={0}
              max={5}
              step={1}
              value={settings.runner.retryCount}
              onChange={(e) => {
                const value = Number(e.target.value);
                if (Number.isInteger(value) && value >= 0 && value <= 5) {
                  onSettings({ runner: { ...settings.runner, retryCount: value } });
                }
              }}
            />
            <span className="field-hint">
              Extra attempts after a failure (0–5). A test that passes only after a retry
              is marked flaky in Executions.
            </span>
          </label>
        </div>
        <p className="hint">
          Runner defaults are saved in this project's file and apply to single runs,
          Run all, and Run selected.
        </p>
        <p className="hint">
          AI Authoring uses your own API key, entered in the AI Assistant panel. The key is kept
          in memory only and is never saved in Settings or anywhere on disk.
        </p>
      </section>

      <section className="editor-card">
        <div className="editor-card-head">
          <h2>Environment Profiles</h2>
          <button
            className="btn secondary"
            onClick={() =>
              edit({
                id: `profile-${Date.now()}`,
                name: '',
                connection: personas.find((p) => p.active)?.name ?? settings.defaultConnectionName,
                variables: {},
              })
            }
          >
            New profile
          </button>
        </div>
        <p className="hint">
          A profile picks the connection and supplies variables to the Runner as {'{Name}'}.
          The active profile is selected in the header.
        </p>
        {notice && <p className="hint metadata" role="status">{notice}</p>}
        {profiles.length === 0 && !draft && (
          <p className="hint">No Environment Profiles yet. Create one to pair a connection with run variables.</p>
        )}
        {profiles.map((profile) => (
          <div key={profile.id} className="connection-row">
            <span className={`dot ${profile.id === activeProfileId ? '' : 'dot-off'}`} />
            <span className="connection-name">{profile.name}</span>
            <span className="connection-env">
              {profile.connection} · {Object.keys(profile.variables).length} variables
            </span>
            {profile.id === activeProfileId ? (
              <span className="connection-status">Active</span>
            ) : (
              <button
                className="btn ghost"
                onClick={() => {
                  onSetActiveProfile(profile.id);
                  setNotice(`"${profile.name}" is now the active Environment Profile.`);
                }}
              >
                Make active
              </button>
            )}
            <button className="btn ghost" onClick={() => edit(profile)}>Edit</button>
            <button
              className="btn ghost"
              onClick={() => {
                onRemoveProfile(profile.id);
                setNotice(`Deleted Environment Profile "${profile.name}".`);
                if (draft?.id === profile.id) setDraft(null);
              }}
            >
              Delete
            </button>
          </div>
        ))}

        {draft && (
          <div className="profile-editor">
            <div className="form-grid">
              <label className="field">
                <span>Profile name</span>
                <input
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  placeholder="For example QA Sandbox"
                />
              </label>
              <label className="field">
                <span>Connection (persona)</span>
                {personas.length > 0 ? (
                  <select
                    value={draft.connection}
                    onChange={(e) => setDraft({ ...draft, connection: e.target.value })}
                  >
                    {personas.map((persona) => (
                      <option key={persona.id} value={persona.name}>{persona.name}</option>
                    ))}
                  </select>
                ) : (
                  <input
                    value={draft.connection}
                    onChange={(e) => setDraft({ ...draft, connection: e.target.value })}
                  />
                )}
              </label>
            </div>
            <div className="field">
              <span>Profile variables</span>
              <span className="field-hint">
                Supplied to the Runner as {'{Name}'} when this profile is active.
              </span>
              {variableRows.length === 0 && <p className="hint">No variables yet.</p>}
              {variableRows.map(([key, value], i) => (
                <div key={i} className="row-editor-row">
                  <input
                    aria-label={`Profile variable name ${i + 1}`}
                    value={key}
                    placeholder="Variable name, for example TestCompany"
                    onChange={(e) =>
                      setVariableRows(variableRows.map((r, j) => (j === i ? [e.target.value, r[1]] : r)))
                    }
                  />
                  <input
                    aria-label={`Profile variable value ${i + 1}`}
                    value={value}
                    placeholder="Value"
                    onChange={(e) =>
                      setVariableRows(variableRows.map((r, j) => (j === i ? [r[0], e.target.value] : r)))
                    }
                  />
                  <button
                    className="btn ghost"
                    aria-label={`Remove profile variable ${i + 1}`}
                    onClick={() => setVariableRows(variableRows.filter((_, j) => j !== i))}
                  >
                    Remove
                  </button>
                </div>
              ))}
              <button
                className="btn secondary"
                onClick={() => setVariableRows([...variableRows, ['', '']])}
              >
                Add profile variable
              </button>
            </div>
            {profileError && <p className="field-error" role="alert">{profileError}</p>}
            <div className="builder-foot profile-foot">
              <button className="btn ghost" onClick={() => setDraft(null)}>Cancel</button>
              <button
                className="btn primary"
                onClick={saveDraft}
                title={draft.name.trim() ? 'Save this Environment Profile' : 'Give the profile a name first'}
              >
                Save profile
              </button>
            </div>
          </div>
        )}
      </section>

      <AdminGuardsPanel />
      <JiraConfigPanel />
      <AuditLogPanel />
    </main>
  );
}
