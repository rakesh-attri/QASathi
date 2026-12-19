#!/usr/bin/env node
/**
 * OrgSaathi command line.
 *
 *   orgsaathi validate <file>            Check a test file, readable errors.
 *   orgsaathi run <file> --dry-run       Print the plain-English step list.
 *
 * Exit codes: 0 success (all tests passed), 1 test failure, validation
 * or file problem, 2 usage or configuration error (including missing
 * or rejected Salesforce auth settings).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  cleanupTestData,
  createSalesforceApiDriver,
  createTestData,
  parseCsv,
  parseXlsx,
  readSqliteRows,
  reportToHtmlWithVideo,
  reportToJUnitXml,
  reportToPdf,
  runTestCase,
  type RunReport,
} from '@orgsaathi/runner';
import { TestManagementService } from '@orgsaathi/test-management';
import { JsonFileStore } from '@orgsaathi/test-management/node';
import {
  PlaywrightUiDriver,
  type BrowserChannel,
  type BrowserEngine,
} from '@orgsaathi/playwright-driver';
import {
  exchangeJwtBearer,
  jwtOptionsFromEnv,
  SalesforceRestClient,
} from '@orgsaathi/salesforce';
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
  '  orgsaathi run <file> [--data rows.csv|rows.xlsx|rows.db] [--data-table <t>|--data-query <sql>]',
  '                       [--report report.html|report.pdf|--report junit[=<file>]|--report pdf[=<file>]|--junit <file>]',
  '                       [--mode run|builder] [--screenshot-each-step]',
  '                       [--auth token|jwt] [--url <url>] [--video <dir>] [--screenshots <dir>]',
  '  orgsaathi data generate --object Lead --count 50 --tag <tag> [--seed 42] [--dry-run] [--auth jwt]',
  '  orgsaathi data cleanup --tag <tag> [--object Lead] [--dry-run] [--auth jwt]',
  '  orgsaathi cycle due --state <tm.json>   Create cycles for due schedules',
  '  orgsaathi cycle run --state <tm.json> --cycle <id> [--project <dir>] [--auth jwt]',
  '                                     Run a cycle\'s tests and link results back',
  '  orgsaathi dashboard export --state <tm.json> [--out dashboard.csv]',
  '',
  'Salesforce auth (never printed):',
  '  --auth token (default)  ORGSAATHI_INSTANCE_URL + ORGSAATHI_ACCESS_TOKEN',
  '  --auth jwt              ORGSAATHI_JWT_CLIENT_ID + ORGSAATHI_JWT_USERNAME +',
  '                          ORGSAATHI_JWT_PRIVATE_KEY_PATH (+ optional ORGSAATHI_LOGIN_URL)',
  '',
  'Exit codes: 0 success, 1 test failure / validation / file problem,',
  '            2 usage or configuration error (including auth setup).',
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
      ...(testCase.setupTest ? [`Setup test: ${testCase.setupTest} (runs first)`] : []),
      ...(testCase.teardownTest
        ? [`Teardown test: ${testCase.teardownTest} (always runs last)`]
        : []),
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
  /** Salesforce auth mode from --auth: 'token' (default) or 'jwt'. */
  auth?: string;
  /** JUnit XML report path from --junit <file>. */
  junit?: string;
  /** Report format override from --report-format html|junit|pdf. */
  reportFormat?: string;
  /** Run mode from --mode run|builder (debug needs the Studio session). */
  mode?: string;
  /** Capture a screenshot after every step, from --screenshot-each-step. */
  screenshotEachStep?: boolean;
  /** SQLite table for --data <file>.db, from --data-table. */
  dataTable?: string;
  /** SQLite SELECT for --data <file>.db, from --data-query. */
  dataQuery?: string;
}

/** Parse `orgsaathi run` flags. Exported for tests. */
export function parseRunFlags(args: string[]): RunFlags {
  return {
    data: flagValue(args, '--data'),
    report: flagValue(args, '--report'),
    url: flagValue(args, '--url'),
    screenshots: flagValue(args, '--screenshots'),
    videoDir: flagValue(args, '--video'),
    auth: flagValue(args, '--auth'),
    junit: flagValue(args, '--junit'),
    reportFormat: flagValue(args, '--report-format'),
    mode: flagValue(args, '--mode'),
    screenshotEachStep: args.includes('--screenshot-each-step') ? true : undefined,
    dataTable: flagValue(args, '--data-table'),
    dataQuery: flagValue(args, '--data-query'),
  };
}

export interface CliDeps {
  /** Injectable fetch for the JWT token exchange (tests). */
  fetch?: typeof fetch;
  /** Injectable private-key file reader for JWT auth (tests). */
  readKeyFile?: (path: string) => string;
}

export type SalesforceAuth =
  | { instanceUrl: string; accessToken: string }
  | { error: string };

/**
 * Resolve Salesforce credentials for a run. Token mode reads
 * ORGSAATHI_INSTANCE_URL / ORGSAATHI_ACCESS_TOKEN; JWT mode exchanges a
 * signed assertion (see @orgsaathi/salesforce jwtOptionsFromEnv).
 * Error messages name variables, never values.
 */
export async function resolveSalesforceAuth(
  env: Record<string, string | undefined>,
  auth: string | undefined,
  deps: CliDeps = {},
): Promise<SalesforceAuth> {
  if (auth !== undefined && auth !== 'token' && auth !== 'jwt') {
    return {
      error: `Unknown --auth "${auth}". Use --auth token (ORGSAATHI_INSTANCE_URL + ORGSAATHI_ACCESS_TOKEN) or --auth jwt (connected-app JWT bearer, for CI).`,
    };
  }
  if (auth === 'jwt') {
    try {
      const options = jwtOptionsFromEnv(env, deps.readKeyFile);
      const tokens = await exchangeJwtBearer({ ...options, fetch: deps.fetch });
      return { instanceUrl: tokens.instanceUrl, accessToken: tokens.accessToken };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  }
  const instanceUrl = env.ORGSAATHI_INSTANCE_URL;
  const accessToken = env.ORGSAATHI_ACCESS_TOKEN;
  if (!instanceUrl || !accessToken) {
    const missing = [
      ...(!instanceUrl ? ['ORGSAATHI_INSTANCE_URL'] : []),
      ...(!accessToken ? ['ORGSAATHI_ACCESS_TOKEN'] : []),
    ];
    return {
      error:
        `This needs a Salesforce connection. Set ${missing.join(' and ')}, ` +
        'or use --auth jwt with ORGSAATHI_JWT_CLIENT_ID, ORGSAATHI_JWT_USERNAME and ORGSAATHI_JWT_PRIVATE_KEY_PATH.',
    };
  }
  return { instanceUrl, accessToken };
}

export interface ReportTarget {
  format: 'html' | 'junit' | 'pdf';
  path: string;
}

/**
 * Work out where the report goes:
 *   --report report.html        HTML report
 *   --report report.pdf         PDF report
 *   --report junit              JUnit XML to orgsaathi-results.xml
 *   --report junit=<file>       JUnit XML to <file> (junit:<file> too)
 *   --report pdf                PDF report to orgsaathi-report.pdf
 *   --report pdf=<file>         PDF report to <file> (pdf:<file> too)
 *   --junit <file>              JUnit XML to <file>
 *   --report <file> --report-format junit|pdf
 */
export function resolveReportTarget(
  flags: RunFlags,
): ReportTarget | { error: string } | undefined {
  if (
    flags.reportFormat !== undefined &&
    flags.reportFormat !== 'html' &&
    flags.reportFormat !== 'junit' &&
    flags.reportFormat !== 'pdf'
  ) {
    return { error: `Unknown --report-format "${flags.reportFormat}". Use html, junit, or pdf.` };
  }
  if (flags.junit && !flags.report) return { format: 'junit', path: flags.junit };
  if (!flags.report) return undefined;
  if (flags.report === 'junit') {
    return { format: 'junit', path: 'orgsaathi-results.xml' };
  }
  const junitMatch = /^junit[=:](.+)$/.exec(flags.report);
  if (junitMatch) return { format: 'junit', path: junitMatch[1] };
  if (flags.report === 'pdf') {
    return { format: 'pdf', path: 'orgsaathi-report.pdf' };
  }
  const pdfMatch = /^pdf[=:](.+)$/.exec(flags.report);
  if (pdfMatch) return { format: 'pdf', path: pdfMatch[1] };
  if (flags.reportFormat === 'junit' || flags.reportFormat === 'pdf') {
    return { format: flags.reportFormat, path: flags.report };
  }
  return { format: /\.pdf$/i.test(flags.report) ? 'pdf' : 'html', path: flags.report };
}

/**
 * All report targets for a run. `--junit <file>` and
 * `--report <file>.html` together write both formats from one run,
 * which is what CI pipelines want (JUnit for the test-results view,
 * HTML for humans).
 */
export function resolveReportTargets(
  flags: RunFlags,
): ReportTarget[] | { error: string } {
  const primary = resolveReportTarget(flags);
  if (primary && 'error' in primary) return primary;
  const targets: ReportTarget[] = [];
  if (flags.junit) targets.push({ format: 'junit', path: flags.junit });
  if (primary && !(flags.junit && primary.format === 'junit' && primary.path === flags.junit)) {
    targets.push(primary);
  }
  return targets;
}

function stepsNeedSalesforce(steps: Step[]): boolean {
  return steps.some(
    (step) =>
      // api.httpCheck checks an external API, not Salesforce.
      (step.type.startsWith('api.') && step.type !== 'api.httpCheck') ||
      step.type.startsWith('salesforce.') ||
      ('children' in step && step.children ? stepsNeedSalesforce(step.children) : false) ||
      ('elseChildren' in step && step.elseChildren
        ? stepsNeedSalesforce(step.elseChildren)
        : false) ||
      ('catchChildren' in step && step.catchChildren
        ? stepsNeedSalesforce(step.catchChildren)
        : false),
  );
}

/** Linked test references (setup, teardown, Call Test steps) in a test. */
function linkedTestNames(testCase: TestCase): string[] {
  const names: string[] = [];
  if (testCase.setupTest) names.push(testCase.setupTest);
  if (testCase.teardownTest) names.push(testCase.teardownTest);
  const walk = (steps: Step[]): void => {
    for (const step of steps) {
      if (step.type === 'test.call') names.push(step.test);
      if ('children' in step && step.children) walk(step.children);
      if ('elseChildren' in step && step.elseChildren) walk(step.elseChildren);
      if ('catchChildren' in step && step.catchChildren) walk(step.catchChildren);
    }
  };
  walk(testCase.steps);
  return names;
}

/**
 * Load a linked test (setup, teardown, or Call Test) by name or path,
 * resolved next to the main test file. Throws a plain-language error
 * naming where it looked.
 */
function loadLinkedTest(testDir: string, mainFile: string, name: string): TestCase {
  const candidates = [
    join(testDir, name),
    join(testDir, `${name}.testcase.json`),
    resolve(name),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      const loaded = loadTestCase(candidate);
      if (loaded.testCase) return loaded.testCase;
      throw new Error(`Linked test ${candidate} is invalid: ${loaded.errors.join('; ')}`);
    }
  }
  throw new Error(
    `Linked test "${name}" was not found next to ${mainFile}. ` +
      `Looked for ${name} and ${name}.testcase.json in ${testDir}.`,
  );
}

/**
 * Whether a run needs Salesforce credentials, including API steps in
 * setup, teardown, and called tests. Linked tests that cannot load
 * are ignored here; the Runner reports them clearly at run time.
 */
function needsSalesforce(testCase: TestCase, testDir: string, mainFile: string): boolean {
  const seen = new Set<string>();
  const visit = (current: TestCase): boolean => {
    if (stepsNeedSalesforce(current.steps)) return true;
    for (const name of linkedTestNames(current)) {
      if (seen.has(name)) continue;
      seen.add(name);
      try {
        if (visit(loadLinkedTest(testDir, mainFile, name))) return true;
      } catch {
        // The Runner surfaces the load failure with setup/teardown context.
      }
    }
    return false;
  };
  return visit(testCase);
}

/**
 * Real execution: Playwright UI driver plus Salesforce API driver.
 * Salesforce credentials come from the environment (--auth token or
 * --auth jwt) and are never printed.
 */
export async function runCliAsync(
  args: string[],
  env: Record<string, string | undefined> = process.env,
  deps: CliDeps = {},
): Promise<CliResult> {
  const [command, file, ...rest] = args;
  if (command === 'cycle' || command === 'dashboard') {
    return runTestManagementCli(args, env, deps);
  }
  if (command === 'data') {
    return runDataCli(args, env, deps);
  }
  if (command !== 'run' || !file || rest.includes('--dry-run')) {
    return runCli(args);
  }
  const { testCase, errors } = loadTestCase(file);
  if (!testCase) {
    return { exitCode: 1, stdout: [], stderr: [`${file} is not a valid test case:`, ...errors.map((e) => `  - ${e}`)] };
  }
  const flags = parseRunFlags(rest);
  if (flags.mode !== undefined && flags.mode !== 'run' && flags.mode !== 'builder') {
    return {
      exitCode: 2,
      stdout: [],
      stderr: [
        flags.mode === 'debug'
          ? 'Debug mode pauses before each step and needs the interactive Studio session; the CLI cannot drive stepping. Use --mode run or --mode builder here.'
          : `Unknown --mode "${flags.mode}". Use --mode run or --mode builder.`,
      ],
    };
  }
  const reportTargets = resolveReportTargets(flags);
  if ('error' in reportTargets) {
    return { exitCode: 2, stdout: [], stderr: [reportTargets.error] };
  }
  // Authenticate when the test needs Salesforce, or when JWT was asked
  // for explicitly (CI wants bad credentials to fail fast). Token env
  // vars, when present, are still honoured for UI-only tests.
  let instanceUrl: string | undefined;
  let accessToken: string | undefined;
  if (needsSalesforce(testCase, dirname(resolve(file)), file) || flags.auth !== undefined) {
    const auth = await resolveSalesforceAuth(env, flags.auth, deps);
    if ('error' in auth) {
      return { exitCode: 2, stdout: [], stderr: [auth.error] };
    }
    instanceUrl = auth.instanceUrl;
    accessToken = auth.accessToken;
  } else {
    instanceUrl = env.ORGSAATHI_INSTANCE_URL;
    accessToken = env.ORGSAATHI_ACCESS_TOKEN;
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

  let iterations: Array<Record<string, string>> = [{}];
  const dataFile = flags.data;
  if (dataFile) {
    try {
      if (/\.(db|sqlite|sqlite3)$/i.test(dataFile)) {
        const candidates = [resolve(testDir, dataFile), resolve(dataFile)];
        const sqlitePath = candidates.find((c) => existsSync(c)) ?? candidates[0];
        iterations = await readSqliteRows(sqlitePath, {
          table: flags.dataTable,
          query: flags.dataQuery,
        });
      } else {
        iterations = /\.xlsx$/i.test(dataFile)
          ? parseXlsx(readLocalBinary(dataFile))
          : parseCsv(readLocal(dataFile));
      }
    } catch (error) {
      return { exitCode: 1, stdout: [], stderr: [error instanceof Error ? error.message : String(error)] };
    }
    if (iterations.length === 0) {
      return { exitCode: 1, stdout: [], stderr: [`Data file ${dataFile} has no data rows.`] };
    }
  }

  const url = flags.url ?? env.ORGSAATHI_BASE_URL;
  const videoWarnings: string[] = [];
  let ui: PlaywrightUiDriver;
  try {
    ui = new PlaywrightUiDriver({
      baseUrl: instanceUrl ?? url,
      screenUrlTemplate: url ? () => url : undefined,
      screenshotDir: flags.screenshots ?? 'orgsaathi-screenshots',
      recordVideoDir: flags.videoDir ? resolve(flags.videoDir) : undefined,
      onWarning: (message) => videoWarnings.push(message),
      // Explicit env passed to the CLI wins; otherwise the driver
      // reads ORGSAATHI_BROWSER / ORGSAATHI_BROWSER_CHANNEL itself.
      // Cast so an unknown value reaches the driver's own validation
      // and comes back as the clean error below, not a type error.
      ...(env.ORGSAATHI_BROWSER
        ? { browser: env.ORGSAATHI_BROWSER as BrowserEngine }
        : {}),
      ...(env.ORGSAATHI_BROWSER_CHANNEL
        ? { channel: env.ORGSAATHI_BROWSER_CHANNEL as BrowserChannel }
        : {}),
    });
  } catch (error) {
    // Driver construction validates the browser selection (for
    // example an unknown ORGSAATHI_BROWSER). Report it as one clean
    // line with exit 1, never a stack trace.
    return {
      exitCode: 1,
      stdout: [],
      stderr: [error instanceof Error ? error.message : String(error)],
    };
  }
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
  const noConnection = async (): Promise<never> => {
    throw new Error(
      'No Salesforce connection configured. Set ORGSAATHI_INSTANCE_URL and ' +
        'ORGSAATHI_ACCESS_TOKEN, or use --auth jwt.',
    );
  };
  const api = instanceUrl && accessToken
    ? createSalesforceApiDriver(
        new SalesforceRestClient({ instanceUrl, accessToken }) as never,
      )
    : {
        create: noConnection,
        update: noConnection,
        delete: noConnection,
        soql: noConnection,
        convertLead: noConnection,
        read: noConnection,
        upsert: noConnection,
        composite: noConnection,
        toolingQuery: noConnection,
        metadataDeployCheck: noConnection,
        search: noConnection,
        describe: noConnection,
        limits: noConnection,
        cloneRecord: noConnection,
        apex: noConnection,
      };

  const stdout: string[] = [];
  const reports: RunReport[] = [];
  try {
    for (let i = 0; i < iterations.length; i++) {
      const report = await runTestCase(
        testCase as never,
        { ui, api },
        {
          mode: flags.mode === 'builder' ? 'builder' : 'run',
          screenshotEachStep: flags.screenshotEachStep,
          initialVariables: iterations[i],
          readFile: readLocal,
          readBinaryFile: readLocalBinary,
          resolveDataPath: (path: string) => {
            const candidates = [resolve(testDir, path), resolve(path)];
            return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0];
          },
          loadTest: (name: string) => loadLinkedTest(testDir, file, name) as never,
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

  for (const reportTarget of reportTargets) {
    if (reportTarget.format === 'junit') {
      writeFileSync(reportTarget.path, reportToJUnitXml(reports));
      stdout.push(`JUnit report written to ${reportTarget.path}`);
    } else if (reportTarget.format === 'pdf') {
      writeFileSync(reportTarget.path, reportToPdf(reports));
      stdout.push(`PDF report written to ${reportTarget.path}`);
    } else {
      const videoPath = ui.videoPath
        ? relative(dirname(resolve(reportTarget.path)), ui.videoPath)
        : undefined;
      writeFileSync(reportTarget.path, reportToHtmlWithVideo(reports, { videoPath }));
      stdout.push(`Report written to ${reportTarget.path}`);
    }
  }
  const failed = reports.some((r) => r.status === 'failed');
  return { exitCode: failed ? 1 : 0, stdout, stderr: [] };
}

/**
 * Test data factory commands:
 *   data generate --object Lead --count 50 --tag <tag> [--seed 42]
 *                 [--batch-size 200] [--dry-run] [--auth token|jwt]
 *   data cleanup  --tag <tag> [--object Lead] [--dry-run] [--auth jwt]
 * Generated records carry the tag in Description, so cleanup removes
 * exactly what generate created. --dry-run generate needs no org;
 * --dry-run cleanup counts matches when credentials are present and
 * otherwise just prints the cleanup queries.
 */
export async function runDataCli(
  args: string[],
  env: Record<string, string | undefined> = process.env,
  deps: CliDeps = {},
): Promise<CliResult> {
  const [, action, ...rest] = args;
  const dryRun = rest.includes('--dry-run');
  const auth = flagValue(rest, '--auth');
  const tag = flagValue(rest, '--tag');
  const batchSizeRaw = flagValue(rest, '--batch-size');
  const batchSize = batchSizeRaw === undefined ? undefined : Number(batchSizeRaw);

  if (action !== 'generate' && action !== 'cleanup') {
    return { exitCode: 2, stdout: [], stderr: ['Use "orgsaathi data generate" or "orgsaathi data cleanup".', ...USAGE] };
  }
  if (!tag) {
    return {
      exitCode: 2, stdout: [],
      stderr: ['Pass --tag <tag> so generated records can be found and cleaned up later, for example --tag ci-1234.'],
    };
  }
  if (batchSize !== undefined && (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 200)) {
    return { exitCode: 2, stdout: [], stderr: [`--batch-size must be a whole number between 1 and 200 (got "${batchSizeRaw}").`] };
  }

  const clientFor = async (): Promise<{ client: SalesforceRestClient } | { error: string }> => {
    const resolved = await resolveSalesforceAuth(env, auth, deps);
    if ('error' in resolved) return resolved;
    return { client: new SalesforceRestClient(resolved) };
  };

  try {
    if (action === 'generate') {
      const object = flagValue(rest, '--object') ?? 'Lead';
      const countRaw = flagValue(rest, '--count') ?? '10';
      const count = Number(countRaw);
      if (!Number.isInteger(count) || count < 1) {
        return { exitCode: 2, stdout: [], stderr: [`--count must be a positive whole number (got "${countRaw}").`] };
      }
      const seed = flagValue(rest, '--seed');
      let client: SalesforceRestClient | null = null;
      if (!dryRun) {
        const resolved = await clientFor();
        if ('error' in resolved) return { exitCode: 2, stdout: [], stderr: [resolved.error] };
        client = resolved.client;
      }
      const result = await createTestData(
        client,
        { object, count, tag, seed },
        { batchSize, dryRun },
      );
      const stdout = [
        dryRun
          ? `Dry run: would create ${result.requested} ${result.object} record(s) tagged "${result.tag}". Nothing was sent to Salesforce.`
          : `Created ${result.createdIds.length}/${result.requested} ${result.object} record(s) tagged "${result.tag}".`,
      ];
      if (result.sample) stdout.push(`Sample record: ${JSON.stringify(result.sample)}`);
      for (const failure of result.failures) {
        stdout.push(`  FAILED record ${failure.index + 1}: ${failure.message}`);
      }
      if (!dryRun && result.createdIds.length > 0) {
        stdout.push(`Clean up later with: orgsaathi data cleanup --tag ${result.tag} --object ${result.object}`);
      }
      return { exitCode: result.failures.length > 0 ? 1 : 0, stdout, stderr: [] };
    }

    // cleanup
    const object = flagValue(rest, '--object');
    let client: SalesforceRestClient | null = null;
    const stdout: string[] = [];
    const resolved = await clientFor();
    if ('error' in resolved) {
      if (!dryRun) return { exitCode: 2, stdout: [], stderr: [resolved.error] };
      stdout.push('No Salesforce credentials available, so this dry run only shows the cleanup queries:');
    } else {
      client = resolved.client;
    }
    const result = await cleanupTestData(
      client,
      { tag, objects: object ? [object] : undefined },
      { batchSize, dryRun },
    );
    for (const [obj, query] of Object.entries(result.queries)) {
      const found = result.found[obj];
      stdout.push(
        found === undefined
          ? `${obj}: ${query}`
          : `${obj}: ${found} record(s) tagged "${result.tag}"${dryRun ? ' would be deleted' : ''}`,
      );
    }
    if (!dryRun) stdout.push(`Deleted ${result.deletedIds.length} record(s).`);
    for (const failure of result.failures) {
      stdout.push(`  FAILED to delete ${failure.id}: ${failure.message}`);
    }
    return { exitCode: result.failures.length > 0 ? 1 : 0, stdout, stderr: [] };
  } catch (error) {
    return { exitCode: 1, stdout: [], stderr: [error instanceof Error ? error.message : String(error)] };
  }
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
  deps: CliDeps = {},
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
      const authFlag = flagValue(rest, '--auth');
      const result = await runCliAsync(
        ['run', join(projectDir, ref.path), ...(authFlag ? ['--auth', authFlag] : [])],
        env,
        deps,
      );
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
