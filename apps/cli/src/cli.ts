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
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseCsv, reportToHtml, runTestCase, type RunReport } from '@orgsaathi/runner';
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
  '  orgsaathi run <file> [--data rows.csv] [--report report.html] [--url <url>]',
  '                                     Run the test (Salesforce env: ORGSAATHI_INSTANCE_URL, ORGSAATHI_ACCESS_TOKEN)',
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

  let iterations: Array<Record<string, string>> = [{}];
  const dataFile = flagValue(rest, '--data');
  if (dataFile) {
    try {
      iterations = parseCsv(readLocal(dataFile));
    } catch (error) {
      return { exitCode: 1, stdout: [], stderr: [error instanceof Error ? error.message : String(error)] };
    }
    if (iterations.length === 0) {
      return { exitCode: 1, stdout: [], stderr: [`Data file ${dataFile} has no data rows.`] };
    }
  }

  const url = flagValue(rest, '--url') ?? env.ORGSAATHI_BASE_URL;
  const ui = new PlaywrightUiDriver({
    baseUrl: instanceUrl ?? url,
    screenUrlTemplate: url ? () => url : undefined,
    screenshotDir: flagValue(rest, '--screenshots') ?? 'orgsaathi-screenshots',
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
    return { exitCode: 1, stdout, stderr: [error instanceof Error ? error.message : String(error)] };
  } finally {
    await ui.close().catch(() => undefined);
  }

  const reportFile = flagValue(rest, '--report');
  if (reportFile) {
    writeFileSync(reportFile, reportToHtml(reports));
    stdout.push(`Report written to ${reportFile}`);
  }
  const failed = reports.some((r) => r.status === 'failed');
  return { exitCode: failed ? 1 : 0, stdout, stderr: [] };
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
