# Cloud Runner

The Cloud Runner executes many OrgSaathi tests in parallel. The engine
(`packages/cloud-runner`) is the same code in three places:

1. **Local parallel runs** — the desktop app and CLI create a
   `CloudRunner` with a Playwright + Salesforce driver factory.
2. **CI** — `runCloudJobs()` in a job step; the aggregated report
   decides the exit code.
3. **Hosted service** — worker containers (below) pull jobs from a
   queue and run the identical engine. Only the job source and the
   driver factory differ; scheduling, retries, timeouts, and reporting
   are shared, so a test that passes locally behaves the same hosted.

## Engine behaviour

- FIFO job queue with a bounded worker pool (`concurrency`, default 4).
- Fresh drivers per attempt: jobs never share a browser or API session.
- Retry policy: `maxRetries`, fixed or computed backoff, optional
  `shouldRetry` predicate for transient-only retries. A job that passes
  after retrying is reported as **flaky**, never silently green.
- Per-job or pool-wide attempt timeout; a timeout is a failed attempt.
- Cancellation: queued jobs are reported `cancelled`, running jobs finish.
- Events (`jobQueued`, `jobStarted`, `jobRetrying`, `jobFinished`,
  `runFinished`) stream progress to the UI or a log.
- Aggregated report: per-test status, attempts, durations, final Runner
  report, pass rate, flaky count. `cloudReportToText()` renders it.

## Hosted deployment

A hosted worker is a stateless container: it receives a job bundle
(test JSON files, environment profile, encrypted session material),
runs `runCloudJobs()` with the Playwright driver factory, streams
events back, and uploads the aggregated report plus failure
screenshots/videos as artifacts. Scale by adding containers; the
queue (any durable queue: SQS, Redis, Postgres `SKIP LOCKED`) owns
distribution, each worker owns its concurrency limit.

Reference worker image: `packages/cloud-runner/Dockerfile`. It builds
the monorepo packages the worker needs, installs Playwright Chromium,
and starts `worker.js`, which reads a job bundle path from
`ORGSAATHI_JOB_BUNDLE`, runs it, and writes `report.json` next to it.
Secrets arrive as environment variables from the platform secret
store; they are never written into the image or the report.

Sizing guidance: one Chromium per concurrent job, roughly 500 MB RAM
per worker slot; concurrency 4 on a 2 vCPU / 4 GB container is a sane
starting point. Set a per-job timeout so a hung org page cannot hold a
slot forever.
