const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { RunnerService, buildReportHtml } = require('../dist-electron/services/runner-service.js');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'orgsaathi-runs-'));
}

const testCase = {
  formatVersion: 1,
  name: 'Create and Convert Lead',
  connection: 'DemoEnv',
  steps: [
    { id: 'step-1', type: 'salesforce.connect', connection: 'DemoEnv' },
    {
      id: 'step-2', type: 'ui.screen', object: 'Lead', screen: 'New',
      children: [{ id: 'step-3', type: 'ui.setField', object: 'Lead', field: 'Status', value: 'New' }],
    },
  ],
};

function fakeEngine(results, status = 'passed') {
  return async (tc, drivers, options) => {
    for (const result of results) {
      options.onStepResult(result);
      if (result.status === 'failed' && options.pauseOnError) {
        const decision = await options.onPause(result, {});
        if (decision === 'abort') break;
      }
    }
    return {
      testName: tc.name,
      status,
      startedAt: '2026-12-18T12:00:00.000Z',
      finishedAt: '2026-12-18T12:00:10.000Z',
      durationMs: 10000,
      results,
      summary: {
        total: results.length,
        passed: results.filter((r) => r.status === 'passed').length,
        failed: results.filter((r) => r.status === 'failed').length,
        skipped: results.filter((r) => r.status === 'skipped').length,
      },
      variables: {},
    };
  };
}

const session = async () => ({
  instanceUrl: 'https://demo.my.salesforce.com',
  accessToken: 'token-not-logged',
  frontDoorUrl: 'https://demo.my.salesforce.com/secur/frontdoor.jsp?sid=secret',
});

test('run streams events, persists history, closes driver', async () => {
  const dir = tempDir();
  const events = [];
  let closed = false;
  const service = new RunnerService({
    session,
    runsDir: dir,
    onEvent: (e) => events.push(e),
    createDrivers: async () => ({ ui: { close: async () => { closed = true; } }, api: {} }),
    runEngine: fakeEngine([
      { stepId: 'step-1', path: '1', type: 'salesforce.connect', label: 'Connect', status: 'passed', durationMs: 10 },
      { stepId: 'step-3', path: '2.1', type: 'ui.setField', label: 'Set Status', status: 'passed', durationMs: 5 },
    ]),
  });
  const record = await service.start({ testCase });
  assert.equal(record.status, 'passed');
  assert.deepEqual(events.map((e) => e.type), ['started', 'step', 'step', 'finished']);
  assert.equal(events[0].totalSteps, 3);
  assert.equal(closed, true);
  const history = service.history();
  assert.equal(history.length, 1);
  assert.equal(history[0].id, record.id);
  assert.ok(!JSON.stringify(history).includes('token-not-logged'));
});

test('not connected gives a clear error and no history', async () => {
  const service = new RunnerService({
    session: async () => null,
    runsDir: tempDir(),
    onEvent: () => {},
  });
  await assert.rejects(() => service.start({ testCase }), /No Salesforce org is connected/);
  assert.equal(service.history().length, 0);
});

test('pause on error waits for Continue decision', async () => {
  const events = [];
  const service = new RunnerService({
    session,
    runsDir: tempDir(),
    onEvent: (e) => events.push(e),
    createDrivers: async () => ({ ui: {}, api: {} }),
    runEngine: fakeEngine(
      [{ stepId: 'step-3', path: '2.1', type: 'ui.setField', label: 'Set Status', status: 'failed', durationMs: 5, explanation: 'Field not found.' }],
      'failed',
    ),
  });
  const run = service.start({ testCase, pauseOnError: true });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(events.at(-1).type, 'paused');
  assert.equal(events.at(-1).reason, 'error');
  assert.equal(service.decide('continue'), true);
  const record = await run;
  assert.equal(record.status, 'failed');
});

test('abort during pause marks the run aborted', async () => {
  const service = new RunnerService({
    session,
    runsDir: tempDir(),
    onEvent: () => {},
    createDrivers: async () => ({ ui: {}, api: {} }),
    runEngine: fakeEngine(
      [{ stepId: 'step-3', path: '2.1', type: 'ui.setField', label: 'Set Status', status: 'failed', durationMs: 5 }],
      'failed',
    ),
  });
  const run = service.start({ testCase, pauseOnError: true });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(service.abort(), true);
  const record = await run;
  assert.equal(record.status, 'aborted');
});

test('demo seed and HTML report', () => {
  const service = new RunnerService({ session, runsDir: tempDir(), onEvent: () => {} });
  const history = service.seedDemoRun();
  assert.equal(history.length, 2);
  assert.equal(history[0].summary.failed, 1);
  const html = buildReportHtml(history[0]);
  assert.match(html, /Create and Convert Lead — failed/);
  assert.match(html, /Company field is required/);
});

test('run video path is recorded in history and report after driver close', async () => {
  const dir = tempDir();
  let seenVideoDir;
  const ui = {
    videoPath: undefined,
    close: async () => { ui.videoPath = path.join(seenVideoDir, 'run.webm'); },
  };
  const service = new RunnerService({
    session,
    runsDir: dir,
    onEvent: () => {},
    createDrivers: async (_session, _screenshotDir, videoDir) => {
      seenVideoDir = videoDir;
      return { ui, api: {} };
    },
    runEngine: fakeEngine([
      { stepId: 'step-1', path: '1', type: 'salesforce.connect', label: 'Connect', status: 'passed', durationMs: 10 },
    ]),
  });
  const record = await service.start({ testCase });
  assert.ok(seenVideoDir.startsWith(dir), 'video records under runs/<runId>/');
  assert.equal(record.videoPath, path.join(seenVideoDir, 'run.webm'));
  assert.equal(service.history()[0].videoPath, record.videoPath);
  const html = buildReportHtml(record);
  assert.match(html, /Run video/);
  assert.match(html, /<video[^>]+src="file:/);
});

test('video warning is kept on the record and shown in the report', async () => {
  const service = new RunnerService({
    session,
    runsDir: tempDir(),
    onEvent: () => {},
    createDrivers: async () => ({
      ui: { videoWarning: 'Run video was not recorded: ffmpeg missing.', close: async () => {} },
      api: {},
    }),
    runEngine: fakeEngine([
      { stepId: 'step-1', path: '1', type: 'salesforce.connect', label: 'Connect', status: 'passed', durationMs: 10 },
    ]),
  });
  const record = await service.start({ testCase });
  assert.equal(record.status, 'passed');
  assert.equal(record.videoPath, undefined);
  assert.match(record.videoWarning, /ffmpeg missing/);
  assert.match(buildReportHtml(record), /ffmpeg missing/);
});

/* ---- Wave C behaviors, ported from the /tmp harness ---- */

const {
  DEFAULT_RUNNER_OPTIONS,
  resolveFfmpegPath,
} = require('../dist-electron/services/runner-service.js');
const {
  loadPageObjects,
  saveFieldToPageObjectFile,
} = require('../dist-electron/services/page-object-service.js');
const { SettingsService } = require('../dist-electron/services/studio-service.js');

const simpleCase = (name) => ({
  formatVersion: 1,
  name,
  steps: [{ id: 's1', type: 'ui.click', label: 'Save' }],
});

function simpleReport(name, status, results) {
  return {
    testName: name,
    status,
    startedAt: '2026-12-19T00:00:00.000Z',
    finishedAt: '2026-12-19T00:00:01.000Z',
    durationMs: 10,
    results: results ?? [
      { stepId: 's1', path: '1', type: 'ui.click', label: 'Save', status, durationMs: 5 },
    ],
    summary: {
      total: 1,
      passed: status === 'passed' ? 1 : 0,
      failed: status === 'failed' ? 1 : 0,
      skipped: 0,
    },
    variables: {},
  };
}

test('startMany runs in parallel with a concurrency cap and preserves order', async () => {
  assert.equal(DEFAULT_RUNNER_OPTIONS.concurrency, 2);
  let active = 0;
  let peak = 0;
  const events = [];
  const service = new RunnerService({
    session,
    runsDir: tempDir(),
    onEvent: (e) => events.push(e),
    createDrivers: async () => ({ ui: {}, api: {} }),
    runEngine: async (tc) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 40));
      active -= 1;
      return simpleReport(tc.name, 'passed');
    },
  });
  const records = await service.startMany(
    ['A', 'B', 'C', 'D'].map((name) => ({ testCase: simpleCase(name), recordVideo: false })),
    { concurrency: 2 },
  );
  assert.deepEqual(records.map((r) => r.testName), ['A', 'B', 'C', 'D']);
  assert.equal(peak, 2, 'never more than the concurrency cap at once');
  assert.equal(service.history().length, 4);
  assert.equal(events.filter((e) => e.type === 'started').length, 4);
  assert.equal(events.filter((e) => e.type === 'finished').length, 4);
  assert.equal(new Set(events.filter((e) => e.type === 'started').map((e) => e.runId)).size, 4);
  assert.equal(service.running, false);
});

test('startMany validates selection and concurrency', async () => {
  const service = new RunnerService({ session, runsDir: tempDir(), onEvent: () => {} });
  await assert.rejects(() => service.startMany([], {}), /No tests were selected/);
  await assert.rejects(
    () => service.startMany([{ testCase: simpleCase('X') }], { concurrency: 99 }),
    /between 1 and 8/,
  );
  await assert.rejects(
    () => service.startMany([{ testCase: simpleCase('X') }], { concurrency: 0 }),
    /between 1 and 8/,
  );
  await assert.rejects(
    () => service.startMany([{ testCase: simpleCase('X') }], { concurrency: 1.5 }),
    /between 1 and 8/,
  );
});

test('retry: a test that passes after retries is marked flaky with attempts', async () => {
  let calls = 0;
  const events = [];
  const service = new RunnerService({
    session,
    runsDir: tempDir(),
    onEvent: (e) => events.push(e),
    createDrivers: async () => ({ ui: {}, api: {} }),
    runEngine: async (tc) => simpleReport(tc.name, ++calls < 3 ? 'failed' : 'passed'),
  });
  const record = await service.start({
    testCase: simpleCase('Flaky'),
    retryCount: 2,
    recordVideo: false,
  });
  assert.equal(record.status, 'passed');
  assert.equal(record.flaky, true);
  assert.equal(record.attempts, 3);
  assert.deepEqual(record.attemptStatuses, ['failed', 'failed', 'passed']);
  const retries = events.filter((e) => e.type === 'retry');
  assert.equal(retries.length, 2);
  assert.deepEqual(retries.map((e) => [e.attempt, e.maxAttempts]), [[2, 3], [3, 3]]);
  assert.equal(events.filter((e) => e.type === 'finished').length, 1, 'one final record');
  assert.match(buildReportHtml(record), /Flaky:/);
  assert.equal(service.history()[0].flaky, true);
});

test('retry exhausted stays failed; no retry means one attempt, not flaky', async () => {
  const failing = new RunnerService({
    session,
    runsDir: tempDir(),
    onEvent: () => {},
    createDrivers: async () => ({ ui: {}, api: {} }),
    runEngine: async (tc) => simpleReport(tc.name, 'failed'),
  });
  const record = await failing.start({
    testCase: simpleCase('Always fails'),
    retryCount: 1,
    recordVideo: false,
  });
  assert.equal(record.status, 'failed');
  assert.equal(record.flaky, false);
  assert.equal(record.attempts, 2);
  assert.deepEqual(record.attemptStatuses, ['failed', 'failed']);

  const single = new RunnerService({
    session,
    runsDir: tempDir(),
    onEvent: () => {},
    createDrivers: async () => ({ ui: {}, api: {} }),
    runEngine: async (tc) => simpleReport(tc.name, 'passed'),
  });
  const once = await single.start({ testCase: simpleCase('Once'), recordVideo: false });
  assert.equal(once.attempts, 1);
  assert.equal(once.flaky, false);
  await assert.rejects(
    () => single.start({ testCase: simpleCase('X'), retryCount: 9 }),
    /between 0 and 5/,
  );
});

test('screenshot on every step attaches a screenshot to each step result', async () => {
  const shotPath = path.join(tempDir(), 'step.png');
  fs.writeFileSync(shotPath, 'png-bytes');
  let shots = 0;
  const service = new RunnerService({
    session,
    runsDir: tempDir(),
    onEvent: () => {},
    createDrivers: async () => ({
      ui: {
        click: async () => {},
        setField: async () => {},
        screenshot: async () => { shots += 1; return shotPath; },
        close: async () => {},
      },
      api: {},
    }),
    runEngine: async (tc, drivers, options) => {
      await drivers.ui.click({});
      await drivers.ui.setField({});
      const results = [
        { stepId: 's1', path: '1', type: 'ui.click', label: 'Save', status: 'passed', durationMs: 5 },
        { stepId: 's2', path: '2', type: 'ui.setField', label: 'Name', status: 'passed', durationMs: 5 },
      ];
      results.forEach((r) => options.onStepResult(r));
      return simpleReport(tc.name, 'passed', results);
    },
  });
  const record = await service.start({
    testCase: simpleCase('Shots'),
    screenshotEveryStep: true,
    recordVideo: false,
  });
  assert.ok(shots >= 2, 'screenshot captured after UI actions');
  assert.ok(record.results.every((r) => r.screenshot === shotPath));
  assert.equal(record.screenshotWarning, undefined);
});

test('screenshot on every step without a screenshot driver warns, run unaffected', async () => {
  const service = new RunnerService({
    session,
    runsDir: tempDir(),
    onEvent: () => {},
    createDrivers: async () => ({ ui: { click: async () => {} }, api: {} }),
    runEngine: async (tc) => simpleReport(tc.name, 'passed'),
  });
  const record = await service.start({
    testCase: simpleCase('No shots'),
    screenshotEveryStep: true,
    recordVideo: false,
  });
  assert.equal(record.status, 'passed');
  assert.match(record.screenshotWarning, /cannot capture screenshots/);
});

test('video frames are assembled into a video file when assembly works', async () => {
  const shotPath = path.join(tempDir(), 'frame.png');
  fs.writeFileSync(shotPath, 'png-bytes');
  const assembledFrom = [];
  const service = new RunnerService({
    session,
    runsDir: tempDir(),
    onEvent: () => {},
    createDrivers: async () => ({
      ui: { screenshot: async () => shotPath, close: async () => {} },
      api: {},
    }),
    assembleVideo: async (framesDir, outputPath) => {
      assembledFrom.push(framesDir);
      assert.ok(fs.readdirSync(framesDir).length >= 1, 'frames exist before assembly');
      fs.writeFileSync(outputPath, 'video-bytes');
    },
    runEngine: async (tc) => {
      await new Promise((r) => setTimeout(r, 250));
      return simpleReport(tc.name, 'passed');
    },
  });
  const record = await service.start({
    testCase: simpleCase('Video'),
    videoFrameIntervalMs: 100,
  });
  assert.match(record.videoPath, /run\.webm$/);
  assert.ok(fs.statSync(record.videoPath).size > 0);
  assert.equal(record.videoWarning, undefined);
  assert.equal(fs.existsSync(assembledFrom[0]), false, 'frames cleaned up after assembly');
});

test('video frames fallback: ffmpeg missing keeps frames and warns, no fake video', async () => {
  const shotPath = path.join(tempDir(), 'frame.png');
  fs.writeFileSync(shotPath, 'png-bytes');
  const service = new RunnerService({
    session,
    runsDir: tempDir(),
    onEvent: () => {},
    ffmpegPath: '/nonexistent/ffmpeg',
    createDrivers: async () => ({
      ui: { screenshot: async () => shotPath, close: async () => {} },
      api: {},
    }),
    runEngine: async (tc) => {
      await new Promise((r) => setTimeout(r, 250));
      return simpleReport(tc.name, 'passed');
    },
  });
  const record = await service.start({
    testCase: simpleCase('No ffmpeg'),
    videoFrameIntervalMs: 100,
  });
  assert.equal(record.status, 'passed');
  assert.equal(record.videoPath, undefined, 'a video is never faked');
  assert.match(record.videoWarning, /ffmpeg was not found/);
  assert.ok(record.framesPath && fs.readdirSync(record.framesPath).length >= 2, 'frames kept');
  assert.match(buildReportHtml(record), /ffmpeg was not found/);
});

test('resolveFfmpegPath: env override, bundled extraResources, then PATH', () => {
  assert.equal(
    resolveFfmpegPath({ ORGSAATHI_FFMPEG_PATH: '/opt/ffmpeg' }, '/res', 'linux', () => true),
    '/opt/ffmpeg',
  );
  assert.equal(
    resolveFfmpegPath({}, '/res', 'win32', (p) => p.endsWith('ffmpeg.exe')),
    path.join('/res', 'ffmpeg', 'ffmpeg.exe'),
  );
  assert.equal(resolveFfmpegPath({}, '/res', 'linux', () => false), 'ffmpeg');
  assert.equal(resolveFfmpegPath({}, undefined, 'linux', () => true), 'ffmpeg');
});

/* ---- Page objects: load for runs, save from capture ---- */

const pageObjectFile = {
  formatVersion: 1,
  pageObjects: [
    {
      name: 'Lead New',
      object: 'Lead',
      fields: [{ name: 'LastName', label: 'Last Name', object: 'Lead', field: 'LastName' }],
    },
  ],
};

test('page-objects.json from the project root is passed to the runner', async () => {
  const projectRoot = tempDir();
  fs.writeFileSync(path.join(projectRoot, 'page-objects.json'), JSON.stringify(pageObjectFile));
  let seenOptions;
  const service = new RunnerService({
    session,
    runsDir: tempDir(),
    projectRoot: () => projectRoot,
    onEvent: () => {},
    createDrivers: async () => ({ ui: {}, api: {} }),
    runEngine: async (tc, drivers, options) => {
      seenOptions = options;
      return simpleReport(tc.name, 'passed');
    },
  });
  await service.start({ testCase: simpleCase('Uses page object'), recordVideo: false });
  assert.deepEqual(seenOptions.pageObjects, pageObjectFile);
});

test('no page-objects.json means no pageObjects option; invalid file fails clearly', async () => {
  const emptyRoot = tempDir();
  let seenOptions;
  const service = new RunnerService({
    session,
    runsDir: tempDir(),
    projectRoot: () => emptyRoot,
    onEvent: () => {},
    createDrivers: async () => ({ ui: {}, api: {} }),
    runEngine: async (tc, drivers, options) => {
      seenOptions = options;
      return simpleReport(tc.name, 'passed');
    },
  });
  await service.start({ testCase: simpleCase('No page objects'), recordVideo: false });
  assert.equal(seenOptions.pageObjects, undefined);
  assert.equal(await loadPageObjects(emptyRoot), undefined);
  assert.equal(await loadPageObjects(null), undefined);

  fs.writeFileSync(path.join(emptyRoot, 'page-objects.json'), '{ not json');
  await assert.rejects(
    () => service.start({ testCase: simpleCase('Bad file'), recordVideo: false }),
    /page-objects\.json in the project folder is invalid/,
  );
  fs.writeFileSync(path.join(emptyRoot, 'page-objects.json'), '{"formatVersion":2}');
  await assert.rejects(
    () => loadPageObjects(emptyRoot),
    /page-objects\.json.*invalid/,
  );
});

test('saveFieldToPageObjectFile creates, merges and replaces fields on disk', async () => {
  const projectRoot = tempDir();
  const snapshot = {
    label: 'Last Name',
    tagName: 'input',
    componentAncestry: [],
    pageContext: { objectApiName: 'Lead', screen: 'New' },
  };
  const resolution = {
    status: 'resolved',
    object: 'Lead',
    fieldApiName: 'LastName',
    fieldType: 'string',
    confidence: 1,
    method: 'metadata-context',
    candidates: [],
    reason: 'test',
    needsRepair: false,
  };
  const saved = await saveFieldToPageObjectFile(projectRoot, snapshot, resolution);
  assert.equal(saved.screenName, 'Lead New');
  assert.equal(saved.field.name, 'LastName');
  let onDisk = JSON.parse(fs.readFileSync(path.join(projectRoot, 'page-objects.json'), 'utf8'));
  assert.equal(onDisk.pageObjects[0].fields.length, 1);

  // Saving the same field again replaces it; a second field merges in.
  await saveFieldToPageObjectFile(projectRoot, snapshot, resolution);
  await saveFieldToPageObjectFile(
    projectRoot,
    { ...snapshot, label: 'Company' },
    { ...resolution, fieldApiName: 'Company' },
  );
  onDisk = JSON.parse(fs.readFileSync(path.join(projectRoot, 'page-objects.json'), 'utf8'));
  assert.deepEqual(
    onDisk.pageObjects[0].fields.map((f) => f.name),
    ['LastName', 'Company'],
  );
  assert.deepEqual(await loadPageObjects(projectRoot), onDisk);
});

test('saveFieldToPageObjectFile errors are meaningful', async () => {
  const projectRoot = tempDir();
  await assert.rejects(
    () => saveFieldToPageObjectFile(null, {}, {}),
    /Open or create a project first/,
  );
  await assert.rejects(
    () => saveFieldToPageObjectFile(projectRoot, null, {}),
    /Capture a field first/,
  );
  await assert.rejects(
    () =>
      saveFieldToPageObjectFile(
        projectRoot,
        { tagName: 'input', componentAncestry: [], pageContext: {} },
        { status: 'unresolved', confidence: 0, method: 'unresolved', candidates: [], reason: '', needsRepair: true },
      ),
    /no label/,
  );
  fs.writeFileSync(path.join(projectRoot, 'page-objects.json'), 'broken');
  await assert.rejects(
    () =>
      saveFieldToPageObjectFile(
        projectRoot,
        {
          label: 'Last Name',
          tagName: 'input',
          componentAncestry: [],
          pageContext: { objectApiName: 'Lead', screen: 'New' },
        },
        {
          status: 'resolved', object: 'Lead', fieldApiName: 'LastName', confidence: 1,
          method: 'metadata-context', candidates: [], reason: '', needsRepair: false,
        },
      ),
    /page-objects\.json.*invalid/,
  );
});

/* ---- Runner settings persisted in the project ---- */

test('runner settings persist with defaults and range validation', () => {
  const file = path.join(tempDir(), 'settings.json');
  const service = new SettingsService(file);
  assert.deepEqual(service.get().runner, {
    pauseOnError: true,
    screenshotOnFailure: true,
    recordVideo: true,
    screenshotEveryStep: false,
    concurrency: 2,
    retryCount: 0,
  });
  service.update({
    runner: { concurrency: 4, retryCount: 2, screenshotEveryStep: true, recordVideo: false },
  });
  const reloaded = new SettingsService(file);
  assert.equal(reloaded.get().runner.concurrency, 4);
  assert.equal(reloaded.get().runner.retryCount, 2);
  assert.equal(reloaded.get().runner.screenshotEveryStep, true);
  assert.equal(reloaded.get().runner.recordVideo, false);
  assert.throws(() => service.update({ runner: { concurrency: 9 } }), /between 1 and 8/);
  assert.throws(() => service.update({ runner: { concurrency: 0 } }), /between 1 and 8/);
  assert.throws(() => service.update({ runner: { retryCount: 6 } }), /between 0 and 5/);
  // A hand-edited out-of-range value falls back to the default on load.
  fs.writeFileSync(file, JSON.stringify({ runner: { concurrency: 99, retryCount: -1 } }));
  const fallback = new SettingsService(file);
  assert.equal(fallback.get().runner.concurrency, 2);
  assert.equal(fallback.get().runner.retryCount, 0);
});

/* ---- Project wiring: linked tests and data files from the project ---- */

const {
  loadProjectTest,
  readProjectDataFile,
  resolveProjectDataPath,
} = require('../dist-electron/services/runner-service.js');

function writeProjectTest(root, rel, testCase) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(testCase, null, 2));
}

function makeSqlite(file, rows) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE leads (LastName TEXT, Company TEXT)');
  const insert = db.prepare('INSERT INTO leads (LastName, Company) VALUES (?, ?)');
  for (const row of rows) insert.run(row[0], row[1]);
  db.close();
}

test('desktop run: setup, teardown, Call Test, CSV and SQLite steps use the project folder', async () => {
  const projectRoot = tempDir();
  fs.mkdirSync(path.join(projectRoot, 'data'), { recursive: true });
  fs.writeFileSync(
    path.join(projectRoot, 'data', 'leads.csv'),
    'LastName,Company\nSharma,Acme\nPatel,Globex\n',
  );
  makeSqlite(path.join(projectRoot, 'data', 'leads.db'), [['Sharma', 'Acme']]);

  writeProjectTest(projectRoot, 'seed.testcase.json', {
    formatVersion: 1,
    name: 'Seed Data',
    steps: [
      { id: 's1', type: 'data.setVariable', variable: 'SeededCompany', value: 'Acme' },
    ],
  });
  writeProjectTest(projectRoot, 'helpers/clean.testcase.json', {
    formatVersion: 1,
    name: 'Clean Up',
    steps: [
      { id: 'c1', type: 'data.setVariable', variable: 'Cleaned', value: 'yes' },
    ],
  });
  writeProjectTest(projectRoot, 'helpers/check-company.testcase.json', {
    formatVersion: 1,
    name: 'Check Company',
    callable: {
      inputs: [{ name: 'ExpectedCompany' }, { name: 'CompanyToCheck' }],
      outputs: ['CheckedCompany'],
    },
    steps: [
      { id: 'k1', type: 'assert.value', actual: '{CompanyToCheck}', equals: '{ExpectedCompany}' },
      { id: 'k2', type: 'data.setVariable', variable: 'CheckedCompany', value: '{CompanyToCheck}' },
    ],
  });

  const apiCalls = [];
  const service = new RunnerService({
    session,
    runsDir: tempDir(),
    projectRoot: () => projectRoot,
    onEvent: () => {},
    createDrivers: async () => ({
      ui: {
        setField: async () => {},
        click: async () => {},
        readField: async () => 'New',
        close: async () => {},
      },
      api: {
        create: async (object, fields) => ({ ...fields, id: '001AAA' }),
        update: async () => {},
        delete: async () => {},
        soql: async () => [{ Id: '001AAA' }],
        composite: async (requests, options) => {
          apiCalls.push(`composite:${requests.length}:${options?.allOrNone}`);
          return { results: [] };
        },
        toolingQuery: async () => [{ Id: '01pAAA' }],
        search: async () => [{ Id: '001AAA', Name: 'Acme' }],
        limits: async () => ({ DailyApiRequestsRemaining: 14900 }),
        apex: async (className, method) => ({ success: true, className, method }),
        metadataDeployCheck: async () => ({ status: 'Succeeded' }),
      },
    }),
    // No runEngine injection: the real @orgsaathi/runner engine runs.
  });

  const record = await service.start({
    recordVideo: false,
    testCase: {
      formatVersion: 1,
      name: 'Project Wiring',
      setupTest: 'Seed Data',
      teardownTest: 'helpers/clean',
      steps: [
        { id: 'm1', type: 'data.readCsv', path: 'data/leads.csv', outputVariable: 'CsvRows' },
        { id: 'm2', type: 'assert.count', variable: 'CsvRows', equals: 2 },
        { id: 'm3', type: 'data.readSqlite', path: 'data/leads.db', table: 'leads', outputVariable: 'DbRows' },
        { id: 'm4', type: 'assert.count', variable: 'DbRows', equals: 1 },
        {
          id: 'm5', type: 'data.databaseQuery', connection: 'data/leads.db',
          query: 'SELECT LastName FROM leads', outputVariable: 'QueryRows',
        },
        { id: 'm6', type: 'assert.count', variable: 'QueryRows', equals: 1 },
        {
          id: 'm7', type: 'test.call', test: 'Check Company',
          inputs: { ExpectedCompany: 'Acme', CompanyToCheck: '{SeededCompany}' },
          output: { CheckedCompany: 'ResultCompany' },
        },
        { id: 'm8', type: 'assert.value', actual: '{ResultCompany}', equals: 'Acme' },
        {
          id: 'm9', type: 'api.composite', allOrNone: true,
          requests: [{ method: 'GET', url: '/services/data/v62.0/limits' }],
        },
        { id: 'm10', type: 'api.toolingQuery', query: 'SELECT Id FROM ApexClass' },
        { id: 'm11', type: 'api.search', query: 'FIND {{Acme}} IN ALL FIELDS RETURNING Account(Id)' },
        { id: 'm12', type: 'api.limits', output: { DailyApiRequestsRemaining: 'Remaining' } },
        { id: 'm13', type: 'salesforce.apex', className: 'LeadTestHelper', method: 'seed' },
        { id: 'm14', type: 'api.metadataDeployCheck', expectedStatus: 'Succeeded' },
      ],
    },
  });

  assert.equal(
    record.status,
    'passed',
    record.results.filter((r) => r.status === 'failed')
      .map((r) => `${r.path} ${r.label}: ${r.explanation ?? r.error}`).join('\n'),
  );
  assert.deepEqual(apiCalls, ['composite:1:true']);
  const labels = record.results.map((r) => r.label).join('\n');
  assert.match(labels, /Seed Data|setup/i);
});

test('loadProjectTest resolves by name, path, and file name; errors are meaningful', () => {
  const projectRoot = tempDir();
  writeProjectTest(projectRoot, 'helpers/seed.testcase.json', {
    formatVersion: 1,
    name: 'Seed Data',
    steps: [{ id: 's1', type: 'utility.comment', text: 'seed' }],
  });
  assert.equal(loadProjectTest(projectRoot, 'Seed Data').name, 'Seed Data');
  assert.equal(loadProjectTest(projectRoot, 'helpers/seed').name, 'Seed Data');
  assert.equal(loadProjectTest(projectRoot, 'helpers/seed.testcase.json').name, 'Seed Data');
  assert.equal(loadProjectTest(projectRoot, 'seed').name, 'Seed Data');

  assert.throws(
    () => loadProjectTest(projectRoot, 'Missing Test'),
    /Linked test "Missing Test" was not found in the project folder.*Available tests: Seed Data/,
  );
  assert.throws(
    () => loadProjectTest(null, 'Seed Data'),
    /no project is open/,
  );
  assert.throws(
    () => loadProjectTest(projectRoot, '../outside'),
    /outside the project folder/,
  );

  writeProjectTest(projectRoot, 'other/seed-copy.testcase.json', {
    formatVersion: 1,
    name: 'Seed Data',
    steps: [{ id: 's1', type: 'utility.comment', text: 'copy' }],
  });
  assert.throws(
    () => loadProjectTest(projectRoot, 'Seed Data'),
    /matches more than one test.*helpers\/seed\.testcase\.json.*other\/seed-copy\.testcase\.json/,
  );
  // The path reference still picks one unambiguously.
  assert.equal(loadProjectTest(projectRoot, 'other/seed-copy').name, 'Seed Data');
});

test('project data file resolution: reads inside the project, clear errors outside/missing', () => {
  const projectRoot = tempDir();
  fs.mkdirSync(path.join(projectRoot, 'data'), { recursive: true });
  fs.writeFileSync(path.join(projectRoot, 'data', 'rows.csv'), 'A,B\n1,2\n');
  assert.equal(readProjectDataFile(projectRoot, 'data/rows.csv'), 'A,B\n1,2\n');
  assert.equal(
    resolveProjectDataPath(projectRoot, 'data/rows.csv'),
    path.join(projectRoot, 'data', 'rows.csv'),
  );
  assert.throws(
    () => readProjectDataFile(projectRoot, 'data/missing.csv'),
    /Data file "data\/missing\.csv" was not found in the project folder/,
  );
  assert.throws(
    () => readProjectDataFile(projectRoot, '../secret.csv'),
    /outside the project folder/,
  );
  assert.throws(
    () => readProjectDataFile(null, 'data/rows.csv'),
    /no project is open/,
  );
});
