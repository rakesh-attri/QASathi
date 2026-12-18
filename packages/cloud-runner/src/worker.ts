/**
 * Hosted Cloud Runner worker entry point.
 *
 * Reads a job bundle (JSON: { tests: TestCase[], concurrency?, retries?,
 * timeoutMs? }) from ORGSAATHI_JOB_BUNDLE, runs it through the same
 * CloudRunner engine used locally with Playwright + Salesforce drivers,
 * writes report.json beside the bundle, and exits 0/1 by result.
 * Credentials come from ORGSAATHI_INSTANCE_URL / ORGSAATHI_ACCESS_TOKEN
 * and are never printed or written to the report.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { runCloudJobs, cloudReportToText } from "./index.js";
import type { CloudJob } from "./index.js";
import type { TestCase } from "@orgsaathi/runner";

interface JobBundle {
  tests: TestCase[];
  concurrency?: number;
  retries?: number;
  timeoutMs?: number;
}

export async function runWorker(
  bundlePath: string,
  env: Record<string, string | undefined> = process.env,
): Promise<number> {
  const bundle = JSON.parse(readFileSync(bundlePath, "utf8")) as JobBundle;
  if (!Array.isArray(bundle.tests) || bundle.tests.length === 0) {
    console.error("Job bundle has no tests.");
    return 2;
  }
  const instanceUrl = env.ORGSAATHI_INSTANCE_URL;
  const accessToken = env.ORGSAATHI_ACCESS_TOKEN;
  if (!instanceUrl || !accessToken) {
    console.error("Set ORGSAATHI_INSTANCE_URL and ORGSAATHI_ACCESS_TOKEN for the worker.");
    return 2;
  }
  // Imported lazily so engine-only consumers never load a browser stack.
  const { PlaywrightUiDriver, SalesforceApiDriver } = await import("@orgsaathi/playwright-driver");
  const { SalesforceRestClient } = await import("@orgsaathi/salesforce");
  const artifactDir = join(dirname(resolve(bundlePath)), "artifacts");

  const jobs: CloudJob[] = bundle.tests.map((test) => ({ test }));
  const report = await runCloudJobs(jobs, {
    concurrency: bundle.concurrency ?? 4,
    retry: { maxRetries: bundle.retries ?? 0, backoffMs: 1000 },
    timeoutMs: bundle.timeoutMs,
    createDrivers: (job) => ({
      ui: new PlaywrightUiDriver({
        baseUrl: instanceUrl,
        screenshotDir: join(artifactDir, job.id ?? job.test.name),
      }),
      api: new SalesforceApiDriver(
        new SalesforceRestClient({ instanceUrl, accessToken }),
      ),
    }),
    disposeDrivers: async (drivers) => {
      const ui = drivers.ui as { close?: () => Promise<void> };
      await ui.close?.().catch(() => undefined);
    },
    onEvent: (event) => {
      if (event.type === "jobFinished") {
        console.log(`${event.result.status.toUpperCase()} ${event.result.testName}`);
      }
    },
  });

  writeFileSync(join(dirname(resolve(bundlePath)), "report.json"), JSON.stringify(report, null, 2));
  console.log(cloudReportToText(report));
  return report.status === "passed" ? 0 : 1;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const bundlePath = process.env.ORGSAATHI_JOB_BUNDLE ?? process.argv[2];
  if (!bundlePath) {
    console.error("Usage: ORGSAATHI_JOB_BUNDLE=<bundle.json> node worker.js");
    process.exitCode = 2;
  } else {
    runWorker(bundlePath).then(
      (code) => { process.exitCode = code; },
      (err) => { console.error(err instanceof Error ? err.message : String(err)); process.exitCode = 1; },
    );
  }
}
