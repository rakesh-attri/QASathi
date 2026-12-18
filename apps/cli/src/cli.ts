#!/usr/bin/env node
/**
 * OrgSaathi command line.
 *
 *   orgsaathi validate <file>            Check a test file, readable errors.
 *   orgsaathi run <file> --dry-run       Print the plain-English step list.
 *
 * Exit codes: 0 success, 1 validation or file problem, 2 usage error.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseCsv, parseXlsx, reportToHtmlWithVideo, runTestCase, type RunReport } from '@orgsaathi/runner';
import { TestManagementService } from '@orgsaathi/test-management';
import { JsonFileStore } from '@orgsaathi/test-management/node';
import { PlaywrightUiDriver, SalesforceApiDriver } from '@orgsaathi/playwright-driver';
import { SalesforceRestClient } from '@orgsaathi/salesforce';
import {
  stepWording,
  validateTestCase,
  type Step,
  type TestCase,
} from '@orgsaathi/core';

export interface CliResult {
  exitCode: number;
  stdout: string[];
  stderr: string[];
}

const USAGE = [
  'OrgSaathi CLI',
  '',
  'Usage:',
  '  orgsaathi validate <file>          Validate a test case file',
  '  orgsaathi run <file> --dry-run     Print the steps without running them',
  '  orgsaathi run <file> [--data rows.csv|rows.xlsx] [--report report.html] [--url <url>] [--video <dir>]',
  '  orgsaathi cycle due --state <tm.json>   Create cycles for due schedules',
  '  orgsaathi cycle run --state <tm.json> --cycle <id> [--project <dir>]',
  '                                     Run a cycle\'s tests and link results back',
  '  orgsaathi dashboard export --state <tm.json> [--out dashboard.csv]',
  '                                     Run the test; --video records a WebM video of the run into <dir>',
  '                                     (Salesforce env: ORGSAATHI_INSTANCE_URL, ORGSAATHI_ACCESS_TOKEN)',
];

function loadTestCase(file: string): { testCase?: TestCase; errors: string[] } {
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch {
    return { errors: [`Could not read file: ${file}`] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { errors: [`${file} is not valid JSON: ${detail}`] };
  }
  const result = validateTestCase(parsed);
  if (!result.valid || !result.value) {
    return { errors: result.errors };
  }
  return { testCase: result.value, errors: [] };
}

function countSteps(steps: Step[]): number {
  return steps.reduce(
    (n, step) =>
      n + 1 + ('children' in step && step.children ? countSteps(step.children) : 0),
    0,
  );
}

function printSteps(steps: Step[], depth: number, lines: string[]): void {
  for (const step of steps) {
    lines.push(`${'  '.repeat(depth)}- ${stepWording(step)}`);
    if ('children' in step && step.children) {
      printSteps(step.children, depth + 1, lines);
    }
  }
}

export function runCli(args: string[]): CliResult {
  const [command, file, ...rest] = args;

  if (command === 'validate' && file && rest.length === 0) {
    const { testCase, errors } = loadTestCase(file);
    if (!testCase) {
      return {
        exitCode: 1,
        stdout: [],
        stderr: [`${file} is not a valid test case:`, ...errors.map((e) => `  - ${e}`)],
      };
    }
    return {
      exitCode: 0,
      stdout: [
        `${file} is valid: "${testCase.name}" with ${countSteps(testCase.steps)} steps.`,
      ],
      stderr: [],
    };
  }

  if (command === 'run' && file) {
    if (!rest.includes('--dry-run')) {
      return {
        exitCode: 2,
        stdout: [],
        stderr: ['Use runCliAsync for real runs, or --dry-run to preview the steps.'],
      };
    }
    const { testCase, errors } = loadTestCase(file);
    if (!testCase) {
      return {
        exitCode: 1,
        stdout: [],
        stderr: [`${file} is not a valid test case:`, ...errors.map((e) => `  - ${e}`)],
      };
    }
    const lines = [
      `Dry run: ${testCase.name}`,
      ...(testCase.connection ? [`Connection: ${testCase.connection}`] : []),
      '',
    ];
    printSteps(testCase.steps, 0, lines);
    lines.push('', `${countSteps(testCase.steps)} steps. Nothing was run.`);
    return { exitCode: 0, stdout: lines, stderr: [] };
  }

  return { exitCode: 2, stdout: [], stderr: USAGE };
}

function flagValue(args: string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}

export interface RunFlags {
  data?: string;
  report?: string;
  url?: string;
  screenshots?: string;
  /** Directory to record the run video (WebM) into, from --video <dir>. */
  videoDir?: string;
}

/** Parse `orgsaathi run` flags. Exported for tests. */
export function parseRunFlags(args: string[]): RunFlags {
  return {
    data: flagValue(args, '--data'),
    report: flagValue(args, '--report'),
    url: flagValue(args, '--url'),
    screenshots: flagValue(args, '--screenshots'),
    videoDir: flagValue(args, '--video'),
  };
}

function needsSalesforce(testCase: TestCase): boolean {
  const walk = (steps: Step[]): boolean =>
    steps.some(
      (step) =>
        step.type.startsWith('api.') ||
        step.type === 'salesforce.connect' ||
        ('children' in step && step.children ? walk(step.children) : false),
    );
  return walk(testCase.steps);
}

/**
 * Real execution: Playwright UI driver plus Salesforce API driver.
 * Salesforce credentials come from ORGSAATHI_INSTANCE_URL and
 * ORGSAATHI_ACCESS_TOKEN and are never printed.
 */
export async function runCliAsync(
  args: string[],
  env: Record<string, string | undefined> = process.env,
): Promise<CliResult> {
  const [command, file, ...rest] = args;
  if (command === 'cycle' || command === 'dashboard') {
    return runTestManagementCli(args, env);
  }
  if (command !== 'run' || !file || rest.includes('--dry-run')) {
    return runCli(args);
  }
  const { testCase, errors } = loadTestCase(file);
  if (!testCase) {
    return { exitCode: 1, stdout: [], stderr: [`${file} is not a valid test case:`, ...errors.map((e) => `  - ${e}`)] };
  }
  const instanceUrl = env.ORGSAATHI_INSTANCE_URL;
  const accessToken = env.ORGSAATHI_ACCESS_TOKEN;
  if (needsSalesforce(testCase) && (!instanceUrl || !accessToken)) {
    return {
      exitCode: 2, stdout: [],
      stderr: ['This test needs a Salesforce connection. Set ORGSAATHI_INSTANCE_URL and ORGSAATHI_ACCESS_TOKEN, then run again.'],
    };
  }
  const testDir = dirname(resolve(file));
  const readLocal = (path: string): string => {
    const candidates = [resolve(testDir, path), resolve(path)];
    for (const candidate of candidates) {
      if (existsSync(candidate)) return readFileSync(candidate, 'utf8');
    }
    throw new Error(`Could not read file: ${path}`);
  };

  const readLocalBinary = (path: string): Buffer => {
    const candidates = [resolve(testDir, path), resolve(path)];
    for (const candidate of candidates) {
      if (existsSync(candidate)) return readFileSync(candidate);
    }
    throw new Error(`Could not read file: ${path}`);
  };

  const flags = parseRunFlags(rest);
  let iterations: Array<Record<string, string>> = [{}];
  const dataFile = flags.data;
  if (dataFile) {
    try {
      iterations = /\.xlsx$/i.test(dataFile)
        ? parseXlsx(readLocalBinary(dataFile))
        : parseCsv(readLocal(dataFile));
    } catch (error) {
      return { exitCode: 1, stdout: [], stderr: [error instanceof Error ? error.message : String(error)] };
    }
    if (iterations.length === 0) {
      return { exitCode: 1, stdout: [], stderr: [`Data file ${dataFile} has no data rows.`] };
    }
  }

  const url = flags.url ?? env.ORGSAATHI_BASE_URL;
  const videoWarnings: string[] = [];
  const ui = new PlaywrightUiDriver({
    baseUrl: instanceUrl ?? url,
    screenUrlTemplate: url ? () => url : undefined,
    screenshotDir: flags.screenshots ?? 'orgsaathi-screenshots',
    recordVideoDir: flags.videoDir ? resolve(flags.videoDir) : undefined,
    onWarning: (message) => videoWarnings.push(message),
  });
  // Message/label assertions read the live page text through the driver page.
  const uiWithPage = ui as typeof ui & {
    readMessage?: () => Promise<string>;
    readLabel?: (step: { field?: string }) => Promise<string>;
  };
  uiWithPage.readMessage = async () => ui.page.locator('body').innerText();
  uiWithPage.readLabel = async (step) => {
    const labels = await ui.page.locator('label').allInnerTexts();
    const wanted = (step.field ?? '').toLowerCase();
    return labels.find((l) => l.toLowerCase().includes(wanted))?.trim() ?? '';
  };
  const api = instanceUrl && accessToken
    ? new SalesforceApiDriver(new SalesforceRestClient({ instanceUrl, accessToken }))
    : {
        async create(): Promise<never> { throw new Error('No Salesforce connection configured.'); },
        async update(): Promise<never> { throw new Error('No Salesforce connection configured.'); },
        async delete(): Promise<never> { throw new Error('No Salesforce connection configured.'); },
        async soql(): Promise<never> { throw new Error('No Salesforce connection configured.'); },
      };

  const stdout: string[] = [];
  const reports: RunReport[] = [];
  try {
    for (let i = 0; i < iterations.length; i++) {
      const report = await runTestCase(
        testCase as never,
        { ui, api },
        {
          initialVariables: iterations[i],
          readFile: readLocal,
          readBinaryFile: readLocalBinary,
          loadTest: (name) => {
            const candidates = [join(testDir, name), join(testDir, `${name}.testcase.json`), resolve(name)];
            for (const candidate of candidates) {
              if (existsSync(candidate)) {
                const loaded = loadTestCase(candidate);
                if (loaded.testCase) return loaded.testCase as never;
                throw new Error(`Callable test ${candidate} is invalid: ${loaded.errors.join('; ')}`);
              }
            }
            throw new Error(`Callable test "${name}" was not found next to ${file}.`);
          },
        },
      );
      reports.push(report);
      const label = iterations.length > 1 ? `Iteration ${i + 1}/${iterations.length}: ` : '';
      stdout.push(`${label}${report.testName}: ${report.status} (${report.summary.passed} passed, ${report.summary.failed} failed, ${report.summary.skipped} skipped)`);
      for (const r of report.results.filter((x) => x.status === 'failed')) {
        stdout.push(`  FAILED ${r.path} ${r.label}${r.explanation ? ` — ${r.explanation}` : ''}`);
      }
    }
  } catch (error) {
    await ui.close().catch(() => undefined);
    return { exitCode: 1, stdout, stderr: [error instanceof Error ? error.message : String(error)] };
  }
  // Closing finalises the recorded video; its path is known afterwards.
  await ui.close().catch(() => undefined);
  for (const warning of videoWarnings) stdout.push(`Warning: ${warning}`);
  if (ui.videoPath) stdout.push(`Run video written to ${ui.videoPath}`);

  const reportFile = flags.report;
  if (reportFile) {
    const videoPath = ui.videoPath
      ? relative(dirname(resolve(reportFile)), ui.videoPath)
      : undefined;
    writeFileSync(reportFile, reportToHtmlWithVideo(reports, { videoPath }));
    stdout.push(`Report written to ${reportFile}`);
  }
  const failed = reports.some((r) => r.status === 'failed');
  return { exitCode: failed ? 1 : 0, stdout, stderr: [] };
}

/**
 * Test Management commands over a JSON state file (the same file the
 * desktop app persists):
 *   cycle due        create cycles for due schedules
 *   cycle run        execute a cycle's tests via the runner and
 *                    auto-link each result into its cycle item
 *   dashboard export write the dashboard as CSV
 */
export async function runTestManagementCli(
  args: string[],
  env: Record<string, string | undefined> = process.env,
): Promise<CliResult> {
  const [group, action, ...rest] = args;
  const stateFile = flagValue(rest, '--state');
  if (!stateFile) {
    return { exitCode: 2, stdout: [], stderr: ['Pass --state <tm.json>, the Test Management state file.', ...USAGE] };
  }
  let service: TestManagementService;
  try {
    service = await TestManagementService.open(new JsonFileStore(resolve(stateFile)));
  } catch (error) {
    return { exitCode: 1, stdout: [], stderr: [error instanceof Error ? error.message : String(error)] };
  }

  if (group === 'cycle' && action === 'due') {
    const created = service.runDueSchedules();
    await service.persist();
    return {
      exitCode: 0,
      stdout: created.length
        ? created.map((c) => `Created cycle "${c.name}" (${c.id}) with ${service.itemsForCycle(c.id).length} item(s).`)
        : ['No schedules are due.'],
      stderr: [],
    };
  }

  if (group === 'dashboard' && action === 'export') {
    const csv = service.dashboardCsv(flagValue(rest, '--plan'));
    const out = flagValue(rest, '--out');
    if (out) {
      writeFileSync(out, csv);
      return { exitCode: 0, stdout: [`Dashboard written to ${out}`], stderr: [] };
    }
    return { exitCode: 0, stdout: csv.trimEnd().split('\n'), stderr: [] };
  }

  if (group === 'cycle' && action === 'run') {
    const cycleId = flagValue(rest, '--cycle');
    if (!cycleId) {
      return { exitCode: 2, stdout: [], stderr: ['Pass --cycle <id> to choose the cycle to run.'] };
    }
    const cycle = service.state.cycles.find((c) => c.id === cycleId);
    if (!cycle) return { exitCode: 1, stdout: [], stderr: [`Cycle not found: ${cycleId}`] };
    const projectDir = resolve(flagValue(rest, '--project') ?? dirname(resolve(stateFile)));
    const stdout: string[] = [`Running cycle "${cycle.name}" (${service.itemsForCycle(cycleId).length} item(s))`];
    let anyFailed = false;
    for (const item of service.itemsForCycle(cycleId)) {
      const suite = service.state.suites.find((x) => x.id === item.suiteId);
      const ref = suite?.tests.find((t) => t.testId === item.testId);
      if (!ref?.path) {
        service.recordRunForTest({
          cycleId, testId: item.testId, status: 'blocked',
          message: 'No test file path is recorded for this item.',
        });
        stdout.push(`  BLOCKED ${item.testName}: no test file path recorded`);
        anyFailed = true;
        continue;
      }
      const startedAt = new Date().toISOString();
      const started = Date.now();
      const result = await runCliAsync(['run', join(projectDir, ref.path)], env);
      const status = result.exitCode === 0 ? 'passed' : result.exitCode === 2 ? 'blocked' : 'failed';
      if (status !== 'passed') anyFailed = true;
      service.recordRunForTest({
        cycleId, testId: item.testId, status, startedAt,
        durationMs: Date.now() - started,
        message: [...result.stdout, ...result.stderr].join('\n').slice(0, 2000),
      });
      stdout.push(`  ${status.toUpperCase()} ${item.testName}`);
    }
    await service.persist();
    const progress = service.dashboard(cycle.planId).cycles.find((c) => c.cycleId === cycleId);
    if (progress) {
      stdout.push(`Cycle progress: ${progress.executed}/${progress.total} executed, ${progress.passed} passed, ${progress.failed} failed, ${progress.blocked} blocked.`);
    }
    return { exitCode: anyFailed ? 1 : 0, stdout, stderr: [] };
  }

  return { exitCode: 2, stdout: [], stderr: USAGE };
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  const result = await runCliAsync(process.argv.slice(2));
  for (const line of result.stdout) console.log(line);
  for (const line of result.stderr) console.error(line);
  process.exitCode = result.exitCode;
}
