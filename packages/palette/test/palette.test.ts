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
  Control: ['If', 'For Each', 'While', 'Switch', 'Break', 'Group Steps', 'Finally'],
  UI: [
    'On Screen',
    'Set Field',
    'Click',
    'Select',
    'Lookup',
    'Read / Assert',
    'Wait For',
    'Screenshot',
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
  ],
  Data: ['Set Variable', 'Read CSV', 'Read Excel', 'Read JSON', 'Database Query'],
  Assert: [
    'Assert Value',
    'Assert Label',
    'Assert Message',
    'Assert Count',
    'Assert API Result',
  ],
  Utility: ['Comment', 'Fail Test', 'Log', 'Custom JavaScript'],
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
    ]) {
      assert.equal(getStepType(id)?.hasChildren, true, id);
    }
  });

  test('later-phase step types are marked planned, the rest available', () => {
    assert.equal(getStepType('salesforce.apex')?.status, 'planned');
    assert.equal(getStepType('data.databaseQuery')?.status, 'planned');
    assert.equal(getStepType('ui.setField')?.status, 'available');
    assert.equal(getStepType('api.soql')?.status, 'available');
  });

  test('lookup by id works and unknown ids return undefined', () => {
    assert.equal(getStepType('api.create')?.label, 'Create Object');
    const convert = getStepType('salesforce.convertLead');
    assert.equal(convert?.category, 'Salesforce');
    assert.equal(convert?.status, 'available');
    assert.deepEqual(convert?.parameters.map((x) => x.name), ['leadId', 'createOpportunity', 'output']);
    assert.equal(getStepType('nope.nope'), undefined);
  });
});
