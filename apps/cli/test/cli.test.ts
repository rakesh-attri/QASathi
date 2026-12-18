import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runCli } from '../src/cli.js';

const dir = mkdtempSync(join(tmpdir(), 'orgsaathi-cli-'));

function writeTestFile(name: string, content: unknown): string {
  const file = join(dir, name);
  writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  return file;
}

const validTestCase = {
  formatVersion: 1,
  name: 'Create and Convert Lead',
  connection: 'DemoEnv',
  steps: [
    { id: 'step-1', type: 'salesforce.connect', connection: 'DemoEnv' },
    {
      id: 'step-2',
      type: 'ui.screen',
      object: 'Lead',
      screen: 'New',
      children: [
        { id: 'step-3', type: 'ui.setField', object: 'Lead', field: 'LastName', value: 'Sharma' },
        { id: 'step-4', type: 'ui.click', label: 'Save' },
      ],
    },
    {
      id: 'step-5',
      type: 'api.create',
      object: 'Lead',
      fields: { LastName: 'ApiLead', Company: 'Acme' },
      output: { id: 'LeadId' },
    },
  ],
};

test('validate accepts a valid test file with exit code 0', () => {
  const file = writeTestFile('valid.testcase.json', validTestCase);
  const result = runCli(['validate', file]);
  assert.equal(result.exitCode, 0);
  assert.match(result.stdout.join('\n'), /is valid/);
  assert.match(result.stdout.join('\n'), /Create and Convert Lead/);
  assert.match(result.stdout.join('\n'), /5 steps/);
});

test('validate rejects an invalid test file with readable errors and exit code 1', () => {
  const file = writeTestFile('invalid.testcase.json', {
    formatVersion: 1,
    name: 'Broken',
    steps: [{ id: 'step-1', type: 'ui.setField', object: 'Lead' }],
  });
  const result = runCli(['validate', file]);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr.join('\n'), /not a valid test case/);
  assert.match(result.stderr.join('\n'), /field/);
});

test('validate reports a missing file and malformed JSON', () => {
  const missing = runCli(['validate', join(dir, 'does-not-exist.json')]);
  assert.equal(missing.exitCode, 1);
  assert.match(missing.stderr.join('\n'), /Could not read file/);

  const malformed = writeTestFile('malformed.json', '{ not json');
  const result = runCli(['validate', malformed]);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr.join('\n'), /not valid JSON/);
});

test('run --dry-run prints the plain-English step list', () => {
  const file = writeTestFile('dry-run.testcase.json', validTestCase);
  const result = runCli(['run', file, '--dry-run']);
  assert.equal(result.exitCode, 0);
  const output = result.stdout.join('\n');
  assert.match(output, /Dry run: Create and Convert Lead/);
  assert.match(output, /Connect to Salesforce: DemoEnv/);
  assert.match(output, /On Lead New screen/);
  assert.match(output, /Set the Last Name field to Sharma/);
  assert.match(output, /Click the Save button/);
  assert.match(output, /Create Object: Lead => LeadId/);
  assert.match(output, /Nothing was run/);
});

test('run without --dry-run is a usage error for now', () => {
  const file = writeTestFile('run.testcase.json', validTestCase);
  const result = runCli(['run', file]);
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr.join('\n'), /--dry-run/);
});

test('unknown commands print usage with exit code 2', () => {
  const result = runCli(['frobnicate']);
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr.join('\n'), /Usage:/);
});
