import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { handleMessage, TOOL_DEFINITIONS } from '../src/index.js';

const validTest = {
  formatVersion: 1,
  name: 'Create lead',
  connection: 'DemoEnv',
  steps: [
    { id: 's1', type: 'salesforce.connect', connection: 'DemoEnv' },
    { id: 's2', type: 'utility.comment', text: 'Proof step' },
  ],
};

async function tempProject(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'orgsaathi-mcp-'));
  await mkdir(path.join(dir, 'tests'), { recursive: true });
  await writeFile(path.join(dir, 'tests', 'create-lead.testcase.json'), JSON.stringify(validTest));
  await writeFile(
    path.join(dir, 'tests', 'broken.testcase.json'),
    JSON.stringify({ formatVersion: 1, name: 'Broken', steps: [{ type: 'nope.nope' }] }),
  );
  await mkdir(path.join(dir, 'reports'), { recursive: true });
  await writeFile(
    path.join(dir, 'reports', 'latest-report.json'),
    JSON.stringify({ testName: 'Create lead', status: 'passed' }),
  );
  return dir;
}

function textOf(response: Record<string, unknown> | null): string {
  const result = response?.result as { content?: Array<{ text: string }> } | undefined;
  return result?.content?.[0]?.text ?? '';
}

test('initialize, ping, tools/list and unknown methods follow JSON-RPC', async () => {
  const options = { projectDir: await tempProject() };
  const init = await handleMessage(options, {
    jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' },
  });
  assert.equal((init?.result as { serverInfo: { name: string } }).serverInfo.name, 'orgsaathi');
  assert.equal(await handleMessage(options, { jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  const list = await handleMessage(options, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const tools = (list?.result as { tools: Array<{ name: string }> }).tools;
  assert.deepEqual(
    tools.map((t) => t.name),
    ['list_tests', 'validate_test', 'run_test', 'list_palette_steps', 'get_last_run_report'],
  );
  assert.equal(TOOL_DEFINITIONS.length, 5);
  const unknown = await handleMessage(options, { jsonrpc: '2.0', id: 3, method: 'nope' });
  assert.equal((unknown?.error as { code: number }).code, -32601);
});

test('list_tests and validate_test work against a temp project', async () => {
  const options = { projectDir: await tempProject() };
  const listed = JSON.parse(textOf(await handleMessage(options, {
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'list_tests', arguments: {} },
  })));
  assert.equal(listed.length, 2);
  const good = listed.find((t: { path: string }) => t.path.endsWith('create-lead.testcase.json'));
  assert.deepEqual(
    { name: good.name, valid: good.valid, steps: good.stepCount },
    { name: 'Create lead', valid: true, steps: 2 },
  );
  const bad = listed.find((t: { path: string }) => t.path.endsWith('broken.testcase.json'));
  assert.equal(bad.valid, false);
  assert.ok(bad.errors.length > 0);

  const validated = JSON.parse(textOf(await handleMessage(options, {
    jsonrpc: '2.0', id: 2, method: 'tools/call',
    params: { name: 'validate_test', arguments: { path: 'tests/create-lead.testcase.json' } },
  })));
  assert.equal(validated.valid, true);

  const inline = JSON.parse(textOf(await handleMessage(options, {
    jsonrpc: '2.0', id: 3, method: 'tools/call',
    params: { name: 'validate_test', arguments: { content: '{"formatVersion":1}' } },
  })));
  assert.equal(inline.valid, false);
  assert.ok(inline.errors.length > 0);
});

test('palette steps, last report, traversal guard and tool errors', async () => {
  const options = { projectDir: await tempProject() };
  const palette = JSON.parse(textOf(await handleMessage(options, {
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'list_palette_steps', arguments: { category: 'UI' } },
  })));
  assert.ok(palette.steps.length > 0);
  assert.ok(palette.steps.every((s: { category: string }) => s.category === 'UI'));

  const report = JSON.parse(textOf(await handleMessage(options, {
    jsonrpc: '2.0', id: 2, method: 'tools/call',
    params: { name: 'get_last_run_report', arguments: {} },
  })));
  assert.equal(report.format, 'json');
  assert.equal(report.report.status, 'passed');

  const escape = await handleMessage(options, {
    jsonrpc: '2.0', id: 3, method: 'tools/call',
    params: { name: 'validate_test', arguments: { path: '../outside.testcase.json' } },
  });
  assert.equal((escape?.result as { isError?: boolean }).isError, true);
  assert.match(textOf(escape), /outside the project/);

  const unknownTool = await handleMessage(options, {
    jsonrpc: '2.0', id: 4, method: 'tools/call',
    params: { name: 'delete_everything', arguments: {} },
  });
  assert.match(textOf(unknownTool), /Unknown tool/);
});

test('run_test dry-run goes through the CLI when it is built', async (t) => {
  const options = { projectDir: await tempProject() };
  const response = await handleMessage(options, {
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'run_test', arguments: { path: 'tests/create-lead.testcase.json', dryRun: true } },
  });
  const text = textOf(response);
  if (text.includes('CLI is not built')) {
    t.skip('CLI dist not built in this checkout; run_test reports that readably.');
    return;
  }
  const run = JSON.parse(text);
  assert.equal(run.exitCode, 0, run.stderr);
  assert.equal(run.dryRun, true);
  assert.match(run.stdout, /Create lead|connect|Proof/i);
});
