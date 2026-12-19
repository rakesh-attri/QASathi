import {
  getLastRunReport,
  listPaletteSteps,
  listTests,
  runTest,
  validateTest,
  type McpServerOptions,
} from './tools.js';

/**
 * Minimal Model Context Protocol server over stdio (newline-delimited
 * JSON-RPC 2.0). Implements initialize, ping, tools/list and
 * tools/call — everything an MCP client needs to discover and invoke
 * the OrgSaathi tools. No extra dependency; the transport is plain
 * stdin/stdout so any MCP client can spawn it.
 */

export const SERVER_INFO = { name: 'orgsaathi', version: '0.1.0' };
export const DEFAULT_PROTOCOL_VERSION = '2024-11-05';

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export const TOOL_DEFINITIONS: McpToolDefinition[] = [
  {
    name: 'list_tests',
    description: 'List every OrgSaathi test case (*.testcase.json) in the project, with name, step count, and validation status.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'validate_test',
    description: 'Validate one OrgSaathi test case by project-relative path, or validate inline JSON content. Returns readable errors.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Project-relative path, e.g. tests/create-lead.testcase.json' },
        content: { type: 'string', description: 'Inline test-case JSON to validate instead of a file' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'run_test',
    description: 'Run one OrgSaathi test through the CLI. Set dryRun to only print the plain-English steps. Real runs use the Salesforce environment variables of the server process.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Project-relative path of the test case' },
        dryRun: { type: 'boolean', description: 'Preview steps without executing (default false)' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_palette_steps',
    description: 'List the OrgSaathi step palette: every built-in step type with parameters, optionally filtered by category.',
    inputSchema: {
      type: 'object',
      properties: {
        category: { type: 'string', description: 'One of: Control, UI, Salesforce, Data, Assert, Utility' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_last_run_report',
    description: 'Return the most recent run report found in the project (reports/ folder or *report*.json/html), parsed when JSON.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
];

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

function result(id: JsonRpcRequest['id'], value: unknown): Record<string, unknown> {
  return { jsonrpc: '2.0', id: id ?? null, result: value };
}

function rpcError(id: JsonRpcRequest['id'], code: number, message: string): Record<string, unknown> {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

function toolResult(value: unknown, isError = false): Record<string, unknown> {
  return {
    content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
    ...(isError ? { isError: true } : {}),
  };
}

async function callTool(
  options: McpServerOptions,
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  switch (name) {
    case 'list_tests':
      return toolResult(await listTests(options));
    case 'validate_test':
      return toolResult(await validateTest(options, {
        ...(typeof args.path === 'string' ? { path: args.path } : {}),
        ...(typeof args.content === 'string' ? { content: args.content } : {}),
      }));
    case 'run_test': {
      if (typeof args.path !== 'string') throw new Error('run_test needs a "path" argument.');
      const run = await runTest(options, {
        path: args.path,
        ...(typeof args.dryRun === 'boolean' ? { dryRun: args.dryRun } : {}),
      });
      return toolResult(run, run.exitCode !== 0);
    }
    case 'list_palette_steps':
      return toolResult(listPaletteSteps({
        ...(typeof args.category === 'string' ? { category: args.category } : {}),
      }));
    case 'get_last_run_report':
      return toolResult(await getLastRunReport(options));
    default:
      throw new Error(
        `Unknown tool "${name}". Available tools: ${TOOL_DEFINITIONS.map((t) => t.name).join(', ')}.`,
      );
  }
}

/**
 * Handle one JSON-RPC message. Returns the response object, or null
 * for notifications (which must not be answered).
 */
export async function handleMessage(
  options: McpServerOptions,
  message: unknown,
): Promise<Record<string, unknown> | null> {
  if (!message || typeof message !== 'object') {
    return rpcError(null, -32600, 'Invalid request: expected a JSON-RPC object.');
  }
  const request = message as JsonRpcRequest;
  const isNotification = request.id === undefined;
  switch (request.method) {
    case 'initialize': {
      const requested = request.params?.protocolVersion;
      return result(request.id, {
        protocolVersion: typeof requested === 'string' ? requested : DEFAULT_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      });
    }
    case 'notifications/initialized':
    case 'notifications/cancelled':
      return null;
    case 'ping':
      return result(request.id, {});
    case 'tools/list':
      return result(request.id, { tools: TOOL_DEFINITIONS });
    case 'tools/call': {
      const name = request.params?.name;
      if (typeof name !== 'string') {
        return rpcError(request.id, -32602, 'tools/call needs a tool "name".');
      }
      const args = (request.params?.arguments ?? {}) as Record<string, unknown>;
      try {
        return result(request.id, await callTool(options, name, args));
      } catch (error) {
        // Tool failures are results with isError, per MCP convention,
        // so the client model can read and react to the message.
        return result(request.id, toolResult(
          error instanceof Error ? error.message : String(error), true,
        ));
      }
    }
    default:
      if (isNotification) return null;
      return rpcError(request.id, -32601, `Method not found: ${String(request.method)}`);
  }
}

/**
 * Serve newline-delimited JSON-RPC on stdin/stdout until stdin ends.
 * Diagnostics go to stderr only; stdout is the protocol channel.
 */
export async function serveStdio(
  options: McpServerOptions,
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
): Promise<void> {
  let buffer = '';
  const queue: Array<Promise<void>> = [];
  const processLine = async (line: string): Promise<void> => {
    if (!line.trim()) return;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      output.write(`${JSON.stringify(rpcError(null, -32700, 'Parse error: line is not valid JSON.'))}\n`);
      return;
    }
    const response = await handleMessage(options, message);
    if (response) output.write(`${JSON.stringify(response)}\n`);
  };
  await new Promise<void>((resolvePromise, reject) => {
    input.on('data', (chunk: Buffer | string) => {
      buffer += chunk.toString();
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        queue.push(processLine(line));
        newline = buffer.indexOf('\n');
      }
    });
    input.on('end', () => {
      if (buffer.trim()) queue.push(processLine(buffer));
      Promise.all(queue).then(() => resolvePromise(), reject);
    });
    input.on('error', reject);
  });
}
