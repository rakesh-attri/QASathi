/**
 * Run the same test against several connections (orgs) and keep the
 * results separated per connection.
 *
 * Sequential by default; parallel with a bounded concurrency when
 * asked. Each connection gets its own cloned test (connect steps are
 * rewritten to that connection's name), its own variables, and its
 * own drivers — pass a factory when each org needs a fresh browser
 * session, which is the normal case for parallel runs. One org
 * failing never hides or corrupts another org's result.
 */

import { runTestCase } from "./engine.js";
import type { Drivers, RunOptions, RunReport, Step, TestCase } from "./types.js";

export interface ConnectionTarget {
  /** Connection/org name, shown in the separated results. */
  name: string;
  /** Drivers for this org, or a factory producing fresh drivers. */
  drivers: Drivers | (() => Drivers | Promise<Drivers>);
  /** Variables only this connection's run starts with. */
  initialVariables?: Record<string, unknown>;
}

export interface MultiConnectionOptions extends RunOptions {
  /** Run connections in parallel instead of one after another. */
  parallel?: boolean;
  /** Maximum simultaneous runs in parallel mode. Default 4. */
  concurrency?: number;
  /**
   * Sequential mode only: stop after the first failing connection
   * instead of running the rest. Default false.
   */
  stopOnFailure?: boolean;
  /**
   * Rewrite salesforce.connect steps (and the test's connection) to
   * each target's name. Default true.
   */
  rewriteConnectSteps?: boolean;
}

export interface ConnectionRunResult {
  connection: string;
  report: RunReport;
}

export interface MultiConnectionReport {
  testName: string;
  status: "passed" | "failed";
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  parallel: boolean;
  /** One entry per executed connection, in target order. */
  results: ConnectionRunResult[];
  summary: {
    /** Connections requested. */
    connections: number;
    /** Connections actually executed (less with stopOnFailure). */
    executed: number;
    passed: number;
    failed: number;
    steps: { total: number; passed: number; failed: number; skipped: number };
  };
}

/** Alias using org vocabulary. */
export type MultiOrgReport = MultiConnectionReport;

function cloneForConnection(test: TestCase, name: string, rewrite: boolean): TestCase {
  const clone = JSON.parse(JSON.stringify(test)) as TestCase;
  if (!rewrite) return clone;
  clone.connection = name;
  const walk = (steps: Step[] | undefined) => {
    for (const step of steps ?? []) {
      const record = step as Record<string, unknown>;
      if (step.type === "salesforce.connect") record.connection = name;
      walk(record.children as Step[] | undefined);
      walk(record.elseChildren as Step[] | undefined);
      walk(record.catchChildren as Step[] | undefined);
      walk(record.defaultChildren as Step[] | undefined);
      for (const branch of (record.cases as Array<{ children?: Step[] }> | undefined) ?? []) {
        walk(branch.children);
      }
    }
  };
  walk(clone.steps);
  return clone;
}

/**
 * Execute one test against every target connection. Throws a
 * plain-language error for an empty or duplicate-named target list,
 * an invalid concurrency, or debug stepping combined with parallel
 * runs (stepping is inherently one run at a time).
 */
export async function runTestAcrossConnections(
  test: TestCase,
  targets: ConnectionTarget[],
  options: MultiConnectionOptions = {},
): Promise<MultiConnectionReport> {
  if (!Array.isArray(targets) || targets.length === 0) {
    throw new Error(
      "Multi-connection run needs at least one connection target. Pass the orgs to run against, each with its own drivers.",
    );
  }
  const names = targets.map((target) => target.name?.trim());
  if (names.some((name) => !name)) {
    throw new Error("Every connection target needs a name so results can be told apart per org.");
  }
  const duplicate = names.find((name, i) => names.indexOf(name) !== i);
  if (duplicate) {
    throw new Error(
      `Connection name "${duplicate}" is used twice. Give each org a unique name so its results stay separated.`,
    );
  }
  const parallel = options.parallel === true;
  const concurrency = options.concurrency ?? (parallel ? Math.min(4, targets.length) : 1);
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > targets.length) {
    throw new Error(
      `Concurrency must be a whole number between 1 and ${targets.length} (the number of connections); got ${String(options.concurrency)}.`,
    );
  }
  if (parallel && (options.mode === "debug" || options.debugGate || options.breakpoints?.length)) {
    throw new Error(
      "Debug stepping runs one connection at a time. Run the connections sequentially, or use run/builder mode for parallel execution.",
    );
  }
  if (options.stopOnFailure && parallel) {
    throw new Error(
      "stopOnFailure only applies to sequential runs; parallel runs always finish every connection. Remove one of the two options.",
    );
  }

  const now = options.now ?? (() => Date.now());
  const startedMs = now();
  const {
    parallel: _parallel,
    concurrency: _concurrency,
    stopOnFailure,
    rewriteConnectSteps,
    ...runOptions
  } = options;

  const runOne = async (target: ConnectionTarget): Promise<ConnectionRunResult> => {
    const drivers =
      typeof target.drivers === "function"
        ? await (target.drivers as () => Drivers | Promise<Drivers>)()
        : target.drivers;
    const report = await runTestCase(
      cloneForConnection(test, target.name, rewriteConnectSteps !== false),
      drivers,
      {
        ...runOptions,
        connectionName: target.name,
        initialVariables: {
          ...(options.initialVariables ?? {}),
          ...(target.initialVariables ?? {}),
        },
      },
    );
    return { connection: target.name, report };
  };

  const results: ConnectionRunResult[] = [];
  if (!parallel) {
    for (const target of targets) {
      const result = await runOne(target);
      results.push(result);
      if (stopOnFailure && result.report.status === "failed") break;
    }
  } else {
    const ordered: Array<ConnectionRunResult | undefined> = targets.map(() => undefined);
    let next = 0;
    const workers = Array.from({ length: concurrency }, async () => {
      while (next < targets.length) {
        const index = next++;
        ordered[index] = await runOne(targets[index]);
      }
    });
    await Promise.all(workers);
    results.push(...(ordered.filter(Boolean) as ConnectionRunResult[]));
  }

  const finishedMs = now();
  const passed = results.filter((r) => r.report.status === "passed").length;
  const steps = { total: 0, passed: 0, failed: 0, skipped: 0 };
  for (const { report } of results) {
    steps.total += report.summary.total;
    steps.passed += report.summary.passed;
    steps.failed += report.summary.failed;
    steps.skipped += report.summary.skipped;
  }
  return {
    testName: test.name,
    status:
      results.length === targets.length && passed === results.length ? "passed" : "failed",
    startedAt: new Date(startedMs).toISOString(),
    finishedAt: new Date(finishedMs).toISOString(),
    durationMs: Math.max(0, finishedMs - startedMs),
    parallel,
    results,
    summary: {
      connections: targets.length,
      executed: results.length,
      passed,
      failed: results.length - passed,
      steps,
    },
  };
}

/** Alias using org vocabulary. */
export const runTestMultiOrg = runTestAcrossConnections;
