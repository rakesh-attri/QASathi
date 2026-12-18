import type {
  Drivers,
  RunOptions,
  RunReport,
  Step,
  StepResult,
  TestCase,
} from "./types.js";

type Variables = Record<string, string>;

/** Replace {Name} references; throws a readable error when missing. */
export function interpolate(value: string, variables: Variables): string {
  return value.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_m, name: string) => {
    if (!(name in variables)) {
      throw new Error(`Variable {${name}} has no value yet. An earlier step must set it.`);
    }
    return variables[name];
  });
}

function interpolateStep<T>(step: T, variables: Variables): T {
  if (typeof step === "string") return interpolate(step, variables) as T;
  if (Array.isArray(step)) return step.map((s) => interpolateStep(s, variables)) as T;
  if (step && typeof step === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(step as Record<string, unknown>)) {
      out[k] = k === "children" ? v : interpolateStep(v, variables);
    }
    return out as T;
  }
  return step;
}

/** Plain-English checklist wording for a step. */
export function describeStep(step: Step): string {
  if (step.name) return step.name;
  switch (step.type) {
    case "salesforce.connect":
      return `Connect to Salesforce: ${String(step.connection ?? "")}`;
    case "ui.screen":
      return `On ${String(step.object ?? "")} ${String(step.screen ?? "")} screen`.replace(/\s+/g, " ").trim();
    case "ui.setField":
      return `Set the ${String(step.label ?? step.field ?? "field")} field to ${String(step.value ?? "")}`;
    case "ui.click":
      return `Click the ${String(step.label ?? "")} button`;
    case "ui.assert":
      return `Check the ${String(step.label ?? step.field ?? "field")} field equals "${String(step.expected ?? "")}"`;
    case "api.create":
      return `Create ${String(step.object ?? "record")} via API`;
    case "api.update":
      return `Update ${String(step.object ?? "record")} via API`;
    case "api.delete":
      return `Delete ${String(step.object ?? "record")} via API`;
    case "api.soql":
      return `Run SOQL query`;
    case "data.setVariable":
      return `Set variable ${String(step.name ?? "")}`;
    default:
      return step.type;
  }
}

/** Turn a raw error into a plain-language explanation. */
export function explainError(step: Step, error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const label = describeStep(step);
  if (/has no value yet/.test(message)) {
    return `Stopped at "${label}". ${message}`;
  }
  if (/not found|no such|unable to locate/i.test(message)) {
    return `Stopped at "${label}". The element could not be found on the page. The layout may have changed, or an earlier step did not reach the expected screen. Details: ${message}`;
  }
  if (/expected .* but (found|got)/i.test(message)) {
    return `Stopped at "${label}". ${message}`;
  }
  if (/timeout|timed out/i.test(message)) {
    return `Stopped at "${label}". The page did not become ready in time. Details: ${message}`;
  }
  return `Stopped at "${label}". ${message}`;
}

interface Context {
  drivers: Drivers;
  options: RunOptions;
  variables: Variables;
  results: StepResult[];
  now: () => number;
  aborted: boolean;
}

async function executeLeaf(step: Step, ctx: Context): Promise<Record<string, string> | undefined> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const s: any = interpolateStep(step, ctx.variables);
  switch (s.type) {
    case "salesforce.connect":
      await ctx.drivers.ui.connect?.(s.connection);
      return undefined;
    case "ui.screen":
      await ctx.drivers.ui.navigateScreen?.(s as never, ctx.variables);
      return undefined;
    case "ui.setField":
      await ctx.drivers.ui.setField(s as never);
      return undefined;
    case "ui.click":
      await ctx.drivers.ui.click(s as never);
      return undefined;
    case "ui.assert": {
      const actual = await ctx.drivers.ui.readField(s as never);
      if (String(actual) !== String(s.expected)) {
        throw new Error(
          `Expected the ${s.label ?? s.field} field to equal "${s.expected}" but found "${actual}".`,
        );
      }
      return undefined;
    }
    case "api.create": {
      const record = await ctx.drivers.api.create(s.object, s.fields ?? {});
      const output: Record<string, string> = {};
      for (const [recordField, variable] of Object.entries((s.output ?? {}) as Record<string, string>)) {
        const value = record[recordField] ?? record[recordField.toLowerCase()];
        if (value == null) {
          throw new Error(`API create did not return "${recordField}", so {${variable}} cannot be set.`);
        }
        ctx.variables[variable] = String(value);
        output[variable] = String(value);
      }
      return Object.keys(output).length ? output : undefined;
    }
    case "api.update":
      await ctx.drivers.api.update(s.object, s.id, s.fields ?? {});
      return undefined;
    case "api.delete":
      await ctx.drivers.api.delete(s.object, s.id);
      return undefined;
    case "api.soql": {
      const records = await ctx.drivers.api.soql(s.query);
      for (const check of s.assert ?? []) {
        const actual = records[0]?.[check.field];
        if (String(actual) !== String(check.equals)) {
          throw new Error(
            `Expected ${check.field} to equal "${check.equals}" but found "${String(actual)}" in the first query result (${records.length} record(s) returned).`,
          );
        }
      }
      const output: Record<string, string> = {};
      for (const [recordField, variable] of Object.entries((s.output ?? {}) as Record<string, string>)) {
        const value = records[0]?.[recordField];
        if (value == null) throw new Error(`Query result has no "${recordField}", so {${variable}} cannot be set.`);
        ctx.variables[variable] = String(value);
        output[variable] = String(value);
      }
      return Object.keys(output).length ? output : undefined;
    }
    case "data.setVariable":
      ctx.variables[s.name] = String(s.value ?? "");
      return { [s.name]: ctx.variables[s.name] };
    default:
      throw new Error(`Unknown step type "${s.type}". Check the step palette for supported types.`);
  }
}

async function runStep(step: Step, path: string, ctx: Context): Promise<boolean> {
  const label = describeStep(step);
  const stepId = step.id ?? path;
  const started = ctx.now();

  const push = (result: StepResult) => {
    ctx.results.push(result);
    ctx.options.onStepResult?.(result);
  };

  if (ctx.aborted || step.disabled) {
    push({
      stepId, path, type: step.type, label, status: "skipped", durationMs: 0,
      explanation: ctx.aborted ? "Skipped because the run was stopped." : "Step is disabled.",
    });
    return true;
  }

  try {
    const output = await executeLeaf(step, ctx);
    push({
      stepId, path, type: step.type, label, status: "passed",
      durationMs: Math.max(0, ctx.now() - started), output,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    let screenshot: string | undefined;
    try {
      screenshot = await ctx.drivers.ui.screenshot?.();
    } catch {
      screenshot = undefined;
    }
    const result: StepResult = {
      stepId, path, type: step.type, label, status: "failed",
      durationMs: Math.max(0, ctx.now() - started),
      error: message,
      explanation: explainError(step, error),
      screenshot,
    };
    push(result);

    const maySkip = step.skipOnError ?? ctx.options.skipOnError ?? false;
    if (maySkip) return false;
    if (ctx.options.pauseOnError) {
      const decision = ctx.options.onPause
        ? await ctx.options.onPause(result, ctx.variables)
        : "abort";
      if (decision === "continue") return false;
    }
    ctx.aborted = true;
    return false;
  }

  // Children run after their screen-context parent succeeds.
  let childrenOk = true;
  const children = step.children ?? [];
  for (let i = 0; i < children.length; i++) {
    const ok = await runStep(children[i], `${path}.${i + 1}`, ctx);
    if (!ok) childrenOk = false;
    if (ctx.aborted) {
      // Remaining siblings are recorded as skipped by runStep itself.
      for (let j = i + 1; j < children.length; j++) {
        await runStep(children[j], `${path}.${j + 1}`, ctx);
      }
      break;
    }
  }
  return childrenOk;
}

/** Execute a test case against injected drivers and build a report. */
export async function runTestCase(
  test: TestCase,
  drivers: Drivers,
  options: RunOptions = {},
): Promise<RunReport> {
  const now = options.now ?? (() => Date.now());
  const startedMs = now();
  const ctx: Context = {
    drivers,
    options,
    variables: { ...(test.variables ?? {}), ...(options.initialVariables ?? {}) },
    results: [],
    now,
    aborted: false,
  };

  for (let i = 0; i < test.steps.length; i++) {
    await runStep(test.steps[i], String(i + 1), ctx);
  }

  const finishedMs = now();
  const summary = {
    total: ctx.results.length,
    passed: ctx.results.filter((r) => r.status === "passed").length,
    failed: ctx.results.filter((r) => r.status === "failed").length,
    skipped: ctx.results.filter((r) => r.status === "skipped").length,
  };
  return {
    testName: test.name,
    status: summary.failed > 0 ? "failed" : "passed",
    startedAt: new Date(startedMs).toISOString(),
    finishedAt: new Date(finishedMs).toISOString(),
    durationMs: Math.max(0, finishedMs - startedMs),
    results: ctx.results,
    summary,
    variables: { ...ctx.variables },
  };
}

function csvCell(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** CSV export of a run report, one row per step. */
export function reportToCsv(report: RunReport): string {
  const header = "path,step_id,type,label,status,duration_ms,error,explanation";
  const rows = report.results.map((r) =>
    [r.path, r.stepId, r.type, r.label, r.status, String(r.durationMs), r.error ?? "", r.explanation ?? ""]
      .map(csvCell)
      .join(","),
  );
  return [header, ...rows].join("\n") + "\n";
}
