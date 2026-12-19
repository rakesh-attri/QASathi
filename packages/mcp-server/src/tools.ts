import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateTestCase, type Step } from '@orgsaathi/core';
import { STEP_CATEGORIES, STEP_TYPES } from '@orgsaathi/palette';

/**
 * OrgSaathi MCP tools. Each tool is a plain async function over a
 * project directory, so the same code serves the stdio server and
 * tests. File access is confined to the project directory: a tool
 * argument can never read or run a file outside it.
 */

export interface McpServerOptions {
  /** Project directory containing *.testcase.json files. */
  projectDir: string;
  /**
   * Path to the built OrgSaathi CLI entry (apps/cli/dist/src/cli.js)
   * used by run_test. Defaults to ORGSAATHI_CLI_PATH, then the
   * monorepo-relative location.
   */
  cliPath?: string;
  env?: NodeJS.ProcessEnv;
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'release', '.orgsaathi-cache']);
const MAX_WALK_FILES = 5000;

async function walk(dir: string, out: string[] = []): Promise<string[]> {
  if (out.length >= MAX_WALK_FILES) return out;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (out.length >= MAX_WALK_FILES) break;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) await walk(full, out);
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

/** Resolve a tool-supplied path, refusing anything outside the project. */
export function resolveInProject(projectDir: string, candidate: string): string {
  if (!candidate?.trim()) throw new Error('A test file path is required.');
  const root = path.resolve(projectDir);
  const resolved = path.resolve(root, candidate);
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
    throw new Error(`Path is outside the project directory and cannot be accessed: ${candidate}`);
  }
  return resolved;
}

function countSteps(steps: Step[]): number {
  return steps.reduce(
    (n, step) => n + 1 + ('children' in step && step.children ? countSteps(step.children) : 0),
    0,
  );
}

export interface ProjectTest {
  /** Project-relative path, forward slashes. */
  path: string;
  name?: string;
  stepCount?: number;
  valid: boolean;
  errors: string[];
}

/** List every *.testcase.json in the project, validated. */
export async function listTests(options: McpServerOptions): Promise<ProjectTest[]> {
  const root = path.resolve(options.projectDir);
  if (!existsSync(root)) {
    throw new Error(`Project directory does not exist: ${root}. Start the server with --project <dir>.`);
  }
  const files = (await walk(root)).filter((f) => f.endsWith('.testcase.json')).sort();
  const tests: ProjectTest[] = [];
  for (const file of files) {
    const relative = path.relative(root, file).split(path.sep).join('/');
    try {
      const parsed: unknown = JSON.parse(await readFile(file, 'utf8'));
      const result = validateTestCase(parsed);
      tests.push({
        path: relative,
        ...(result.value ? { name: result.value.name, stepCount: countSteps(result.value.steps) } : {}),
        valid: result.valid,
        errors: result.errors,
      });
    } catch (error) {
      tests.push({
        path: relative,
        valid: false,
        errors: [`Not valid JSON: ${error instanceof Error ? error.message : String(error)}`],
      });
    }
  }
  return tests;
}

/** Validate one test file (project-relative path) or inline JSON. */
export async function validateTest(
  options: McpServerOptions,
  input: { path?: string; content?: string },
): Promise<{ valid: boolean; name?: string; stepCount?: number; errors: string[] }> {
  let raw: string;
  if (input.content !== undefined) {
    raw = input.content;
  } else if (input.path) {
    const file = resolveInProject(options.projectDir, input.path);
    try {
      raw = await readFile(file, 'utf8');
    } catch {
      throw new Error(`Test file not found in the project: ${input.path}`);
    }
  } else {
    throw new Error('validate_test needs either a project-relative "path" or inline "content".');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return { valid: false, errors: [`Not valid JSON: ${error instanceof Error ? error.message : String(error)}`] };
  }
  const result = validateTestCase(parsed);
  return {
    valid: result.valid,
    ...(result.value ? { name: result.value.name, stepCount: countSteps(result.value.steps) } : {}),
    errors: result.errors,
  };
}

/** Palette step catalogue, optionally filtered by category. */
export function listPaletteSteps(input: { category?: string } = {}): {
  categories: readonly string[];
  steps: Array<{
    id: string; label: string; category: string; description: string;
    status: string; hasChildren: boolean;
    parameters: Array<{ name: string; type: string; required: boolean; description: string }>;
  }>;
} {
  if (input.category && !STEP_CATEGORIES.includes(input.category as never)) {
    throw new Error(
      `Unknown step category "${input.category}". Categories: ${STEP_CATEGORIES.join(', ')}.`,
    );
  }
  return {
    categories: STEP_CATEGORIES,
    steps: STEP_TYPES
      .filter((step) => !input.category || step.category === input.category)
      .map((step) => ({
        id: step.id,
        label: step.label,
        category: step.category,
        description: step.description,
        status: step.status,
        hasChildren: step.hasChildren ?? false,
        parameters: step.parameters.map((p) => ({ ...p })),
      })),
  };
}

function defaultCliPath(options: McpServerOptions): string {
  if (options.cliPath) return options.cliPath;
  const env = options.env ?? process.env;
  if (env.ORGSAATHI_CLI_PATH) return env.ORGSAATHI_CLI_PATH;
  // packages/mcp-server/{src,dist} -> apps/cli/dist/src/cli.js
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '..', '..', '..', 'apps', 'cli', 'dist', 'src', 'cli.js');
}

export interface RunTestResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  dryRun: boolean;
}

/**
 * Run a test through the OrgSaathi CLI (the same entry CI uses), so
 * MCP runs behave exactly like terminal runs. Real runs need the
 * usual Salesforce environment variables in the server's environment;
 * dryRun only prints the plain-English step list.
 */
export async function runTest(
  options: McpServerOptions,
  input: { path: string; dryRun?: boolean; timeoutMs?: number },
): Promise<RunTestResult> {
  const file = resolveInProject(options.projectDir, input.path);
  if (!existsSync(file)) throw new Error(`Test file not found in the project: ${input.path}`);
  const cliPath = defaultCliPath(options);
  if (!existsSync(cliPath)) {
    throw new Error(
      `OrgSaathi CLI is not built (looked for ${cliPath}). ` +
        'Build it with "npm run build --workspace=@orgsaathi/cli", or set ORGSAATHI_CLI_PATH.',
    );
  }
  const args = [cliPath, 'run', file, ...(input.dryRun ? ['--dry-run'] : [])];
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: path.resolve(options.projectDir),
      env: options.env ?? process.env,
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error(`Test run timed out after ${input.timeoutMs ?? 600_000}ms and was stopped.`));
    }, input.timeoutMs ?? 600_000);
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
    child.on('error', (error) => { clearTimeout(timer); reject(error); });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolvePromise({ exitCode: code ?? 1, stdout, stderr, dryRun: input.dryRun ?? false });
    });
  });
}

export interface LastRunReport {
  path: string;
  modifiedAt: string;
  format: 'json' | 'html' | 'text';
  /** Parsed JSON when format is json; otherwise a text excerpt. */
  report: unknown;
  truncated: boolean;
}

const REPORT_PATTERN = /(^|\/)(latest|last[-_]?run|report)[^/]*\.(json|html|txt)$/i;

/**
 * Find the most recent run report in the project (reports/ folder or
 * any *report*.json/html file) and return its contents.
 */
export async function getLastRunReport(options: McpServerOptions): Promise<LastRunReport> {
  const root = path.resolve(options.projectDir);
  const files = (await walk(root)).filter((f) =>
    REPORT_PATTERN.test(path.relative(root, f).split(path.sep).join('/')),
  );
  if (files.length === 0) {
    throw new Error(
      'No run report found in this project yet. Run a test first ' +
        '(reports are picked up from a reports/ folder or *report*.json/html files).',
    );
  }
  const withTimes = await Promise.all(files.map(async (file) => ({
    file,
    mtime: (await stat(file)).mtimeMs,
  })));
  withTimes.sort((a, b) => b.mtime - a.mtime);
  const newest = withTimes[0]!;
  const content = await readFile(newest.file, 'utf8');
  const relative = path.relative(root, newest.file).split(path.sep).join('/');
  const modifiedAt = new Date(newest.mtime).toISOString();
  if (newest.file.endsWith('.json')) {
    try {
      return { path: relative, modifiedAt, format: 'json', report: JSON.parse(content) as unknown, truncated: false };
    } catch {
      // Fall through to text excerpt; a corrupt report is still evidence.
    }
  }
  const limit = 20_000;
  return {
    path: relative,
    modifiedAt,
    format: newest.file.endsWith('.html') ? 'html' : 'text',
    report: content.slice(0, limit),
    truncated: content.length > limit,
  };
}
