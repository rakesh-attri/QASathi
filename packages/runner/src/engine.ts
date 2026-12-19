import type {
  DebugGateDecision,
  DebugGateInfo,
  Drivers,
  RunMode,
  RunOptions,
  RunReport,
  Step,
  StepResult,
  TestCase,
} from "./types.js";
import { parseXlsx } from "./excel.js";
import { querySqliteDatabase, readSqliteRows } from "./data-factory.js";
import { runSandboxedJs } from "./custom-js.js";
import { createFileEmailSource, findEmail } from "./email-source.js";
import type { UiActionResult } from "./types.js";

type Variables = Record<string, unknown>;

function stringify(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/** Replace {Name} references; throws a readable error when missing. */
export function interpolate(value: string, variables: Record<string, unknown>): string {
  // {{ and }} are literal braces (for example SOSL FIND {{Acme}}).
  const OPEN = "\u0000";
  const CLOSE = "\u0001";
  return value
    .replaceAll("{{", OPEN)
    .replaceAll("}}", CLOSE)
    .replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_m, name: string) => {
      if (!(name in variables)) {
        throw new Error(`Variable {${name}} has no value yet. An earlier step must set it.`);
      }
      return stringify(variables[name]);
    })
    .replaceAll(OPEN, "{")
    .replaceAll(CLOSE, "}");
}

function interpolateStep<T>(step: T, variables: Variables): T {
  if (typeof step === "string") return interpolate(step, variables) as T;
  if (Array.isArray(step)) return step.map((s) => interpolateStep(s, variables)) as T;
  if (step && typeof step === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(step as Record<string, unknown>)) {
      out[k] =
        k === "children" || k === "elseChildren" || k === "defaultChildren" || k === "catchChildren" || k === "cases" || k === "code"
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
    case "data.readSqlite": return s.table
      ? `Read SQLite table ${String(s.table)} from ${String(s.path ?? "")} into {${String(s.outputVariable ?? "")}}`
      : `Read SQLite file ${String(s.path ?? "")} into {${String(s.outputVariable ?? "")}}`;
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
    case "api.httpCheck":
      return s.bodyContains
        ? `Check ${String(s.method ?? "GET")} ${String(s.url ?? "")} returns ${String(s.expectedStatus ?? 200)} and contains "${String(s.bodyContains)}"`
        : `Check ${String(s.method ?? "GET")} ${String(s.url ?? "")} returns ${String(s.expectedStatus ?? 200)}`;
    case "assert.emailReceived": {
      const criteria = [
        s.subjectContains ? `subject contains "${String(s.subjectContains)}"` : "",
        s.fromContains ? `from contains "${String(s.fromContains)}"` : "",
        s.toContains ? `to contains "${String(s.toContains)}"` : "",
        s.bodyContains ? `body contains "${String(s.bodyContains)}"` : "",
      ].filter(Boolean);
      return `Check an email was received (${criteria.join(", ")})`;
    }
    default: return describeExtendedStep(s) ?? step.type;
  }
}


/** Checklist wording for the extended (Wave B) step types. */
function describeExtendedStep(s: Record<string, unknown>): string | undefined {
  const target = String(s.label ?? s.fieldLabel ?? s.field ?? "element");
  switch (s.type) {
    case "ui.relatedListAction": return `Click ${String(s.action ?? "")} in the ${String(s.relatedList ?? "")} related list`;
    case "ui.relatedListAssertRow": return `Check "${String(s.rowText ?? "")}" is in the ${String(s.relatedList ?? "")} related list`;
    case "ui.listViewSelect": return `Select the ${String(s.listView ?? "")} list view`;
    case "ui.listViewSearch": return `Search the list for ${String(s.searchText ?? "")}`;
    case "ui.tableRowClick": return `Click the table row "${String(s.rowText ?? "")}"`;
    case "ui.tableRowAssert": return `Check the table row "${String(s.rowText ?? "")}"`;
    case "ui.frameSwitch": return s.frame === "main" ? "Switch back to the main page" : `Switch to the ${String(s.frame ?? "")} frame`;
    case "ui.dragDrop": return `Drag ${String(s.sourceLabel ?? "")} onto ${String(s.targetLabel ?? "")}`;
    case "ui.fileUpload": return `Upload file ${String(s.path ?? "")}`;
    case "ui.datePicker": return `Set the ${target} date to ${String(s.value ?? "")}`;
    case "ui.multiSelect": return `Select ${(s.values as unknown[] | undefined)?.join(", ") ?? ""} in the ${target} field`;
    case "ui.setChecked": return `${s.checked ? "Check" : "Uncheck"} the ${target}`;
    case "ui.assertChecked": return `Check the ${target} is ${s.checked ? "checked" : "unchecked"}`;
    case "ui.selectRadio": return `Select the ${String(s.value ?? "")} option`;
    case "ui.hover": return `Hover over ${String(s.label ?? "")}`;
    case "ui.keyboard": return `Press the ${String(s.key ?? "")} key`;
    case "ui.scrollTo": return `Scroll to ${target}`;
    case "ui.waitForText": return `Wait for the text "${String(s.text ?? "")}"`;
    case "ui.waitForElement": case "ui.waitFor": return `Wait for ${target}`;
    case "ui.assertVisible": return `Check ${target} is visible`;
    case "ui.assertHidden": return `Check ${target} is hidden`;
    case "ui.getText": return `Read ${target} into {${String(s.outputVariable ?? "")}}`;
    case "ui.doubleClick": return `Double-click ${String(s.label ?? "")}`;
    case "ui.rightClick": return `Right-click ${String(s.label ?? "")}`;
    case "ui.clearField": return `Clear the ${target} field`;
    case "ui.typeText": return `Type ${String(s.value ?? "")} into the ${target} field`;
    case "ui.selectTab": return `Open the ${String(s.label ?? "")} tab`;
    case "ui.assertText": return `Check the text "${String(s.text ?? "")}" is shown`;
    case "ui.assertUrl": return `Check the page URL contains ${String(s.contains ?? s.equals ?? "")}`;
    case "ui.refreshPage": return "Refresh the page";
    case "ui.goBack": return "Go back to the previous page";
    case "api.upsert": return `Upsert ${String(s.object ?? "record")} via API`;
    case "api.composite": return "Run composite API requests";
    case "api.toolingQuery": return "Run Tooling API query";
    case "api.metadataDeployCheck": return "Check metadata deployment";
    case "api.search": return "Search records (SOSL)";
    case "api.describe": return `Describe ${String(s.object ?? "")} via API`;
    case "api.limits": return "Check org API limits";
    case "api.cloneRecord": return `Clone ${String(s.object ?? "record")} via API`;
    case "api.read": return `Read ${String(s.object ?? "record")} via API`;
    case "salesforce.globalSearch": return `Search Salesforce for ${String(s.searchText ?? "")}`;
    case "salesforce.openApp": return `Open the ${String(s.appName ?? "")} app`;
    case "salesforce.apex": return `Run Apex ${String(s.className ?? "")}`;
    case "data.randomString": return `Generate a random string into {${String(s.variable ?? "")}}`;
    case "data.randomNumber": return `Generate a random number into {${String(s.variable ?? "")}}`;
    case "data.randomDate": return `Generate a random date into {${String(s.variable ?? "")}}`;
    case "data.transform": return `Transform value (${String(s.operation ?? "")}) into {${String(s.variable ?? "")}}`;
    case "data.today": return `Set {${String(s.variable ?? "")}} to today's date`;
    case "data.uuid": return `Generate a unique id into {${String(s.variable ?? "")}}`;
    case "data.increment": return `Add ${String(s.by ?? 1)} to {${String(s.variable ?? "")}}`;
    case "data.setVariableFromSoql": return `Set {${String(s.variable ?? "")}} from SOQL`;
    case "data.joinList": return `Join {${String(s.sourceVariable ?? "")}} into {${String(s.variable ?? "")}}`;
    case "data.splitText": return `Split text into {${String(s.variable ?? "")}}`;
    case "data.databaseQuery": return `Query database ${String(s.connection ?? "")}`;
    case "assert.contains": return `Check ${String(s.actual ?? "")} contains ${String(s.contains ?? "")}`;
    case "assert.notContains": return `Check ${String(s.actual ?? "")} does not contain ${String(s.contains ?? "")}`;
    case "assert.notEquals": return `Check ${String(s.actual ?? "")} does not equal ${String(s.notEquals ?? "")}`;
    case "assert.greaterThan": return `Check ${String(s.actual ?? "")} is greater than ${String(s.expected ?? "")}`;
    case "assert.lessThan": return `Check ${String(s.actual ?? "")} is less than ${String(s.expected ?? "")}`;
    case "assert.matches": return `Check ${String(s.actual ?? "")} matches ${String(s.pattern ?? "")}`;
    case "assert.empty": return `Check ${String(s.actual ?? "")} is empty`;
    case "assert.notEmpty": return `Check ${String(s.actual ?? "")} is not empty`;
    case "utility.wait": return `Wait ${String(s.durationMs ?? 0)} ms`;
    case "utility.customJs": return "Run custom JavaScript step";
    case "control.repeat": return `Repeat ${String(s.times ?? 0)} times`;
    case "control.tryCatch": return "Try steps, with recovery steps on failure";
    default: return undefined;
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
  /** The caller stopped the run (debug abort / pause abort). */
  userAborted: boolean;
  /** Execution-order index handed to the debug gate. */
  gateIndex: number;
  depth: number;
  /** Linked-test chain (setup / teardown / Call Test) for cycle detection. */
  callStack: string[];
  lastApiResult?: Record<string, unknown>;
}

class BreakSignal extends Error {}

/**
 * Immediate stop with no teardown or Finally steps. Used internally
 * by debug step-backward, which discards the attempt and replays
 * from the start; it is never a user-facing failure.
 */
export class RunHaltedSignal extends Error {
  constructor() {
    super("Run halted for replay.");
  }
}

/**
 * Capture a screenshot without ever masking the step outcome: the
 * result carries either the screenshot or a plain-language reason
 * none could be attached.
 */
export async function captureStepScreenshot(
  drivers: Drivers,
): Promise<{ screenshot?: string; screenshotError?: string }> {
  if (!drivers.ui.screenshot) {
    return {
      screenshotError:
        "No screenshot is attached because the connected driver does not provide screenshots.",
    };
  }
  try {
    const screenshot = await drivers.ui.screenshot();
    if (!screenshot) {
      return {
        screenshotError: "No screenshot is attached because the driver returned an empty screenshot.",
      };
    }
    return { screenshot };
  } catch (error) {
    return {
      screenshotError: `No screenshot is attached because capture failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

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


function notSupported(stepType: string, capability: string): Error {
  return new Error(
    `Step "${stepType}" cannot run with the connected driver, which does not provide ${capability}. ` +
      "Connect through the CLI or desktop app with a Salesforce connection, or remove the step; it was not skipped silently.",
  );
}

/**
 * Resolve a page-object reference on a step into concrete locator hints.
 * Metadata (object + field) already on the step always wins; the page
 * object only fills gaps (label, selector, frame) as a fallback.
 */
function resolvePageObjectReference<T extends Record<string, unknown>>(step: T, ctx: Context): T {
  const pageObjectName = step.pageObject as string | undefined;
  const fieldName = step.pageObjectField as string | undefined;
  if (!pageObjectName && !fieldName) return step;
  if (!pageObjectName || !fieldName) {
    throw new Error("A page object reference needs both pageObject (screen name) and pageObjectField (field name).");
  }
  const configured = ctx.options.pageObjects;
  const list = Array.isArray(configured) ? configured : configured?.pageObjects ?? [];
  if (list.length === 0) {
    throw new Error(
      `Step references page object "${pageObjectName}" field "${fieldName}", but no page objects are loaded for this run. ` +
        "Add a page-objects.json file to the project or remove the reference.",
    );
  }
  const pageObject = list.find((entry) => entry.name === pageObjectName);
  if (!pageObject) {
    throw new Error(
      `Page object "${pageObjectName}" was not found. Available page objects: ${list.map((e) => e.name).join(", ")}.`,
    );
  }
  const field = pageObject.fields.find(
    (entry) => entry.name === fieldName || entry.label === fieldName || entry.field === fieldName,
  );
  if (!field) {
    throw new Error(
      `Page object "${pageObjectName}" has no field "${fieldName}". Available fields: ${pageObject.fields.map((f) => f.name).join(", ") || "(none)"}.`,
    );
  }
  return {
    ...step,
    object: step.object ?? field.object ?? pageObject.object,
    field: step.field ?? field.field,
    label: step.label ?? field.label,
    fieldLabel: step.fieldLabel ?? field.label,
    selector: step.selector ?? field.selector,
    frame: step.frame ?? field.frame,
  };
}

async function performUi(ctx: Context, step: Record<string, unknown>, action: string): Promise<UiActionResult> {
  if (!ctx.drivers.ui.performUiAction) throw notSupported(String(step.type), `UI action "${action}"`);
  return (await ctx.drivers.ui.performUiAction({ ...step, action })) ?? {};
}

function requireParam(step: Record<string, unknown>, name: string): unknown {
  const value = step[name];
  if (value === undefined || value === "") {
    throw new Error(`Step "${String(step.type)}" needs a "${name}" value. Fill it in the step editor and run again.`);
  }
  return value;
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function parseIsoDate(value: string, what: string): Date {
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || isoDate(date) !== value) {
    throw new Error(`${what} "${value}" is not a valid date. Use YYYY-MM-DD, for example 2027-01-31.`);
  }
  return date;
}

async function executeLeaf(step: Step, ctx: Context): Promise<Record<string, string> | undefined> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const s: any = resolvePageObjectReference(interpolateStep(step, ctx.variables) as Record<string, unknown>, ctx);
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
    case "ui.setField": case "ui.select":
      await ctx.drivers.ui.setField({ ...s, type: "ui.setField", label: s.label ?? s.fieldLabel } as never);
      return undefined;
    case "ui.lookup": {
      requireParam(s, "value");
      if (ctx.drivers.ui.lookup) await ctx.drivers.ui.lookup(s as never);
      else await performUi(ctx, s, "lookup");
      return undefined;
    }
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
      const captured = await captureStepScreenshot(ctx.drivers);
      if (!captured.screenshot) {
        throw new Error(
          `${captured.screenshotError} A screenshot step must produce a screenshot; ` +
            "connect through the desktop app or CLI browser driver, or remove the step.",
        );
      }
      return { screenshot: captured.screenshot };
    }
    case "api.create": {
      const record = await ctx.drivers.api.create(s.object, s.fields ?? {});
      ctx.lastApiResult = record;
      return applyOutput(record, s.output, ctx, "API create");
    }
    case "api.update":
      await ctx.drivers.api.update(s.object, s.recordId ?? s.id, s.fields ?? {});
      return undefined;
    case "api.delete":
      await ctx.drivers.api.delete(s.object, s.recordId ?? s.id);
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
    // ---- Extended UI steps: dispatched to the driver's performUiAction.
    case "ui.relatedListAction": case "ui.listViewSelect": case "ui.listViewSearch":
    case "ui.tableRowClick": case "ui.frameSwitch": case "ui.dragDrop":
    case "ui.fileUpload": case "ui.datePicker": case "ui.multiSelect":
    case "ui.setChecked": case "ui.selectRadio": case "ui.hover":
    case "ui.keyboard": case "ui.scrollTo": case "ui.doubleClick":
    case "ui.rightClick": case "ui.clearField": case "ui.typeText":
    case "ui.selectTab": case "ui.refreshPage": case "ui.goBack":
    case "salesforce.globalSearch": case "salesforce.openApp": {
      const action = String(s.type).replace(/^(ui|salesforce)\./, "");
      // relatedListAction carries its click label in `action`; keep both.
      await performUi(ctx, { ...s, clickAction: s.action }, action);
      return undefined;
    }
    case "ui.relatedListAssertRow": case "ui.tableRowAssert": {
      const result = await performUi(ctx, s, String(s.type).replace(/^ui\./, ""));
      const shouldExist = s.shouldExist !== false;
      const found = result.visible === true || (result.text ?? "").includes(String(s.rowText));
      if (shouldExist && !found) {
        throw new Error(
          s.type === "ui.relatedListAssertRow"
            ? `Expected row "${s.rowText}" in the ${s.relatedList} related list but it was not found.${result.text ? ` Visible rows: ${result.text.slice(0, 300)}` : ""}`
            : `Expected a table row containing "${s.rowText}" but none was found.${result.text ? ` Visible rows: ${result.text.slice(0, 300)}` : ""}`,
        );
      }
      if (!shouldExist && found) {
        throw new Error(`Expected no row containing "${s.rowText}" but one is shown.`);
      }
      if (s.contains !== undefined && !(result.text ?? "").includes(String(s.contains))) {
        throw new Error(`Expected the row "${s.rowText}" to contain "${s.contains}" but found "${result.text ?? ""}".`);
      }
      if (s.expected !== undefined && String(result.value ?? result.text ?? "").trim() !== String(s.expected).trim()) {
        throw new Error(`Expected ${s.column ?? "the cell"} in row "${s.rowText}" to equal "${s.expected}" but found "${result.value ?? result.text ?? ""}".`);
      }
      return undefined;
    }
    case "ui.waitForText": case "ui.waitForElement": case "ui.waitFor": {
      const action = s.type === "ui.waitForText" || (s.type === "ui.waitFor" && s.label && !s.field)
        ? "waitForText" : "waitForElement";
      const request = { ...s, text: s.text ?? s.label };
      if (ctx.drivers.ui.performUiAction) {
        await performUi(ctx, request, action);
        return undefined;
      }
      // Fallback for simple drivers: poll readField until the timeout.
      const timeoutMs = Number(s.timeoutMs ?? 15000);
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        try {
          await ctx.drivers.ui.readField({ type: "ui.assert", object: s.object, field: s.field, label: s.label ?? s.fieldLabel ?? s.text, expected: "" } as never);
          return undefined;
        } catch {
          if (Date.now() >= deadline) {
            throw new Error(`Timed out after ${timeoutMs} ms waiting for ${s.text ?? s.label ?? s.field ?? "the element"} to appear.`);
          }
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
      }
    }
    case "ui.assertVisible": case "ui.assertHidden": {
      const result = await performUi(ctx, s, s.type === "ui.assertVisible" ? "assertVisible" : "assertHidden");
      const target = s.label ?? s.fieldLabel ?? s.field ?? "The element";
      if (s.type === "ui.assertVisible" && result.visible !== true) {
        throw new Error(`Expected ${target} to be visible but it was not found on the page.`);
      }
      if (s.type === "ui.assertHidden" && result.visible === true) {
        throw new Error(`Expected ${target} to be hidden but it is visible.`);
      }
      return undefined;
    }
    case "ui.assertChecked": {
      const result = await performUi(ctx, s, "assertChecked");
      if (result.checked === undefined) {
        throw new Error(`Could not read the checked state of ${s.label ?? s.fieldLabel ?? s.field ?? "the checkbox"}.`);
      }
      if (result.checked !== Boolean(s.checked)) {
        throw new Error(`Expected ${s.label ?? s.fieldLabel ?? s.field ?? "the checkbox"} to be ${s.checked ? "checked" : "unchecked"} but it is ${result.checked ? "checked" : "unchecked"}.`);
      }
      return undefined;
    }
    case "ui.assertText": {
      const result = await performUi(ctx, s, "assertText");
      const found = result.visible === true || (result.text ?? "").includes(String(s.text));
      if (s.shouldExist === false && found) throw new Error(`Expected the text "${s.text}" not to be shown, but it is on the page.`);
      if (s.shouldExist !== false && !found) throw new Error(`Expected the text "${s.text}" to be shown but it was not found on the page.`);
      return undefined;
    }
    case "ui.assertUrl": {
      if (s.contains === undefined && s.equals === undefined) {
        throw new Error('Step "ui.assertUrl" needs either "contains" or "equals".');
      }
      const result = await performUi(ctx, s, "assertUrl");
      const url = result.url ?? result.text ?? "";
      if (s.equals !== undefined && url !== String(s.equals)) {
        throw new Error(`Expected the page URL to equal "${s.equals}" but found "${url}".`);
      }
      if (s.contains !== undefined && !url.includes(String(s.contains))) {
        throw new Error(`Expected the page URL to contain "${s.contains}" but found "${url}".`);
      }
      return undefined;
    }
    case "ui.getText": {
      requireParam(s, "outputVariable");
      const result = await performUi(ctx, s, "getText");
      const text = result.text ?? result.value ?? "";
      ctx.variables[s.outputVariable] = text;
      return { [s.outputVariable]: text };
    }
    // ---- Extended API steps.
    case "api.read": {
      if (!ctx.drivers.api.read) throw notSupported(s.type, "reading a record by id");
      const record = await ctx.drivers.api.read(s.object, s.recordId ?? s.id, s.fields);
      ctx.lastApiResult = record;
      checkAssertions(s.assert ?? [], record, `the ${s.object} record`);
      return applyOutput(record, s.output, ctx, "API read");
    }
    case "api.upsert": {
      if (!ctx.drivers.api.upsert) throw notSupported(s.type, "upsert by external id");
      const record = await ctx.drivers.api.upsert(s.object, s.externalIdField, s.fields ?? {});
      ctx.lastApiResult = record;
      return applyOutput(record, s.output, ctx, "API upsert");
    }
    case "api.composite": {
      if (!ctx.drivers.api.composite) throw notSupported(s.type, "composite API requests");
      if (!Array.isArray(s.requests) || s.requests.length === 0) {
        throw new Error('Step "api.composite" needs at least one request with method and url.');
      }
      const record = await ctx.drivers.api.composite(s.requests, {
        allOrNone: s.allOrNone === true,
      });
      ctx.lastApiResult = record;
      return applyOutput(record, s.output, ctx, "Composite result");
    }
    case "api.toolingQuery": case "api.search": {
      const method = s.type === "api.toolingQuery" ? ctx.drivers.api.toolingQuery : ctx.drivers.api.search;
      if (!method) throw notSupported(s.type, s.type === "api.toolingQuery" ? "Tooling API queries" : "SOSL search");
      const records = await method.call(ctx.drivers.api, s.query);
      ctx.lastApiResult = records[0] ?? {};
      checkAssertions(s.assert ?? [], records[0], `the first result (${records.length} record(s) returned)`);
      return applyOutput(records[0] ?? {}, s.output, ctx, "Query result");
    }
    case "api.metadataDeployCheck": {
      if (!ctx.drivers.api.metadataDeployCheck) throw notSupported(s.type, "metadata deployment checks");
      const record = await ctx.drivers.api.metadataDeployCheck(s.deployId);
      ctx.lastApiResult = record;
      if (s.expectedStatus !== undefined) {
        const status = record.status ?? record.Status;
        if (String(status) !== String(s.expectedStatus)) {
          throw new Error(`Expected metadata deployment status "${s.expectedStatus}" but found "${String(status)}".`);
        }
      }
      return applyOutput(record, s.output, ctx, "Deployment check");
    }
    case "api.describe": {
      if (!ctx.drivers.api.describe) throw notSupported(s.type, "object describe");
      const record = await ctx.drivers.api.describe(s.object);
      ctx.lastApiResult = record;
      return applyOutput(record, s.output, ctx, "Describe result");
    }
    case "api.limits": {
      if (!ctx.drivers.api.limits) throw notSupported(s.type, "org limits");
      const record = await ctx.drivers.api.limits();
      ctx.lastApiResult = record;
      return applyOutput(record, s.output, ctx, "Limits result");
    }
    case "api.cloneRecord": {
      if (!ctx.drivers.api.cloneRecord) throw notSupported(s.type, "record cloning");
      const record = await ctx.drivers.api.cloneRecord(s.object, s.recordId ?? s.id, s.fields);
      ctx.lastApiResult = record;
      return applyOutput(record, s.output, ctx, "Clone result");
    }
    case "salesforce.apex": {
      if (!ctx.drivers.api.apex) throw notSupported(s.type, "calling Apex class methods");
      const record = await ctx.drivers.api.apex(s.className, s.method, s.parameters ?? {});
      ctx.lastApiResult = record;
      return applyOutput(record, s.output, ctx, "Apex result");
    }
    case "data.readSqlite": {
      requireParam(s, "path");
      requireParam(s, "outputVariable");
      if (Boolean(s.table) === Boolean(s.query)) {
        throw new Error(
          'Step "data.readSqlite" needs exactly one of "table" (read every row) or "query" (a single read-only SELECT statement).',
        );
      }
      const filePath = ctx.options.resolveDataPath
        ? ctx.options.resolveDataPath(String(s.path))
        : String(s.path);
      const rows = await readSqliteRows(filePath, {
        table: s.table ? String(s.table) : undefined,
        query: s.query ? String(s.query) : undefined,
        parameters: Array.isArray(s.parameters) ? s.parameters : undefined,
      });
      ctx.variables[s.outputVariable] = rows;
      return { [s.outputVariable]: `${rows.length} row(s)` };
    }
    case "data.databaseQuery": {
      requireParam(s, "connection");
      requireParam(s, "query");
      requireParam(s, "outputVariable");
      if (ctx.drivers.api.databaseQuery) {
        const value = await ctx.drivers.api.databaseQuery(s.connection, s.query);
        ctx.variables[s.outputVariable] = value;
        return { [s.outputVariable]: Array.isArray(value) ? `${value.length} row(s)` : stringify(value) };
      }
      // SQLite is the only supported database: the connection is the
      // path to a local SQLite file. Anything that looks like another
      // database fails clearly instead of being guessed at.
      const connection = String(s.connection);
      if (!/\.(db|sqlite|sqlite3)$/i.test(connection)) {
        const scheme = connection.match(/^([a-z][a-z0-9+.-]*):\/\//i)?.[1];
        const looksLike = scheme
          ? `a ${scheme} connection string`
          : "a database connection name";
        throw new Error(
          `Step "data.databaseQuery" only supports SQLite databases, but "${connection}" looks like ${looksLike}. ` +
            "Set connection to the path of a local SQLite file (.db, .sqlite, or .sqlite3), " +
            "or export the rows to CSV/JSON/SQLite and read that file instead. " +
            "Other databases (PostgreSQL, MySQL, SQL Server, MongoDB, ...) are not supported.",
        );
      }
      const filePath = ctx.options.resolveDataPath
        ? ctx.options.resolveDataPath(connection)
        : connection;
      const rows = await querySqliteDatabase(
        filePath,
        String(s.query),
        Array.isArray(s.parameters) ? s.parameters : undefined,
      );
      if (s.assertCount !== undefined && rows.length !== Number(s.assertCount)) {
        throw new Error(
          `Expected the database query to return ${String(s.assertCount)} row(s) but it returned ${rows.length}. Query: ${String(s.query)}`,
        );
      }
      checkAssertions(s.assert ?? [], rows[0], `the first database row (${rows.length} row(s) returned)`);
      ctx.variables[s.outputVariable] = rows;
      return { [s.outputVariable]: `${rows.length} row(s)` };
    }
    // ---- Data generation and transforms.
    case "data.randomString": {
      const length = Number(s.length ?? 8);
      if (!Number.isInteger(length) || length < 1 || length > 200) {
        throw new Error(`Random string length must be a whole number between 1 and 200; got ${String(s.length)}.`);
      }
      const alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
      const random = ctx.options.random ?? Math.random;
      let generated = "";
      for (let i = 0; i < length; i++) generated += alphabet[Math.floor(random() * alphabet.length) % alphabet.length];
      ctx.variables[s.variable] = `${s.prefix ?? ""}${generated}`;
      return { [s.variable]: String(ctx.variables[s.variable]) };
    }
    case "data.randomNumber": {
      const min = Number(s.min ?? 0);
      const max = Number(s.max ?? 999999);
      if (!Number.isFinite(min) || !Number.isFinite(max) || max < min) {
        throw new Error(`Random number range is invalid: min ${String(s.min)} must not exceed max ${String(s.max)}.`);
      }
      const random = ctx.options.random ?? Math.random;
      const value = Math.floor(min + random() * (max - min + 1));
      ctx.variables[s.variable] = value;
      return { [s.variable]: String(value) };
    }
    case "data.randomDate": {
      const from = s.from ? parseIsoDate(String(s.from), "Random date start") : new Date(`${isoDate(new Date(ctx.now()))}T00:00:00.000Z`);
      const to = s.to ? parseIsoDate(String(s.to), "Random date end") : new Date(from.getTime() + 30 * 86400000);
      if (to < from) throw new Error(`Random date range is invalid: "from" ${isoDate(from)} is after "to" ${isoDate(to)}.`);
      const random = ctx.options.random ?? Math.random;
      const days = Math.floor((to.getTime() - from.getTime()) / 86400000);
      const value = isoDate(new Date(from.getTime() + Math.floor(random() * (days + 1)) * 86400000));
      ctx.variables[s.variable] = value;
      return { [s.variable]: value };
    }
    case "data.transform": {
      const input = stringify(s.value);
      let value: string;
      switch (s.operation) {
        case "uppercase": value = input.toUpperCase(); break;
        case "lowercase": value = input.toLowerCase(); break;
        case "trim": value = input.trim(); break;
        case "length": value = String(input.length); break;
        case "reverse": value = [...input].reverse().join(""); break;
        case "substring": {
          const start = Number(s.argument ?? 0);
          if (!Number.isInteger(start) || start < 0) throw new Error(`Substring start must be a whole number from 0; got "${String(s.argument)}".`);
          value = input.slice(start, s.replacement !== undefined ? start + Number(s.replacement) : undefined);
          break;
        }
        case "replace":
          if (s.argument === undefined) throw new Error('Transform "replace" needs an "argument" (text to find) and a "replacement".');
          value = input.split(String(s.argument)).join(String(s.replacement ?? ""));
          break;
        case "append": value = input + String(s.argument ?? ""); break;
        case "prepend": value = String(s.argument ?? "") + input; break;
        default:
          throw new Error(`Unknown transform operation "${String(s.operation)}". Use uppercase, lowercase, trim, length, reverse, substring, replace, append, or prepend.`);
      }
      ctx.variables[s.variable] = value;
      return { [s.variable]: value };
    }
    case "data.today": {
      const offset = Number(s.offsetDays ?? 0);
      if (!Number.isInteger(offset)) throw new Error(`offsetDays must be a whole number; got ${String(s.offsetDays)}.`);
      const value = isoDate(new Date(ctx.now() + offset * 86400000));
      ctx.variables[s.variable] = value;
      return { [s.variable]: value };
    }
    case "data.uuid": {
      const value = globalThis.crypto?.randomUUID
        ? globalThis.crypto.randomUUID()
        : `id-${ctx.now()}-${Math.floor((ctx.options.random ?? Math.random)() * 1e9)}`;
      ctx.variables[s.variable] = value;
      return { [s.variable]: value };
    }
    case "data.increment": {
      const current = ctx.variables[s.variable];
      if (current === undefined) throw new Error(`Variable {${s.variable}} has no value yet. Set it to a number before incrementing.`);
      const base = Number(current);
      const by = Number(s.by ?? 1);
      if (!Number.isFinite(base)) throw new Error(`Variable {${s.variable}} is "${stringify(current)}", not a number, so it cannot be incremented.`);
      if (!Number.isFinite(by)) throw new Error(`Increment amount must be a number; got ${String(s.by)}.`);
      ctx.variables[s.variable] = base + by;
      return { [s.variable]: String(base + by) };
    }
    case "data.setVariableFromSoql": {
      const records = await ctx.drivers.api.soql(s.query);
      if (records.length === 0) {
        throw new Error(`SOQL returned no records, so {${s.variable}} cannot be set from field "${s.field}". Check the query: ${s.query}`);
      }
      const record = records[0];
      const key = Object.keys(record).find((k) => k.toLowerCase() === String(s.field).toLowerCase());
      if (key === undefined || record[key] == null) {
        throw new Error(`SOQL result has no value for field "${s.field}" (fields returned: ${Object.keys(record).join(", ")}), so {${s.variable}} cannot be set.`);
      }
      ctx.variables[s.variable] = record[key];
      return { [s.variable]: stringify(record[key]) };
    }
    case "data.joinList": {
      const raw = ctx.variables[s.sourceVariable];
      if (raw === undefined) throw new Error(`Variable {${s.sourceVariable}} has no value yet. An earlier step must set it.`);
      const value = toList(raw).map((item) => stringify(item)).join(String(s.separator ?? ","));
      ctx.variables[s.variable] = value;
      return { [s.variable]: value };
    }
    case "data.splitText": {
      const separator = String(s.separator ?? ",");
      if (separator === "") throw new Error("Split separator must not be empty.");
      const value = stringify(s.value).split(separator).map((part) => part.trim());
      ctx.variables[s.variable] = value;
      return { [s.variable]: `${value.length} item(s)` };
    }
    // ---- Extended assertions.
    case "assert.contains": case "assert.notContains": {
      const actual = stringify(s.actual);
      const found = actual.includes(String(s.contains));
      if (s.type === "assert.contains" && !found) {
        throw new Error(`Expected the value to contain "${String(s.contains)}" but found "${actual}".`);
      }
      if (s.type === "assert.notContains" && found) {
        throw new Error(`Expected the value not to contain "${String(s.contains)}" but found "${actual}".`);
      }
      return undefined;
    }
    case "assert.notEquals": {
      if (stringify(s.actual) === stringify(s.notEquals)) {
        throw new Error(`Expected the value not to equal "${stringify(s.notEquals)}" but it does.`);
      }
      return undefined;
    }
    case "assert.greaterThan": case "assert.lessThan": {
      const actual = Number(s.actual);
      const expected = Number(s.expected);
      if (!Number.isFinite(actual) || !Number.isFinite(expected)) {
        throw new Error(`Numeric assertion needs numbers; got actual "${stringify(s.actual)}" and expected "${stringify(s.expected)}".`);
      }
      if (s.type === "assert.greaterThan" && !(actual > expected)) {
        throw new Error(`Expected the value to be greater than ${expected} but found ${actual}.`);
      }
      if (s.type === "assert.lessThan" && !(actual < expected)) {
        throw new Error(`Expected the value to be less than ${expected} but found ${actual}.`);
      }
      return undefined;
    }
    case "assert.matches": {
      let pattern: RegExp;
      try { pattern = new RegExp(String(s.pattern)); }
      catch { throw new Error(`Pattern "${String(s.pattern)}" is not a valid regular expression.`); }
      if (!pattern.test(stringify(s.actual))) {
        throw new Error(`Expected the value "${stringify(s.actual)}" to match pattern "${String(s.pattern)}".`);
      }
      return undefined;
    }
    case "assert.empty": case "assert.notEmpty": {
      const empty = Array.isArray(s.actual) ? s.actual.length === 0 : stringify(s.actual).trim() === "";
      if (s.type === "assert.empty" && !empty) {
        throw new Error(`Expected the value to be empty but found "${stringify(s.actual)}".`);
      }
      if (s.type === "assert.notEmpty" && empty) {
        throw new Error("Expected the value not to be empty but it is empty.");
      }
      return undefined;
    }
    case "utility.wait": {
      const durationMs = Number(s.durationMs);
      if (!Number.isFinite(durationMs) || durationMs < 0 || durationMs > 300000) {
        throw new Error(`Wait duration must be between 0 and 300000 ms; got ${String(s.durationMs)}.`);
      }
      await new Promise((resolve) => setTimeout(resolve, durationMs));
      return undefined;
    }
    case "utility.customJs": {
      requireParam(s, "code");
      const timeoutMs = Number(s.timeoutMs ?? 5000);
      if (!Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) {
        throw new Error(`Custom JavaScript timeout must be between 1 and 60000 ms; got ${String(s.timeoutMs)}.`);
      }
      const { result, logs } = await runSandboxedJs(String(s.code), ctx.variables, timeoutMs);
      const output: Record<string, string> = {};
      if (logs.length) output.log = logs.join(" | ");
      const record = result && typeof result === "object" && !Array.isArray(result)
        ? result as Record<string, unknown>
        : { result };
      for (const [key, variable] of Object.entries((s.output ?? {}) as Record<string, string>)) {
        if (!(key in record)) {
          throw new Error(`Custom JavaScript did not return "${key}", so {${variable}} cannot be set. Return an object like { ${key}: value }.`);
        }
        ctx.variables[variable] = record[key];
        output[variable] = stringify(record[key]);
      }
      return Object.keys(output).length ? output : undefined;
    }
    case "api.httpCheck": {
      requireParam(s, "url");
      const method = String(s.method ?? "GET").toUpperCase();
      if (method !== "GET" && method !== "HEAD") {
        throw new Error(
          `External API check only supports GET and HEAD (it is a read-only check); got "${method}". Use GET to check status and body.`,
        );
      }
      let url: URL;
      try {
        url = new URL(String(s.url));
      } catch {
        throw new Error(`External API check URL "${String(s.url)}" is not a valid URL. Use a full address like https://example.com/health.`);
      }
      if (url.protocol !== "http:" && url.protocol !== "https:") {
        throw new Error(`External API check URL must start with http:// or https://; got "${String(s.url)}".`);
      }
      if (method === "HEAD" && (s.bodyContains !== undefined || s.bodyNotContains !== undefined)) {
        throw new Error("A HEAD request returns no body, so bodyContains/bodyNotContains cannot be checked. Use GET for body checks.");
      }
      const expectedStatus = Number(s.expectedStatus ?? 200);
      if (!Number.isInteger(expectedStatus) || expectedStatus < 100 || expectedStatus > 599) {
        throw new Error(`Expected HTTP status must be a whole number between 100 and 599; got ${String(s.expectedStatus)}.`);
      }
      const timeoutMs = Number(s.timeoutMs ?? 15000);
      if (!Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) {
        throw new Error(`External API check timeout must be between 1 and 120000 ms; got ${String(s.timeoutMs)}.`);
      }
      const fetchFn = ctx.options.fetch ?? globalThis.fetch;
      if (!fetchFn) {
        throw new Error("No HTTP client is available in this runtime, so the external API check cannot run. Run through the CLI or desktop app.");
      }
      const headers: Record<string, string> = {};
      for (const [name, value] of Object.entries((s.headers ?? {}) as Record<string, unknown>)) {
        headers[name] = stringify(value);
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let status: number;
      let body = "";
      try {
        const response = await fetchFn(url, { method, headers, signal: controller.signal });
        status = response.status;
        body = method === "HEAD" ? "" : await response.text();
      } catch (error) {
        const timedOut = controller.signal.aborted;
        throw new Error(
          timedOut
            ? `External API check timed out after ${timeoutMs} ms waiting for ${method} ${url.href}. Check the service is reachable or raise timeoutMs.`
            : `External API check could not reach ${method} ${url.href}: ${error instanceof Error ? error.message : String(error)}`,
        );
      } finally {
        clearTimeout(timer);
      }
      const excerpt = body.replace(/\s+/g, " ").trim().slice(0, 200);
      if (status !== expectedStatus) {
        throw new Error(
          `Expected ${method} ${url.href} to return ${expectedStatus} but it returned ${status}.` +
            (excerpt ? ` Body starts: "${excerpt}"` : " The response body was empty."),
        );
      }
      if (s.bodyContains !== undefined && !body.includes(String(s.bodyContains))) {
        throw new Error(
          `Expected the response from ${method} ${url.href} to contain "${String(s.bodyContains)}" but it did not.` +
            (excerpt ? ` Body starts: "${excerpt}"` : " The response body was empty."),
        );
      }
      if (s.bodyNotContains !== undefined && body.includes(String(s.bodyNotContains))) {
        throw new Error(
          `Expected the response from ${method} ${url.href} not to contain "${String(s.bodyNotContains)}" but it does.`,
        );
      }
      const mapped = applyOutput({ status, body }, s.output, ctx, "External API check");
      return { status: String(status), ...(mapped ?? {}) };
    }
    case "assert.emailReceived": {
      requireParam(s, "source");
      const criteria = {
        subjectContains: s.subjectContains ? String(s.subjectContains) : undefined,
        fromContains: s.fromContains ? String(s.fromContains) : undefined,
        toContains: s.toContains ? String(s.toContains) : undefined,
        bodyContains: s.bodyContains ? String(s.bodyContains) : undefined,
      };
      if (!Object.values(criteria).some(Boolean)) {
        throw new Error(
          "Email check needs at least one of subjectContains, fromContains, toContains, or bodyContains, so it checks for a specific email.",
        );
      }
      const timeoutMs = Number(s.timeoutMs ?? 0);
      if (!Number.isFinite(timeoutMs) || timeoutMs < 0 || timeoutMs > 300000) {
        throw new Error(`Email check timeout must be between 0 and 300000 ms; got ${String(s.timeoutMs)}.`);
      }
      const pollIntervalMs = Number(s.pollIntervalMs ?? 1000);
      if (!Number.isFinite(pollIntervalMs) || pollIntervalMs < 50) {
        throw new Error(`Email check poll interval must be at least 50 ms; got ${String(s.pollIntervalMs)}.`);
      }
      const sourcePath = String(s.source);
      const emailSource =
        ctx.options.emailSource ??
        createFileEmailSource(
          ctx.options.resolveDataPath ? ctx.options.resolveDataPath(sourcePath) : sourcePath,
        );
      const describeCriteria = Object.entries(criteria)
        .filter(([, value]) => value)
        .map(([name, value]) => `${name.replace("Contains", "")} contains "${value}"`)
        .join(", ");
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        let messages;
        try {
          messages = await emailSource.list();
        } catch (error) {
          throw new Error(
            `Email check could not read source "${sourcePath}": ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        const match = findEmail(messages, criteria);
        if (match) {
          const mapped = applyOutput(
            {
              subject: match.subject,
              from: match.from,
              to: match.to,
              date: match.date ?? "",
              body: match.body,
            },
            s.output,
            ctx,
            "Email check",
          );
          return { subject: match.subject, ...(mapped ?? {}) };
        }
        if (Date.now() >= deadline) {
          const subjects = messages.slice(0, 5).map((m) => `"${m.subject || "(no subject)"}"`);
          throw new Error(
            `Expected an email where ${describeCriteria} in "${sourcePath}"` +
              (timeoutMs > 0 ? ` within ${timeoutMs} ms` : "") +
              `, but none of the ${messages.length} message(s) there matched.` +
              (subjects.length
                ? ` Subjects seen: ${subjects.join(", ")}.`
                : " The source is empty; check the email was sent to this mailbox or folder."),
          );
        }
        await new Promise((resolve) =>
          setTimeout(resolve, Math.min(pollIntervalMs, Math.max(1, deadline - Date.now()))),
        );
      }
    }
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


/* ------------------------------------------------------------------ */
/* Linked tests: setup, teardown, and Call Test                        */
/* ------------------------------------------------------------------ */

function pushResult(ctx: Context, result: StepResult): void {
  ctx.results.push(result);
  ctx.options.onStepResult?.(result);
}

function cycleMessage(ctx: Context, reference: string): string {
  return (
    `Linked tests form a cycle: ${[...ctx.callStack, reference].join(" -> ")}. ` +
    "A test cannot run itself through setup, teardown, or a Call Test step. " +
    "Remove one of the links in the chain."
  );
}

/**
 * Check caller-supplied inputs against a test's callable declaration.
 * Returns the default values to apply; throws a plain-language error
 * for unknown or missing required inputs. Tests without a callable
 * declaration accept any inputs, as before.
 */
function callableDefaults(
  called: TestCase,
  supplied: Variables,
  satisfiedBy: Variables,
): Variables {
  const defaults: Variables = {};
  const declared = called.callable?.inputs ?? [];
  if (called.callable) {
    const declaredNames = declared.map((input) => input.name);
    for (const name of Object.keys(supplied)) {
      if (!declaredNames.includes(name)) {
        throw new Error(
          `Test "${called.name}" does not declare an input named "${name}". ` +
            (declaredNames.length
              ? `Declared inputs: ${declaredNames.join(", ")}.`
              : "It declares no inputs."),
        );
      }
    }
  }
  const missing: string[] = [];
  for (const input of declared) {
    if (input.name in supplied || input.name in satisfiedBy) continue;
    if (input.defaultValue !== undefined) defaults[input.name] = input.defaultValue;
    else missing.push(input.name);
  }
  if (missing.length > 0) {
    throw new Error(
      `Test "${called.name}" needs input${missing.length > 1 ? "s" : ""} ` +
        `${missing.map((name) => `{${name}}`).join(", ")}: pass ${missing.length > 1 ? "them" : "it"} ` +
        "from the calling test or give the input a default value.",
    );
  }
  return defaults;
}

/**
 * Run a setup or teardown test in the caller's variable scope, so
 * values setup creates are available to the main steps and teardown
 * can clean them up by variable. Returns false (with a failed result
 * explaining why) when the linked test cannot load, forms a cycle,
 * or any of its steps fail; the caller decides what that means
 * (setup failure skips the main steps, teardown always runs).
 */
async function runLinkedTest(
  reference: string,
  kind: "setup" | "teardown",
  ctx: Context,
  path: string,
): Promise<boolean> {
  const label = kind === "setup" ? "Setup" : "Teardown";
  const fail = (message: string): boolean => {
    pushResult(ctx, {
      stepId: path,
      path,
      type: `test.${kind}`,
      label: `${label} test: ${reference}`,
      status: "failed",
      durationMs: 0,
      error: message,
      explanation:
        kind === "setup"
          ? `${message} The main test steps were skipped; teardown still runs.`
          : message,
    });
    return false;
  };

  let name = reference;
  try {
    name = interpolate(reference, ctx.variables);
  } catch (error) {
    return fail(
      `${label} test reference "${reference}" could not be resolved: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (ctx.callStack.includes(name)) return fail(cycleMessage(ctx, name));
  if (ctx.depth >= 10) {
    return fail(
      `${label} test "${name}" is nested more than 10 linked tests deep. Check for tests that link to each other in a loop.`,
    );
  }
  if (!ctx.options.loadTest) {
    return fail(
      `No test loader is configured, so ${kind} test "${name}" cannot be loaded. ` +
        "Run through the CLI or desktop app, which load linked tests from the project.",
    );
  }
  let linked: TestCase;
  try {
    linked = await ctx.options.loadTest(name);
  } catch (error) {
    return fail(
      `${label} test "${name}" could not be loaded: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (ctx.callStack.includes(linked.name)) {
    return fail(cycleMessage(ctx, linked.name));
  }

  const header: StepResult = {
    stepId: path,
    path,
    type: `test.${kind}`,
    label: `${label} test: ${linked.name}`,
    status: "passed",
    durationMs: 0,
  };
  pushResult(ctx, header);

  // The linked test's own variables and callable defaults fill gaps;
  // values already set by the caller win.
  for (const [key, value] of Object.entries(linked.variables ?? {})) {
    if (!(key in ctx.variables)) ctx.variables[key] = value;
  }
  try {
    const defaults = callableDefaults(linked, {}, ctx.variables);
    for (const [key, value] of Object.entries(defaults)) {
      if (!(key in ctx.variables)) ctx.variables[key] = value;
    }
  } catch (error) {
    header.status = "failed";
    header.error = error instanceof Error ? error.message : String(error);
    header.explanation =
      kind === "setup"
        ? `${header.error} The main test steps were skipped; teardown still runs.`
        : header.error;
    return false;
  }

  const childCtx: Context = {
    ...ctx,
    depth: ctx.depth + 1,
    aborted: false,
    callStack: [...ctx.callStack, name, ...(linked.name === name ? [] : [linked.name])],
  };
  const ok = await runLifecycle(linked, childCtx, `${path}.`);
  ctx.lastApiResult = childCtx.lastApiResult;
  ctx.gateIndex = childCtx.gateIndex;
  if (childCtx.userAborted) ctx.userAborted = true;
  if (!ok) {
    header.status = "failed";
    header.error = `${label} test "${linked.name}" failed. See its steps below.`;
    header.explanation =
      kind === "setup"
        ? `${header.error} The main test steps were skipped; teardown still runs.`
        : header.error;
  }
  return ok;
}

/**
 * Run one test with its setup and teardown: setup first (failure
 * skips the main steps), main steps, then teardown always — finally
 * semantics, even when setup or the main steps fail or the run is
 * aborted at a pause.
 */
async function runLifecycle(
  test: TestCase,
  ctx: Context,
  pathPrefix: string,
): Promise<boolean> {
  let setupOk = true;
  if (test.setupTest) {
    setupOk = await runLinkedTest(
      test.setupTest,
      "setup",
      ctx,
      `${pathPrefix}setup`,
    );
  }

  let mainOk = true;
  if (setupOk) {
    for (let i = 0; i < test.steps.length; i++) {
      const outcome = await runStep(test.steps[i], `${pathPrefix}${i + 1}`, ctx);
      if (!outcome.ok) mainOk = false;
    }
  } else {
    mainOk = false;
    test.steps.forEach((step, i) => {
      pushResult(ctx, {
        stepId: step.id ?? `${pathPrefix}${i + 1}`,
        path: `${pathPrefix}${i + 1}`,
        type: step.type,
        label: describeStep(step),
        status: "skipped",
        durationMs: 0,
        explanation: `Skipped because the setup test "${test.setupTest}" failed. Fix setup first; teardown still runs.`,
      });
    });
  }

  let teardownOk = true;
  if (test.teardownTest) {
    // Teardown runs even when the main run was aborted.
    ctx.aborted = false;
    teardownOk = await runLinkedTest(
      test.teardownTest,
      "teardown",
      ctx,
      `${pathPrefix}teardown`,
    );
  }
  return setupOk && mainOk && teardownOk;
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
      const reference = interpolate(String(s.test), ctx.variables);
      if (ctx.callStack.includes(reference)) throw new Error(cycleMessage(ctx, reference));
      if (ctx.depth >= 10) throw new Error("Callable tests nested more than 10 levels deep. Check for a test that calls itself.");
      const called = await ctx.options.loadTest(reference);
      if (ctx.callStack.includes(called.name)) throw new Error(cycleMessage(ctx, called.name));
      const inputs: Variables = {};
      for (const [k, v] of Object.entries((s.inputs ?? {}) as Record<string, unknown>)) {
        inputs[k] = typeof v === "string" ? interpolate(v, ctx.variables) : v;
      }
      const defaults = callableDefaults(called, inputs, {});
      const outputMapping = (s.output ?? {}) as Record<string, string>;
      if (called.callable) {
        const declaredOutputs = called.callable.outputs ?? [];
        for (const from of Object.keys(outputMapping)) {
          if (!declaredOutputs.includes(from)) {
            throw new Error(
              `Test "${called.name}" does not declare an output named "${from}". ` +
                (declaredOutputs.length
                  ? `Declared outputs: ${declaredOutputs.join(", ")}.`
                  : "It declares no outputs."),
            );
          }
        }
      }
      const childCtx: Context = {
        ...ctx,
        variables: { ...(called.variables ?? {}), ...defaults, ...inputs },
        depth: ctx.depth + 1,
        aborted: false,
        callStack: [...ctx.callStack, reference, ...(called.name === reference ? [] : [called.name])],
      };
      const ok = await runLifecycle(called, childCtx, `${path}.`);
      ctx.lastApiResult = childCtx.lastApiResult;
      ctx.gateIndex = childCtx.gateIndex;
      if (ok) {
        for (const [from, to] of Object.entries(outputMapping)) {
          if (!(from in childCtx.variables)) {
            throw new Error(`Called test "${called.name}" did not set {${from}}, so {${to}} cannot be set.`);
          }
          ctx.variables[to] = childCtx.variables[from];
        }
      }
      if (childCtx.aborted) ctx.aborted = true;
      if (childCtx.userAborted) ctx.userAborted = true;
      // A failed called test stops the caller, like any failed step,
      // unless this Call Test step (or the run) skips on error. Its
      // outputs were not applied above.
      if (!ok && !ctx.aborted && !(step.skipOnError ?? ctx.options.skipOnError ?? false)) {
        ctx.aborted = true;
      }
      return { ok };
    }

    case "control.repeat": {
      const times = Number(s.times);
      if (!Number.isInteger(times) || times < 0 || times > 1000) {
        throw new Error(`Repeat count must be a whole number between 0 and 1000; got ${String(s.times)}.`);
      }
      let ok = true;
      for (let i = 0; i < times; i++) {
        const outcome = await runChildren(s.children ?? [], `${path}.${i + 1}`, ctx);
        if (!outcome.ok) ok = false;
        if (outcome.broke || ctx.aborted) break;
      }
      return { ok };
    }
    case "control.tryCatch": {
      const resultsBefore = ctx.results.length;
      const originalOptions = ctx.options;
      ctx.options = { ...originalOptions, skipOnError: true };
      let outcome: StepOutcome = { ok: true };
      try {
        const children = (s.children ?? []) as Step[];
        for (let i = 0; i < children.length; i++) {
          outcome = await runStep(children[i], `${path}.${i + 1}`, ctx);
          if (!outcome.ok || outcome.broke) break;
        }
      } finally {
        ctx.options = originalOptions;
      }
      if (outcome.ok) return outcome;
      ctx.aborted = false;
      if (!s.catchChildren || s.catchChildren.length === 0) return outcome;
      const recovered = await runChildren(s.catchChildren, path, ctx);
      if (recovered.ok) {
        // The failure was handled: keep it visible in the report as a
        // skipped (recovered) step instead of failing the whole run.
        for (let i = resultsBefore; i < ctx.results.length; i++) {
          const result = ctx.results[i];
          if (result.status === "failed") {
            result.status = "skipped";
            result.explanation = `Recovered by the Try / Recover steps. Original failure: ${result.error ?? ""}`;
          }
        }
      }
      return recovered;
    }
    case "ui.frameSwitch": {
      const interpolated = interpolateStep(step, ctx.variables) as Record<string, unknown>;
      await performUi(ctx, interpolated, "frameSwitch");
      try {
        return await runChildren(s.children ?? [], path, ctx);
      } finally {
        await performUi(ctx, { type: "ui.frameSwitch", frame: "main" }, "frameSwitch").catch(() => undefined);
      }
    }
    default:
      return { ok: true };
  }
}

const CONTROL_TYPES = new Set([
  "control.if", "control.forEach", "control.while", "control.switch",
  "control.group", "test.call", "control.repeat", "control.tryCatch",
  "ui.frameSwitch",
]);

/**
 * Consult the debug gate / breakpoints before a step executes.
 * Returns "run" when nothing pauses this step.
 */
async function consultGate(
  step: Step,
  path: string,
  stepId: string,
  label: string,
  ctx: Context,
): Promise<DebugGateDecision> {
  const info: DebugGateInfo = {
    index: ctx.gateIndex++,
    path,
    stepId,
    type: step.type,
    label,
    variables: stringVariables(ctx),
  };
  if (ctx.options.debugGate) return ctx.options.debugGate(info);
  const breakpoints = ctx.options.breakpoints ?? [];
  if (
    ctx.options.onBreakpoint &&
    (breakpoints.includes(path) || breakpoints.includes(stepId))
  ) {
    const decision = await ctx.options.onBreakpoint(info);
    return decision === "continue" ? "run" : "abort";
  }
  return "run";
}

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

  const gateDecision = await consultGate(step, path, stepId, label, ctx);
  if (gateDecision === "halt") throw new RunHaltedSignal();
  if (gateDecision === "abort") {
    ctx.aborted = true;
    ctx.userAborted = true;
    push({
      stepId, path, type: step.type, label, status: "skipped", durationMs: 0,
      explanation: "Skipped because the run was stopped before this step.",
    });
    return { ok: true };
  }

  try {
    let outcome: StepOutcome = { ok: true };
    if (CONTROL_TYPES.has(step.type) && (step.type !== "ui.frameSwitch" || (step.children?.length ?? 0) > 0)) {
      push({ stepId, path, type: step.type, label, status: "passed", durationMs: 0 });
      outcome = await runControl(step, path, ctx);
      return outcome;
    }
    const output = await executeLeaf(step, ctx);
    // Per-step screenshot: explicit captureScreenshot on the step, or
    // screenshotEachStep for the whole run (builder mode default).
    // An explicitly requested screenshot that cannot be captured
    // fails the step; a run-wide capture failure is recorded on the
    // result without failing an otherwise passing step.
    let screenshot: string | undefined;
    let screenshotError: string | undefined;
    const explicitCapture = step.captureScreenshot === true;
    if ((explicitCapture || ctx.options.screenshotEachStep) && step.type !== "ui.screenshot") {
      const captured = await captureStepScreenshot(ctx.drivers);
      screenshot = captured.screenshot;
      screenshotError = captured.screenshotError;
      if (explicitCapture && !screenshot) {
        throw new Error(
          `The step passed but its requested screenshot could not be captured. ${screenshotError ?? ""}`.trim(),
        );
      }
    } else if (step.type === "ui.screenshot") {
      screenshot = output?.screenshot;
    }
    push({
      stepId, path, type: step.type, label, status: "passed",
      durationMs: Math.max(0, ctx.now() - started), output, screenshot, screenshotError,
    });
  } catch (error) {
    if (error instanceof RunHaltedSignal) throw error;
    if (error instanceof BreakSignal) {
      push({ stepId, path, type: step.type, label, status: "passed", durationMs: Math.max(0, ctx.now() - started) });
      return { ok: true, broke: true };
    }
    const message = error instanceof Error ? error.message : String(error);
    // Failure screenshot guarantee: capture is always attempted
    // (unless explicitly turned off), and when it is impossible the
    // result says why instead of silently having no screenshot.
    const captured =
      ctx.options.screenshotOnFailure === false
        ? {}
        : await captureStepScreenshot(ctx.drivers);
    const result: StepResult = {
      stepId, path, type: step.type, label, status: "failed",
      durationMs: Math.max(0, ctx.now() - started),
      error: message, explanation: explainError(step, error),
      screenshot: captured.screenshot, screenshotError: captured.screenshotError,
    };
    push(result);
    const maySkip = step.skipOnError ?? ctx.options.skipOnError ?? false;
    if (maySkip) return { ok: false };
    if (ctx.options.pauseOnError) {
      const decision = ctx.options.onPause ? await ctx.options.onPause(result, stringVariables(ctx)) : "abort";
      if (decision === "continue") return { ok: false };
      if (ctx.options.onPause) ctx.userAborted = true;
    }
    ctx.aborted = true;
    return { ok: false };
  }

  const children = step.children ?? [];
  if (children.length === 0) return { ok: true };
  return runChildren(children, path, ctx);
}

/**
 * Execute a test case against injected drivers and build a report.
 *
 * Mode semantics (RunOptions.mode):
 * - "run" (default): straight through; failure stops the run unless
 *   skipOnError is set.
 * - "builder": screenshot after every step and pause on error
 *   (onPause decides continue/abort; without a handler the run
 *   stops at the failure, as in run mode).
 * - "debug": pause on error as in builder; step-by-step control
 *   needs createDebugSession (or a debugGate), because a bare
 *   runTestCase call has nothing driving the stepping.
 * Explicit options always override the mode defaults.
 */
export async function runTestCase(
  test: TestCase,
  drivers: Drivers,
  options: RunOptions = {},
): Promise<RunReport> {
  const mode: RunMode = options.mode ?? "run";
  if (mode !== "run" && mode !== "debug" && mode !== "builder") {
    throw new Error(
      `Unknown run mode "${String(options.mode)}". Use "run", "debug", or "builder".`,
    );
  }
  if (
    options.breakpoints !== undefined &&
    (!Array.isArray(options.breakpoints) ||
      options.breakpoints.some((b) => typeof b !== "string" || !b.trim()))
  ) {
    throw new Error("Breakpoints must be a list of step paths or step ids, for example [\"2.1\", \"save-step\"].");
  }
  if (options.breakpoints?.length && !options.debugGate && !options.onBreakpoint) {
    throw new Error(
      "Breakpoints are set but nothing can pause the run: pass onBreakpoint, or drive the run with createDebugSession. " +
        "Breakpoints are never silently ignored.",
    );
  }
  const effectiveOptions: RunOptions = {
    ...options,
    mode,
    pauseOnError: options.pauseOnError ?? mode !== "run",
    screenshotEachStep: options.screenshotEachStep ?? mode === "builder",
  };
  const now = options.now ?? (() => Date.now());
  const startedMs = now();
  const ctx: Context = {
    drivers, options: effectiveOptions,
    variables: { ...(test.variables ?? {}), ...(options.initialVariables ?? {}) },
    results: [], now, aborted: false, userAborted: false, gateIndex: 0, depth: 0,
    callStack: [test.name],
  };
  let halted = false;
  try {
    await runLifecycle(test, ctx, "");
  } catch (error) {
    if (error instanceof RunHaltedSignal) halted = true;
    else throw error;
  }
  const finishedMs = now();
  const summary = {
    total: ctx.results.length,
    passed: ctx.results.filter((r) => r.status === "passed").length,
    failed: ctx.results.filter((r) => r.status === "failed").length,
    skipped: ctx.results.filter((r) => r.status === "skipped").length,
  };
  const aborted = ctx.userAborted || halted;
  return {
    testName: test.name,
    status: summary.failed > 0 || aborted ? "failed" : "passed",
    startedAt: new Date(startedMs).toISOString(),
    finishedAt: new Date(finishedMs).toISOString(),
    durationMs: Math.max(0, finishedMs - startedMs),
    results: ctx.results, summary,
    variables: stringVariables(ctx),
    connection: options.connectionName ?? test.connection,
    mode,
    ...(aborted ? { aborted: true } : {}),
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
        : r.screenshotError
          ? `<div>${htmlEscape(r.screenshotError)}</div>`
          : "";
      const detail = r.explanation ? `<div>${htmlEscape(r.explanation)}</div>` : "";
      return `<tr class="${r.status}"><td>${htmlEscape(r.path)}</td><td>${htmlEscape(r.label)}${detail}${shot}</td><td>${htmlEscape(r.type)}</td><td>${r.status}</td><td>${r.durationMs} ms</td></tr>`;
    }).join("\n");
    const title = list.length > 1 ? `${report.testName} — iteration ${index + 1}` : report.testName;
    return `<section><h2>${htmlEscape(title)}</h2>
<p>Status: <strong class="${report.status}">${report.status}</strong>${report.aborted ? " (stopped before finishing)" : ""} · ${report.summary.passed} passed, ${report.summary.failed} failed, ${report.summary.skipped} skipped · ${report.durationMs} ms · ${htmlEscape(report.startedAt)}${report.connection ? ` · Connection: ${htmlEscape(report.connection)}` : ""}${report.mode ? ` · Mode: ${report.mode}` : ""}</p>
<table><thead><tr><th>Step</th><th>What happened</th><th>Type</th><th>Status</th><th>Time</th></tr></thead><tbody>${rows}</tbody></table></section>`;
  }).join("\n");
  const name = list[0]?.testName ?? "OrgSaathi run";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${htmlEscape(name)} — OrgSaathi report</title>
<style>body{font-family:system-ui,sans-serif;margin:2rem;color:#14201e}table{border-collapse:collapse;width:100%}th,td{border:1px solid #d7e0de;padding:.5rem;text-align:left;vertical-align:top}tr.failed{background:#fdf0ef}tr.skipped{color:#52635f}.passed{color:#067647}.failed{color:#b42318}h1{color:#0f766e}</style>
</head><body><h1>OrgSaathi run report</h1>${sections}</body></html>
`;
}
