import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Step } from '@orgsaathi/core';
import {
  aiSettingsFromEnv,
  approveHealingProposal,
  createHealingProposal,
  generateSteps,
  providerFromSettings,
  rejectHealingProposal,
  suggestLocatorRepair,
  validateAiSettings,
  type OrgMetadataSummary,
} from '../src/index.js';

const metadata: OrgMetadataSummary = {
  objects: [{
    apiName: 'Lead',
    label: 'Lead',
    fields: [
      { apiName: 'LastName', label: 'Last Name', type: 'string', required: true, updateable: true },
      { apiName: 'Company', label: 'Company', type: 'string', required: true, updateable: true },
      { apiName: 'Lead_Status__c', label: 'Lead Status', type: 'picklist', picklistValues: ['New'], updateable: true },
    ],
  }],
};

test('settings shape: key is never stored, bad shapes are readable', () => {
  assert.deepEqual(
    validateAiSettings({ provider: 'openai-compatible', model: 'gpt-4o-mini' }),
    [],
  );
  assert.match(
    validateAiSettings({ provider: 'openai-compatible', model: 'm', apiKey: 'sk-nope' }).join(' '),
    /must not contain "apiKey".*never stored/,
  );
  assert.match(
    validateAiSettings({ provider: 'openai-compatible', model: 'm', baseUrl: 'http://example.com/v1' }).join(' '),
    /must use https/,
  );
  assert.match(
    validateAiSettings({ provider: 'openai-compatible', model: 'm', baseUrl: 'https://user:pass@example.com/v1' }).join(' '),
    /must not embed credentials/,
  );
  assert.match(validateAiSettings({ provider: 'other', model: '' }).join(' '), /openai-compatible/);
  assert.match(
    validateAiSettings({ provider: 'openai-compatible', model: 'm', temperature: 9 }).join(' '),
    /between 0 and 2/,
  );

  const fromEnv = aiSettingsFromEnv({
    ORGSAATHI_AI_API_KEY: 'session-key-not-real',
    ORGSAATHI_AI_MODEL: 'proof-model',
  });
  assert.equal(fromEnv.hasKey, true);
  assert.equal(fromEnv.settings.model, 'proof-model');
  assert.doesNotMatch(JSON.stringify(fromEnv), /session-key-not-real/, 'key never returned');
  assert.equal(aiSettingsFromEnv({}).hasKey, false);

  assert.throws(
    () => providerFromSettings({ provider: 'openai-compatible', model: 'm' }, ''),
    /needs your own API key/,
  );
});

test('generate-validate flow via settings against a mock LLM server', async () => {
  const seen: Array<{ authorization?: string; model?: string }> = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      seen.push({ authorization: req.headers.authorization, model: body.model });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              steps: [
                { id: 'ai-1', type: 'salesforce.connect', connection: 'ProofEnv' },
                { id: 'ai-2', type: 'ui.screen', object: 'Lead', screen: 'New', children: [
                  { id: 'ai-3', type: 'ui.setField', object: 'Lead', field: 'LastName', value: 'Sharma' },
                  { id: 'ai-4', type: 'ui.setField', object: 'Lead', field: 'Company', value: 'Acme' },
                  { id: 'ai-5', type: 'ui.click', label: 'Save' },
                ] },
                // Invalid step type: must be dropped with a warning, not kept.
                { id: 'ai-6', type: 'nope.nope' },
              ],
            }),
          },
        }],
      }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    const { settings, hasKey } = aiSettingsFromEnv({
      ORGSAATHI_AI_API_KEY: 'session-key-not-real',
      ORGSAATHI_AI_MODEL: 'proof-model',
      ORGSAATHI_AI_BASE_URL: `http://127.0.0.1:${port}/v1`,
    });
    assert.equal(hasKey, true);
    const provider = providerFromSettings(settings, 'session-key-not-real');
    const parsed = await generateSteps(
      provider,
      { request: 'Create a lead for Sharma at Acme', connection: 'ProofEnv' },
      metadata,
    );
    assert.equal(parsed.steps.length, 2, 'invalid step dropped during validation');
    assert.ok(parsed.warnings.length > 0, 'drop is warned, not silent');
    assert.equal(seen[0]?.authorization, 'Bearer session-key-not-real');
    assert.equal(seen[0]?.model, 'proof-model');
    assert.doesNotMatch(JSON.stringify(parsed), /session-key-not-real/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

/**
 * Simulated run: a step fails because its field locator no longer
 * matches org metadata; healing proposes a repair; approval is
 * required before the re-run passes. Rejecting leaves the run failing.
 */
test('self-healing approval exercised in a simulated run', () => {
  const knownFields = new Set(metadata.objects[0]!.fields.map((f) => f.apiName));
  const simulate = (steps: Step[]): { status: 'passed' | 'failed'; failedStep?: Step; error?: string } => {
    const walk = (list: Step[]): ReturnType<typeof simulate> => {
      for (const step of list) {
        const record = step as unknown as Record<string, unknown>;
        if (typeof record.field === 'string' && !knownFields.has(record.field)) {
          return { status: 'failed', failedStep: step, error: `Field not found: ${String(record.fieldLabel ?? record.field)}` };
        }
        if (Array.isArray(record.children)) {
          const inner = walk(record.children as Step[]);
          if (inner.status === 'failed') return inner;
        }
      }
      return { status: 'passed' };
    };
    return walk(steps);
  };

  const steps = [
    { id: 's1', type: 'salesforce.connect', connection: 'ProofEnv' },
    { id: 's2', type: 'ui.screen', object: 'Lead', screen: 'New', children: [
      { id: 's3', type: 'ui.select', object: 'Lead', field: 'Status', fieldLabel: 'Lead Status', value: 'New' },
    ] },
  ] as unknown as Step[];

  const firstRun = simulate(steps);
  assert.equal(firstRun.status, 'failed');

  const suggestion = suggestLocatorRepair(firstRun.failedStep!, metadata, firstRun.error);
  assert.equal(suggestion.status, 'suggested');

  // Reject: re-run still fails, steps untouched.
  const rejected = rejectHealingProposal(createHealingProposal(suggestion), steps, { decidedBy: 'QA Lead' });
  assert.equal(simulate(rejected.steps).status, 'failed');

  // Approve: locator repaired, re-run passes, original array untouched.
  const proposal = createHealingProposal(suggestion);
  const approved = approveHealingProposal(proposal, steps, { decidedBy: 'QA Lead' });
  assert.equal(approved.applied, true);
  assert.equal(simulate(approved.steps).status, 'passed');
  assert.equal(simulate(steps).status, 'failed', 'original steps were not mutated');
});
