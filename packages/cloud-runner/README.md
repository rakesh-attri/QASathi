# @orgsaathi/cloud-runner

Parallel execution engine for OrgSaathi: FIFO job queue, bounded
worker pool, retries with backoff, per-job timeouts, cancellation,
progress events, and an aggregated report with flaky detection.

```ts
import { runCloudJobs, cloudReportToText } from "@orgsaathi/cloud-runner";

const report = await runCloudJobs(
  tests.map((test) => ({ test })),
  {
    concurrency: 5,
    retry: { maxRetries: 1, backoffMs: 1000 },
    createDrivers: () => makePlaywrightAndApiDrivers(),
    disposeDrivers: (drivers) => closeDrivers(drivers),
  },
);
console.log(cloudReportToText(report));
process.exitCode = report.status === "passed" ? 0 : 1;
```

See `docs/cloud-runner.md` for hosted deployment.
