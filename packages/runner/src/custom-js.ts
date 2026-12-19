/**
 * Sandboxed execution for utility.customJs steps.
 *
 * The user's code runs in a worker thread, inside a node:vm context
 * with string code generation disabled (no eval, no Function
 * constructor), and with no host objects exposed: variables cross
 * into the sandbox as JSON text and are parsed inside it, `log` is
 * defined inside it, and the result crosses back as JSON text.
 * That closes the usual vm escapes (log.constructor,
 * variables.constructor, this.constructor.constructor, ...) because
 * every object the code can touch belongs to the sandbox realm and
 * that realm cannot compile new code.
 *
 * The worker thread is what makes the timeout real: a synchronous
 * loop is stopped by the vm timeout, and an asynchronous loop that
 * never yields to timers (while (true) { await null; }) is stopped
 * by terminating the worker from the host.
 *
 * Inside the sandbox the code can use `variables` (a copy of the
 * run variables) and `log(...)`, and may `return` a JSON-like value
 * (object, array, string, number, boolean, null). It has no
 * require, process, fetch, timers, or filesystem access.
 */

import { Worker } from "node:worker_threads";

export interface SandboxedJsResult {
  /** The value the code returned (JSON-like), or undefined. */
  result: unknown;
  /** Lines passed to log() inside the sandbox, in order. */
  logs: string[];
}

const WORKER_SOURCE = [
  "const { parentPort, workerData } = require('node:worker_threads');",
  "const vm = require('node:vm');",
  "(async () => {",
  "  try {",
  "    const context = vm.createContext(Object.create(null), {",
  "      codeGeneration: { strings: false, wasm: false },",
  "    });",
  "    const setup =",
  "      'globalThis.variables = JSON.parse(' + JSON.stringify(workerData.variablesJson) + ');' +",
  "      'globalThis.__logs = [];' +",
  "      'globalThis.log = (...args) => {' +",
  "      '  globalThis.__logs.push(args.map((a) => a == null ? \"\" : typeof a === \"object\" ? JSON.stringify(a) : String(a)).join(\" \"));' +",
  "      '};';",
  "    vm.runInContext(setup, context);",
  "    const script = new vm.Script(",
  "      '\"use strict\"; (async () => {\\n' + workerData.code + '\\n})()',",
  "      { filename: 'custom-step.js' },",
  "    );",
  "    let result = script.runInContext(context, { timeout: workerData.timeoutMs });",
  "    result = await result;",
  "    if (typeof result === 'function' || typeof result === 'symbol' || typeof result === 'bigint') {",
  "      throw new Error('Custom JavaScript must return JSON-like data (object, array, text, number, true/false, or null); it returned a ' + typeof result + '.');",
  "    }",
  "    context.__result = result;",
  "    const payload = vm.runInContext(",
  "      'JSON.stringify({ logs: globalThis.__logs, hasResult: typeof __result !== \"undefined\", result: __result })',",
  "      context,",
  "      { timeout: workerData.timeoutMs },",
  "    );",
  "    parentPort.postMessage({ ok: true, payload });",
  "  } catch (error) {",
  "    parentPort.postMessage({",
  "      ok: false,",
  "      message: error instanceof Error ? error.message : String(error),",
  "    });",
  "  }",
  "})();",
].join("\n");

/**
 * Run custom JavaScript in the sandbox. Rejects with a plain-language
 * error on timeout, on a sandbox escape attempt, or when the code
 * itself throws. `variables` is copied; the sandbox cannot mutate
 * the caller's variables.
 */
export async function runSandboxedJs(
  code: string,
  variables: Record<string, unknown>,
  timeoutMs: number,
): Promise<SandboxedJsResult> {
  if (!code || !code.trim()) {
    throw new Error("Custom JavaScript step has no code. Add code in the step editor and run again.");
  }
  let variablesJson: string;
  try {
    variablesJson = JSON.stringify(variables ?? {}) ?? "{}";
  } catch {
    throw new Error(
      "Run variables could not be passed to the custom JavaScript sandbox because they are not JSON-like data (for example a circular value).",
    );
  }

  return new Promise<SandboxedJsResult>((resolve, reject) => {
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: { code, variablesJson, timeoutMs },
      resourceLimits: { maxOldGenerationSizeMb: 64 },
    });
    let settled = false;
    const finish = (action: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate().catch(() => undefined);
      action();
    };
    const timer = setTimeout(() => {
      finish(() =>
        reject(
          new Error(
            `Custom JavaScript step timed out after ${timeoutMs} ms. Shorten the code or raise timeoutMs.`,
          ),
        ),
      );
    }, timeoutMs);
    worker.once("message", (message: { ok: boolean; payload?: string; message?: string }) => {
      finish(() => {
        if (!message.ok) {
          const detail = message.message ?? "unknown error";
          reject(
            new Error(
              /timed out/i.test(detail)
                ? `Custom JavaScript step timed out after ${timeoutMs} ms. Shorten the code or raise timeoutMs.`
                : `Custom JavaScript step failed: ${detail}`,
            ),
          );
          return;
        }
        try {
          const parsed = JSON.parse(message.payload ?? "{}") as {
            logs?: string[];
            hasResult?: boolean;
            result?: unknown;
          };
          resolve({
            result: parsed.hasResult ? parsed.result : undefined,
            logs: parsed.logs ?? [],
          });
        } catch {
          reject(new Error("Custom JavaScript step returned a value that could not be read back from the sandbox. Return JSON-like data."));
        }
      });
    });
    worker.once("error", (error) => {
      finish(() =>
        reject(new Error(`Custom JavaScript step failed: ${error.message}`)),
      );
    });
    worker.once("exit", (exitCode) => {
      if (exitCode !== 0) {
        finish(() =>
          reject(
            new Error(
              "Custom JavaScript step stopped unexpectedly (it may have used too much memory). Simplify the code and run again.",
            ),
          ),
        );
      }
    });
  });
}
