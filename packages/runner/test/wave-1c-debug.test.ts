import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createBuilderSession,
  createDebugSession,
  createRunSession,
  reportToPdf,
  runTestAcrossConnections,
  runTestCase,
  type Drivers,
  type RunReport,
  type TestCase,
} from "../src/index.js";

function fakeDrivers(calls: string[] = []): Drivers & { screenshots: number } {
  const drivers = {
    screenshots: 0,
    ui: {
      async connect(connection: string) { calls.push(`connect:${connection}`); },
      async setField(step: { label?: string; field?: string; value: string }) {
        calls.push(`set:${step.label ?? step.field}=${step.value}`);
      },
      async click(step: { label: string }) { calls.push(`click:${step.label}`); },
      async readField() { return "New"; },
      async screenshot() { drivers.screenshots++; return `shot-${drivers.screenshots}.png`; },
    },
    api: {
      async create(_object: string, fields: Record<string, string>) {
        calls.push(`create:${fields.LastName ?? ""}`);
        return { ...fields, id: "001AAA" };
      },
      async update() {},
      async delete() {},
      async soql() { return [{ Id: "001AAA", Status: "New" }]; },
    },
  };
  return drivers as Drivers & { screenshots: number };
}

const setVar = (variable: string, value: string) => ({
  type: "data.setVariable", variable, value,
});

async function waitFor(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const threeSteps: TestCase = {
  formatVersion: 1,
  name: "Debug Me",
  steps: [setVar("A", "1"), setVar("B", "2"), { type: "ui.click", label: "Save" }],
};

test("debug session pauses before each step; step forward executes exactly one", async () => {
  const calls: string[] = [];
  const session = createDebugSession(threeSteps, fakeDrivers(calls));
  const finished = session.start();
  await waitFor(() => session.getState().status === "paused", "first pause");
  let state = session.getState();
  assert.equal(state.mode, "debug");
  assert.equal(state.pauseReason, "step");
  assert.equal(state.currentStep?.path, "1");
  assert.deepEqual(state.results, []);
  assert.deepEqual(calls, []);

  assert.equal(session.stepForward(), true);
  await waitFor(
    () => session.getState().status === "paused" && session.getState().currentStep?.path === "2",
    "pause before step 2",
  );
  state = session.getState();
  assert.equal(state.results.length, 1);
  assert.equal(state.results[0].status, "passed");
  assert.equal(state.variables.A, "1", "snapshot before step 2 includes step 1 output");

  assert.equal(session.resume(), true);
  const report = await finished;
  assert.equal(report.status, "passed");
  assert.equal(report.mode, "debug");
  assert.deepEqual(calls, ["click:Save"]);
  assert.equal(session.getState().status, "finished");
  assert.equal(session.stepForward(), false, "nothing to step after finishing");
});

test("step backward replays from the start with fresh drivers and pauses at the previous step", async () => {
  const attempts: string[][] = [];
  const session = createDebugSession(threeSteps, () => {
    const calls: string[] = [];
    attempts.push(calls);
    return fakeDrivers(calls);
  });
  const finished = session.start();
  await waitFor(() => session.getState().status === "paused", "first pause");
  assert.equal(await session.stepBackward(), false, "no step before the first");

  session.stepForward();
  await waitFor(() => session.getState().currentStep?.path === "2", "pause at 2");
  session.stepForward();
  await waitFor(() => session.getState().currentStep?.path === "3", "pause at 3");
  assert.equal(session.getState().variables.B, "2");

  assert.equal(await session.stepBackward(), true);
  const state = session.getState();
  assert.equal(state.attempt, 2);
  assert.equal(state.status, "paused");
  assert.equal(state.currentStep?.path, "2", "paused before the previous step");
  assert.equal(state.variables.A, "1");
  assert.equal(state.variables.B, undefined, "step 2 has not run in the replay");
  assert.equal(state.results.length, 1, "results rebuilt by replay, not duplicated");
  assert.equal(attempts.length, 2, "driver factory called again for the replay");
  assert.deepEqual(attempts[1], [], "replay had not reached the click yet");

  session.resume();
  const report = await finished;
  assert.equal(report.status, "passed");
  assert.deepEqual(attempts[1], ["click:Save"]);
});

test("step backward from finished and from an error pause", async () => {
  const session = createDebugSession(threeSteps, () => fakeDrivers([]));
  const finished = session.start();
  await waitFor(() => session.getState().status === "paused", "first pause");
  session.resume();
  await finished;
  assert.equal(session.getState().status, "finished");
  assert.equal(await session.stepBackward(), true);
  assert.equal(session.getState().currentStep?.path, "3", "paused before the last step");
  session.resume();
  await waitFor(() => session.getState().status === "finished", "replay finish");

  const failing: TestCase = {
    formatVersion: 1, name: "Failing",
    steps: [setVar("A", "1"), { type: "utility.fail", message: "boom" }, setVar("B", "2")],
  };
  const debug = createDebugSession(failing, fakeDrivers([]));
  const done = debug.start();
  await waitFor(() => debug.getState().status === "paused", "first pause");
  debug.resume();
  await waitFor(
    () => debug.getState().status === "paused" && debug.getState().pauseReason === "error",
    "error pause",
  );
  assert.equal(debug.getState().lastResult?.error, "boom");
  assert.equal(await debug.stepBackward(), true);
  assert.equal(debug.getState().currentStep?.path, "2", "replayed to before the failed step");
  debug.abort();
  const report = await done;
  assert.equal(report.aborted, true);
  assert.equal(report.status, "failed");
});

test("pause and resume in run mode; breakpoints pause builder sessions", async () => {
  const session = createRunSession(threeSteps, fakeDrivers([]), { mode: "run" });
  const finished = session.start();
  assert.equal(session.pause(), true);
  await waitFor(() => session.getState().status === "paused", "pause before a step");
  const pausedAt = session.getState().currentStep?.path;
  assert.ok(pausedAt === "2" || pausedAt === "3", `paused at ${pausedAt}`);
  assert.equal(session.resume(), true);
  assert.equal((await finished).status, "passed");

  const builder = createBuilderSession(threeSteps, fakeDrivers([]), { breakpoints: ["3"] });
  const builderDone = builder.start();
  await waitFor(
    () => builder.getState().status === "paused" && builder.getState().pauseReason === "breakpoint",
    "breakpoint pause",
  );
  assert.equal(builder.getState().currentStep?.path, "3");
  builder.setBreakpoints([]);
  builder.resume();
  assert.equal((await builderDone).status, "passed");
});

test("builder mode screenshots every step and pauses on failure; run mode does neither", async () => {
  const testCase: TestCase = {
    formatVersion: 1, name: "Modes",
    steps: [
      setVar("A", "1"),
      { type: "utility.fail", message: "broken" },
      setVar("B", "2"),
    ],
  };
  const builderDrivers = fakeDrivers([]);
  const builder = createBuilderSession(testCase, builderDrivers);
  const done = builder.start();
  await waitFor(
    () => builder.getState().status === "paused" && builder.getState().pauseReason === "error",
    "builder error pause",
  );
  assert.equal(builder.getState().variables.A, "1", "variables inspectable at the pause");
  assert.equal(builder.resume(), true, "continue past the failure");
  const builderReport = await done;
  assert.equal(builderReport.status, "failed");
  assert.equal(builderReport.mode, "builder");
  assert.equal(builderReport.variables.B, "2", "later steps ran after continue");
  assert.ok(builderReport.results[0].screenshot, "passed step has a builder screenshot");
  assert.ok(builderReport.results[1].screenshot, "failed step has a screenshot");

  const runReport = await runTestCase(testCase, fakeDrivers([]));
  assert.equal(runReport.mode, "run");
  assert.equal(runReport.variables.B, undefined, "run mode stops at the failure");
  assert.equal(runReport.results[0].screenshot, undefined, "no per-step screenshot in run mode");
  assert.ok(runReport.results[1].screenshot, "failure screenshot still captured in run mode");
  assert.equal(runReport.results[2].status, "skipped");
});

test("debug abort still runs teardown and reports aborted", async () => {
  const calls: string[] = [];
  const testCase: TestCase = {
    formatVersion: 1, name: "Abort Me", teardownTest: "Clean",
    steps: [setVar("A", "1"), { type: "ui.click", label: "Save" }],
  };
  const session = createDebugSession(testCase, fakeDrivers(calls), {
    loadTest: () => ({
      formatVersion: 1, name: "Clean",
      steps: [{ type: "ui.click", label: "CleanUp" }],
    }),
  });
  const done = session.start();
  await waitFor(() => session.getState().status === "paused", "first pause");
  session.stepForward();
  await waitFor(() => session.getState().currentStep?.path === "2", "pause at 2");
  assert.equal(session.abort(), true);
  const report = await done;
  assert.equal(report.aborted, true);
  assert.equal(report.status, "failed", "an aborted run is never reported as passed");
  assert.deepEqual(calls, ["click:CleanUp"], "teardown ran, main click did not");
  assert.equal(report.results.find((r) => r.path === "2")?.status, "skipped");
});

test("breakpoints need a pause driver; unknown modes are rejected", async () => {
  await assert.rejects(
    runTestCase(threeSteps, fakeDrivers([]), { breakpoints: ["2"] }),
    /Breakpoints are set but nothing can pause/,
  );
  const seen: string[] = [];
  const report = await runTestCase(threeSteps, fakeDrivers([]), {
    breakpoints: ["2"],
    onBreakpoint: async (info) => { seen.push(info.path); return "continue"; },
  });
  assert.equal(report.status, "passed");
  assert.deepEqual(seen, ["2"]);
  await assert.rejects(
    runTestCase(threeSteps, fakeDrivers([]), { mode: "turbo" as never }),
    /Unknown run mode "turbo"/,
  );
});

test("failure screenshot guarantee: attached, explained, or explicitly off", async () => {
  const failing: TestCase = {
    formatVersion: 1, name: "Shot",
    steps: [{ type: "utility.fail", message: "kaput" }],
  };
  const withShot = await runTestCase(failing, fakeDrivers([]));
  assert.equal(withShot.results[0].screenshot, "shot-1.png");
  assert.equal(withShot.results[0].screenshotError, undefined);

  const noShotDrivers = fakeDrivers([]);
  delete (noShotDrivers.ui as { screenshot?: unknown }).screenshot;
  const noShot = await runTestCase(failing, noShotDrivers);
  assert.equal(noShot.results[0].screenshot, undefined);
  assert.match(noShot.results[0].screenshotError ?? "", /does not provide screenshots/);
  assert.equal(noShot.results[0].error, "kaput", "original error is never masked");

  const throwingDrivers = fakeDrivers([]);
  throwingDrivers.ui.screenshot = async () => { throw new Error("camera busy"); };
  const thrown = await runTestCase(failing, throwingDrivers);
  assert.match(thrown.results[0].screenshotError ?? "", /capture failed: camera busy/);
  assert.equal(thrown.results[0].error, "kaput");

  const off = await runTestCase(failing, fakeDrivers([]), { screenshotOnFailure: false });
  assert.equal(off.results[0].screenshot, undefined);
  assert.equal(off.results[0].screenshotError, undefined);
});

test("per-step screenshot option and screenshot step honesty", async () => {
  const testCase: TestCase = {
    formatVersion: 1, name: "Shots",
    steps: [
      { ...setVar("A", "1"), captureScreenshot: true },
      setVar("B", "2"),
      { type: "ui.screenshot" },
    ],
  };
  const report = await runTestCase(testCase, fakeDrivers([]));
  assert.equal(report.status, "passed", JSON.stringify(report.results));
  assert.ok(report.results[0].screenshot, "explicit per-step capture attached");
  assert.equal(report.results[1].screenshot, undefined);
  assert.ok(report.results[2].screenshot, "screenshot step result carries the shot");

  const each = await runTestCase(testCase, fakeDrivers([]), { screenshotEachStep: true });
  assert.ok(each.results.every((r) => r.screenshot), "every step captured");

  const noShotDrivers = fakeDrivers([]);
  delete (noShotDrivers.ui as { screenshot?: unknown }).screenshot;
  const explicit = await runTestCase(
    { formatVersion: 1, name: "X", steps: [{ ...setVar("A", "1"), captureScreenshot: true }] },
    noShotDrivers,
  );
  assert.equal(explicit.status, "failed", "explicit capture that cannot happen fails the step");
  assert.match(explicit.results[0].error ?? "", /requested screenshot could not be captured/);

  const shotStep = await runTestCase(
    { formatVersion: 1, name: "X", steps: [{ type: "ui.screenshot" }] },
    noShotDrivers,
  );
  assert.equal(shotStep.status, "failed");
  assert.match(shotStep.results[0].error ?? "", /must produce a screenshot/);
});

test("multi-connection sequential: separated results, rewritten connect, isolated variables", async () => {
  const testCase: TestCase = {
    formatVersion: 1, name: "Every Org", connection: "Original",
    steps: [
      { type: "salesforce.connect", connection: "Original" },
      { type: "assert.value", actual: "{OrgName}", equals: "{Expected}" },
      setVar("Done", "{OrgName}"),
    ],
  };
  const callsA: string[] = [];
  const callsB: string[] = [];
  const result = await runTestAcrossConnections(testCase, [
    { name: "Sandbox", drivers: fakeDrivers(callsA), initialVariables: { OrgName: "Sandbox", Expected: "Sandbox" } },
    { name: "Production", drivers: fakeDrivers(callsB), initialVariables: { OrgName: "Production", Expected: "Wrong" } },
  ]);
  assert.equal(result.status, "failed", "one org failed");
  assert.equal(result.parallel, false);
  assert.deepEqual(result.results.map((r) => r.connection), ["Sandbox", "Production"]);
  assert.equal(result.results[0].report.status, "passed");
  assert.equal(result.results[0].report.connection, "Sandbox");
  assert.equal(result.results[0].report.variables.Done, "Sandbox");
  assert.equal(result.results[1].report.status, "failed");
  assert.equal(result.results[1].report.variables.Done, undefined);
  assert.deepEqual(callsA, ["connect:Sandbox"], "connect step rewritten per org");
  assert.deepEqual(callsB, ["connect:Production"]);
  assert.deepEqual(result.summary, {
    connections: 2, executed: 2, passed: 1, failed: 1,
    steps: { total: 6, passed: 4, failed: 1, skipped: 1 },
  });
});

test("multi-connection parallel: bounded concurrency, order preserved, results separated", async () => {
  let active = 0;
  let maxActive = 0;
  const makeDrivers = (name: string): Drivers => {
    const drivers = fakeDrivers([]);
    drivers.ui.click = async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, name === "A" ? 40 : 10));
      active--;
    };
    return drivers;
  };
  const testCase: TestCase = {
    formatVersion: 1, name: "Parallel",
    steps: [{ type: "ui.click", label: "Save" }, setVar("Org", "{OrgName}")],
  };
  const result = await runTestAcrossConnections(
    testCase,
    ["A", "B", "C"].map((name) => ({
      name,
      drivers: () => makeDrivers(name),
      initialVariables: { OrgName: name },
    })),
    { parallel: true, concurrency: 2 },
  );
  assert.equal(result.status, "passed");
  assert.equal(result.parallel, true);
  assert.deepEqual(result.results.map((r) => r.connection), ["A", "B", "C"]);
  assert.deepEqual(result.results.map((r) => r.report.variables.Org), ["A", "B", "C"]);
  assert.equal(maxActive, 2, "concurrency bound respected and parallelism real");
});

test("multi-connection validation and stopOnFailure", async () => {
  await assert.rejects(runTestAcrossConnections(threeSteps, []), /at least one connection/);
  await assert.rejects(
    runTestAcrossConnections(threeSteps, [
      { name: "A", drivers: fakeDrivers([]) },
      { name: "A", drivers: fakeDrivers([]) },
    ]),
    /used twice/,
  );
  await assert.rejects(
    runTestAcrossConnections(threeSteps, [{ name: "A", drivers: fakeDrivers([]) }], { concurrency: 5 }),
    /Concurrency must be/,
  );
  await assert.rejects(
    runTestAcrossConnections(
      threeSteps,
      [{ name: "A", drivers: fakeDrivers([]) }, { name: "B", drivers: fakeDrivers([]) }],
      { parallel: true, mode: "debug" },
    ),
    /one connection at a time/,
  );
  const failing: TestCase = {
    formatVersion: 1, name: "F", steps: [{ type: "utility.fail", message: "no" }],
  };
  const stopped = await runTestAcrossConnections(
    failing,
    [
      { name: "A", drivers: fakeDrivers([]) },
      { name: "B", drivers: fakeDrivers([]) },
    ],
    { stopOnFailure: true },
  );
  assert.equal(stopped.summary.executed, 1);
  assert.equal(stopped.status, "failed");
});

function sampleReport(overrides: Partial<RunReport> = {}): RunReport {
  return {
    testName: "Create Lead (smoke)",
    status: "failed",
    startedAt: "2026-12-19T10:00:00.000Z",
    finishedAt: "2026-12-19T10:00:01.000Z",
    durationMs: 1000,
    connection: "Sandbox",
    mode: "run",
    results: [
      { stepId: "1", path: "1", type: "ui.setField", label: "Set the Last Name field to Sharma", status: "passed", durationMs: 120 },
      {
        stepId: "2", path: "2", type: "ui.assert", label: "Check the Status field equals \"New\"",
        status: "failed", durationMs: 80,
        error: "Expected the Status field to equal \"New\" but found \"Working\".",
        explanation: "Stopped at \"Check the Status field\". Expected the Status field to equal \"New\" but found \"Working\".",
        screenshot: "shots/fail.png",
      },
      { stepId: "3", path: "3", type: "ui.click", label: "Click the Save button", status: "skipped", durationMs: 0 },
    ],
    summary: { total: 3, passed: 1, failed: 1, skipped: 1 },
    variables: {},
    ...overrides,
  };
}

test("PDF report: header, xref offsets, summary and step table content", () => {
  const pdf = reportToPdf(sampleReport());
  const text = Buffer.from(pdf).toString("latin1");
  assert.ok(text.startsWith("%PDF-1.4\n"));
  assert.ok(text.trimEnd().endsWith("%%EOF"));
  assert.match(text, /\/Type \/Catalog/);
  assert.match(text, /OrgSaathi run report/);
  assert.match(text, /Create Lead \\\(smoke\\\)/, "parentheses escaped");
  assert.match(text, /Status: failed/);
  assert.match(text, /1 passed, 1 failed, 1 skipped of 3 steps/);
  assert.match(text, /Connection: Sandbox/);
  assert.match(text, /Set the Last Name field to Sharma/);
  assert.match(text, /Screenshot: shots\/fail\.png/);
  // Every xref offset must point at its object header.
  const xrefAt = Number(/startxref\n(\d+)/.exec(text)?.[1]);
  assert.equal(text.slice(xrefAt, xrefAt + 4), "xref");
  const entries = [...text.slice(xrefAt).matchAll(/^(\d{10}) 00000 n $/gm)];
  assert.ok(entries.length >= 6, "xref entries present");
  entries.forEach((entry, i) => {
    const offset = Number(entry[1]);
    assert.ok(
      text.startsWith(`${i + 1} 0 obj`, offset),
      `xref offset for object ${i + 1} points at its header`,
    );
  });
});

test("PDF report paginates long runs and handles no runs", () => {
  const many = sampleReport({
    testName: "Long",
    results: Array.from({ length: 120 }, (_, i) => ({
      stepId: String(i + 1), path: String(i + 1), type: "utility.log",
      label: `Log step number ${i + 1} with a reasonably long description to wrap`,
      status: "passed" as const, durationMs: 1,
    })),
    summary: { total: 120, passed: 120, failed: 0, skipped: 0 },
    status: "passed",
  });
  const text = Buffer.from(reportToPdf([many, sampleReport()])).toString("latin1");
  const count = Number(/\/Count (\d+)/.exec(text)?.[1]);
  assert.ok(count > 1, `expected multiple pages, got ${count}`);
  assert.match(text, /run 1/);
  assert.match(text, /run 2/);

  const empty = Buffer.from(reportToPdf([])).toString("latin1");
  assert.ok(empty.startsWith("%PDF-"));
  assert.match(empty, /No runs to report/);
});
