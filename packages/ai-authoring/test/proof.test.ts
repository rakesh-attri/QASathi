import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Step } from '@orgsaathi/core';
import {
  approveHealingProposal,
  createHealingProposal,
  rejectHealingProposal,
  runAiAuthoringLiveProof,
  suggestLocatorRepair,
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

/** Mock OpenAI-compatible provider: real HTTP, scripted reply. */
async function startMockProvider(replyContent: string) {
  const seen: Array<{ url: string; authorization?: string; body: { model?: string; messages?: unknown[] } }> = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      seen.push({
        url: req.url ?? '',
        authorization: req.headers.authorization,
        body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: replyContent } }] }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    seen,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const stepsReply = JSON.stringify({
  steps: [
    { id: 'ai-1', type: 'salesforce.connect', connection: 'ProofEnv' },
    {
      id: 'ai-2', type: 'ui.screen', object: 'Lead', screen: 'New',
      children: [
        { id: 'ai-3', type: 'ui.setField', object: 'Lead', field: 'LastName', value: 'Sharma' },
        { id: 'ai-4', type: 'ui.setField', object: 'Lead', field: 'Company', value: 'Acme' },
        { id: 'ai-5', type: 'ui.click', label: 'Save' },
      ],
    },
  ],
});

test('live proof: no key in env skips with a clear message', async () => {
  const result = await runAiAuthoringLiveProof({ env: {} });
  assert.equal(result.status, 'skipped');
  if (result.status === 'skipped') {
    assert.match(result.reason, /ORGSAATHI_AI_API_KEY/);
    assert.match(result.reason, /bring your own key/i);
  }
});

test('live proof end-to-end against a mock provider server', async () => {
  const mock = await startMockProvider(stepsReply);
  try {
    const result = await runAiAuthoringLiveProof({
      env: {
        ORGSAATHI_AI_API_KEY: 'proof-key-not-real',
        ORGSAATHI_AI_MODEL: 'proof-model',
        ORGSAATHI_AI_BASE_URL: mock.baseUrl,
      },
      metadata,
    });
    assert.equal(result.status, 'proved');
    if (result.status !== 'proved') return;
    assert.equal(result.model, 'proof-model');
    assert.equal(result.steps.length, 2);
    assert.equal(result.steps[0]?.type, 'salesforce.connect');
    // The request really went over HTTP with the BYO key and model.
    assert.equal(mock.seen.length, 1);
    assert.equal(mock.seen[0]?.url, '/v1/chat/completions');
    assert.equal(mock.seen[0]?.authorization, 'Bearer proof-key-not-real');
    assert.equal(mock.seen[0]?.body.model, 'proof-model');
    assert.ok(Array.isArray(mock.seen[0]?.body.messages));
    // The key never appears in the result.
    assert.doesNotMatch(JSON.stringify(result), /proof-key-not-real/);
  } finally {
    await mock.close();
  }
});

test('live proof fails readably when the reply has no valid steps', async () => {
  const mock = await startMockProvider('Sorry, I cannot help with that.');
  try {
    await assert.rejects(
      runAiAuthoringLiveProof({
        env: { ORGSAATHI_AI_API_KEY: 'proof-key-not-real', ORGSAATHI_AI_BASE_URL: mock.baseUrl },
        metadata,
      }),
      /no valid steps survived validation/,
    );
  } finally {
    await mock.close();
  }
});

test('self-healing approval: approve updates the locator, reject does not', () => {
  const failed = {
    id: 's3', type: 'ui.select', object: 'Lead',
    field: 'Status', fieldLabel: 'Lead Status', value: 'New',
  } as unknown as Step;
  const steps: Step[] = [
    { id: 's1', type: 'salesforce.connect', connection: 'ProofEnv' },
    {
      id: 's2', type: 'ui.screen', object: 'Lead', screen: 'New',
      children: [failed],
    } as Step,
  ];
  const suggestion = suggestLocatorRepair(failed, metadata, 'Field not found: Lead Status');
  assert.equal(suggestion.status, 'suggested');

  const proposal = createHealingProposal(suggestion);
  assert.equal(proposal.status, 'pending');
  const approved = approveHealingProposal(proposal, steps, { decidedBy: 'Rakesh' });
  assert.equal(approved.applied, true);
  assert.equal(proposal.status, 'approved');
  assert.equal(proposal.decidedBy, 'Rakesh');
  const screen = approved.steps[1] as unknown as { children: Array<Record<string, unknown>> };
  assert.equal(screen.children[0]?.field, 'Lead_Status__c', 'locator updated after approval');
  const originalScreen = steps[1] as unknown as { children: Array<Record<string, unknown>> };
  assert.equal(originalScreen.children[0]?.field, 'Status', 'original steps untouched');
  assert.throws(
    () => approveHealingProposal(proposal, steps, { decidedBy: 'Rakesh' }),
    /already approved/,
  );

  const rejectedProposal = createHealingProposal(suggestion);
  const rejected = rejectHealingProposal(rejectedProposal, steps, {
    decidedBy: 'Rakesh', note: 'Wrong field for this org',
  });
  assert.equal(rejected.applied, false);
  assert.equal(rejected.steps, steps);
  assert.equal(rejectedProposal.decisionNote, 'Wrong field for this org');
});

test('healing proposal refuses a suggestion with no repair', () => {
  const step = { id: 's1', type: 'ui.click', label: 'Save' } as unknown as Step;
  const suggestion = suggestLocatorRepair(step, metadata);
  assert.equal(suggestion.status, 'none');
  assert.throws(() => createHealingProposal(suggestion), /no repair to approve/i);
});
