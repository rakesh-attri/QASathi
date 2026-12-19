/**
 * OrgSaathi test format types.
 *
 * One JSON file per test case, as defined in docs/technical-plan.md
 * section 6. Steps store metadata references (object + field API name),
 * never page selectors as the primary locator, and never secrets.
 */

/** A JSON scalar value that can appear in a step parameter. */
export type ScalarValue = string | number | boolean | null;

/** A value that may contain `{Variable}` references. */
export type ValueExpression = ScalarValue;

/** Field values for API create/update steps, keyed by field API name. */
export type FieldValues = Record<string, ValueExpression>;

/**
 * Output mapping: result property name -> variable name.
 * Example: `{ "id": "LeadId" }` stores the created record id in
 * the `{LeadId}` variable for later steps.
 */
export type OutputMapping = Record<string, string>;

/** A single assertion against a field of an API/SOQL result. */
export interface Assertion {
  field: string;
  equals?: ScalarValue;
  notEquals?: ScalarValue;
  contains?: string;
}

/** Properties shared by every step. */
export interface StepBase {
  /** Stable step id for reporting and repair. Optional in hand-written files. */
  id?: string;
  /** Optional display name; overrides the generated plain-English wording. */
  name?: string;
  /** Disabled steps are skipped by the Runner. */
  disabled?: boolean;
}

export interface ConnectStep extends StepBase {
  type: 'salesforce.connect';
  connection: string;
}

export interface NavigateStep extends StepBase {
  type: 'salesforce.navigate';
  object?: string;
  recordId?: string;
  url?: string;
}

export interface ConvertLeadStep extends StepBase {
  type: 'salesforce.convertLead';
  /** Lead record id; may be a {Variable} reference. */
  leadId: string;
  /** Create an Opportunity on conversion. Defaults to true. */
  createOpportunity?: boolean;
  /** Map accountId/contactId/opportunityId to variables. */
  output?: OutputMapping;
}

export interface ApexStep extends StepBase {
  type: 'salesforce.apex';
  className: string;
  method?: string;
  parameters?: FieldValues;
  output?: OutputMapping;
}

/** Screen-context parent step; children run on that screen. */
export interface ScreenStep extends StepBase {
  type: 'ui.screen';
  object: string;
  screen: string;
  recordId?: string;
  children: Step[];
}

export interface SetFieldStep extends StepBase {
  type: 'ui.setField';
  object: string;
  /** Field API name, resolved metadata-first at run time. */
  field: string;
  /** Optional human label captured from the page, used for wording. */
  fieldLabel?: string;
  value: ValueExpression;
}

export interface ClickStep extends StepBase {
  type: 'ui.click';
  label: string;
}

export interface SelectStep extends StepBase {
  type: 'ui.select';
  object: string;
  field: string;
  fieldLabel?: string;
  value: ValueExpression;
}

export interface LookupStep extends StepBase {
  type: 'ui.lookup';
  object: string;
  field: string;
  fieldLabel?: string;
  value: ValueExpression;
}

export interface ReadAssertStep extends StepBase {
  type: 'ui.readAssert';
  object: string;
  field: string;
  fieldLabel?: string;
  expected?: ValueExpression;
  contains?: string;
  output?: OutputMapping;
}

export interface WaitForStep extends StepBase {
  type: 'ui.waitFor';
  label?: string;
  field?: string;
  timeoutMs?: number;
}

export interface ScreenshotStep extends StepBase {
  type: 'ui.screenshot';
  screenshotName?: string;
}

export interface ApiCreateStep extends StepBase {
  type: 'api.create';
  object: string;
  fields: FieldValues;
  output?: OutputMapping;
}

export interface ApiReadStep extends StepBase {
  type: 'api.read';
  object: string;
  recordId: string;
  fields?: string[];
  assert?: Assertion[];
  output?: OutputMapping;
}

export interface ApiUpdateStep extends StepBase {
  type: 'api.update';
  object: string;
  recordId: string;
  fields: FieldValues;
}

export interface ApiDeleteStep extends StepBase {
  type: 'api.delete';
  object: string;
  recordId: string;
}

export interface ApiSoqlStep extends StepBase {
  type: 'api.soql';
  query: string;
  assert?: Assertion[];
  output?: OutputMapping;
}

export interface IfStep extends StepBase {
  type: 'control.if';
  condition: string;
  children: Step[];
  elseChildren?: Step[];
}

export interface ForEachStep extends StepBase {
  type: 'control.forEach';
  /** Variable holding the list to iterate, referenced as `{Name}`. */
  items: string;
  /** Variable that receives each item. */
  itemVariable: string;
  children: Step[];
}

export interface WhileStep extends StepBase {
  type: 'control.while';
  condition: string;
  maxIterations?: number;
  children: Step[];
}

export interface SwitchCase {
  value: ScalarValue;
  children: Step[];
}

export interface SwitchStep extends StepBase {
  type: 'control.switch';
  expression: string;
  cases: SwitchCase[];
  defaultChildren?: Step[];
}

export interface BreakStep extends StepBase {
  type: 'control.break';
}

export interface GroupStep extends StepBase {
  type: 'control.group';
  groupName: string;
  children: Step[];
}

export interface FinallyStep extends StepBase {
  type: 'control.finally';
  children: Step[];
}

export interface SetVariableStep extends StepBase {
  type: 'data.setVariable';
  variable: string;
  value: ValueExpression;
}

export interface ReadDataFileStep extends StepBase {
  type: 'data.readCsv' | 'data.readExcel' | 'data.readJson';
  path: string;
  outputVariable: string;
  /** Excel only: sheet name to read; default is the first sheet. */
  sheet?: string;
}

export interface DatabaseQueryStep extends StepBase {
  type: 'data.databaseQuery';
  connection: string;
  query: string;
  outputVariable: string;
}

export interface AssertValueStep extends StepBase {
  type: 'assert.value';
  actual: ValueExpression;
  equals?: ValueExpression;
  contains?: string;
}

export interface AssertLabelStep extends StepBase {
  type: 'assert.label';
  object: string;
  field: string;
  expectedLabel: string;
}

export interface AssertMessageStep extends StepBase {
  type: 'assert.message';
  expectedMessage: string;
}

export interface AssertCountStep extends StepBase {
  type: 'assert.count';
  /** Variable holding the list whose length is asserted. */
  variable: string;
  equals: number;
}

export interface AssertApiResultStep extends StepBase {
  type: 'assert.apiResult';
  assert: Assertion[];
}

export interface CommentStep extends StepBase {
  type: 'utility.comment';
  text: string;
}

export interface FailStep extends StepBase {
  type: 'utility.fail';
  message: string;
}

export interface LogStep extends StepBase {
  type: 'utility.log';
  message: string;
}

export interface CallTestStep extends StepBase {
  type: 'test.call';
  /** Name or path of the callable test, resolved by the Runner's test loader. */
  test: string;
  /** Input variables passed to the called test. */
  inputs?: FieldValues;
  /** Called-test variable name -> variable name in this test. */
  output?: OutputMapping;
}

export interface CustomJsStep extends StepBase {
  type: 'utility.customJs';
  code: string;
  output?: OutputMapping;
}

/** Every step type the format understands. */
export type Step =
  | ConnectStep
  | NavigateStep
  | ApexStep
  | ConvertLeadStep
  | ScreenStep
  | SetFieldStep
  | ClickStep
  | SelectStep
  | LookupStep
  | ReadAssertStep
  | WaitForStep
  | ScreenshotStep
  | ApiCreateStep
  | ApiReadStep
  | ApiUpdateStep
  | ApiDeleteStep
  | ApiSoqlStep
  | IfStep
  | ForEachStep
  | WhileStep
  | SwitchStep
  | BreakStep
  | GroupStep
  | FinallyStep
  | SetVariableStep
  | ReadDataFileStep
  | DatabaseQueryStep
  | AssertValueStep
  | AssertLabelStep
  | AssertMessageStep
  | AssertCountStep
  | AssertApiResultStep
  | CommentStep
  | FailStep
  | LogStep
  | CustomJsStep
  | CallTestStep;

export type StepType = Step['type'];

/** All known step type ids, for validation and palette checks. */
export const KNOWN_STEP_TYPES: readonly StepType[] = [
  'salesforce.connect',
  'salesforce.navigate',
  'salesforce.apex',
  'salesforce.convertLead',
  'ui.screen',
  'ui.setField',
  'ui.click',
  'ui.select',
  'ui.lookup',
  'ui.readAssert',
  'ui.waitFor',
  'ui.screenshot',
  'api.create',
  'api.read',
  'api.update',
  'api.delete',
  'api.soql',
  'control.if',
  'control.forEach',
  'control.while',
  'control.switch',
  'control.break',
  'control.group',
  'control.finally',
  'data.setVariable',
  'data.readCsv',
  'data.readExcel',
  'data.readJson',
  'data.databaseQuery',
  'assert.value',
  'assert.label',
  'assert.message',
  'assert.count',
  'assert.apiResult',
  'utility.comment',
  'utility.fail',
  'utility.log',
  'utility.customJs',
  'test.call',
];

/** A parsed OrgSaathi test file. */
export interface TestCase {
  formatVersion: 1;
  name: string;
  description?: string;
  /** Default connection name for steps that do not name one. */
  connection?: string;
  /** Initial variables available to every step. */
  variables?: Record<string, ScalarValue>;
  steps: Step[];
}
