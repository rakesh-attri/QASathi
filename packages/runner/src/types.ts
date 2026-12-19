/** Test format (technical plan section 6) and Runner driver contracts. */

export interface BaseStep {
  id?: string;
  type: string;
  name?: string;
  disabled?: boolean;
  /** Continue with later steps when this step fails. */
  skipOnError?: boolean;
  /** Capture a screenshot after this step and attach it to the result. */
  captureScreenshot?: boolean;
  children?: Step[];
  [key: string]: unknown;
}

export interface ConnectStep extends BaseStep {
  type: "salesforce.connect";
  connection: string;
}
export interface ScreenStep extends BaseStep {
  type: "ui.screen";
  object?: string;
  screen?: string;
  recordId?: string;
  children: Step[];
}
export interface SetFieldStep extends BaseStep {
  type: "ui.setField";
  object?: string;
  field?: string;
  label?: string;
  value: string;
}
export interface ClickStep extends BaseStep {
  type: "ui.click";
  label: string;
}
export interface AssertFieldStep extends BaseStep {
  type: "ui.assert";
  object?: string;
  field?: string;
  label?: string;
  expected: string;
}
export interface ApiCreateStep extends BaseStep {
  type: "api.create";
  object: string;
  fields: Record<string, string>;
  output?: Record<string, string>;
}
export interface ApiUpdateStep extends BaseStep {
  type: "api.update";
  object: string;
  id: string;
  fields: Record<string, string>;
}
export interface ApiDeleteStep extends BaseStep {
  type: "api.delete";
  object: string;
  id: string;
}
export interface ConvertLeadStep extends BaseStep {
  type: "salesforce.convertLead";
  leadId: string;
  createOpportunity?: boolean;
  output?: Record<string, string>;
}
export interface SoqlStep extends BaseStep {
  type: "api.soql";
  query: string;
  assert?: Array<{ field: string; equals: string }>;
  output?: Record<string, string>;
}
export interface SetVariableStep extends BaseStep {
  type: "data.setVariable";
  name: string;
  value: string;
}

export type Step =
  | ConnectStep
  | ScreenStep
  | SetFieldStep
  | ClickStep
  | AssertFieldStep
  | ApiCreateStep
  | ApiUpdateStep
  | ApiDeleteStep
  | SoqlStep
  | ConvertLeadStep
  | SetVariableStep
  | BaseStep;

export interface CallableInput {
  name: string;
  /** Value used when the caller passes nothing; without one the input is required. */
  defaultValue?: string | number | boolean | null;
}

export interface CallableDeclaration {
  inputs: CallableInput[];
  outputs: string[];
}

export interface TestCase {
  formatVersion: number;
  name: string;
  description?: string;
  connection?: string;
  /** Lightning app developer name the test records/runs in. */
  salesforceApp?: string;
  variables?: Record<string, string>;
  /**
   * Test that runs before this one, loaded through RunOptions.loadTest
   * and sharing this test's variables. Setup failure skips this test's
   * steps; teardown still runs.
   */
  setupTest?: string;
  /** Test that always runs after this one, even on failure. Shares variables. */
  teardownTest?: string;
  /** Inputs/outputs declared for Call Test steps that call this test. */
  callable?: CallableDeclaration;
  steps: Step[];
}


/** Page object model (structural mirror of the core JSON format). */
export interface PageObjectFieldLike {
  name: string;
  label: string;
  object?: string;
  field?: string;
  selector?: string;
  frame?: string;
  kind?: string;
}
export interface PageObjectLike {
  name: string;
  object?: string;
  fields: PageObjectFieldLike[];
}

/**
 * One generic UI action dispatched to a driver. `action` is the step
 * type without the "ui."/"salesforce." prefix (for example "lookup",
 * "tableRowClick", "frameSwitch"); the rest of the step rides along.
 * Drivers return text/value/visible/checked for read-style actions and
 * throw a plain-language error (listing visible options where that
 * helps) when the target cannot be found or acted on.
 */
export interface UiActionRequest {
  action: string;
  [key: string]: unknown;
}
export interface UiActionResult {
  text?: string;
  value?: string;
  visible?: boolean;
  checked?: boolean;
  url?: string;
  options?: string[];
}

/** Implemented by the desktop app (Playwright) and by test fakes. */
export interface UiDriver {
  readMessage?(expected?: string): Promise<string>;
  readLabel?(step: { object?: string; field?: string }): Promise<string>;
  connect?(connection: string): Promise<void>;
  navigateScreen?(step: ScreenStep, variables: Readonly<Record<string, string>>): Promise<void>;
  setField(step: SetFieldStep): Promise<void>;
  click(step: ClickStep): Promise<void>;
  /** Lookup search-and-select; falls back to performUiAction when absent. */
  lookup?(step: BaseStep): Promise<void>;
  /** Generic handler for the newer UI steps (tables, frames, drag, ...). */
  performUiAction?(request: UiActionRequest): Promise<UiActionResult>;
  readField(step: AssertFieldStep): Promise<string>;
  screenshot?(): Promise<string>;
}

/** Implemented by the Salesforce client and by test fakes. */
export interface ApiDriver {
  create(object: string, fields: Record<string, string>): Promise<Record<string, unknown>>;
  update(object: string, id: string, fields: Record<string, string>): Promise<void>;
  delete(object: string, id: string): Promise<void>;
  soql(query: string): Promise<Array<Record<string, unknown>>>;
  convertLead?(
    leadId: string,
    options: { createOpportunity: boolean },
  ): Promise<Record<string, unknown>>;
  read?(object: string, recordId: string, fields?: string[]): Promise<Record<string, unknown>>;
  upsert?(object: string, externalIdField: string, fields: Record<string, string>): Promise<Record<string, unknown>>;
  composite?(
    requests: Array<Record<string, unknown>>,
    options?: { allOrNone?: boolean },
  ): Promise<Record<string, unknown>>;
  toolingQuery?(query: string): Promise<Array<Record<string, unknown>>>;
  metadataDeployCheck?(deployId?: string): Promise<Record<string, unknown>>;
  search?(query: string): Promise<Array<Record<string, unknown>>>;
  describe?(object: string): Promise<Record<string, unknown>>;
  limits?(): Promise<Record<string, unknown>>;
  cloneRecord?(object: string, recordId: string, fields?: Record<string, string>): Promise<Record<string, unknown>>;
  apex?(className: string, method: string | undefined, parameters: Record<string, unknown>): Promise<Record<string, unknown>>;
  databaseQuery?(connection: string, query: string): Promise<unknown>;
}

export interface Drivers {
  ui: UiDriver;
  api: ApiDriver;
}

export type StepStatus = "passed" | "failed" | "skipped";

export interface StepResult {
  stepId: string;
  /** Dotted path, e.g. "2.1" for the first child of the second step. */
  path: string;
  type: string;
  label: string;
  status: StepStatus;
  durationMs: number;
  error?: string;
  /** Plain-language explanation of a failure. */
  explanation?: string;
  screenshot?: string;
  /**
   * Why no screenshot is attached when one was expected (a failure,
   * a per-step capture, or screenshotEachStep): the driver provides
   * no screenshot, returned nothing, or capture threw. The original
   * step error is never masked by a screenshot problem.
   */
  screenshotError?: string;
  output?: Record<string, string>;
}

/** One email read from a mail source, for assert.emailReceived steps. */
export interface EmailMessage {
  subject: string;
  from: string;
  to: string;
  date?: string;
  body: string;
  /** Where the message came from (file path or mailbox id), when known. */
  source?: string;
}

/**
 * A source of received email for assert.emailReceived steps. The
 * built-in implementation reads a local maildir / folder of .eml
 * files / single .eml or .mbox file; a host app can inject its own
 * (for example an IMAP mailbox) through RunOptions.emailSource.
 */
export interface EmailSource {
  list(): Promise<EmailMessage[]>;
}

/**
 * How a run behaves:
 * - "run": straight through; a failure stops the run (unless
 *   skipOnError). This is the CI / scheduled-run mode.
 * - "debug": pause before each step and let the caller step forward,
 *   step backward (by replay), pause, resume, or abort. Use
 *   createDebugSession; a bare runTestCase in debug mode only pauses
 *   on error (through onPause) because nothing drives the stepping.
 * - "builder": for authoring in Studio: runs continuously, captures a
 *   screenshot after every step for the preview, and pauses on error
 *   so the author can inspect variables and choose continue or abort.
 */
export type RunMode = "run" | "debug" | "builder";

/** A step the engine is about to execute, handed to a debug gate. */
export interface DebugGateInfo {
  /** Execution-order index of this step within the attempt (0-based). */
  index: number;
  path: string;
  stepId: string;
  type: string;
  label: string;
  /** Variable snapshot taken before the step runs. */
  variables: Record<string, string>;
}

/**
 * What a debug gate decides for the step it was shown:
 * "run" executes it, "abort" stops the run (teardown and Finally
 * steps still run), "halt" stops immediately with no teardown or
 * Finally steps (used internally for step-backward replay).
 */
export type DebugGateDecision = "run" | "abort" | "halt";

export interface RunReport {
  testName: string;
  status: "passed" | "failed";
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  results: StepResult[];
  summary: { total: number; passed: number; failed: number; skipped: number };
  variables: Record<string, string>;
  /** Connection/org name this run executed against, when named. */
  connection?: string;
  /** Mode the run executed in. */
  mode?: RunMode;
  /** True when the caller stopped the run before it finished. */
  aborted?: boolean;
}

export interface RunOptions {
  /** Run / debug / builder semantics. Defaults to "run". See RunMode. */
  mode?: RunMode;
  /**
   * Step paths (for example "2.1") or step ids to pause before.
   * Pausing needs a driver for the pause: onBreakpoint, a debug gate,
   * or a session from createDebugSession / createRunSession. Setting
   * breakpoints with none of those is an error, not a silent no-op.
   */
  breakpoints?: string[];
  /** Called when a breakpoint is reached; decides continue or abort. */
  onBreakpoint?: (info: DebugGateInfo) => Promise<"continue" | "abort">;
  /**
   * Gate consulted before every step executes. This is the hook
   * debug sessions are built on; most callers should use
   * createDebugSession instead of wiring a gate by hand.
   */
  debugGate?: (info: DebugGateInfo) => Promise<DebugGateDecision>;
  /** Pause after a failure; onPause decides whether to continue. */
  pauseOnError?: boolean;
  onPause?: (
    result: StepResult,
    variables: Readonly<Record<string, string>>,
  ) => Promise<"continue" | "abort">;
  /** Continue with later steps after any failure. */
  skipOnError?: boolean;
  /**
   * Capture a screenshot on every step failure and attach it to the
   * step result. Defaults to true; when capture is impossible the
   * result carries screenshotError explaining why.
   */
  screenshotOnFailure?: boolean;
  /**
   * Capture a screenshot after every executed step (leaf steps;
   * control headers are not captured). Defaults to true in builder
   * mode, false otherwise. A step can also opt in on its own with
   * captureScreenshot: true.
   */
  screenshotEachStep?: boolean;
  /** Name of the connection/org this run targets, for the report. */
  connectionName?: string;
  /** Injectable fetch for api.httpCheck steps. Defaults to global fetch. */
  fetch?: typeof fetch;
  /**
   * Mail source for assert.emailReceived steps. When absent, the
   * step's source path is read as a local maildir / .eml folder /
   * .eml or .mbox file.
   */
  emailSource?: EmailSource;
  initialVariables?: Record<string, unknown>;
  /** Read a data file's text content (CSV/JSON). Injected so tests stay in memory. */
  readFile?: (path: string) => Promise<string> | string;
  /** Read a binary data file (.xlsx). Falls back to readFile base64 text. */
  readBinaryFile?: (path: string) => Promise<Uint8Array> | Uint8Array;
  /**
   * Load a linked test by name/path: Call Test steps, and the
   * setupTest / teardownTest references on a test. The CLI resolves
   * names next to the test file; the desktop app resolves project
   * tests. Without a loader, linked tests fail with a clear message
   * (and teardown is still attempted) instead of being skipped.
   */
  loadTest?: (name: string) => Promise<TestCase> | TestCase;
  /**
   * Resolve a data file path (SQLite steps) to a real filesystem path,
   * for example relative to the test file. Defaults to the path as
   * written, relative to the process working directory.
   */
  resolveDataPath?: (path: string) => string;
  /** Injectable clock for deterministic tests. */
  now?: () => number;
  /** Injectable randomness (0..1) for deterministic data-generation tests. */
  random?: () => number;
  /** Page objects used as locator fallback for steps that reference them. */
  pageObjects?: PageObjectLike[] | { pageObjects: PageObjectLike[] };
  onStepResult?: (result: StepResult) => void;
}
