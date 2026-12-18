#!/usr/bin/env node
/**
 * OrgSaathi command line.
 *
 *   orgsaathi validate <file>            Check a test file, readable errors.
 *   orgsaathi run <file> --dry-run       Print the plain-English step list.
 *
 * Exit codes: 0 success, 1 validation or file problem, 2 usage error.
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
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
        stderr: [
          'Running tests from the CLI is not available yet. Use --dry-run to preview the steps.',
        ],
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

const invokedDirectly =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  const result = runCli(process.argv.slice(2));
  for (const line of result.stdout) console.log(line);
  for (const line of result.stderr) console.error(line);
  process.exitCode = result.exitCode;
}
