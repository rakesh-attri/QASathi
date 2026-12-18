import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runCli, runCliAsync } from '../src/cli.js';
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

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

test('run without Salesforce env is a usage error naming the variables', async () => {
  const file = writeTestFile('run.testcase.json', validTestCase);
  const result = await runCliAsync(['run', file], {});
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr.join('\n'), /ORGSAATHI_INSTANCE_URL/);
  assert.match(result.stderr.join('\n'), /ORGSAATHI_ACCESS_TOKEN/);
});

test('unknown commands print usage with exit code 2', () => {
  const result = runCli(['frobnicate']);
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr.join('\n'), /Usage:/);
});


const fixtureHtml = `<!doctype html><html><body>
<label>Last Name <input id="ln"></label>
<label>Company <input id="co"></label>
<button onclick="document.getElementById('msg').textContent='Lead created'">Save</button>
<div id="msg"></div></body></html>`;

test('CLI run executes against a local fixture, data-driven, with HTML report', async (t) => {
  if (!process.env.ORGSAATHI_CHROMIUM_PATH && !existsSync('/tmp/chromium')) {
    t.skip('No Chromium available (set ORGSAATHI_CHROMIUM_PATH)');
    return;
  }
  process.env.ORGSAATHI_CHROMIUM_PATH ??= '/tmp/chromium';
  const page = writeTestFile('lead.html', fixtureHtml);
  const data = writeTestFile('rows.csv', 'LastName,Company\nSharma,Acme\nPatel,Beta\n');
  const file = writeTestFile('ui-run.testcase.json', {
    formatVersion: 1,
    name: 'UI Lead',
    steps: [
      { type: 'ui.screen', object: 'Lead', screen: 'New', children: [
        { type: 'ui.setField', object: 'Lead', field: 'LastName', fieldLabel: 'Last Name', value: '{LastName}' },
        { type: 'ui.setField', object: 'Lead', field: 'Company', value: '{Company}' },
        { type: 'ui.click', label: 'Save' },
        { type: 'assert.message', expectedMessage: 'Lead created' },
      ] },
    ],
  });
  const reportFile = join(dir, 'report.html');
  const result = await runCliAsync(
    ['run', file, '--data', data, '--report', reportFile, '--url', pathToFileURL(page).href],
    {},
  );
  assert.equal(result.exitCode, 0, result.stdout.join('\n') + result.stderr.join('\n'));
  assert.match(result.stdout.join('\n'), /Iteration 2\/2: UI Lead: passed/);
  const html = readFileSync(reportFile, 'utf8');
  assert.match(html, /OrgSaathi run report/);
  assert.match(html, /iteration 1/);
});
