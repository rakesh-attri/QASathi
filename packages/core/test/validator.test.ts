import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { validateTestCase } from '../src/validator.js';

/** The example test file from docs/technical-plan.md section 6. */
const PLAN_EXAMPLE = {
  formatVersion: 1,
  name: 'Create and Convert Lead',
  connection: 'DemoEnv',
  steps: [
    { type: 'salesforce.connect', connection: 'DemoEnv' },
    {
      type: 'ui.screen',
      object: 'Lead',
      screen: 'New',
      children: [
        { type: 'ui.setField', object: 'Lead', field: 'LastName', value: 'Sharma' },
        { type: 'ui.setField', object: 'Lead', field: 'Company', value: 'Acme' },
        { type: 'ui.click', label: 'Save' },
      ],
    },
    {
      type: 'api.create',
      object: 'Lead',
      fields: { LastName: 'ApiLead', Company: 'Acme' },
      output: { id: 'LeadId' },
    },
    {
      type: 'api.soql',
      query: "SELECT Id, Status FROM Lead WHERE Id = '{LeadId}'",
      assert: [{ field: 'Status', equals: 'New' }],
    },
  ],
};

describe('validateTestCase', () => {
  test('accepts the technical plan example', () => {
    const result = validateTestCase(PLAN_EXAMPLE);
    assert.deepEqual(result.errors, []);
    assert.equal(result.valid, true);
    assert.equal(result.value?.name, 'Create and Convert Lead');
    assert.equal(result.value?.steps.length, 4);
  });

  test('rejects a non-object file', () => {
    const result = validateTestCase('not a test');
    assert.equal(result.valid, false);
    assert.match(result.errors[0], /JSON object/);
  });

  test('rejects a wrong format version with a readable message', () => {
    const result = validateTestCase({ ...PLAN_EXAMPLE, formatVersion: 2 });
    assert.equal(result.valid, false);
    assert.ok(result.errors.some((e) => e.startsWith('formatVersion: must be 1')));
  });

  test('rejects a missing name and empty steps', () => {
    const result = validateTestCase({ formatVersion: 1, steps: [] });
    assert.equal(result.valid, false);
    assert.ok(result.errors.some((e) => e.startsWith('name:')));
    assert.ok(result.errors.some((e) => e.startsWith('steps: must contain')));
  });

  test('reports the JSON path of a malformed nested step', () => {
    const broken = structuredClone(PLAN_EXAMPLE) as typeof PLAN_EXAMPLE & {
      steps: Array<Record<string, unknown>>;
    };
    const screen = broken.steps[1] as { children: Array<Record<string, unknown>> };
    delete screen.children[0].field;
    const result = validateTestCase(broken);
    assert.equal(result.valid, false);
    assert.ok(
      result.errors.some((e) => e.startsWith('steps[1].children[0].field:')),
      result.errors.join('\n'),
    );
  });

  test('rejects unknown step types and names the known ones', () => {
    const result = validateTestCase({
      formatVersion: 1,
      name: 'X',
      steps: [{ type: 'ui.teleport' }],
    });
    assert.equal(result.valid, false);
    assert.match(result.errors[0], /unknown step type "ui\.teleport"/);
    assert.match(result.errors[0], /ui\.setField/);
  });

  test('rejects secrets anywhere in the file', () => {
    const result = validateTestCase({
      formatVersion: 1,
      name: 'X',
      steps: [
        { type: 'salesforce.connect', connection: 'DemoEnv', password: 'hunter2' },
      ],
    });
    assert.equal(result.valid, false);
    assert.ok(result.errors.some((e) => /secrets must never be stored/.test(e)));
  });

  test('rejects duplicate step ids and bad output variable names', () => {
    const result = validateTestCase({
      formatVersion: 1,
      name: 'X',
      steps: [
        { id: 'a', type: 'utility.log', message: 'one' },
        { id: 'a', type: 'utility.log', message: 'two' },
        {
          type: 'api.create',
          object: 'Lead',
          fields: { LastName: 'Sharma' },
          output: { id: '1Bad Name' },
        },
      ],
    });
    assert.equal(result.valid, false);
    assert.ok(result.errors.some((e) => /duplicate step id "a"/.test(e)));
    assert.ok(result.errors.some((e) => /not a valid\s+variable name/.test(e)));
  });

  test('rejects a screen step without children', () => {
    const result = validateTestCase({
      formatVersion: 1,
      name: 'X',
      steps: [{ type: 'ui.screen', object: 'Lead', screen: 'New' }],
    });
    assert.equal(result.valid, false);
    assert.ok(result.errors.some((e) => e.startsWith('steps[0].children:')));
  });
});

describe('salesforce.convertLead validation', () => {
  test('accepts leadId variable, createOpportunity and output mapping', () => {
    const result = validateTestCase({
      formatVersion: 1,
      name: 'Convert',
      steps: [
        {
          type: 'salesforce.convertLead',
          leadId: '{LeadId}',
          createOpportunity: false,
          output: { accountId: 'AccountId', contactId: 'ContactId', opportunityId: 'OpportunityId' },
        },
      ],
    });
    assert.equal(result.valid, true, result.errors.join('\n'));
  });

  test('requires leadId and a boolean createOpportunity', () => {
    const result = validateTestCase({
      formatVersion: 1,
      name: 'Convert',
      steps: [{ type: 'salesforce.convertLead', createOpportunity: 'yes' }],
    });
    assert.equal(result.valid, false);
    assert.ok(result.errors.some((e) => e.startsWith('steps[0].leadId:')));
    assert.ok(result.errors.some((e) => e.startsWith('steps[0].createOpportunity:')));
  });

  test('page-object steps do not also require object/field; record screens do not require screen', () => {
    // Live proof 2026-12-19: both shapes were rejected before running.
    const result = validateTestCase({
      formatVersion: 1,
      name: 'Page object and record screen',
      steps: [
        { type: 'salesforce.connect', connection: 'DemoEnv' },
        {
          type: 'ui.screen', object: 'Contact', screen: 'New',
          children: [
            { type: 'ui.lookup', pageObject: 'Contact New', pageObjectField: 'Account Name', value: 'Acme' },
            { type: 'ui.setField', pageObject: 'Contact New', pageObjectField: 'Last Name', value: 'Sharma' },
          ],
        },
        {
          type: 'ui.screen', object: 'Account', recordId: '001000000000001',
          children: [{ type: 'ui.assertText', text: 'Acme' }],
        },
      ],
    });
    assert.equal(result.valid, true, result.errors.join('\n'));
  });
});
