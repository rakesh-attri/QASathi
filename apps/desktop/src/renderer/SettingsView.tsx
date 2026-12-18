import { useState } from 'react';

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
  const [variablesText, setVariablesText] = useState('');

  const edit = (profile: EnvironmentProfile) => {
    setDraft({ ...profile });
    setVariablesText(
      Object.entries(profile.variables)
        .map(([k, v]) => `${k}=${v}`)
        .join('\n'),
    );
  };

  const saveDraft = () => {
    if (!draft) return;
    const variables: Record<string, string> = {};
    for (const line of variablesText.split('\n')) {
      const eq = line.indexOf('=');
      if (eq > 0) variables[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
    }
    onSaveProfile({ ...draft, variables });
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
            checked={settings.runner.recordVideo}
            onChange={(e) => onSettings({ runner: { ...settings.runner, recordVideo: e.target.checked } })}
          />{' '}
          Record run video
        </label>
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
              <button className="btn ghost" onClick={() => onSetActiveProfile(profile.id)}>
                Make active
              </button>
            )}
            <button className="btn ghost" onClick={() => edit(profile)}>Edit</button>
            <button className="btn ghost" onClick={() => onRemoveProfile(profile.id)}>Delete</button>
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
            <label className="field">
              <span>Variables, one per line as Name=value</span>
              <textarea
                rows={4}
                value={variablesText}
                onChange={(e) => setVariablesText(e.target.value)}
                placeholder={'TestCompany=Acme\nLeadStatus=New'}
              />
            </label>
            <div className="builder-foot profile-foot">
              <button className="btn ghost" onClick={() => setDraft(null)}>Cancel</button>
              <button className="btn primary" onClick={saveDraft} disabled={!draft.name.trim()}>
                Save profile
              </button>
            </div>
          </div>
        )}
      </section>
    </main>
  );
}
