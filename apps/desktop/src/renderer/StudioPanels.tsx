import { useEffect, useState } from 'react';

/**
 * Studio panels for the data factory, audit log, admin guards and
 * Jira configuration. Each panel talks to an optional bridge method
 * (see vite-env.d.ts for the contract); until the main-process
 * service lands, actions validate locally and then show a plain
 * "not available in this build" error — never a dead button and
 * never fake success or seed data.
 */

const unavailable = (feature: string, channel: string) =>
  `${feature} is not available in this build yet: the desktop service ` +
  `(${channel}) still needs to be wired. Your inputs are kept on this ` +
  'panel; nothing was sent anywhere.';

function PanelMessage({ error, notice }: { error: string; notice: string }) {
  return (
    <>
      {error && <p className="field-error panel-message" role="alert">{error}</p>}
      {notice && <p className="hint metadata panel-message" role="status">{notice}</p>}
    </>
  );
}

/* ---------------- Data factory ---------------- */

export function DataFactoryPanel({
  metadata,
  orgConnected,
}: {
  metadata: MetadataObjectPayload[];
  orgConnected: boolean;
}) {
  const [object, setObject] = useState('Lead');
  const [count, setCount] = useState('5');
  const [tag, setTag] = useState(
    () => `orgsaathi-${new Date().toISOString().slice(0, 10)}`,
  );
  const [rows, setRows] = useState<[string, string][]>([['LastName', 'Test {n}']]);
  const [records, setRecords] = useState<DataFactoryRecord[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const bridge = typeof window !== 'undefined' ? window.orgsaathi : undefined;
  const serviceReady = Boolean(bridge?.dataFactoryGenerate);
  const objectMeta = metadata.find((entry) => entry.apiName === object);

  useEffect(() => {
    if (!bridge?.dataFactoryList) return;
    void bridge.dataFactoryList().then((result) => {
      if (result.ok) setRecords(result.value);
      else setError(result.error);
    });
    // Load once when the panel opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const validate = (): DataFactoryGenerateRequest | null => {
    const objectName = object.trim();
    if (!/^[A-Za-z][A-Za-z0-9_]*(__c)?$/.test(objectName)) {
      setError('Object is required: give a Salesforce object API name, for example Lead.');
      return null;
    }
    const parsedCount = Number(count);
    if (!Number.isInteger(parsedCount) || parsedCount < 1 || parsedCount > 200) {
      setError('Count must be a whole number between 1 and 200.');
      return null;
    }
    if (!tag.trim()) {
      setError('Tag is required: generated records carry it so cleanup can find them.');
      return null;
    }
    const fields: Record<string, string> = {};
    for (const [key, value] of rows) {
      const field = key.trim();
      if (!field && !value.trim()) continue;
      if (!field) {
        setError('Every field row needs a field API name. Remove the blank row or fill it in.');
        return null;
      }
      if (field in fields) {
        setError(`Field "${field}" is listed twice. Keep one row per field.`);
        return null;
      }
      fields[field] = value;
    }
    if (Object.keys(fields).length === 0) {
      setError('Add at least one field value, for example LastName = Test {n}.');
      return null;
    }
    return { object: objectName, count: parsedCount, tag: tag.trim(), fields };
  };

  const generate = async () => {
    setError('');
    setNotice('');
    const request = validate();
    if (!request) return;
    if (!bridge?.dataFactoryGenerate) {
      setError(unavailable('The data factory', 'data-factory:generate'));
      return;
    }
    if (!orgConnected) {
      setError('Connect an org first (Connections): generated records are created in your org.');
      return;
    }
    setBusy(true);
    try {
      const result = await bridge.dataFactoryGenerate(request);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setRecords((current) => [...result.value, ...current]);
      setNotice(
        `Generated ${result.value.length} ${request.object} record(s) tagged ` +
          `"${request.tag}". Use Clean up to delete them.`,
      );
    } finally {
      setBusy(false);
    }
  };

  const cleanup = async () => {
    setError('');
    setNotice('');
    if (!tag.trim()) {
      setError('Tag is required: cleanup deletes the records carrying this tag.');
      return;
    }
    if (!bridge?.dataFactoryCleanup) {
      setError(unavailable('Data factory cleanup', 'data-factory:cleanup'));
      return;
    }
    setBusy(true);
    try {
      const result = await bridge.dataFactoryCleanup(tag.trim());
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setRecords((current) => current.filter((record) => record.tag !== tag.trim()));
      setNotice(
        `Cleaned up ${result.value.deleted} record(s) tagged "${tag.trim()}"` +
          (result.value.failed.length > 0
            ? `. ${result.value.failed.length} could not be deleted: ${result.value.failed.join('; ')}`
            : '.'),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="editor-card data-factory-panel">
      <div className="editor-card-head">
        <h2>Data Factory</h2>
        <span className="kind-badge">
          {serviceReady ? 'Service ready' : 'Service not wired in this build'}
        </span>
      </div>
      <p className="hint">
        Generate tagged test records in the connected org, then delete them by tag.
        Use {'{n}'} in a value for the row number, for example Test {'{n}'}.
        {!orgConnected && ' No org is connected yet — connect one before generating.'}
      </p>
      <div className="form-grid">
        <label className="field">
          <span>Object</span>
          <input
            aria-label="Data factory object"
            list="data-factory-objects"
            value={object}
            onChange={(event) => setObject(event.target.value)}
            placeholder="Lead"
          />
          <datalist id="data-factory-objects">
            {metadata.map((entry) => (
              <option key={entry.apiName} value={entry.apiName}>{entry.label}</option>
            ))}
          </datalist>
          <span className="field-hint">Salesforce object API name.</span>
        </label>
        <label className="field">
          <span>Count</span>
          <input
            type="number"
            aria-label="Data factory count"
            min={1}
            max={200}
            value={count}
            onChange={(event) => setCount(event.target.value)}
          />
          <span className="field-hint">How many records to create (1–200).</span>
        </label>
        <label className="field">
          <span>Tag</span>
          <input
            aria-label="Data factory tag"
            value={tag}
            onChange={(event) => setTag(event.target.value)}
            placeholder="orgsaathi-2026-12-19"
          />
          <span className="field-hint">Stored with every generated record for cleanup.</span>
        </label>
      </div>
      <div className="field">
        <span>Field values</span>
        {rows.map(([key, value], index) => (
          <div key={index} className="row-editor-row">
            <input
              aria-label={`Data factory field name ${index + 1}`}
              list={objectMeta ? 'data-factory-fields' : undefined}
              value={key}
              placeholder="Field API name"
              onChange={(event) =>
                setRows(rows.map((row, j) => (j === index ? [event.target.value, row[1]] : row)))
              }
            />
            <input
              aria-label={`Data factory field value ${index + 1}`}
              value={value}
              placeholder="Value, {n} for the row number"
              onChange={(event) =>
                setRows(rows.map((row, j) => (j === index ? [row[0], event.target.value] : row)))
              }
            />
            <button
              className="btn ghost"
              aria-label={`Remove data factory field ${index + 1}`}
              onClick={() => setRows(rows.filter((_, j) => j !== index))}
            >
              Remove
            </button>
          </div>
        ))}
        {objectMeta && (
          <datalist id="data-factory-fields">
            {objectMeta.fields.map((field) => (
              <option key={field.apiName} value={field.apiName}>{field.label}</option>
            ))}
          </datalist>
        )}
        <button className="btn secondary" onClick={() => setRows([...rows, ['', '']])}>
          Add field value
        </button>
      </div>
      <PanelMessage error={error} notice={notice} />
      <div className="builder-foot profile-foot">
        <button
          className="btn secondary"
          disabled={busy}
          title="Delete every generated record carrying the tag above"
          onClick={() => void cleanup()}
        >
          Clean up tagged records
        </button>
        <button
          className="btn primary"
          disabled={busy}
          title={
            serviceReady
              ? 'Create the records in the connected org'
              : 'The data factory service is not wired in this build yet'
          }
          onClick={() => void generate()}
        >
          {busy ? 'Working…' : 'Generate records'}
        </button>
      </div>
      <h3>Generated records</h3>
      {records.length === 0 ? (
        <p className="hint">No generated records yet. Records you generate appear here with their tag.</p>
      ) : (
        <ul className="welcome-checklist">
          {records.map((record) => (
            <li key={record.id}>
              {record.object} {record.name ?? record.id} · tag {record.tag} · {record.createdAt}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/* ---------------- Audit log ---------------- */

export function AuditLogPanel() {
  const [entries, setEntries] = useState<AuditLogEntry[]>([]);
  const [filter, setFilter] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const bridge = typeof window !== 'undefined' ? window.orgsaathi : undefined;

  const refresh = async () => {
    setError('');
    setNotice('');
    if (!bridge?.auditLogList) {
      setLoaded(true);
      setError(unavailable('The audit log', 'audit:list'));
      return;
    }
    const result = await bridge.auditLogList({ limit: 200 });
    setLoaded(true);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setEntries(result.value);
    setNotice(`Loaded ${result.value.length} audit entr${result.value.length === 1 ? 'y' : 'ies'}.`);
  };

  useEffect(() => {
    void refresh();
    // Load once when the panel opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const visible = entries.filter((entry) => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return true;
    return [entry.actor, entry.action, entry.detail, entry.org ?? '']
      .join(' ')
      .toLowerCase()
      .includes(needle);
  });

  return (
    <section className="editor-card audit-log-panel">
      <div className="editor-card-head">
        <h2>Audit Log</h2>
        <button className="btn secondary" onClick={() => void refresh()}>
          Refresh audit log
        </button>
      </div>
      <p className="hint">
        Who did what in this project: connections, runs, data generation and
        settings changes, newest first.
      </p>
      <label className="field">
        <span>Filter</span>
        <input
          aria-label="Filter audit log"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder="Filter by actor, action or detail"
        />
      </label>
      <PanelMessage error={error} notice={notice} />
      {loaded && entries.length === 0 && !error && (
        <p className="hint">No audit entries yet. Actions in this project will appear here.</p>
      )}
      {entries.length > 0 && visible.length === 0 && (
        <p className="hint">No audit entries match “{filter}”.</p>
      )}
      {visible.length > 0 && (
        <ul className="welcome-checklist">
          {visible.map((entry) => (
            <li key={entry.id}>
              {entry.at} · {entry.actor} · {entry.action} — {entry.detail}
              {entry.org ? ` (${entry.org})` : ''}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/* ---------------- Admin guards ---------------- */

export function AdminGuardsPanel() {
  const [allowedOrgs, setAllowedOrgs] = useState<string[]>([]);
  const [prodGuard, setProdGuard] = useState(true);
  const [blockDestructive, setBlockDestructive] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const bridge = typeof window !== 'undefined' ? window.orgsaathi : undefined;

  useEffect(() => {
    if (!bridge?.adminGuardsGet) return;
    void bridge.adminGuardsGet().then((result) => {
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setAllowedOrgs(result.value.allowedOrgs);
      setProdGuard(result.value.prodGuard);
      setBlockDestructive(result.value.blockDestructiveInProd);
    });
    // Load once when the panel opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const save = async () => {
    setError('');
    setNotice('');
    const orgs = allowedOrgs.map((org) => org.trim()).filter(Boolean);
    for (const org of orgs) {
      let parsed: URL;
      try {
        parsed = new URL(org);
      } catch {
        setError(
          `"${org}" is not a valid org instance URL. Use the full URL, ` +
            'for example https://your-org.my.salesforce.com.',
        );
        return;
      }
      if (parsed.protocol !== 'https:') {
        setError(`"${org}" must use https so credentials are never sent in plain text.`);
        return;
      }
    }
    if (new Set(orgs).size !== orgs.length) {
      setError('The same org is listed twice. Keep one row per org.');
      return;
    }
    if (!bridge?.adminGuardsSave) {
      setError(unavailable('Admin guards', 'admin-guards:save'));
      return;
    }
    setBusy(true);
    try {
      const result = await bridge.adminGuardsSave({
        allowedOrgs: orgs,
        prodGuard,
        blockDestructiveInProd: blockDestructive,
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setAllowedOrgs(result.value.allowedOrgs);
      setNotice(
        orgs.length === 0
          ? 'Admin guards saved. No org restriction is set, so any connected org can run.'
          : `Admin guards saved. Runs are limited to ${orgs.length} allowed org(s).`,
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="editor-card admin-guards-panel">
      <h2>Admin Guards</h2>
      <p className="hint">
        Safety rails for shared machines: limit which orgs may run tests and
        guard production against accidental runs and deletes.
      </p>
      <div className="field">
        <span>Allowed orgs</span>
        <span className="field-hint">
          Instance URLs the Runner may connect to. Leave empty for no restriction.
        </span>
        {allowedOrgs.length === 0 && <p className="hint">No restriction: any org may run.</p>}
        {allowedOrgs.map((org, index) => (
          <div key={index} className="row-editor-row">
            <input
              aria-label={`Allowed org ${index + 1}`}
              value={org}
              placeholder="https://your-org.my.salesforce.com"
              onChange={(event) =>
                setAllowedOrgs(allowedOrgs.map((entry, j) => (j === index ? event.target.value : entry)))
              }
            />
            <button
              className="btn ghost"
              aria-label={`Remove allowed org ${index + 1}`}
              onClick={() => setAllowedOrgs(allowedOrgs.filter((_, j) => j !== index))}
            >
              Remove
            </button>
          </div>
        ))}
        <button className="btn secondary" onClick={() => setAllowedOrgs([...allowedOrgs, ''])}>
          Add allowed org
        </button>
      </div>
      <label className="check-row">
        <input
          type="checkbox"
          aria-label="Production guard"
          checked={prodGuard}
          onChange={(event) => setProdGuard(event.target.checked)}
        />{' '}
        Production guard: ask for explicit confirmation before running against a production org
      </label>
      <label className="check-row">
        <input
          type="checkbox"
          aria-label="Block destructive steps in production"
          checked={blockDestructive}
          onChange={(event) => setBlockDestructive(event.target.checked)}
        />{' '}
        Block destructive steps (delete) in production orgs
      </label>
      <PanelMessage error={error} notice={notice} />
      <div className="builder-foot profile-foot">
        <button
          className="btn primary"
          disabled={busy}
          title="Save these guards for this project"
          onClick={() => void save()}
        >
          {busy ? 'Saving…' : 'Save admin guards'}
        </button>
      </div>
    </section>
  );
}

/* ---------------- Jira configuration ---------------- */

export function JiraConfigPanel() {
  const [baseUrl, setBaseUrl] = useState('');
  const [email, setEmail] = useState('');
  const [projectKey, setProjectKey] = useState('');
  const [apiToken, setApiToken] = useState('');
  const [tokenSet, setTokenSet] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const bridge = typeof window !== 'undefined' ? window.orgsaathi : undefined;

  useEffect(() => {
    if (!bridge?.jiraConfigGet) return;
    void bridge.jiraConfigGet().then((result) => {
      if (!result.ok) {
        setError(result.error);
        return;
      }
      if (result.value) {
        setBaseUrl(result.value.baseUrl);
        setEmail(result.value.email);
        setProjectKey(result.value.projectKey);
        setTokenSet(result.value.tokenSet);
      }
    });
    // Load once when the panel opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const validate = (): { baseUrl: string; email: string; projectKey: string; apiToken?: string } | null => {
    const url = baseUrl.trim();
    if (!url) {
      setError('Jira base URL is required, for example https://your-team.atlassian.net.');
      return null;
    }
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:') {
        setError('Jira base URL must use https so the API token is not sent in plain text.');
        return null;
      }
    } catch {
      setError(`Jira base URL is not a valid URL: ${url}`);
      return null;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setError('A valid Jira account email is required.');
      return null;
    }
    if (!apiToken.trim() && !tokenSet) {
      setError(
        'A Jira API token is required (create one in your Atlassian account security settings).',
      );
      return null;
    }
    if (!/^[A-Z][A-Z0-9]*$/.test(projectKey.trim())) {
      setError('A Jira project key is required, for example QA (uppercase letters and digits).');
      return null;
    }
    return {
      baseUrl: url.replace(/\/$/, ''),
      email: email.trim(),
      projectKey: projectKey.trim(),
      ...(apiToken.trim() ? { apiToken: apiToken.trim() } : {}),
    };
  };

  const save = async () => {
    setError('');
    setNotice('');
    const config = validate();
    if (!config) return;
    if (!bridge?.jiraConfigSave) {
      setError(unavailable('Jira configuration', 'jira:config-save'));
      return;
    }
    setBusy(true);
    try {
      const result = await bridge.jiraConfigSave(config);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setTokenSet(result.value.tokenSet);
      setApiToken('');
      setNotice(
        `Jira configuration saved for project ${result.value.projectKey}. ` +
          'The API token is kept in secure storage, never in project files.',
      );
    } finally {
      setBusy(false);
    }
  };

  const testConnection = async () => {
    setError('');
    setNotice('');
    const config = validate();
    if (!config) return;
    if (!bridge?.jiraConfigTestConnection) {
      setError(unavailable('The Jira connection test', 'jira:test-connection'));
      return;
    }
    setBusy(true);
    try {
      const result = await bridge.jiraConfigTestConnection(config);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setNotice(
        `Connected to Jira as ${result.value.account}` +
          (result.value.projectName ? ` · project ${result.value.projectName}` : '') +
          '.',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="editor-card jira-config-panel">
      <h2>Jira</h2>
      <p className="hint">
        Link Test Management defects to Jira issues. The API token is stored in
        secure storage on this computer and is never written to project files.
      </p>
      <div className="form-grid">
        <label className="field">
          <span>Jira base URL</span>
          <input
            aria-label="Jira base URL"
            value={baseUrl}
            onChange={(event) => setBaseUrl(event.target.value)}
            placeholder="https://your-team.atlassian.net"
          />
        </label>
        <label className="field">
          <span>Jira account email</span>
          <input
            aria-label="Jira account email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="you@example.com"
          />
        </label>
        <label className="field">
          <span>Jira project key</span>
          <input
            aria-label="Jira project key"
            value={projectKey}
            onChange={(event) => setProjectKey(event.target.value)}
            placeholder="QA"
          />
        </label>
        <label className="field">
          <span>Jira API token</span>
          <input
            type="password"
            aria-label="Jira API token"
            value={apiToken}
            onChange={(event) => setApiToken(event.target.value)}
            placeholder={tokenSet ? 'Token saved — leave blank to keep it' : 'Paste the API token'}
            autoComplete="off"
          />
          <span className="field-hint">
            {tokenSet
              ? 'A token is already saved in secure storage.'
              : 'Create one in your Atlassian account security settings.'}
          </span>
        </label>
      </div>
      <PanelMessage error={error} notice={notice} />
      <div className="builder-foot profile-foot">
        <button
          className="btn secondary"
          disabled={busy}
          title="Check the Jira URL, email, token and project without saving"
          onClick={() => void testConnection()}
        >
          Test Jira connection
        </button>
        <button
          className="btn primary"
          disabled={busy}
          title="Save the Jira configuration"
          onClick={() => void save()}
        >
          {busy ? 'Saving…' : 'Save Jira configuration'}
        </button>
      </div>
    </section>
  );
}
