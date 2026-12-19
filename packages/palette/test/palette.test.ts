import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  STEP_CATEGORIES,
  STEP_TYPES,
  getStepType,
  stepTypesInCategory,
} from '../src/index.js';

/** Step labels promised by docs/technical-plan.md section 8. */
const EXPECTED_LABELS: Record<string, string[]> = {
  Control: [
    'If',
    'For Each',
    'While',
    'Switch',
    'Break',
    'Group Steps',
    'Finally',
    'Repeat',
    'Try / Recover',
  ],
  UI: [
    'On Screen',
    'Set Field',
    'Click',
    'Select',
    'Lookup',
    'Read / Assert',
    'Wait For',
    'Screenshot',
    'Related List Action',
    'Related List Assert Row',
    'Select List View',
    'Search List View',
    'Click Table Row',
    'Assert Table Row',
    'Switch Frame',
    'Drag and Drop',
    'Upload File',
    'Set Date',
    'Multi-Select Picklist',
    'Set Checkbox / Toggle',
    'Assert Checkbox / Toggle',
    'Select Radio Option',
    'Hover',
    'Press Key',
    'Scroll To Element',
    'Wait For Text',
    'Wait For Element',
    'Assert Visible',
    'Assert Hidden',
    'Get Text Into Variable',
    'Double Click',
    'Right Click',
    'Clear Field',
    'Type Text',
    'Select Tab',
    'Assert Page Text',
    'Assert URL',
    'Refresh Page',
    'Go Back',
  ],
  Salesforce: [
    'Connect',
    'Create Object',
    'Read Object',
    'Update Object',
    'Delete Object',
    'SOQL Query',
    'Convert Lead',
    'Run Apex',
    'Navigate',
    'Upsert Object',
    'Composite API Request',
    'Tooling Query',
    'Check Metadata Deployment',
    'Search Records (SOSL)',
    'Describe Object',
    'Check API Limits',
    'Clone Object',
    'Global Search',
    'Open App',
  ],
  Data: [
    'Set Variable',
    'Read CSV',
    'Read Excel',
    'Read JSON',
    'Database Query',
    'Read SQLite',
    'Random String',
    'Random Number',
    'Random Date',
    'Transform Value',
    'Today\'s Date',
    'Unique Id',
    'Increment Variable',
    'Set Variable From SOQL',
    'Join List',
    'Split Text',
  ],
  Assert: [
    'Assert Value',
    'Assert Label',
    'Assert Message',
    'Assert Count',
    'Assert API Result',
    'Assert Contains',
    'Assert Does Not Contain',
    'Assert Not Equals',
    'Assert Greater Than',
    'Assert Less Than',
    'Assert Matches Pattern',
    'Assert Empty',
    'Assert Not Empty',
    'Assert Email Received',
  ],
  Utility: [
    'Comment',
    'Fail Test',
    'Log',
    'Custom JavaScript',
    'Wait',
    'Call Test',
    'External API Check',
  ],
};

describe('step palette', () => {
  test('contains every category from the technical plan', () => {
    assert.deepEqual([...STEP_CATEGORIES], [
      'Control',
      'UI',
      'Salesforce',
      'Data',
      'Assert',
      'Utility',
    ]);
    for (const category of STEP_CATEGORIES) {
      assert.ok(stepTypesInCategory(category).length > 0, `${category} is empty`);
    }
  });

  test('contains every step type listed in section 8', () => {
    for (const [category, labels] of Object.entries(EXPECTED_LABELS)) {
      const actual = stepTypesInCategory(
        category as (typeof STEP_CATEGORIES)[number],
      ).map((definition) => definition.label);
      assert.deepEqual(actual, labels, `category ${category}`);
    }
  });

  test('step ids are unique and well-formed', () => {
    const ids = STEP_TYPES.map((definition) => definition.id);
    assert.equal(new Set(ids).size, ids.length, 'duplicate step ids');
    for (const id of ids) {
      assert.match(id, /^[a-z]+\.[a-zA-Z]+$/, `malformed id ${id}`);
    }
  });

  test('every definition has a label, description, and parameter schema', () => {
    for (const definition of STEP_TYPES) {
      assert.ok(definition.label.length > 0, definition.id);
      assert.ok(definition.description.length > 10, definition.id);
      assert.ok(Array.isArray(definition.parameters), definition.id);
      const names = definition.parameters.map((parameter) => parameter.name);
      assert.equal(new Set(names).size, names.length, `${definition.id} repeats a parameter`);
      for (const parameter of definition.parameters) {
        assert.ok(parameter.description.length > 0, `${definition.id}.${parameter.name}`);
        assert.equal(typeof parameter.required, 'boolean');
      }
    }
  });

  test('container steps declare children', () => {
    for (const id of [
      'ui.screen',
      'control.if',
      'control.forEach',
      'control.while',
      'control.group',
      'control.finally',
      'control.repeat',
      'control.tryCatch',
      'ui.frameSwitch',
    ]) {
      assert.equal(getStepType(id)?.hasChildren, true, id);
    }
  });

  test('every step type is available, including the API and data steps', () => {
    for (const id of [
      'salesforce.apex',
      'data.databaseQuery',
      'data.readSqlite',
      'api.composite',
      'api.toolingQuery',
      'api.metadataDeployCheck',
      'api.search',
      'api.limits',
      'ui.lookup',
      'ui.setField',
      'api.soql',
      'api.httpCheck',
      'assert.emailReceived',
    ]) {
      assert.equal(getStepType(id)?.status, 'available', id);
    }
    assert.equal(STEP_TYPES.length, 104);
    assert.ok(STEP_TYPES.every((definition) => definition.status === 'available'));
  });

  test('apex, composite, and SQLite parameter schemas match the engine', () => {
    const apex = getStepType('salesforce.apex');
    assert.equal(
      apex?.parameters.find((parameter) => parameter.name === 'method')?.required,
      true,
      'salesforce.apex method is required',
    );
    const composite = getStepType('api.composite');
    const requests = composite?.parameters.find(
      (parameter) => parameter.name === 'requests',
    );
    assert.equal(requests?.type, 'composite-requests');
    assert.equal(requests?.required, true);
    const databaseQuery = getStepType('data.databaseQuery');
    assert.match(
      databaseQuery?.parameters.find((parameter) => parameter.name === 'connection')
        ?.description ?? '',
      /local SQLite database file/,
    );
    const readSqlite = getStepType('data.readSqlite');
    assert.deepEqual(
      readSqlite?.parameters.map((parameter) => [parameter.name, parameter.required]),
      [
        ['path', true],
        ['outputVariable', true],
        ['table', false],
        ['query', false],
      ],
    );
  });

  test('lookup by id works and unknown ids return undefined', () => {
    assert.equal(getStepType('api.create')?.label, 'Create Object');
    const convert = getStepType('salesforce.convertLead');
    assert.equal(convert?.category, 'Salesforce');
    assert.equal(convert?.status, 'available');
    assert.deepEqual(convert?.parameters.map((x) => x.name), ['leadId', 'createOpportunity', 'output']);
    assert.equal(getStepType('nope.nope'), undefined);
  });

  test('external API and email check schemas match the core validator', () => {
    // Core requires only `url` for api.httpCheck and only `source` for
    // assert.emailReceived (plus at least one email criterion, which
    // the parameter descriptions state). Every other core field is
    // optional, so the palette must not mark any of them required.
    const http = getStepType('api.httpCheck');
    assert.equal(http?.category, 'Utility');
    assert.deepEqual(
      http?.parameters.map((parameter) => [parameter.name, parameter.type, parameter.required]),
      [
        ['url', 'string', true],
        ['method', 'string', false],
        ['expectedStatus', 'number', false],
        ['bodyContains', 'string', false],
        ['bodyNotContains', 'string', false],
        ['headers', 'field-values', false],
        ['output', 'output-mapping', false],
        ['timeoutMs', 'number', false],
      ],
    );
    assert.match(
      http?.parameters.find((parameter) => parameter.name === 'method')?.description ?? '',
      /GET.*HEAD/,
    );

    const email = getStepType('assert.emailReceived');
    assert.equal(email?.category, 'Assert');
    assert.deepEqual(
      email?.parameters.map((parameter) => [parameter.name, parameter.type, parameter.required]),
      [
        ['source', 'string', true],
        ['subjectContains', 'string', false],
        ['fromContains', 'string', false],
        ['toContains', 'string', false],
        ['bodyContains', 'string', false],
        ['output', 'output-mapping', false],
        ['timeoutMs', 'number', false],
        ['pollIntervalMs', 'number', false],
      ],
    );
    for (const name of ['subjectContains', 'fromContains', 'toContains', 'bodyContains']) {
      assert.match(
        email?.parameters.find((parameter) => parameter.name === name)?.description ?? '',
        /At least one contains criterion is required/,
        name,
      );
    }
  });
});
