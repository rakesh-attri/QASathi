import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  KNOWN_STEP_TYPES,
  findPageObjectField,
  parsePageObjectFile,
  serializePageObjectFile,
  upsertPageObjectField,
  validatePageObjectFile,
  type PageObjectFile,
  type Step,
} from '../src/types.js';
import { stepWording } from '../src/wording.js';

describe('extended step types', () => {
  test('known types cover the extended catalogue with no duplicates', () => {
    // 101 palette types plus data.readSqlite (palette definition pending).
    assert.equal(KNOWN_STEP_TYPES.length, 102);
    assert.equal(new Set(KNOWN_STEP_TYPES).size, KNOWN_STEP_TYPES.length);
    for (const id of [
      'ui.lookup', 'ui.relatedListAction', 'ui.frameSwitch', 'ui.dragDrop',
      'ui.fileUpload', 'ui.multiSelect', 'api.upsert', 'api.composite',
      'api.toolingQuery', 'api.metadataDeployCheck', 'data.randomString',
      'data.transform', 'data.setVariableFromSoql', 'assert.contains',
      'assert.notContains', 'utility.wait', 'utility.customJs',
    ]) {
      assert.ok(KNOWN_STEP_TYPES.includes(id as never), id);
    }
  });

  test('wording for extended steps is plain English', () => {
    const cases: Array<[Step, string]> = [
      [{ type: 'ui.lookup', object: 'Contact', field: 'AccountId', fieldLabel: 'Account Name', value: 'Acme' }, 'Set the Account Name lookup to Acme'],
      [{ type: 'ui.relatedListAction', relatedList: 'Contacts', action: 'New' }, 'Click New in the Contacts related list'],
      [{ type: 'ui.frameSwitch', frame: '/apex/OrderPage' }, 'Switch to the /apex/OrderPage frame'],
      [{ type: 'ui.frameSwitch', frame: 'main' }, 'Switch back to the main page'],
      [{ type: 'ui.dragDrop', sourceLabel: 'Card A', targetLabel: 'Done' }, 'Drag Card A onto Done'],
      [{ type: 'ui.getText', label: 'Status', outputVariable: 'StatusText' }, 'Read Status into {StatusText}'],
      [{ type: 'api.upsert', object: 'Account', externalIdField: 'External_Id__c', fields: {} }, 'Upsert Object: Account by External_Id__c'],
      [{ type: 'data.randomString', variable: 'Suffix' }, 'Generate a random string into {Suffix}'],
      [{ type: 'assert.notContains', actual: '{Name}', contains: 'Test' }, 'Check {Name} does not contain Test'],
      [{ type: 'utility.wait', durationMs: 500 }, 'Wait 500 ms'],
      [{ type: 'control.repeat', times: 3, children: [] }, 'Repeat 3 times'],
    ];
    for (const [step, expected] of cases) assert.equal(stepWording(step), expected, step.type);
  });
});

describe('page objects', () => {
  const file: PageObjectFile = {
    formatVersion: 1,
    pageObjects: [
      {
        name: 'Lead New',
        object: 'Lead',
        fields: [
          { name: 'LastName', label: 'Last Name', object: 'Lead', field: 'LastName' },
          { name: 'CustomWidget', label: 'Widget', selector: '.widget input' },
        ],
      },
    ],
  };

  test('validates, parses, and serializes round-trip', () => {
    assert.equal(validatePageObjectFile(file).valid, true);
    const parsed = parsePageObjectFile(serializePageObjectFile(file));
    assert.deepEqual(parsed, file);
  });

  test('validation errors carry paths and duplicates are rejected', () => {
    const bad = validatePageObjectFile({
      formatVersion: 2,
      pageObjects: [
        { name: 'A', fields: [{ name: 'X' }, { name: 'X', label: 'Dup' }] },
        { name: 'A', fields: [] },
      ],
    });
    assert.equal(bad.valid, false);
    assert.ok(bad.errors.some((e) => e.includes('formatVersion')));
    assert.ok(bad.errors.some((e) => e.includes('duplicate field "X"')));
    assert.ok(bad.errors.some((e) => e.includes('duplicate page object "A"')));
    assert.throws(() => parsePageObjectFile('{nope'), /not valid JSON/);
  });

  test('find and upsert fields without mutating the input', () => {
    assert.equal(findPageObjectField(file, 'Lead New', 'Last Name')?.field.field, 'LastName');
    assert.equal(findPageObjectField(file, 'Lead New', 'Nope'), undefined);
    const next = upsertPageObjectField(file, 'Lead New', {
      name: 'Company', label: 'Company', object: 'Lead', field: 'Company',
    });
    assert.equal(next.pageObjects[0].fields.length, 3);
    assert.equal(file.pageObjects[0].fields.length, 2, 'input not mutated');
    const replaced = upsertPageObjectField(next, 'Account New', {
      name: 'Name', label: 'Account Name', object: 'Account', field: 'Name',
    }, 'Account');
    assert.equal(replaced.pageObjects.length, 2);
    assert.throws(
      () => upsertPageObjectField(file, '', { name: 'X', label: 'X' }),
      /screen name/,
    );
  });
});
