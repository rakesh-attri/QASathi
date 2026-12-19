import type {
  Drivers,
  RunOptions,
  RunReport,
  Step,
  StepResult,
  TestCase,
} from "./types.js";
import { parseXlsx } from "./excel.js";

type Variables = Record<string, unknown>;

function stringify(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/** Replace {Name} references; throws a readable error when missing. */
export function interpolate(value: string, variables: Record<string, unknown>): string {
  return value.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_m, name: string) => {
    if (!(name in variables)) {
      throw new Error(`Variable {${name}} has no value yet. An earlier step must set it.`);
    }
    return stringify(variables[name]);
  });
}

function interpolateStep<T>(step: T, variables: Variables): T {
  if (typeof step === "string") return interpolate(step, variables) as T;
  if (Array.isArray(step)) return step.map((s) => interpolateStep(s, variables)) as T;
  if (step && typeof step === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(step as Record<string, unknown>)) {
      out[k] =
        k === "children" || k === "elseChildren" || k === "defaultChildren" || k === "cases"
          ? v
          : interpolateStep(v, variables);
    }
    return out as T;
  }
  return step;
}

/** Parse CSV text (header row, quoted cells) into row objects. */
export function parseCsv(text: string): Array<Record<string, string>> {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const src = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += ch;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  const nonEmpty = rows.filter((r) => r.some((c) => c.trim() !== ""));
  if (nonEmpty.length === 0) return [];
  const headers = nonEmpty[0].map((h) => h.trim());
  return nonEmpty.slice(1).map((r) => {
    const obj: Record<string, string> = {};
    headers.forEach((h, i) => { obj[h] = r[i] ?? ""; });
    return obj;
  });
}

function resolveOperand(raw: string, variables: Variables): string {
  const trimmed = raw.trim().replace(/^["']|["']$/g, "");
  return interpolate(trimmed, variables);
}

/**
 * Evaluate a condition such as "{Status} equals New",
 * "{Count} greaterThan 2", "{Name} contains Acme", "{Email} isEmpty".
 * Operators: equals, notEquals, contains, greaterThan, lessThan,
 * isEmpty, isNotEmpty (also ==, !=, >, <). A bare value is truthy
 * unless empty, "false", or "0".
 */
export function evaluateCondition(condition: string, variables: Record<string, unknown>): boolean {
  const m = condition.match(
    /^(.*?)\s+(equals|notEquals|contains|greaterThan|lessThan|isEmpty|isNotEmpty|==|!=|>=|<=|>|<)\s*(.*)$/,
  );
  if (!m) {
    const value = resolveOperand(condition, variables);
    return value !== "" && value.toLowerCase() !== "false" && value !== "0";
  }
  const left = resolveOperand(m[1], variables);
  const op = m[2];
  const right = m[3] ? resolveOperand(m[3], variables) : "";
  switch (op) {
    case "equals": case "==": return left === right;
    case "notEquals": case "!=": return left !== right;
    case "contains": return left.includes(right);
    case "isEmpty": return left.trim() === "";
    case "isNotEmpty": return left.trim() !== "";
    case "greaterThan": case ">": return Number(left) > Number(right);
    case "lessThan": case "<": return Number(left) < Number(right);
    case ">=": return Number(left) >= Number(right);
    case "<=": return Number(left) <= Number(right);
    default: throw new Error(`Unknown condition operator "${op}".`);
  }
}

function toList(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.startsWith("[")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return parsed;
      } catch { /* fall through */ }
    }
    return trimmed === "" ? [] : trimmed.split(",").map((s) => s.trim());
  }
  return value == null ? [] : [value];
}

/** Plain-English checklist wording for a step. */
export function describeStep(step: Step): string {
  if (step.name) return step.name;
  const s = step as Record<string, unknown>;
  switch (step.type) {
    case "salesforce.connect": return `Connect to Salesforce: ${String(s.connection ?? "")}`;
    case "salesforce.navigate": return `Navigate to ${String(s.object ?? s.url ?? "")}`.trim();
    case "ui.screen":
      return `On ${String(s.object ?? "")} ${String(s.screen ?? "")} screen`.replace(/\s+/g, " ").trim();
    case "ui.setField": case "ui.select": case "ui.lookup":
      return `Set the ${String(s.label ?? s.fieldLabel ?? s.field ?? "field")} field to ${String(s.value ?? "")}`;
    case "ui.click": return `Click the ${String(s.label ?? "")} button`;
    case "ui.assert": case "ui.readAssert":
      return s.contains !== undefined
        ? `Check the ${String(s.label ?? s.fieldLabel ?? s.field ?? "field")} field contains "${String(s.contains)}"`
        : `Check the ${String(s.label ?? s.fieldLabel ?? s.field ?? "field")} field equals "${String(s.expected ?? "")}"`;
    case "api.create": return `Create ${String(s.object ?? "record")} via API`;
    case "api.update": return `Update ${String(s.object ?? "record")} via API`;
    case "api.delete": return `Delete ${String(s.object ?? "record")} via API`;
    case "api.soql": return `Run SOQL query`;
    case "salesforce.convertLead": return `Convert Lead ${String(s.leadId ?? "")}`.trim();
    case "data.setVariable": return `Set variable ${String(s.variable ?? s.name ?? "")}`;
    case "data.readCsv": return `Read CSV file ${String(s.path ?? "")} into {${String(s.outputVariable ?? "")}}`;
    case "data.readJson": return `Read JSON file ${String(s.path ?? "")} into {${String(s.outputVariable ?? "")}}`;
    case "data.readExcel": return `Read Excel file ${String(s.path ?? "")}${s.sheet ? ` sheet ${String(s.sheet)}` : ""} into {${String(s.outputVariable ?? "")}}`;
    case "control.if": return `If ${String(s.condition ?? "")}`;
    case "control.forEach": return `For each {${String(s.itemVariable ?? "")}} in ${String(s.items ?? "")}`;
    case "control.while": return `While ${String(s.condition ?? "")}`;
    case "control.switch": return `Switch on ${String(s.expression ?? "")}`;
    case "control.break": return `Break out of the loop`;
    case "control.group": return String(s.groupName ?? "Group");
    case "control.finally": return `Finally (always runs)`;
    case "test.call": return `Call test ${String(s.test ?? "")}`;
    case "assert.value": return `Check ${String(s.actual ?? "")} equals ${String(s.equals ?? s.contains ?? "")}`;
    case "assert.label": return `Check the ${String(s.field ?? "")} label is ${String(s.expectedLabel ?? "")}`;
    case "assert.message": return `Check the message "${String(s.expectedMessage ?? "")}" is shown`;
    case "assert.count": return `Check {${String(s.variable ?? "")}} has ${String(s.equals ?? "")} items`;
    case "assert.apiResult": return `Check API result`;
    case "utility.comment": return String(s.text ?? "Comment");
    case "utility.log": return `Log: ${String(s.message ?? "")}`;
    case "utility.fail": return `Fail the test: ${String(s.message ?? "")}`;
    default: return step.type;
  }
}

/** Turn a raw error into a plain-language explanation. */
export function explainError(step: Step, error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const label = describeStep(step);
  if (/has no value yet/.test(message)) return `Stopped at "${label}". ${message}`;
  if (/not found|no such|unable to locate/i.test(message)) {
    return `Stopped at "${label}". The element could not be found on the page. The layout may have changed, or an earlier step did not reach the expected screen. Details: ${message}`;
  }
  if (/expected .* but (found|got)/i.test(message)) return `Stopped at "${label}". ${message}`;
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
  depth: number;
  lastApiResult?: Record<string, unknown>;
}

class BreakSignal extends Error {}

function checkAssertions(
  assertions: Array<Record<string, unknown>>,
  record: Record<string, unknown> | undefined,
  source: string,
): void {
  for (const check of assertions) {
    const field = String(check.field);
    const actual = record?.[field];
    if (check.equals !== undefined && String(actual) !== String(check.equals)) {
      throw new Error(`Expected ${field} to equal "${String(check.equals)}" but found "${String(actual)}" in ${source}.`);
    }
    if (check.notEquals !== undefined && String(actual) === String(check.notEquals)) {
      throw new Error(`Expected ${field} not to equal "${String(check.notEquals)}" but found "${String(actual)}" in ${source}.`);
    }
    if (check.contains !== undefined && !String(actual ?? "").includes(String(check.contains))) {
      throw new Error(`Expected ${field} to contain "${String(check.contains)}" but found "${String(actual)}" in ${source}.`);
    }
  }
}

async function executeLeaf(step: Step, ctx: Context): Promise<Record<string, string> | undefined> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const s: any = interpolateStep(step, ctx.variables);
  switch (s.type) {
    case "salesforce.connect":
      await ctx.drivers.ui.connect?.(s.connection);
      return undefined;
    case "salesforce.navigate":
      await ctx.drivers.ui.navigateScreen?.(
        { type: "ui.screen", object: s.object, screen: s.screen ?? "list", recordId: s.recordId, children: [] } as never,
        stringVariables(ctx),
      );
      return undefined;
    case "ui.screen":
      await ctx.drivers.ui.navigateScreen?.(s as never, stringVariables(ctx));
      return undefined;
    case "ui.setField": case "ui.select": case "ui.lookup":
      await ctx.drivers.ui.setField({ ...s, type: "ui.setField", label: s.label ?? s.fieldLabel } as never);
      return undefined;
    case "ui.click":
      await ctx.drivers.ui.click(s as never);
      return undefined;
    case "ui.assert": case "ui.readAssert": {
      const actual = await ctx.drivers.ui.readField({ ...s, type: "ui.assert", label: s.label ?? s.fieldLabel } as never);
      const fieldName = s.label ?? s.fieldLabel ?? s.field;
      if (s.expected !== undefined && String(actual).trim() !== String(s.expected).trim()) {
        throw new Error(`Expected the ${fieldName} field to equal "${s.expected}" but found "${actual}".`);
      }
      if (s.contains !== undefined && !String(actual).includes(String(s.contains))) {
        throw new Error(`Expected the ${fieldName} field to contain "${s.contains}" but found "${actual}".`);
      }
      const output: Record<string, string> = {};
      for (const [key, variable] of Object.entries((s.output ?? {}) as Record<string, string>)) {
        ctx.variables[variable] = key === "value" ? actual : actual;
        output[variable] = actual;
      }
      return Object.keys(output).length ? output : undefined;
    }
    case "ui.screenshot": {
      const shot = await ctx.drivers.ui.screenshot?.();
      return shot ? { screenshot: shot } : undefined;
    }
    case "api.create": {
      const record = await ctx.drivers.api.create(s.object, s.fields ?? {});
      ctx.lastApiResult = record;
      return applyOutput(record, s.output, ctx, "API create");
    }
    case "api.update":
      await ctx.drivers.api.update(s.object, s.id ?? s.recordId, s.fields ?? {});
      return undefined;
    case "api.delete":
      await ctx.drivers.api.delete(s.object, s.id ?? s.recordId);
      return undefined;
    case "api.soql": {
      const records = await ctx.drivers.api.soql(s.query);
      ctx.lastApiResult = records[0] ?? {};
      checkAssertions(s.assert ?? [], records[0], `the first query result (${records.length} record(s) returned)`);
      return applyOutput(records[0] ?? {}, s.output, ctx, "Query result");
    }
    case "salesforce.convertLead": {
      if (!ctx.drivers.api.convertLead) {
        throw new Error("This runner cannot convert Leads: the connected API driver does not support Lead conversion. Connect through the desktop app or CLI, which provide it.");
      }
      const result = await ctx.drivers.api.convertLead(String(s.leadId), {
        createOpportunity: s.createOpportunity !== false,
      });
      ctx.lastApiResult = result;
      return applyOutput(result, s.output, ctx, "Lead conversion");
    }
    case "data.setVariable": {
      const name = s.variable ?? s.name;
      ctx.variables[name] = s.value ?? "";
      return { [name]: stringify(ctx.variables[name]) };
    }
    case "data.readCsv": case "data.readJson": case "data.readExcel": {
      let value: unknown;
      if (s.type === "data.readExcel") {
        let bytes: Uint8Array;
        if (ctx.options.readBinaryFile) bytes = await ctx.options.readBinaryFile(s.path);
        else if (ctx.options.readFile) bytes = Buffer.from(await ctx.options.readFile(s.path), "base64");
        else throw new Error(`No file reader is configured, so "${s.path}" cannot be read. Run through the CLI or desktop app, which provide file access.`);
        try { value = parseXlsx(bytes, s.sheet ? String(s.sheet) : undefined); }
        catch (e) { throw new Error(`File "${s.path}" could not be read as Excel: ${e instanceof Error ? e.message : String(e)}`); }
        ctx.variables[s.outputVariable] = value;
        return { [s.outputVariable]: `${(value as unknown[]).length} row(s)` };
      }
      if (!ctx.options.readFile) {
        throw new Error(`No file reader is configured, so "${s.path}" cannot be read. Run through the CLI or desktop app, which provide file access.`);
      }
      const content = await ctx.options.readFile(s.path);
      if (s.type === "data.readCsv") value = parseCsv(content);
      else {
        try { value = JSON.parse(content); }
        catch (e) { throw new Error(`File "${s.path}" is not valid JSON: ${e instanceof Error ? e.message : String(e)}`); }
      }
      ctx.variables[s.outputVariable] = value;
      const count = Array.isArray(value) ? value.length : 1;
      return { [s.outputVariable]: `${count} row(s)` };
    }
    case "assert.value": {
      const actual = stringify(s.actual);
      if (s.equals !== undefined && actual !== stringify(s.equals)) {
        throw new Error(`Expected the value to equal "${stringify(s.equals)}" but found "${actual}".`);
      }
      if (s.notEquals !== undefined && actual === stringify(s.notEquals)) {
        throw new Error(`Expected value not to equal "${stringify(s.notEquals)}" but found "${actual}".`);
      }
      if (s.contains !== undefined && !actual.includes(String(s.contains))) {
        throw new Error(`Expected the value to contain "${String(s.contains)}" but found "${actual}".`);
      }
      return undefined;
    }
    case "assert.label": {
      let actual: string;
      if (ctx.drivers.ui.readLabel) actual = await ctx.drivers.ui.readLabel(s);
      else {
        // Presence check: reading by the expected label succeeds only if shown.
        await ctx.drivers.ui.readField({ type: "ui.assert", object: s.object, field: s.field, label: s.expectedLabel, expected: "" } as never);
        actual = s.expectedLabel;
      }
      if (actual !== s.expectedLabel) {
        throw new Error(`Expected the ${s.field} label to equal "${s.expectedLabel}" but found "${actual}".`);
      }
      return undefined;
    }
    case "assert.message": {
      let actual: string;
      if (ctx.drivers.ui.readMessage) actual = await ctx.drivers.ui.readMessage(String(s.expectedMessage));
      else actual = await ctx.drivers.ui.readField({ type: "ui.assert", label: s.expectedMessage, expected: "" } as never);
      if (!String(actual).includes(String(s.expectedMessage))) {
        const shown = String(actual).replace(/\s+/g, " ").trim().slice(0, 200);
        throw new Error(
          `Expected the message "${s.expectedMessage}" to be shown but it was not found on the page.` +
            (shown ? ` Visible message text: "${shown}".` : " No toast or message was visible."),
        );
      }
      return undefined;
    }
    case "assert.count": {
      const raw = ctx.variables[s.variable];
      if (raw === undefined) throw new Error(`Variable {${s.variable}} has no value yet. An earlier step must set it.`);
      const count = toList(raw).length;
      if (count !== Number(s.equals)) {
        throw new Error(`Expected {${s.variable}} to have ${s.equals} items but found ${count}.`);
      }
      return undefined;
    }
    case "assert.apiResult":
      if (!ctx.lastApiResult) throw new Error("No API result yet. Run an API or SOQL step before checking its result.");
      checkAssertions(s.assert ?? [], ctx.lastApiResult, "the last API result");
      return undefined;
    case "utility.comment": case "utility.log":
      return undefined;
    case "utility.fail":
      throw new Error(String(s.message ?? "Test failed by a Fail step."));
    case "control.break":
      throw new BreakSignal();
    default:
      throw new Error(`Unknown step type "${s.type}". Check the step palette for supported types.`);
  }
}

function stringVariables(ctx: Context): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(ctx.variables)) out[k] = stringify(v);
  return out;
}

function applyOutput(
  record: Record<string, unknown>,
  output: Record<string, string> | undefined,
  ctx: Context,
  source: string,
): Record<string, string> | undefined {
  const result: Record<string, string> = {};
  for (const [recordField, variable] of Object.entries(output ?? {})) {
    const value = record[recordField] ?? record[recordField.toLowerCase()];
    if (value == null) throw new Error(`${source} did not return "${recordField}", so {${variable}} cannot be set.`);
    ctx.variables[variable] = value;
    result[variable] = stringify(value);
  }
  return Object.keys(result).length ? result : undefined;
}

interface StepOutcome { ok: boolean; broke?: boolean }

async function runChildren(children: Step[], path: string, ctx: Context): Promise<StepOutcome> {
  let ok = true;
  for (let i = 0; i < children.length; i++) {
    const outcome = await runStep(children[i], `${path}.${i + 1}`, ctx);
    if (!outcome.ok) ok = false;
    if (outcome.broke) return { ok, broke: true };
    if (ctx.aborted) {
      for (let j = i + 1; j < children.length; j++) {
        await runStep(children[j], `${path}.${j + 1}`, ctx);
      }
      break;
    }
  }
  return { ok };
}

async function runControl(step: Step, path: string, ctx: Context): Promise<StepOutcome> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const s: any = step;
  switch (step.type) {
    case "control.group":
      return runChildren(s.children ?? [], path, ctx);
    case "control.if": {
      const branch = evaluateCondition(String(s.condition), ctx.variables)
        ? (s.children ?? [])
        : (s.elseChildren ?? []);
      return runChildren(branch, path, ctx);
    }
    case "control.switch": {
      const value = interpolate(String(s.expression), ctx.variables);
      const match = (s.cases ?? []).find((c: { value: unknown }) => stringify(c.value) === value);
      return runChildren(match ? match.children : (s.defaultChildren ?? []), path, ctx);
    }
    case "control.forEach": {
      const itemsRaw = String(s.items).match(/^\{([A-Za-z_][A-Za-z0-9_]*)\}$/);
      const list = itemsRaw ? toList(ctx.variables[itemsRaw[1]]) : toList(interpolate(String(s.items), ctx.variables));
      let ok = true;
      for (let i = 0; i < list.length; i++) {
        const item = list[i];
        ctx.variables[s.itemVariable] = item;
        if (item && typeof item === "object") {
          for (const [k, v] of Object.entries(item as Record<string, unknown>)) ctx.variables[k] = v;
        }
        const outcome = await runChildren(s.children ?? [], `${path}.${i + 1}`, ctx);
        if (!outcome.ok) ok = false;
        if (outcome.broke || ctx.aborted) break;
      }
      return { ok };
    }
    case "control.while": {
      const max = Number(s.maxIterations ?? 100);
      let ok = true;
      let iterations = 0;
      while (evaluateCondition(String(s.condition), ctx.variables)) {
        if (++iterations > max) {
          throw new Error(`While loop ran more than ${max} times without its condition becoming false. Check the condition or raise maxIterations.`);
        }
        const outcome = await runChildren(s.children ?? [], `${path}.${iterations}`, ctx);
        if (!outcome.ok) ok = false;
        if (outcome.broke || ctx.aborted) break;
      }
      return { ok };
    }
    case "test.call": {
      if (!ctx.options.loadTest) {
        throw new Error(`No test loader is configured, so callable test "${String(s.test)}" cannot be loaded. Run through the CLI or desktop app.`);
      }
      if (ctx.depth >= 10) throw new Error("Callable tests nested more than 10 levels deep. Check for a test that calls itself.");
      const called = await ctx.options.loadTest(interpolate(String(s.test), ctx.variables));
      const inputs: Variables = {};
      for (const [k, v] of Object.entries((s.inputs ?? {}) as Record<string, unknown>)) {
        inputs[k] = typeof v === "string" ? interpolate(v, ctx.variables) : v;
      }
      const childCtx: Context = {
        ...ctx,
        variables: { ...(called.variables ?? {}), ...inputs },
        depth: ctx.depth + 1,
        aborted: false,
      };
      let ok = true;
      for (let i = 0; i < called.steps.length; i++) {
        const outcome = await runStep(called.steps[i], `${path}.${i + 1}`, childCtx);
        if (!outcome.ok) ok = false;
      }
      for (const [from, to] of Object.entries((s.output ?? {}) as Record<string, string>)) {
        if (!(from in childCtx.variables)) {
          throw new Error(`Called test "${called.name}" did not set {${from}}, so {${to}} cannot be set.`);
        }
        ctx.variables[to] = childCtx.variables[from];
      }
      if (childCtx.aborted) ctx.aborted = true;
      return { ok };
    }
    default:
      return { ok: true };
  }
}

const CONTROL_TYPES = new Set([
  "control.if", "control.forEach", "control.while", "control.switch",
  "control.group", "test.call",
]);

async function runStep(step: Step, path: string, ctx: Context): Promise<StepOutcome> {
  let label = describeStep(step);
  try { label = describeStep(interpolateStep(step, ctx.variables)); } catch { /* keep raw label */ }
  const stepId = step.id ?? path;
  const started = ctx.now();
  const push = (result: StepResult) => {
    ctx.results.push(result);
    ctx.options.onStepResult?.(result);
  };

  // Finally always runs, even after an earlier failure stopped the run.
  if (step.type === "control.finally" && !step.disabled) {
    const wasAborted = ctx.aborted;
    ctx.aborted = false;
    push({ stepId, path, type: step.type, label, status: "passed", durationMs: 0 });
    const outcome = await runChildren(step.children ?? [], path, ctx);
    if (wasAborted) ctx.aborted = true;
    return outcome;
  }

  if (ctx.aborted || step.disabled) {
    push({
      stepId, path, type: step.type, label, status: "skipped", durationMs: 0,
      explanation: ctx.aborted ? "Skipped because the run was stopped." : "Step is disabled.",
    });
    return { ok: true };
  }

  try {
    let outcome: StepOutcome = { ok: true };
    if (CONTROL_TYPES.has(step.type)) {
      push({ stepId, path, type: step.type, label, status: "passed", durationMs: 0 });
      outcome = await runControl(step, path, ctx);
      return outcome;
    }
    const output = await executeLeaf(step, ctx);
    push({
      stepId, path, type: step.type, label, status: "passed",
      durationMs: Math.max(0, ctx.now() - started), output,
    });
  } catch (error) {
    if (error instanceof BreakSignal) {
      push({ stepId, path, type: step.type, label, status: "passed", durationMs: Math.max(0, ctx.now() - started) });
      return { ok: true, broke: true };
    }
    const message = error instanceof Error ? error.message : String(error);
    let screenshot: string | undefined;
    try { screenshot = await ctx.drivers.ui.screenshot?.(); } catch { screenshot = undefined; }
    const result: StepResult = {
      stepId, path, type: step.type, label, status: "failed",
      durationMs: Math.max(0, ctx.now() - started),
      error: message, explanation: explainError(step, error), screenshot,
    };
    push(result);
    const maySkip = step.skipOnError ?? ctx.options.skipOnError ?? false;
    if (maySkip) return { ok: false };
    if (ctx.options.pauseOnError) {
      const decision = ctx.options.onPause ? await ctx.options.onPause(result, stringVariables(ctx)) : "abort";
      if (decision === "continue") return { ok: false };
    }
    ctx.aborted = true;
    return { ok: false };
  }

  const children = step.children ?? [];
  if (children.length === 0) return { ok: true };
  return runChildren(children, path, ctx);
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
    drivers, options,
    variables: { ...(test.variables ?? {}), ...(options.initialVariables ?? {}) },
    results: [], now, aborted: false, depth: 0,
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
    results: ctx.results, summary,
    variables: stringVariables(ctx),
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
      .map(csvCell).join(","),
  );
  return [header, ...rows].join("\n") + "\n";
}

function htmlEscape(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Self-contained HTML report for one or more run reports (data-driven iterations). */
export function reportToHtml(reports: RunReport | RunReport[]): string {
  const list = Array.isArray(reports) ? reports : [reports];
  const sections = list.map((report, index) => {
    const rows = report.results.map((r) => {
      const shot = r.screenshot
        ? `<div><a href="${htmlEscape(r.screenshot)}">Screenshot</a></div>`
        : "";
      const detail = r.explanation ? `<div>${htmlEscape(r.explanation)}</div>` : "";
      return `<tr class="${r.status}"><td>${htmlEscape(r.path)}</td><td>${htmlEscape(r.label)}${detail}${shot}</td><td>${htmlEscape(r.type)}</td><td>${r.status}</td><td>${r.durationMs} ms</td></tr>`;
    }).join("\n");
    const title = list.length > 1 ? `${report.testName} — iteration ${index + 1}` : report.testName;
    return `<section><h2>${htmlEscape(title)}</h2>
<p>Status: <strong class="${report.status}">${report.status}</strong> · ${report.summary.passed} passed, ${report.summary.failed} failed, ${report.summary.skipped} skipped · ${report.durationMs} ms · ${htmlEscape(report.startedAt)}</p>
<table><thead><tr><th>Step</th><th>What happened</th><th>Type</th><th>Status</th><th>Time</th></tr></thead><tbody>${rows}</tbody></table></section>`;
  }).join("\n");
  const name = list[0]?.testName ?? "OrgSaathi run";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${htmlEscape(name)} — OrgSaathi report</title>
<style>body{font-family:system-ui,sans-serif;margin:2rem;color:#14201e}table{border-collapse:collapse;width:100%}th,td{border:1px solid #d7e0de;padding:.5rem;text-align:left;vertical-align:top}tr.failed{background:#fdf0ef}tr.skipped{color:#52635f}.passed{color:#067647}.failed{color:#b42318}h1{color:#0f766e}</style>
</head><body><h1>OrgSaathi run report</h1>${sections}</body></html>
`;
}
