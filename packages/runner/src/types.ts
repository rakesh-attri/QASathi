/** Test format (technical plan section 6) and Runner driver contracts. */

export interface BaseStep {
  id?: string;
  type: string;
  name?: string;
  disabled?: boolean;
  /** Continue with later steps when this step fails. */
  skipOnError?: boolean;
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

export interface TestCase {
  formatVersion: number;
  name: string;
  connection?: string;
  variables?: Record<string, string>;
  steps: Step[];
}

/** Implemented by the desktop app (Playwright) and by test fakes. */
export interface UiDriver {
  readMessage?(expected?: string): Promise<string>;
  readLabel?(step: { object?: string; field?: string }): Promise<string>;
  connect?(connection: string): Promise<void>;
  navigateScreen?(step: ScreenStep, variables: Readonly<Record<string, string>>): Promise<void>;
  setField(step: SetFieldStep): Promise<void>;
  click(step: ClickStep): Promise<void>;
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
  output?: Record<string, string>;
}

export interface RunReport {
  testName: string;
  status: "passed" | "failed";
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  results: StepResult[];
  summary: { total: number; passed: number; failed: number; skipped: number };
  variables: Record<string, string>;
}

export interface RunOptions {
  /** Pause after a failure; onPause decides whether to continue. */
  pauseOnError?: boolean;
  onPause?: (
    result: StepResult,
    variables: Readonly<Record<string, string>>,
  ) => Promise<"continue" | "abort">;
  /** Continue with later steps after any failure. */
  skipOnError?: boolean;
  initialVariables?: Record<string, unknown>;
  /** Read a data file's text content (CSV/JSON). Injected so tests stay in memory. */
  readFile?: (path: string) => Promise<string> | string;
  /** Read a binary data file (.xlsx). Falls back to readFile base64 text. */
  readBinaryFile?: (path: string) => Promise<Uint8Array> | Uint8Array;
  /** Load a callable test by name/path for test.call steps. */
  loadTest?: (name: string) => Promise<TestCase> | TestCase;
  /** Injectable clock for deterministic tests. */
  now?: () => number;
  onStepResult?: (result: StepResult) => void;
}
