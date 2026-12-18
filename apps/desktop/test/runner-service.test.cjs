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
