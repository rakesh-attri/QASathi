import { useMemo, useState } from 'react';
import { stepWording, type Step as CoreStep } from '@orgsaathi/core';
import {
  generateSteps,
  parseGeneratedSteps,
  OpenAiCompatibleProvider,
  type OrgMetadataSummary,
  type ParsedSteps,
} from '@orgsaathi/ai-authoring';
import './ai-assistant.css';

/**
 * AI Authoring panel: plain-language request -> draft steps for review.
 *
 * Bring-your-own-key: the API key lives in component state (memory)
 * only, is never persisted, and is sent only to the provider endpoint
 * the user configured. Generated steps are a preview until the user
 * clicks "Add to test" — nothing is saved or run automatically.
 */

const DEMO_REQUEST =
  'Create a new Lead for Sharma at Acme, set the status to New, save it, and verify by SOQL.';

const DEMO_REPLY = JSON.stringify({
  steps: [
    { id: 'ai-1', type: 'salesforce.connect', connection: 'DemoEnv' },
    {
      id: 'ai-2',
      type: 'ui.screen',
      object: 'Lead',
      screen: 'New',
      children: [
        { id: 'ai-3', type: 'ui.setField', object: 'Lead', field: 'LastName', value: 'Sharma' },
        { id: 'ai-4', type: 'ui.setField', object: 'Lead', field: 'Company', value: 'Acme' },
        { id: 'ai-5', type: 'ui.select', object: 'Lead', field: 'Status', value: 'New' },
        { id: 'ai-6', type: 'ui.click', label: 'Save' },
      ],
    },
    {
      id: 'ai-7',
      type: 'api.soql',
      query: "SELECT Id, Status FROM Lead WHERE LastName = 'Sharma'",
      assert: [{ field: 'Status', equals: 'New' }],
    },
  ],
});

function flattenPreview(steps: CoreStep[], depth = 0): Array<{ step: CoreStep; depth: number }> {
  return steps.flatMap((step) => [
    { step, depth },
    ...('children' in step && Array.isArray(step.children)
      ? flattenPreview(step.children, depth + 1)
      : []),
  ]);
}

export default function AiAssistantPanel({
  metadata,
  connection,
  demo,
  onClose,
  onAddSteps,
}: {
  metadata: OrgMetadataSummary;
  connection: string;
  demo?: boolean;
  onClose: () => void;
  onAddSteps: (steps: CoreStep[]) => void;
}) {
  const [request, setRequest] = useState(demo ? DEMO_REQUEST : '');
  // Memory only: never written to storage, disk, or logs.
  const [apiKey, setApiKey] = useState('');
  const [model, setModel] = useState('gpt-4o-mini');
  const [baseUrl, setBaseUrl] = useState('https://api.openai.com/v1');
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<ParsedSteps | null>(() =>
    demo ? parseGeneratedSteps(DEMO_REPLY, metadata) : null,
  );

  const previewRows = useMemo(
    () => (preview ? flattenPreview(preview.steps) : []),
    [preview],
  );
  const canGenerate = apiKey.trim().length > 0 && request.trim().length > 0 && !generating;

  const generate = async () => {
    setGenerating(true);
    setError('');
    try {
      const provider = new OpenAiCompatibleProvider({
        apiKey: apiKey.trim(),
        model: model.trim(),
        baseUrl: baseUrl.trim(),
        fetch: window.fetch.bind(window),
      });
      const result = await generateSteps(
        provider,
        { request, connection },
        metadata,
      );
      setPreview(result);
      if (result.steps.length === 0 && result.warnings.length > 0) {
        setError(result.warnings[0] ?? 'No steps were generated.');
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Generation failed.');
    } finally {
      setGenerating(false);
    }
  };

  return (
    <div className="builder-overlay">
      <aside className="builder ai-assistant" aria-label="AI Assistant">
        <div className="builder-head">
          <div>
            <strong>AI Assistant</strong>
            <span>AI Authoring — describe it, review the draft steps</span>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close AI Assistant">
            ✕
          </button>
        </div>

        <div className="builder-body">
          <section className="card">
            <h3>What should the test do?</h3>
            <label className="field">
              <span>Request</span>
              <textarea
                className="ai-request"
                rows={4}
                value={request}
                onChange={(e) => setRequest(e.target.value)}
                placeholder="Create a new Lead, convert it, and verify an Account exists…"
              />
            </label>
            <p className="hint">
              Draft steps use only your org metadata ({metadata.objects.length}{' '}
              {metadata.objects.length === 1 ? 'object' : 'objects'} available) and
              ordinary palette steps. You review everything before it joins the test.
            </p>
          </section>

          <section className="card">
            <h3>Your AI provider</h3>
            <label className="field">
              <span>API key (bring your own)</span>
              <input
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="sk-…"
                autoComplete="off"
              />
            </label>
            <div className="ai-provider-grid">
              <label className="field">
                <span>Model</span>
                <input value={model} onChange={(e) => setModel(e.target.value)} />
              </label>
              <label className="field">
                <span>Base URL</span>
                <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
              </label>
            </div>
            <p className="hint">
              The key is kept in memory for this session only — never saved to disk —
              and is sent only to the provider endpoint above.
            </p>
            <button
              className="btn primary ai-generate"
              onClick={() => void generate()}
              disabled={!canGenerate}
            >
              {generating ? 'Generating…' : 'Generate steps'}
            </button>
            {!apiKey.trim() && (
              <p className="hint ai-key-note">
                Add your own API key to generate. OrgSaathi is free and open source,
                so AI Authoring runs on your provider account, not ours.
              </p>
            )}
            {error && (
              <p className="ai-error" role="alert">
                {error}
              </p>
            )}
          </section>

          {preview && preview.steps.length > 0 && (
            <section className="card">
              <h3>Draft steps — review before adding</h3>
              <ol className="ai-preview">
                {previewRows.map(({ step, depth }, i) => (
                  <li key={`${step.id ?? i}-${i}`} style={{ paddingLeft: depth * 18 }}>
                    {stepWording(step)}
                  </li>
                ))}
              </ol>
              {preview.warnings.length > 0 && (
                <div className="ai-warnings" role="alert">
                  <strong>Needs review</strong>
                  <ul>
                    {preview.warnings.map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          )}
        </div>

        <div className="builder-foot">
          <button className="btn secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn primary"
            disabled={!preview || preview.steps.length === 0}
            onClick={() => {
              if (preview) onAddSteps(preview.steps);
            }}
          >
            Add to test
          </button>
        </div>
      </aside>
    </div>
  );
}
