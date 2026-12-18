import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Step } from '../src/types.js';
import { humanizeFieldName, stepWording } from '../src/wording.js';

describe('humanizeFieldName', () => {
  test('splits camel case and strips custom-field suffixes', () => {
    assert.equal(humanizeFieldName('LastName'), 'Last Name');
    assert.equal(humanizeFieldName('Lead_Status__c'), 'Lead Status');
    assert.equal(humanizeFieldName('Company'), 'Company');
  });
});

describe('stepWording', () => {
  const cases: Array<[Step, string]> = [
    [
      { type: 'salesforce.connect', connection: 'DemoEnv' },
      'Connect to Salesforce: DemoEnv',
    ],
    [
      { type: 'ui.screen', object: 'Lead', screen: 'New', children: [] },
      'On Lead New screen',
    ],
    [
      {
        type: 'ui.setField',
        object: 'Lead',
        field: 'Status',
        fieldLabel: 'Lead Status',
        value: 'New',
      },
      'Set the Lead Status field to New',
    ],
    [
      { type: 'ui.setField', object: 'Lead', field: 'LastName', value: 'Sharma' },
      'Set the Last Name field to Sharma',
    ],
    [{ type: 'ui.click', label: 'Save' }, 'Click the Save button'],
    [
      { type: 'ui.select', object: 'Lead', field: 'Industry', value: 'Agriculture' },
      'Select Agriculture in the Industry field',
    ],
    [
      {
        type: 'api.create',
        object: 'Lead',
        fields: { LastName: 'ApiLead' },
        output: { id: 'LeadId' },
      },
      'Create Object: Lead => LeadId',
    ],
    [
      { type: 'api.create', object: 'Lead', fields: { LastName: 'ApiLead' } },
      'Create Object: Lead',
    ],
    [
      {
        type: 'api.soql',
        query: "SELECT Id, Status FROM Lead WHERE Id = '{LeadId}'",
        assert: [{ field: 'Status', equals: 'New' }],
      },
      'Run SOQL query and check Status',
    ],
    [
      { type: 'control.group', groupName: 'New Lead Fields', children: [] },
      'New Lead Fields',
    ],
    [
      { type: 'data.setVariable', variable: 'Status', value: 'Working' },
      'Set {Status} to Working',
    ],
    [{ type: 'utility.comment', text: 'Convert the lead' }, 'Convert the lead'],
    [{ type: 'salesforce.convertLead', leadId: '{LeadId}' }, 'Convert Lead {LeadId}'],
  ];

  for (const [step, expected] of cases) {
    test(`${step.type} -> "${expected}"`, () => {
      assert.equal(stepWording(step), expected);
    });
  }

  test('an explicit step name wins over generated wording', () => {
    assert.equal(
      stepWording({ type: 'ui.click', label: 'Save', name: 'Save the new lead' }),
      'Save the new lead',
    );
  });
});
