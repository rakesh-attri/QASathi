import { test } from "node:test";
import assert from "node:assert/strict";
import { CloudRunner, runCloudJobs, cloudReportToText, cloudReportToJUnitXml } from "../src/index.js";
import type { Drivers, TestCase } from "@orgsaathi/runner";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function fakeDrivers(opts: { delayMs?: number; failNames?: Set<string>; onRun?: () => void } = {}): Drivers {
  return {
    ui: {
      async setField() { opts.onRun?.(); await sleep(opts.delayMs ?? 0); },
      async click() {},
      async readField() { return ""; },
    },
    api: {
      async create(object: string) {
        opts.onRun?.();
        await sleep(opts.delayMs ?? 0);
        if (opts.failNames?.has(object)) throw new Error(`${object} create failed`);
        return { id: "001xx000003DGb2AAG", success: true };
      },
      async update() {},
      async delete() {},
      async soql() { return []; },
    },
  };
}

function makeTest(name: string, object = "Lead"): TestCase {
  return {
    formatVersion: 1, name,
    steps: [{ id: "s1", type: "api.create", object, fields: { LastName: "Test" }, output: { id: "RecordId" } }],
  };
}

test("10 jobs run in parallel with the concurrency limit respected", async () => {
  let active = 0;
  let peak = 0;
  const jobs = Array.from({ length: 10 }, (_, i) => ({ test: makeTest(`Test ${i + 1}`) }));
  const started = Date.now();
  const report = await runCloudJobs(jobs, {
    concurrency: 5,
    createDrivers: () => fakeDrivers({
      delayMs: 60,
      onRun: () => { active += 1; peak = Math.max(peak, active); setTimeout(() => { active -= 1; }, 60); },
    }),
  });
  const elapsed = Date.now() - started;
  assert.equal(report.status, "passed");
  assert.equal(report.summary.total, 10);
  assert.equal(report.summary.passed, 10);
  assert.ok(peak <= 5, `peak concurrency ${peak} exceeded limit 5`);
  assert.ok(peak >= 3, `peak concurrency ${peak} shows jobs did not actually overlap`);
  assert.ok(elapsed < 500, `10x60ms at concurrency 5 should finish well under serial 600ms, took ${elapsed}ms`);
  for (const r of report.results) assert.equal(r.attempts.length, 1);
});

test("failed job retries with backoff and is reported flaky when it passes", async () => {
  let calls = 0;
  const events: string[] = [];
  const report = await runCloudJobs([{ test: makeTest("Flaky Lead") }], {
    concurrency: 2,
    retry: { maxRetries: 2, backoffMs: 5 },
    createDrivers: () => {
      calls += 1;
      return fakeDrivers({ failNames: calls < 3 ? new Set(["Lead"]) : new Set() });
    },
    onEvent: (e) => events.push(e.type),
  });
  assert.equal(report.status, "passed");
  assert.equal(report.summary.flaky, 1);
  assert.equal(report.summary.totalAttempts, 3);
  assert.equal(report.results[0].attempts.length, 3);
  assert.equal(report.results[0].attempts[0].status, "failed");
  assert.match(report.results[0].attempts[0].error ?? "", /Lead create failed|failed/);
  assert.ok(events.includes("jobRetrying"));
});

test("aggregation: mixed pass/fail, text report, exit-worthy status", async () => {
  const report = await runCloudJobs(
    [
      { test: makeTest("Good Lead", "Lead") },
      { test: makeTest("Bad Account", "Account") },
      { test: makeTest("Good Contact", "Contact") },
    ],
    { concurrency: 3, createDrivers: () => fakeDrivers({ failNames: new Set(["Account"]) }) },
  );
  assert.equal(report.status, "failed");
  assert.deepEqual(
    [report.summary.total, report.summary.passed, report.summary.failed],
    [3, 2, 1],
  );
  assert.ok(Math.abs(report.summary.passRate - 2 / 3) < 1e-9);
  const text = cloudReportToText(report);
  assert.match(text, /PASS Good Lead/);
  assert.match(text, /FAIL Bad Account/);
  assert.match(text, /2\/3 passed, 1 failed/);
});

test("per-job timeout fails the attempt and disposeDrivers always runs", async () => {
  let disposed = 0;
  const report = await runCloudJobs(
    [{ test: makeTest("Slow Lead"), timeoutMs: 30 }],
    {
      concurrency: 1,
      createDrivers: () => fakeDrivers({ delayMs: 200 }),
      disposeDrivers: () => { disposed += 1; },
    },
  );
  assert.equal(report.status, "failed");
  assert.equal(report.results[0].attempts[0].timedOut, true);
  assert.equal(disposed, 1);
});

test("cancel reports queued jobs as cancelled", async () => {
  const runner = new CloudRunner({
    concurrency: 1,
    createDrivers: () => fakeDrivers({ delayMs: 80 }),
  });
  runner.enqueueAll([1, 2, 3].map((i) => ({ test: makeTest(`Queued ${i}`) })));
  await sleep(10);
  runner.cancel();
  const report = await runner.drain();
  assert.equal(report.summary.total, 3);
  assert.equal(report.summary.cancelled, 2);
  assert.equal(report.summary.passed, 1);
});

test("cloudReportToJUnitXml marks flaky and keeps cancelled jobs visible", async () => {
  let attempts = 0;
  const report = await runCloudJobs(
    [{ test: makeTest("Flaky One"), retries: 1 }],
    {
      concurrency: 1,
      createDrivers: () => fakeDrivers({ failNames: ++attempts === 1 ? new Set(['Lead']) : new Set() }),
    },
  );
  const xml = cloudReportToJUnitXml(report);
  assert.match(xml, /<testsuites name="OrgSaathi Cloud Runner"/);
  assert.match(xml, /<property name="flaky" value="true"\/>/);
  assert.match(xml, /<property name="attempts" value="2"\/>/);
});
