import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Live client proof: spawn the real MCP server process and talk to it
 * the way an MCP client does — newline-delimited JSON-RPC 2.0 over
 * stdio. No MCP SDK is bundled with this repo, so the client here is
 * a minimal JSON-RPC client; the wire protocol is the real one
 * (initialize -> notifications/initialized -> tools/list -> tools/call).
 */

const packageDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

class McpStdioClient {
  private buffer = '';
  private nextId = 0;
  private readonly pending = new Map<
    number,
    { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }
  >();
  readonly stderrChunks: string[] = [];

  constructor(private readonly child: ChildProcessWithoutNullStreams) {
    child.stdout.on('data', (chunk: Buffer) => {
      this.buffer += chunk.toString('utf8');
      let newline = this.buffer.indexOf('\n');
      while (newline >= 0) {
        const line = this.buffer.slice(0, newline);
        this.buffer = this.buffer.slice(newline + 1);
        if (line.trim()) {
          const message = JSON.parse(line) as Record<string, unknown>;
          const waiter = this.pending.get(message.id as number);
          if (waiter) {
            this.pending.delete(message.id as number);
            waiter.resolve(message);
          }
        }
        newline = this.buffer.indexOf('\n');
      }
    });
    child.stderr.on('data', (chunk: Buffer) => this.stderrChunks.push(chunk.toString('utf8')));
    child.on('exit', (code) => {
      for (const waiter of this.pending.values()) {
        waiter.reject(new Error(`MCP server exited (code ${code}) before replying.`));
      }
      this.pending.clear();
    });
  }

  request(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>> {
    this.nextId += 1;
    const id = this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Timed out waiting for ${method} reply from MCP server.`)),
        30_000,
      );
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  notify(method: string): void {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method })}\n`);
  }
}

function toolText(response: Record<string, unknown>): string {
  const result = response.result as { content?: Array<{ text: string }> } | undefined;
  return result?.content?.[0]?.text ?? '';
}

test('live MCP client: spawn server, initialize, list tools, call tools', async () => {
  const project = await mkdtemp(path.join(tmpdir(), 'orgsaathi-mcp-live-'));
  await mkdir(path.join(project, 'tests'), { recursive: true });
  await writeFile(
    path.join(project, 'tests', 'create-lead.testcase.json'),
    JSON.stringify({
      formatVersion: 1,
      name: 'Create lead',
      connection: 'DemoEnv',
      steps: [
        { id: 's1', type: 'salesforce.connect', connection: 'DemoEnv' },
        { id: 's2', type: 'utility.comment', text: 'Proof step' },
      ],
    }),
  );

  const child = spawn(
    process.execPath,
    ['--import', 'tsx', path.join(packageDir, 'src', 'main.ts'), '--project', project],
    { cwd: packageDir, stdio: ['pipe', 'pipe', 'pipe'] },
  );
  const client = new McpStdioClient(child);
  try {
    const init = await client.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'orgsaathi-live-proof', version: '0.1.0' },
    });
    const initResult = init.result as {
      protocolVersion: string;
      serverInfo: { name: string; version: string };
      capabilities: { tools?: unknown };
    };
    assert.equal(initResult.protocolVersion, '2024-11-05');
    assert.equal(initResult.serverInfo.name, 'orgsaathi');
    assert.ok(initResult.capabilities.tools !== undefined);
    client.notify('notifications/initialized');

    const ping = await client.request('ping');
    assert.deepEqual(ping.result, {});

    const list = await client.request('tools/list');
    const tools = (list.result as { tools: Array<{ name: string; inputSchema: unknown }> }).tools;
    assert.deepEqual(
      tools.map((t) => t.name),
      ['list_tests', 'validate_test', 'run_test', 'list_palette_steps', 'get_last_run_report'],
    );
    assert.ok(tools.every((t) => t.inputSchema && typeof t.inputSchema === 'object'));

    const listed = JSON.parse(toolText(await client.request('tools/call', {
      name: 'list_tests',
      arguments: {},
    })));
    assert.equal(listed.length, 1);
    assert.equal(listed[0].name, 'Create lead');
    assert.equal(listed[0].valid, true);

    const validated = JSON.parse(toolText(await client.request('tools/call', {
      name: 'validate_test',
      arguments: { path: 'tests/create-lead.testcase.json' },
    })));
    assert.equal(validated.valid, true);

    const palette = JSON.parse(toolText(await client.request('tools/call', {
      name: 'list_palette_steps',
      arguments: { category: 'Assert' },
    })));
    assert.ok(palette.steps.length > 0);

    // Tool errors come back as isError results the client can read.
    const unknown = await client.request('tools/call', {
      name: 'delete_everything',
      arguments: {},
    });
    assert.equal((unknown.result as { isError?: boolean }).isError, true);
    assert.match(toolText(unknown), /Unknown tool/);

    // Unknown methods are JSON-RPC errors, not crashes.
    const badMethod = await client.request('resources/list');
    assert.equal((badMethod.error as { code: number }).code, -32601);
  } finally {
    child.stdin.end();
    await Promise.race([
      new Promise((resolve) => child.on('exit', resolve)),
      new Promise((resolve) => setTimeout(resolve, 5_000)),
    ]);
    if (child.exitCode === null) child.kill('SIGKILL');
  }
});
