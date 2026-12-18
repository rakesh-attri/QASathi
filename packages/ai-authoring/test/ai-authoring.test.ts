import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAuthoringPrompt,
  generateSteps,
  parseGeneratedSteps,
  suggestLocatorRepair,
  OpenAiCompatibleProvider,
  type OrgMetadataSummary,
} from '../src/index.js';

const metadata: OrgMetadataSummary = {
  objects: [
    {
      apiName: 'Lead',
      label: 'Lead',
      fields: [
        { apiName: 'LastName', label: 'Last Name', type: 'string', required: true },
        { apiName: 'Company', label: 'Company', type: 'string', required: true },
        {
          apiName: 'Status',
          label: 'Status',
          type: 'picklist',
          picklistValues: ['New', 'Working - Contacted', 'Qualified'],
        },
        { apiName: 'Email', label: 'Email', type: 'email' },
      ],
    },
  ],
};

const validReply = JSON.stringify({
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

test('prompt constrains the model to palette types and listed metadata', () => {
  const prompt = buildAuthoringPrompt(
    { request: 'Create a lead and check its status', connection: 'DemoEnv' },
    metadata,
  );
  assert.match(prompt.system, /ui\.setField/);
  assert.match(prompt.system, /Never invent a field API name/);
  assert.match(prompt.system, /Never include passwords/);
  assert.match(prompt.user, /Object Lead/);
  assert.match(prompt.user, /Status \("Status", picklist/);
  assert.match(prompt.user, /Create a lead and check its status/);
  assert.equal(prompt.messages.length, 2);
});

test('valid generation through a mocked provider', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const provider = new OpenAiCompatibleProvider({
    apiKey: 'test-key-not-real',
    model: 'test-model',
    baseUrl: 'https://example.invalid/v1',
    fetch: (async (url: string, init?: RequestInit) => {
      calls.push({ url, ...(init ? { init } : {}) });
      return new Response(
        JSON.stringify({ choices: [{ message: { content: validReply } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch,
  });
  const result = await generateSteps(
    provider,
    { request: 'Create a lead and check its status' },
    metadata,
  );
  assert.equal(result.warnings.length, 0);
  assert.equal(result.steps.length, 3);
  assert.equal(result.steps[1]?.type, 'ui.screen');
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, 'https://example.invalid/v1/chat/completions');
  const headers = new Headers(calls[0]?.init?.headers);
  assert.equal(headers.get('Authorization'), 'Bearer test-key-not-real');
});

test('provider refuses to construct without a key', () => {
  assert.throws(
    () => new OpenAiCompatibleProvider({ apiKey: '', model: 'test-model' }),
    /your own LLM API key/,
  );
});

test('invalid JSON is recovered from fences, prose, and trailing commas', () => {
  const messy = [
    'Here are the steps you asked for:',
    '```json',
    '{"steps": [',
    '  {"type": "ui.setField", "object": "Lead", "field": "LastName", "value": "Sharma",},',
    '  {"type": "click", "label": "Save",},',
    ']}',
    '```',
    'Let me know if you want changes!',
  ].join('\n');
  const result = parseGeneratedSteps(messy, metadata);
  assert.equal(result.steps.length, 2);
  assert.equal(result.steps[0]?.type, 'ui.setField');
  assert.equal(result.steps[1]?.type, 'ui.click');
  // Missing ids were repaired and reported.
  assert.ok(result.steps.every((step) => typeof step.id === 'string' && step.id.length > 0));
  assert.ok(result.warnings.some((w) => /missing id/.test(w)));
  assert.ok(result.warnings.some((w) => /repaired "click" to "ui\.click"/.test(w)));
});

test('unparseable reply yields no steps and a readable warning', () => {
  const result = parseGeneratedSteps('Sorry, I cannot help with that.', metadata);
  assert.equal(result.steps.length, 0);
  assert.match(result.warnings[0] ?? '', /did not contain parseable JSON/);
});

test('unknown field is flagged, kept verbatim, never renamed', () => {
  const reply = JSON.stringify({
    steps: [
      { id: 'ai-1', type: 'ui.setField', object: 'Lead', field: 'FavouriteColour__c', value: 'Teal' },
      { id: 'ai-2', type: 'ui.setField', object: 'Lead', field: 'Company', value: 'Acme' },
    ],
  });
  const result = parseGeneratedSteps(reply, metadata);
  assert.equal(result.steps.length, 2);
  const first = result.steps[0] as { field?: string };
  assert.equal(first.field, 'FavouriteColour__c');
  assert.ok(
    result.warnings.some((w) => /unknown field "Lead\.FavouriteColour__c"/.test(w)),
    `warnings: ${result.warnings.join(' | ')}`,
  );
});

test('unknown step types and invalid steps are dropped with warnings', () => {
  const reply = JSON.stringify({
    steps: [
      { id: 'ai-1', type: 'magic.teleport', label: 'Nowhere' },
      { id: 'ai-2', type: 'ui.setField', object: 'Lead' },
      { id: 'ai-3', type: 'ui.click', label: 'Save' },
    ],
  });
  const result = parseGeneratedSteps(reply, metadata);
  assert.equal(result.steps.length, 1);
  assert.equal(result.steps[0]?.type, 'ui.click');
  assert.ok(result.warnings.some((w) => /unknown type "magic\.teleport"/.test(w)));
  assert.ok(result.warnings.some((w) => /Dropped an invalid generated step/.test(w)));
});

test('healing suggests the renamed field with reasoning', () => {
  const suggestion = suggestLocatorRepair(
    {
      id: 'step-1',
      type: 'ui.setField',
      object: 'Lead',
      field: 'LeadStatus__c',
      fieldLabel: 'Lead Status',
      value: 'New',
    },
    metadata,
    'Field not found on screen',
  );
  assert.equal(suggestion.status, 'suggested');
  const proposed = suggestion.proposedStep as { object?: string; field?: string };
  assert.equal(proposed.object, 'Lead');
  assert.equal(proposed.field, 'Status');
  assert.ok(suggestion.confidence >= 0.9);
  assert.match(suggestion.reasoning, /never rewrites a test silently/);
  // Original step is untouched.
  assert.equal((suggestion.original as { field?: string }).field, 'LeadStatus__c');
});

test('healing declines when the locator is still valid', () => {
  const suggestion = suggestLocatorRepair(
    { id: 'step-1', type: 'ui.setField', object: 'Lead', field: 'Company', value: 'Acme' },
    metadata,
  );
  assert.equal(suggestion.status, 'none');
  assert.match(suggestion.reasoning, /still exists/);
});

test('healing declines when nothing in metadata looks similar', () => {
  const suggestion = suggestLocatorRepair(
    {
      id: 'step-1',
      type: 'ui.setField',
      object: 'Lead',
      field: 'ZebraQuokka__c',
      fieldLabel: 'Zebra Quokka',
      value: 'x',
    },
    metadata,
  );
  assert.equal(suggestion.status, 'none');
  assert.match(suggestion.reasoning, /No field in the current org metadata/);
});
