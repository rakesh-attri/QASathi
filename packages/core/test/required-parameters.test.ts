import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { KNOWN_STEP_TYPES, type StepType } from '../src/types.js';
import { STEP_REQUIRED_PARAMETERS, validateTestCase } from '../src/validator.js';

const CHILD = { type: 'utility.log', message: 'child' };

/**
 * The smallest valid step of every type. Types with no required
 * parameters still carry whatever their cross-field rule needs (a
 * target, a label, and so on), so removing that must fail too.
 */
const MINIMAL: Record<StepType, Record<string, unknown>> = {
  'salesforce.connect': { connection: 'DemoEnv' },
  'salesforce.navigate': { object: 'Lead' },
  'salesforce.apex': { className: 'TestDataFactory', method: 'seed' },
  'salesforce.convertLead': { leadId: '{LeadId}' },
  'salesforce.globalSearch': { searchText: 'Acme' },
  'salesforce.openApp': { appName: 'Sales' },
  'ui.screen': { object: 'Lead', screen: 'New', children: [CHILD] },
  'ui.setField': { object: 'Lead', field: 'LastName', value: 'Sharma' },
  'ui.click': { label: 'Save' },
  'ui.select': { object: 'Lead', field: 'Status', value: 'Working' },
  'ui.lookup': { object: 'Contact', field: 'AccountId', value: 'Acme' },
  'ui.readAssert': { object: 'Lead', field: 'Status', expected: 'New' },
  'ui.waitFor': { label: 'Save' },
  'ui.screenshot': {},
  'ui.relatedListAction': { relatedList: 'Notes', action: 'New' },
  'ui.relatedListAssertRow': { relatedList: 'Notes', rowText: 'Call' },
  'ui.listViewSelect': { listView: 'All Leads' },
  'ui.listViewSearch': { searchText: 'Acme' },
  'ui.tableRowClick': { rowText: 'Acme' },
  'ui.tableRowAssert': { rowText: 'Acme' },
  'ui.frameSwitch': { frame: 'main' },
  'ui.dragDrop': { sourceLabel: 'Card', targetLabel: 'Done' },
  'ui.fileUpload': { label: 'Upload', path: 'files/notes.txt' },
  'ui.datePicker': { object: 'Task', field: 'ActivityDate', value: '2027-01-31' },
  'ui.multiSelect': { object: 'Lead', field: 'Interests__c', values: ['A'] },
  'ui.setChecked': { label: 'Active', checked: true },
  'ui.assertChecked': { label: 'Active', checked: false },
  'ui.selectRadio': { label: 'Priority', value: 'High' },
  'ui.hover': { label: 'More' },
  'ui.keyboard': { label: 'Search', key: 'Enter' },
  'ui.scrollTo': { label: 'Notes' },
  'ui.waitForText': { text: 'Saved' },
  'ui.waitForElement': { label: 'Save' },
  'ui.assertVisible': { label: 'Save' },
  'ui.assertHidden': { label: 'Spinner' },
  'ui.getText': { label: 'Status', outputVariable: 'StatusText' },
  'ui.doubleClick': { label: 'Acme' },
  'ui.rightClick': { label: 'Acme' },
  'ui.clearField': { object: 'Lead', field: 'Phone' },
  'ui.typeText': { object: 'Lead', field: 'LastName', value: 'Sharma' },
  'ui.selectTab': { label: 'Details' },
  'ui.assertText': { text: 'Saved' },
  'ui.assertUrl': { contains: '/lightning/' },
  'ui.refreshPage': {},
  'ui.goBack': {},
  'api.create': { object: 'Lead', fields: { LastName: 'Sharma' } },
  'api.read': { object: 'Lead', recordId: '{LeadId}' },
  'api.update': { object: 'Lead', recordId: '{LeadId}', fields: { Status: 'Working' } },
  'api.delete': { object: 'Lead', recordId: '{LeadId}' },
  'api.soql': { query: 'SELECT Id FROM Lead' },
  'api.upsert': {
    object: 'Account',
    externalIdField: 'External_Id__c',
    fields: { External_Id__c: 'A-1', Name: 'Acme' },
  },
  'api.composite': {
    requests: [{ method: 'GET', url: '/services/data/v62.0/limits', referenceId: 'limits' }],
  },
  'api.toolingQuery': { query: 'SELECT Id, Name FROM ApexClass' },
  'api.metadataDeployCheck': {},
  'api.search': { query: 'FIND {Acme} IN ALL FIELDS RETURNING Account(Id, Name)' },
  'api.describe': { object: 'Lead' },
  'api.limits': {},
  'api.cloneRecord': { object: 'Lead', recordId: '{LeadId}' },
  'control.if': { condition: '{Status} equals New', children: [CHILD] },
  'control.forEach': { items: '{Leads}', itemVariable: 'Lead', children: [CHILD] },
  'control.while': { condition: '{Count} lessThan 3', children: [CHILD] },
  'control.switch': {
    expression: '{Status}',
    cases: [{ value: 'New', children: [CHILD] }],
  },
  'control.break': {},
  'control.group': { groupName: 'Setup', children: [CHILD] },
  'control.finally': { children: [CHILD] },
  'control.repeat': { times: 2, children: [CHILD] },
  'control.tryCatch': { children: [CHILD] },
  'data.setVariable': { variable: 'Status', value: 'New' },
  'data.readCsv': { path: 'data/leads.csv', outputVariable: 'Leads' },
  'data.readExcel': { path: 'data/leads.xlsx', outputVariable: 'Leads' },
  'data.readJson': { path: 'data/leads.json', outputVariable: 'Leads' },
  'data.databaseQuery': {
    connection: 'data/leads.db',
    query: 'SELECT LastName FROM leads',
    outputVariable: 'Leads',
  },
  'data.readSqlite': { path: 'data/leads.db', table: 'leads', outputVariable: 'Leads' },
  'data.randomString': { variable: 'Suffix' },
  'data.randomNumber': { variable: 'Count' },
  'data.randomDate': { variable: 'DueDate' },
  'data.transform': { variable: 'Upper', value: '{Name}', operation: 'uppercase' },
  'data.today': { variable: 'Today' },
  'data.uuid': { variable: 'UniqueId' },
  'data.increment': { variable: 'Count' },
  'data.setVariableFromSoql': {
    query: 'SELECT Status FROM Lead LIMIT 1',
    field: 'Status',
    variable: 'Status',
  },
  'data.joinList': { variable: 'Joined', sourceVariable: 'Names' },
  'data.splitText': { variable: 'Parts', value: 'a,b' },
  'assert.value': { actual: '{Status}', equals: 'New' },
  'assert.label': { object: 'Lead', field: 'LastName', expectedLabel: 'Last Name' },
  'assert.message': { expectedMessage: 'Lead saved' },
  'assert.count': { variable: 'Leads', equals: 2 },
  'assert.apiResult': { assert: [{ field: 'Status', equals: 'New' }] },
  'assert.contains': { actual: '{Name}', contains: 'Acme' },
  'assert.notContains': { actual: '{Name}', contains: 'Beta' },
  'assert.notEquals': { actual: '{Status}', notEquals: 'Closed' },
  'assert.greaterThan': { actual: '{Count}', expected: 1 },
  'assert.lessThan': { actual: '{Count}', expected: 5 },
  'assert.matches': { actual: '{Email}', pattern: '@' },
  'assert.empty': { actual: '{Notes}' },
  'assert.notEmpty': { actual: '{Name}' },
  'utility.comment': { text: 'Note' },
  'utility.fail': { message: 'Stop here' },
  'utility.log': { message: 'Hello' },
  'utility.customJs': { code: 'return { ok: true };' },
  'utility.wait': { durationMs: 100 },
  'test.call': { test: 'Create Lead' },
  'api.httpCheck': { url: 'https://example.com/health', expectedStatus: 200 },
  'assert.emailReceived': { source: 'mail/inbox', subjectContains: 'Welcome' },
};

function validateStep(step: Record<string, unknown>) {
  return validateTestCase({ formatVersion: 1, name: 'Check', steps: [step] });
}

describe('required parameters for every step type', () => {
  test('the minimal step of every known type is valid', () => {
    assert.equal(KNOWN_STEP_TYPES.length, 104);
    for (const type of KNOWN_STEP_TYPES) {
      const result = validateStep({ type, ...MINIMAL[type] });
      assert.equal(result.valid, true, `${type}: ${result.errors.join('; ')}`);
    }
  });

  test('removing any required parameter fails with its JSON path', () => {
    for (const type of KNOWN_STEP_TYPES) {
      for (const param of STEP_REQUIRED_PARAMETERS[type]) {
        const step: Record<string, unknown> = { type, ...MINIMAL[type] };
        delete step[param];
        const result = validateStep(step);
        assert.equal(result.valid, false, `${type} without ${param} must fail`);
        assert.ok(
          result.errors.some((e) => e.startsWith(`steps[0].${param}:`)),
          `${type} without ${param}: expected a steps[0].${param} error, got ${result.errors.join('; ')}`,
        );
      }
    }
  });

  test('cross-field rules fail when the satisfier is removed', () => {
    const cases: Array<[StepType, string]> = [
      ['salesforce.navigate', 'object'],
      ['ui.waitFor', 'label'],
      ['ui.readAssert', 'expected'],
      ['ui.assertUrl', 'contains'],
      ['assert.value', 'equals'],
      ['data.readSqlite', 'table'],
      ['ui.scrollTo', 'label'],
      ['ui.assertVisible', 'label'],
      ['ui.assertHidden', 'label'],
      ['ui.waitForElement', 'label'],
      ['assert.emailReceived', 'subjectContains'],
    ];
    for (const [type, param] of cases) {
      const step: Record<string, unknown> = { type, ...MINIMAL[type] };
      delete step[param];
      const result = validateStep(step);
      assert.equal(result.valid, false, `${type} without ${param} must fail`);
      assert.ok(
        result.errors.some((e) => e.startsWith('steps[0]')),
        `${type}: ${result.errors.join('; ')}`,
      );
    }
  });

  test('wrong-typed required values fail with plain English', () => {
    const cases: Array<Record<string, unknown>> = [
      { type: 'ui.setChecked', label: 'Active', checked: 'yes' },
      { type: 'utility.wait', durationMs: 'soon' },
      { type: 'api.create', object: 'Lead', fields: {} },
      { type: 'ui.multiSelect', object: 'Lead', field: 'X__c', values: [] },
      { type: 'control.repeat', times: 2, children: [] },
      { type: 'data.setVariable', variable: '1Bad', value: 'x' },
      { type: 'api.composite', requests: [{ method: 'FETCH', url: '/x' }] },
      { type: 'api.composite', requests: [{ method: 'GET' }] },
      {
        type: 'api.composite',
        requests: [
          { method: 'GET', url: '/a', referenceId: 'one' },
          { method: 'GET', url: '/b', referenceId: 'one' },
        ],
      },
      { type: 'data.readSqlite', path: 'a.db', outputVariable: 'Rows', table: 't', query: 'SELECT 1' },
      { type: 'data.transform', variable: 'X', value: 'a', operation: 'shuffle' },
      { type: 'api.httpCheck', url: 'https://example.com', method: 'POST' },
      { type: 'api.httpCheck', url: 'https://example.com', expectedStatus: 99 },
      { type: 'assert.emailReceived', source: 'mail/inbox' },
    ];
    for (const step of cases) {
      const result = validateStep(step);
      assert.equal(result.valid, false, `${JSON.stringify(step)} must fail`);
      assert.ok(result.errors.every((e) => e.startsWith('steps[0]')), result.errors.join('; '));
    }
  });
});

describe('setup, teardown, and callable declarations', () => {
  const base = {
    formatVersion: 1,
    name: 'Main Test',
    steps: [{ type: 'utility.log', message: 'main' }],
  };

  test('accepts setup/teardown references and callable inputs/outputs', () => {
    const result = validateTestCase({
      ...base,
      setupTest: 'Seed Data',
      teardownTest: 'Clean Up',
      callable: {
        inputs: [{ name: 'CompanyName' }, { name: 'Status', defaultValue: 'New' }],
        outputs: ['LeadId'],
      },
    });
    assert.equal(result.valid, true, result.errors.join('\n'));
    assert.equal(result.value?.setupTest, 'Seed Data');
    assert.equal(result.value?.callable?.inputs[1]?.defaultValue, 'New');
  });

  test('rejects self setup/teardown, blank references, and bad callable names', () => {
    const cases: Array<Record<string, unknown>> = [
      { ...base, setupTest: 'Main Test' },
      { ...base, teardownTest: 'Main Test' },
      { ...base, setupTest: '  ' },
      { ...base, setupTest: 42 },
      { ...base, callable: { inputs: [{ name: '1Bad' }], outputs: [] } },
      { ...base, callable: { inputs: [{ name: 'A' }, { name: 'A' }], outputs: [] } },
      { ...base, callable: { inputs: [], outputs: ['Lead Id'] } },
      { ...base, callable: { inputs: [] } },
      { ...base, callable: 'yes' },
    ];
    for (const input of cases) {
      const result = validateTestCase(input);
      assert.equal(result.valid, false, `${JSON.stringify(input)} must fail`);
    }
  });
});
