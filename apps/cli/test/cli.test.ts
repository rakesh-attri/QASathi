import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseRunFlags, resolveReportTarget, resolveReportTargets, runCli, runCliAsync } from '../src/cli.js';
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const dir = mkdtempSync(join(tmpdir(), 'orgsaathi-cli-'));

/**
 * Browser-test gate: a real Chromium must exist before UI tests run.
 * Checks, in order, an explicit ORGSAATHI_CHROMIUM_PATH, the
 * Playwright bundled Chromium (what the driver launches by
 * default), and a /tmp/chromium fallback. Returns false to skip.
 */
async function chromiumAvailable(): Promise<boolean> {
  const explicit = process.env.ORGSAATHI_CHROMIUM_PATH;
  if (explicit) return existsSync(explicit);
  try {
    // Playwright is a dependency of @orgsaathi/playwright-driver,
    // hoisted to the workspace root; resolve it dynamically so this
    // package does not need its own Playwright dependency.
    const playwright = (await import('playwright' as string)) as {
      chromium: { executablePath: () => string };
    };
    if (existsSync(playwright.chromium.executablePath())) return true;
  } catch {
    // Playwright not resolvable here; fall through to the fallback.
  }
  if (existsSync('/tmp/chromium')) {
    process.env.ORGSAATHI_CHROMIUM_PATH = '/tmp/chromium';
    return true;
  }
  return false;
}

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

test('invalid ORGSAATHI_BROWSER is a clean exit 1, no stack trace', async () => {
  const file = writeTestFile('browser-env.testcase.json', {
    formatVersion: 1,
    name: 'Browser Env',
    steps: [{ type: 'utility.log', message: 'hello' }],
  });
  const result = await runCliAsync(['run', file], { ORGSAATHI_BROWSER: 'netscape' });
  assert.equal(result.exitCode, 1);
  const stderr = result.stderr.join('\n');
  assert.match(stderr, /Unknown browser "netscape"/);
  assert.match(stderr, /ORGSAATHI_BROWSER/);
  assert.doesNotMatch(stderr, /\n\s+at /, 'no stack trace lines');
  assert.equal(result.stderr.length, 1, 'one clean message line');
});


const fixtureHtml = `<!doctype html><html><body>
<label>Last Name <input id="ln"></label>
<label>Company <input id="co"></label>
<button onclick="document.getElementById('msg').textContent='Lead created'">Save</button>
<div id="msg"></div></body></html>`;

test('CLI run executes against a local fixture, data-driven, with HTML report', async (t) => {
  if (!(await chromiumAvailable())) {
    t.skip('No Chromium available (install the Playwright bundled Chromium or set ORGSAATHI_CHROMIUM_PATH)');
    return;
  }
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

test('parseRunFlags reads --video and the other run flags', () => {
  assert.deepEqual(
    parseRunFlags(['--data', 'rows.csv', '--report', 'r.html', '--url', 'https://x', '--screenshots', 'shots', '--video', 'videos']),
    {
      data: 'rows.csv', report: 'r.html', url: 'https://x', screenshots: 'shots',
      videoDir: 'videos', auth: undefined, junit: undefined, reportFormat: undefined,
      dataTable: undefined, dataQuery: undefined,
      mode: undefined, screenshotEachStep: undefined,
    },
  );
  assert.equal(parseRunFlags([]).videoDir, undefined);
  assert.equal(parseRunFlags(['--video']).videoDir, undefined);
});

test('cycle due, cycle run auto-links results, dashboard export', async () => {
  const { TestManagementService } = await import('@orgsaathi/test-management');
  const { JsonFileStore } = await import('@orgsaathi/test-management/node');
  const stateFile = join(dir, 'tm.json');
  writeTestFile('smoke.testcase.json', {
    formatVersion: 1, name: 'Smoke',
    steps: [{ type: 'utility.log', message: 'hello' }],
  });
  const svc = await TestManagementService.open(new JsonFileStore(stateFile));
  const plan = svc.createPlan({ name: 'Regression' });
  svc.createSuite({
    planId: plan.id, name: 'Core',
    tests: [{ testId: 'smoke', name: 'Smoke', path: 'smoke.testcase.json' }],
  });
  const schedule = svc.createSchedule({
    planId: plan.id, name: 'Nightly', frequency: 'daily', time: '09:00',
  });
  schedule.nextRunAt = new Date(Date.now() - 60_000).toISOString(); // make it due
  await svc.persist();

  const due = await runCliAsync(['cycle', 'due', '--state', stateFile], {});
  assert.equal(due.exitCode, 0, due.stderr.join('\n'));
  assert.match(due.stdout.join('\n'), /Created cycle "Nightly /);

  const after = await TestManagementService.open(new JsonFileStore(stateFile));
  const cycle = after.state.cycles[0];
  assert.equal(after.itemsForCycle(cycle.id).length, 1);

  const run = await runCliAsync(
    ['cycle', 'run', '--state', stateFile, '--cycle', cycle.id, '--project', dir], {},
  );
  assert.equal(run.exitCode, 0, run.stdout.join('\n') + run.stderr.join('\n'));
  assert.match(run.stdout.join('\n'), /PASSED Smoke/);
  assert.match(run.stdout.join('\n'), /1\/1 executed, 1 passed/);

  const final = await TestManagementService.open(new JsonFileStore(stateFile));
  assert.equal(final.itemsForCycle(cycle.id)[0].status, 'passed');
  assert.equal(final.state.runs.length, 1);

  const csvFile = join(dir, 'dashboard.csv');
  const exported = await runCliAsync(
    ['dashboard', 'export', '--state', stateFile, '--out', csvFile], {},
  );
  assert.equal(exported.exitCode, 0);
  assert.match(readFileSync(csvFile, 'utf8'), /Summary,Pass rate,100%/);
});

test('CLI --data accepts .xlsx rows', async (t) => {
  if (!(await chromiumAvailable())) {
    t.skip('No Chromium available (install the Playwright bundled Chromium or set ORGSAATHI_CHROMIUM_PATH)');
    return;
  }
  const page = writeTestFile('lead-xlsx.html', fixtureHtml);
  const data = join(dir, 'rows.xlsx');
  const { copyFileSync } = await import('node:fs');
  copyFileSync(new URL('../../../../packages/runner/test/fixtures/leads.xlsx', import.meta.url), data);
  const file = writeTestFile('ui-xlsx.testcase.json', {
    formatVersion: 1, name: 'UI Lead Excel',
    steps: [
      { type: 'ui.screen', object: 'Lead', screen: 'New', children: [
        { type: 'ui.setField', object: 'Lead', field: 'LastName', fieldLabel: 'Last Name', value: '{LastName}' },
        { type: 'ui.setField', object: 'Lead', field: 'Company', value: '{Company}' },
        { type: 'ui.click', label: 'Save' },
        { type: 'assert.message', expectedMessage: 'Lead created' },
      ] },
    ],
  });
  const result = await runCliAsync(
    ['run', file, '--data', data, '--url', pathToFileURL(page).href], {},
  );
  assert.equal(result.exitCode, 0, result.stdout.join('\n') + result.stderr.join('\n'));
  assert.match(result.stdout.join('\n'), /Iteration 2\/2: UI Lead Excel: passed/);
});

test('resolveReportTarget covers html, junit spellings, and bad formats', () => {
  assert.deepEqual(resolveReportTarget(parseRunFlags(['--report', 'r.html'])), { format: 'html', path: 'r.html' });
  assert.deepEqual(resolveReportTarget(parseRunFlags(['--report', 'junit'])), { format: 'junit', path: 'orgsaathi-results.xml' });
  assert.deepEqual(resolveReportTarget(parseRunFlags(['--report', 'junit=out/results.xml'])), { format: 'junit', path: 'out/results.xml' });
  assert.deepEqual(resolveReportTarget(parseRunFlags(['--junit', 'x.xml'])), { format: 'junit', path: 'x.xml' });
  assert.deepEqual(
    resolveReportTarget(parseRunFlags(['--report', 'x.xml', '--report-format', 'junit'])),
    { format: 'junit', path: 'x.xml' },
  );
  assert.equal(resolveReportTarget(parseRunFlags([])), undefined);
  const bad = resolveReportTarget(parseRunFlags(['--report-format', 'tap']));
  assert.ok(bad && 'error' in bad && /html, junit, or pdf/.test(bad.error));
});

test('resolveReportTarget covers pdf spellings', () => {
  assert.deepEqual(resolveReportTarget(parseRunFlags(['--report', 'pdf'])), { format: 'pdf', path: 'orgsaathi-report.pdf' });
  assert.deepEqual(resolveReportTarget(parseRunFlags(['--report', 'pdf=out/report.pdf'])), { format: 'pdf', path: 'out/report.pdf' });
  assert.deepEqual(resolveReportTarget(parseRunFlags(['--report', 'report.pdf'])), { format: 'pdf', path: 'report.pdf' });
  assert.deepEqual(
    resolveReportTarget(parseRunFlags(['--report', 'report.out', '--report-format', 'pdf'])),
    { format: 'pdf', path: 'report.out' },
  );
  assert.deepEqual(
    resolveReportTargets(parseRunFlags(['--junit', 'r.xml', '--report', 'pdf=r.pdf'])),
    [{ format: 'junit', path: 'r.xml' }, { format: 'pdf', path: 'r.pdf' }],
  );
});

test('--report pdf writes a PDF report; --mode builder runs, --mode debug is rejected clearly', async () => {
  const file = writeTestFile('pdf.testcase.json', {
    formatVersion: 1, name: 'PDF Smoke',
    steps: [
      { type: 'utility.log', message: 'hello' },
      { type: 'assert.value', actual: 'a', equals: 'a' },
    ],
  });
  const pdfFile = join(dir, 'report.pdf');
  const result = await runCliAsync(['run', file, '--report', `pdf=${pdfFile}`], {});
  assert.equal(result.exitCode, 0, result.stdout.join('\n') + result.stderr.join('\n'));
  assert.match(result.stdout.join('\n'), /PDF report written to/);
  const pdf = readFileSync(pdfFile, 'latin1');
  assert.ok(pdf.startsWith('%PDF-1.4'), 'PDF header');
  assert.ok(pdf.trimEnd().endsWith('%%EOF'), 'PDF trailer');
  assert.match(pdf, /PDF Smoke/);
  assert.match(pdf, /Status: passed/);

  const builder = await runCliAsync(['run', file, '--mode', 'builder'], {});
  assert.equal(builder.exitCode, 0, builder.stdout.join('\n') + builder.stderr.join('\n'));

  const debug = await runCliAsync(['run', file, '--mode', 'debug'], {});
  assert.equal(debug.exitCode, 2);
  assert.match(debug.stderr.join('\n'), /interactive Studio session/);

  const badMode = await runCliAsync(['run', file, '--mode', 'turbo'], {});
  assert.equal(badMode.exitCode, 2);
  assert.match(badMode.stderr.join('\n'), /Unknown --mode "turbo"/);
});

test('external API check steps do not need Salesforce auth', async () => {
  const { createServer } = await import('node:http');
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('healthy');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  try {
    const file = writeTestFile('http-check.testcase.json', {
      formatVersion: 1, name: 'External Health',
      steps: [
        {
          type: 'api.httpCheck', url: `http://127.0.0.1:${port}/health`,
          expectedStatus: 200, bodyContains: 'healthy',
        },
      ],
    });
    const result = await runCliAsync(['run', file], {});
    assert.equal(result.exitCode, 0, result.stdout.join('\n') + result.stderr.join('\n'));
    assert.match(result.stdout.join('\n'), /External Health: passed/);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('--junit plus --report writes both formats from one run', () => {
  assert.deepEqual(
    resolveReportTargets(parseRunFlags(['--junit', 'r.xml', '--report', 'r.html'])),
    [{ format: 'junit', path: 'r.xml' }, { format: 'html', path: 'r.html' }],
  );
  assert.deepEqual(resolveReportTargets(parseRunFlags(['--report', 'junit'])), [
    { format: 'junit', path: 'orgsaathi-results.xml' },
  ]);
});

test('--report junit writes JUnit XML; failing test exits 1', async () => {
  const file = writeTestFile('junit.testcase.json', {
    formatVersion: 1, name: 'JUnit Smoke',
    steps: [
      { type: 'utility.log', message: 'hello' },
      { type: 'assert.value', actual: 'a', equals: 'b' },
    ],
  });
  const junitFile = join(dir, 'results.xml');
  const result = await runCliAsync(['run', file, '--report', `junit=${junitFile}`], {});
  assert.equal(result.exitCode, 1, result.stdout.join('\n'));
  const xml = readFileSync(junitFile, 'utf8');
  assert.match(xml, /<testsuites name="OrgSaathi" tests="2" failures="1"/);
  assert.match(xml, /<testsuite name="JUnit Smoke"/);
  assert.match(xml, /<failure message=/);
});

test('--auth jwt with missing env exits 2 naming variables, never values', async () => {
  const file = writeTestFile('jwt-missing.testcase.json', validTestCase);
  const result = await runCliAsync(
    ['run', file, '--auth', 'jwt'],
    { ORGSAATHI_JWT_CLIENT_ID: 'do-not-print-this' },
  );
  assert.equal(result.exitCode, 2);
  const stderr = result.stderr.join('\n');
  assert.match(stderr, /ORGSAATHI_JWT_USERNAME/);
  assert.match(stderr, /ORGSAATHI_JWT_PRIVATE_KEY_PATH/);
  assert.ok(!stderr.includes('do-not-print-this'));

  const badAuth = await runCliAsync(['run', file, '--auth', 'password'], {});
  assert.equal(badAuth.exitCode, 2);
  assert.match(badAuth.stderr.join('\n'), /Unknown --auth "password"/);
});

test('--auth jwt exchanges a signed assertion (mocked token endpoint)', async () => {
  const { generateKeyPairSync } = await import('node:crypto');
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
  let grantType = '';
  const fetchMock = (async (_url: string, init: RequestInit) => {
    grantType = new URLSearchParams(String(init.body)).get('grant_type') ?? '';
    return new Response(
      JSON.stringify({ access_token: 'jwt-access-token', instance_url: 'https://example.my.salesforce.com' }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as typeof fetch;
  const file = writeTestFile('jwt-run.testcase.json', {
    formatVersion: 1, name: 'JWT Smoke',
    steps: [{ type: 'utility.log', message: 'authenticated' }],
  });
  const result = await runCliAsync(
    ['run', file, '--auth', 'jwt'],
    {
      ORGSAATHI_JWT_CLIENT_ID: 'consumer-key',
      ORGSAATHI_JWT_USERNAME: 'ci@example.com',
      ORGSAATHI_JWT_PRIVATE_KEY_PATH: '/ci/key.pem',
    },
    { fetch: fetchMock, readKeyFile: () => pem },
  );
  assert.equal(result.exitCode, 0, result.stdout.join('\n') + result.stderr.join('\n'));
  assert.equal(grantType, 'urn:ietf:params:oauth:grant-type:jwt-bearer');
  assert.ok(!result.stdout.join('\n').includes('jwt-access-token'));
});

test('data generate --dry-run is deterministic and needs no org; cleanup dry-run shows queries', async () => {
  const args = ['data', 'generate', '--object', 'Lead', '--count', '3', '--tag', 'ci-9', '--seed', '42', '--dry-run'];
  const first = await runCliAsync(args, {});
  const second = await runCliAsync(args, {});
  assert.equal(first.exitCode, 0, first.stderr.join('\n'));
  assert.match(first.stdout.join('\n'), /would create 3 Lead record\(s\) tagged "ci-9"/);
  assert.equal(first.stdout.join('\n'), second.stdout.join('\n'));

  const noTag = await runCliAsync(['data', 'generate', '--dry-run'], {});
  assert.equal(noTag.exitCode, 2);
  assert.match(noTag.stderr.join('\n'), /--tag/);

  const cleanup = await runCliAsync(['data', 'cleanup', '--tag', 'ci-9', '--dry-run'], {});
  assert.equal(cleanup.exitCode, 0);
  assert.match(cleanup.stdout.join('\n'), /SELECT Id FROM Lead WHERE Description LIKE/);

  const cleanupNoCreds = await runCliAsync(['data', 'cleanup', '--tag', 'ci-9'], {});
  assert.equal(cleanupNoCreds.exitCode, 2);
  assert.match(cleanupNoCreds.stderr.join('\n'), /ORGSAATHI_INSTANCE_URL/);
});

test('--data accepts a SQLite file with --data-table', async (t) => {
  let DatabaseSync: typeof import('node:sqlite').DatabaseSync;
  try {
    ({ DatabaseSync } = await import('node:sqlite'));
  } catch {
    t.skip('node:sqlite unavailable in this runtime');
    return;
  }
  const dbFile = join(dir, 'rows.db');
  const db = new DatabaseSync(dbFile);
  db.exec('CREATE TABLE rows (Name TEXT)');
  db.prepare('INSERT INTO rows VALUES (?)').run('One');
  db.prepare('INSERT INTO rows VALUES (?)').run('Two');
  db.close();
  const file = writeTestFile('sqlite-run.testcase.json', {
    formatVersion: 1, name: 'SQLite Rows',
    steps: [{ type: 'utility.log', message: 'row {Name}' }],
  });
  const result = await runCliAsync(['run', file, '--data', dbFile, '--data-table', 'rows'], {});
  assert.equal(result.exitCode, 0, result.stdout.join('\n') + result.stderr.join('\n'));
  assert.match(result.stdout.join('\n'), /Iteration 2\/2: SQLite Rows: passed/);

  const noTable = await runCliAsync(['run', file, '--data', dbFile], {});
  assert.equal(noTable.exitCode, 1);
  assert.match(noTable.stderr.join('\n'), /--data-table/);
});

test('run executes setup and teardown test files around the main test', async () => {
  writeTestFile('Seed.testcase.json', {
    formatVersion: 1, name: 'Seed',
    steps: [{ type: 'data.setVariable', variable: 'SeededId', value: '001AAA' }],
  });
  writeTestFile('Clean.testcase.json', {
    formatVersion: 1, name: 'Clean',
    steps: [{ type: 'assert.value', actual: '{SeededId}', equals: '001AAA' }],
  });
  const file = writeTestFile('with-setup.testcase.json', {
    formatVersion: 1, name: 'With Setup',
    setupTest: 'Seed', teardownTest: 'Clean',
    callable: { inputs: [{ name: 'CompanyName', defaultValue: 'Acme' }], outputs: [] },
    steps: [{ type: 'assert.value', actual: '{SeededId}', equals: '001AAA' }],
  });

  const dry = runCli(['run', file, '--dry-run']);
  assert.equal(dry.exitCode, 0, dry.stderr.join('\n'));
  assert.match(dry.stdout.join('\n'), /Setup test: Seed \(runs first\)/);
  assert.match(dry.stdout.join('\n'), /Teardown test: Clean \(always runs last\)/);

  const result = await runCliAsync(['run', file], {});
  assert.equal(result.exitCode, 0, result.stdout.join('\n') + result.stderr.join('\n'));
  assert.match(result.stdout.join('\n'), /With Setup: passed/);
});

test('setup failure skips main steps, teardown still runs, exit code 1', async () => {
  writeTestFile('BadSeed.testcase.json', {
    formatVersion: 1, name: 'BadSeed',
    steps: [{ type: 'utility.fail', message: 'seed data missing' }],
  });
  writeTestFile('Clean2.testcase.json', {
    formatVersion: 1, name: 'Clean2',
    steps: [{ type: 'utility.log', message: 'cleaned up' }],
  });
  const file = writeTestFile('setup-fails.testcase.json', {
    formatVersion: 1, name: 'Setup Fails',
    setupTest: 'BadSeed', teardownTest: 'Clean2',
    steps: [{ type: 'utility.log', message: 'main should not run' }],
  });
  const result = await runCliAsync(['run', file], {});
  assert.equal(result.exitCode, 1, result.stdout.join('\n'));
  const output = result.stdout.join('\n');
  assert.match(output, /Setup Fails: failed/);
  assert.match(output, /FAILED setup Setup test: BadSeed/);
  assert.ok(!/FAILED teardown/.test(output), output);
});

test('API steps inside a setup test trigger the Salesforce auth requirement', async () => {
  writeTestFile('ApiSeed.testcase.json', {
    formatVersion: 1, name: 'ApiSeed',
    steps: [{ type: 'api.limits', output: { DailyApiRequestsRemaining: 'Remaining' } }],
  });
  const file = writeTestFile('api-setup.testcase.json', {
    formatVersion: 1, name: 'Api Setup',
    setupTest: 'ApiSeed',
    steps: [{ type: 'utility.log', message: 'main' }],
  });
  const result = await runCliAsync(['run', file], {});
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr.join('\n'), /ORGSAATHI_INSTANCE_URL/);
});

test('data.readSqlite step resolves its path next to the test file', async (t) => {
  let DatabaseSync: typeof import('node:sqlite').DatabaseSync;
  try {
    ({ DatabaseSync } = await import('node:sqlite'));
  } catch {
    t.skip('node:sqlite unavailable in this runtime');
    return;
  }
  const db = new DatabaseSync(join(dir, 'step-data.db'));
  db.exec('CREATE TABLE leads (LastName TEXT)');
  db.prepare('INSERT INTO leads VALUES (?)').run('Sharma');
  db.close();
  const file = writeTestFile('sqlite-step.testcase.json', {
    formatVersion: 1, name: 'SQLite Step',
    steps: [
      { type: 'data.readSqlite', path: 'step-data.db', table: 'leads', outputVariable: 'Leads' },
      { type: 'assert.count', variable: 'Leads', equals: 1 },
      {
        type: 'data.databaseQuery', connection: 'step-data.db',
        query: 'SELECT LastName FROM leads', outputVariable: 'Rows',
      },
      { type: 'assert.count', variable: 'Rows', equals: 1 },
    ],
  });
  const result = await runCliAsync(['run', file], {});
  assert.equal(result.exitCode, 0, result.stdout.join('\n') + result.stderr.join('\n'));
  assert.match(result.stdout.join('\n'), /SQLite Step: passed/);
});
