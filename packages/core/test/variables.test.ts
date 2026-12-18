import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  MissingVariableError,
  collectOutputs,
  findVariableReferences,
  resolveString,
  resolveValue,
} from '../src/variables.js';

describe('resolveString', () => {
  test('substitutes variables inside text', () => {
    const query = resolveString(
      "SELECT Id FROM Lead WHERE Id = '{LeadId}' AND Status = '{Status}'",
      { LeadId: '00Q000000000001', Status: 'New' },
    );
    assert.equal(
      query,
      "SELECT Id FROM Lead WHERE Id = '00Q000000000001' AND Status = 'New'",
    );
  });

  test('throws a readable error for a missing variable', () => {
    assert.throws(
      () => resolveString('Hello {Name}', {}),
      (error: unknown) => {
        assert.ok(error instanceof MissingVariableError);
        assert.equal(error.variable, 'Name');
        assert.match(error.message, /Variable \{Name\} has no value/);
        return true;
      },
    );
  });

  test('double braces produce literal braces', () => {
    assert.equal(resolveString('Use {{Name}} literally', {}), 'Use {Name} literally');
  });
});

describe('resolveValue', () => {
  test('a whole-string reference keeps its raw type', () => {
    assert.equal(resolveValue('{Count}', { Count: 42 }), 42);
    assert.equal(resolveValue('{Flag}', { Flag: true }), true);
    assert.deepEqual(resolveValue('{Record}', { Record: { Id: '001' } }), { Id: '001' });
  });

  test('resolves nested objects and arrays', () => {
    const resolved = resolveValue(
      {
        fields: { LastName: '{LastName}', Company: 'Acme {Suffix}' },
        tags: ['{Status}', 'static'],
        nested: { deep: { id: '{LeadId}' } },
        count: 3,
      },
      { LastName: 'Sharma', Suffix: 'Ltd', Status: 'New', LeadId: '00Q1' },
    );
    assert.deepEqual(resolved, {
      fields: { LastName: 'Sharma', Company: 'Acme Ltd' },
      tags: ['New', 'static'],
      nested: { deep: { id: '00Q1' } },
      count: 3,
    });
  });

  test('missing variable inside a nested object throws', () => {
    assert.throws(
      () => resolveValue({ fields: { Name: '{Missing}' } }, {}),
      MissingVariableError,
    );
  });
});

describe('findVariableReferences', () => {
  test('collects unique references from nested values', () => {
    assert.deepEqual(
      findVariableReferences({
        query: "Id = '{LeadId}'",
        again: '{LeadId}',
        list: ['{Status}'],
      }).sort(),
      ['LeadId', 'Status'],
    );
  });
});

describe('collectOutputs', () => {
  test('maps result fields into variables without mutating the context', () => {
    const before = { Status: 'New' };
    const after = collectOutputs({ id: 'LeadId' }, { id: '00Q1' }, before);
    assert.deepEqual(after, { Status: 'New', LeadId: '00Q1' });
    assert.deepEqual(before, { Status: 'New' });
  });

  test('no output mapping returns the context unchanged', () => {
    const context = { A: 1 };
    assert.equal(collectOutputs(undefined, {}, context), context);
  });

  test('a missing result field is a readable error', () => {
    assert.throws(
      () => collectOutputs({ id: 'LeadId' }, {}, {}),
      /Step output "id" was not present/,
    );
  });
});
