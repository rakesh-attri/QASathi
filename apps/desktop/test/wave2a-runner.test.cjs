'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { RunnerService } = require('../dist-electron/services/runner-service.js');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'orgsaathi-wave2a-runner-'));
}

const session = async () => ({
  instanceUrl: 'https://qa.my.salesforce.com',
  accessToken: 'token-not-logged',
  frontDoorUrl: 'https://qa.my.salesforce.com/secur/frontdoor.jsp?sid=secret',
});

async function waitFor(condition, what) {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function fakeDrivers(calls, { screenshot = true } = {}) {
  let shots = 0;
  return async () => ({
    ui: {
      connect: async (connection) => { calls.push(`connect:${connection}`); },
      setField: async (step) => { calls.push(`set:${step.field ?? step.label}=${step.value}`); },
      click: async (step) => {
        calls.push(`click:${step.label}`);
        if (step.label === 'Explode') throw new Error('Button "Explode" was not found.');
      },
      readField: async () => 'New',
      ...(screenshot
        ? { screenshot: async () => `shot-${++shots}.png` }
        : {}),
      close: async () => {},
    },
    api: {
      create: async () => ({ id: '001AAA' }),
      update: async () => {},
      delete: async () => {},
      soql: async () => [{ Id: '001AAA', Status: 'New' }],
    },
  });
}

const setVar = (id, variable, value) => ({ id, type: 'data.setVariable', variable, value });

test('debug session: pause, step forward/back, resume, record in history', async () => {
  const calls = [];
  const states = [];
  const finished = [];
  const service = new RunnerService({
    session,
    runsDir: tempDir(),
    onEvent: () => {},
    onDebugState: (state) => states.push(state),
    onRecordFinished: (record, kind) => finished.push({ record, kind }),
    createDrivers: fakeDrivers(calls),
  });
  const testCase = {
    formatVersion: 1,
    name: 'Debug Me',
    steps: [setVar('s1', 'A', '1'), setVar('s2', 'B', '2'), { id: 's3', type: 'ui.click', label: 'Save' }],
  };
  const initial = await service.startDebug({ testCase });
  assert.equal(initial.mode, 'debug');
  assert.equal(initial.status, 'paused');
  assert.equal(initial.currentStep.path, '1');
  assert.deepEqual(calls, []);

  const stepped = service.debugStepForward(initial.sessionId);
  assert.ok(stepped);
  await waitFor(
    () => service.debugState()?.status === 'paused' && service.debugState()?.currentStep?.path === '2',
    'pause before step 2',
  );
  assert.equal(service.debugState().variables.A, '1');

  // Step back replays from the start and pauses before step 1.
  const back = await service.debugStepBack(initial.sessionId);
  assert.equal(back.status, 'paused');
  assert.equal(back.currentStep.path, '1');
  assert.equal(back.attempt, 2);

  service.debugResume(initial.sessionId);
  await waitFor(() => service.debugState()?.status === 'finished', 'debug finish');
  const final = service.debugState();
  assert.equal(final.record.status, 'passed');
  assert.equal(final.record.mode, 'debug');
  assert.deepEqual(calls, ['click:Save']);
  assert.equal(service.history()[0].id, initial.sessionId);
  assert.equal(finished.length, 1);
  assert.equal(finished[0].kind, 'debug');
  assert.ok(states.length > 0, 'state events streamed');
  assert.throws(() => service.debugStepForward(initial.sessionId), /not paused/);
  assert.throws(() => service.debugResume('nope'), /No debug session is active/);
});

test('builder session screenshots every step and pauses on failure', async () => {
  const calls = [];
  const service = new RunnerService({
    session,
    runsDir: tempDir(),
    onEvent: () => {},
    createDrivers: fakeDrivers(calls),
  });
  const testCase = {
    formatVersion: 1,
    name: 'Builder Me',
    steps: [
      setVar('s1', 'A', '1'),
      { id: 's2', type: 'ui.click', label: 'Explode' },
      setVar('s3', 'B', '2'),
    ],
  };
  const initial = await service.startDebug({ testCase, mode: 'builder' });
  await waitFor(
    () => service.debugState()?.status === 'paused' && service.debugState()?.pauseReason === 'error',
    'builder error pause',
  );
  const paused = service.debugState();
  assert.equal(paused.mode, 'builder');
  assert.equal(paused.lastResult.status, 'failed');
  assert.ok(paused.lastResult.screenshot, 'failure screenshot attached');
  assert.ok(paused.results[0].screenshot, 'per-step screenshot attached in builder mode');
  service.debugAbort(initial.sessionId);
  await waitFor(() => service.debugState()?.status === 'finished', 'builder finish');
  assert.equal(service.debugState().record.status, 'aborted');
});

test('failure screenshot guarantee surfaces screenshotError; opt-out stays silent', async () => {
  const testCase = {
    formatVersion: 1,
    name: 'Screenshot Guarantee',
    steps: [{ id: 's1', type: 'ui.click', label: 'Explode' }],
  };
  const noShots = new RunnerService({
    session,
    runsDir: tempDir(),
    onEvent: () => {},
    createDrivers: fakeDrivers([], { screenshot: false }),
  });
  const record = await noShots.start({ testCase, recordVideo: false });
  assert.equal(record.status, 'failed');
  assert.match(record.results[0].screenshotError, /No screenshot is attached/);

  const optedOut = new RunnerService({
    session,
    runsDir: tempDir(),
    onEvent: () => {},
    createDrivers: fakeDrivers([], { screenshot: false }),
  });
  const record2 = await optedOut.start({
    testCase,
    recordVideo: false,
    screenshotOnFailure: false,
  });
  assert.equal(record2.status, 'failed');
  assert.equal(record2.results[0].screenshotError, undefined);
});

test('Add & Do single-step run works; empty/invalid tests fail readably', async () => {
  const calls = [];
  const service = new RunnerService({
    session,
    runsDir: tempDir(),
    onEvent: () => {},
    createDrivers: fakeDrivers(calls),
  });
  const singleStepCase = {
    formatVersion: 1,
    name: 'Create Lead — single step',
    connection: 'QA Org',
    steps: [
      {
        id: 'screen-1',
        type: 'ui.screen',
        object: 'Lead',
        screen: 'New',
        children: [
          { id: 'step-9', type: 'ui.setField', object: 'Lead', field: 'LastName', value: 'Sharma' },
        ],
      },
    ],
  };
  const record = await service.start({
    testCase: singleStepCase,
    pauseOnError: false,
    recordVideo: false,
    retryCount: 0,
  });
  assert.equal(record.status, 'passed');
  assert.equal(record.results.find((r) => r.stepId === 'step-9').status, 'passed');
  assert.deepEqual(calls, ['connect:QA Org', 'set:LastName=Sharma']);

  await assert.rejects(
    () => service.start({ testCase: { formatVersion: 1, name: 'Empty', steps: [] } }),
    /no steps/,
  );
  await assert.rejects(
    () => service.start({ testCase: { formatVersion: 1, name: 'Bad', steps: [{ type: 'nope.nope' }] } }),
    /cannot run because it has problems/,
  );
});

test('multi-org run separates results per connection (same org, two personas)', async () => {
  const driverSessions = [];
  const finished = [];
  const service = new RunnerService({
    session,
    runsDir: tempDir(),
    onEvent: () => {},
    onRecordFinished: (record, kind) => finished.push({ record, kind }),
    sessionForTarget: async (target) => ({
      // Same org twice, as two personas: separation is by connection.
      instanceUrl: 'https://qa.my.salesforce.com',
      accessToken: `token-for-${target.personaId}`,
      frontDoorUrl: 'https://qa.my.salesforce.com/secur/frontdoor.jsp?sid=secret',
    }),
    createDrivers: async (driverSession) => {
      driverSessions.push(driverSession.connectionName);
      const calls = [];
      return {
        ui: {
          connect: async (connection) => { calls.push(connection); },
          setField: async () => {},
          click: async () => {},
          readField: async () => 'New',
          screenshot: async () => 'shot.png',
          close: async () => {},
        },
        api: { create: async () => ({}), update: async () => {}, delete: async () => {}, soql: async () => [] },
      };
    },
  });
  const testCase = {
    formatVersion: 1,
    name: 'Two Personas',
    connection: 'Admin',
    steps: [
      { id: 's1', type: 'salesforce.connect', connection: 'Admin' },
      { id: 's2', type: 'data.setVariable', variable: 'Who', value: '{PersonaLabel}' },
      { id: 's3', type: 'assert.value', actual: '{Who}', equals: '{PersonaLabel}' },
    ],
  };
  const result = await service.runAcrossConnections({
    testCase,
    targets: [
      { personaId: 'persona-admin', name: 'Admin', variables: { PersonaLabel: 'admin-user' } },
      { personaId: 'persona-sales', name: 'Sales User', variables: { PersonaLabel: 'sales-user' } },
    ],
  });
  assert.equal(result.status, 'passed');
  assert.equal(result.summary.connections, 2);
  assert.equal(result.summary.passed, 2);
  assert.deepEqual(result.results.map((r) => r.connection), ['Admin', 'Sales User']);
  assert.deepEqual(driverSessions, ['Admin', 'Sales User']);
  for (const entry of result.results) {
    assert.equal(entry.record.connection, entry.connection);
    assert.equal(entry.record.status, 'passed');
    assert.ok(!JSON.stringify(entry.record).includes('token-for-'));
  }
  assert.equal(service.history().length, 2);
  assert.equal(finished.filter((f) => f.kind === 'multi-org').length, 2);

  await assert.rejects(
    () => service.runAcrossConnections({
      testCase,
      targets: [{ personaId: 'p1', name: 'Only One' }],
    }),
    /at least two connections/,
  );
  await assert.rejects(
    () => service.runAcrossConnections({
      testCase,
      targets: [
        { personaId: 'p1', name: 'Same' },
        { personaId: 'p2', name: 'Same' },
      ],
    }),
    /used twice/,
  );
});

test('PDF report export renders a real PDF from a run record', async () => {
  const service = new RunnerService({
    session,
    runsDir: tempDir(),
    onEvent: () => {},
    createDrivers: fakeDrivers([]),
  });
  const record = await service.start({
    testCase: {
      formatVersion: 1,
      name: 'Pdf Me',
      steps: [{ id: 's1', type: 'ui.click', label: 'Explode' }],
    },
    recordVideo: false,
  });
  const pdf = await service.reportPdf(record);
  assert.equal(Buffer.from(pdf.subarray(0, 4)).toString(), '%PDF');
  assert.ok(pdf.length > 500);
});
