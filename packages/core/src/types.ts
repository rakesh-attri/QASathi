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
  /** Continue with later steps when this step fails. */
  skipOnError?: boolean;
  /**
   * Capture a screenshot after this step and attach it to the step
   * result. When capture is requested explicitly and the driver cannot
   * provide a screenshot, the step fails with a clear message.
   */
  captureScreenshot?: boolean;
  /** Page object (named screen) this step's field belongs to, if any. */
  pageObject?: string;
  /** Field name inside that page object; resolved as a locator fallback. */
  pageObjectField?: string;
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
  /**
   * Static method to call through anonymous Apex (Tooling API).
   * Required at run time: with no parameters the method must take no
   * arguments; with parameters it must accept one Map<String, String>.
   */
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
  /** Record name to select from the lookup results. */
  value: ValueExpression;
  /** Text typed into the lookup search box; defaults to `value`. */
  searchText?: string;
  /** How result rows are matched. Defaults to 'exact', then contains. */
  match?: 'exact' | 'contains';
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
  /**
   * Path to a local SQLite database file (.db, .sqlite, .sqlite3).
   * SQLite is the only supported database; other database connection
   * strings fail with a clear error instead of being guessed at.
   */
  connection: string;
  /** A single read-only SELECT statement. */
  query: string;
  outputVariable: string;
  /** Values bound to ? placeholders in the query, in order. */
  parameters?: ScalarValue[];
  /** Assertions against the first row returned. */
  assert?: Assertion[];
  /** Exact number of rows the query must return. */
  assertCount?: number;
}

export interface ReadSqliteStep extends StepBase {
  type: 'data.readSqlite';
  /** Path to a local SQLite database file (.db, .sqlite, .sqlite3). */
  path: string;
  outputVariable: string;
  /** Table to read all rows from. Give exactly one of table / query. */
  table?: string;
  /** A single read-only SELECT statement. Give exactly one of table / query. */
  query?: string;
  /** Values bound to ? placeholders in the query, in order. */
  parameters?: ScalarValue[];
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
  /** Sandbox time limit in milliseconds (1-60000, default 5000). */
  timeoutMs?: number;
}

/**
 * Check an external HTTP API (not Salesforce): send a GET (or HEAD)
 * request and assert the status code and, optionally, that the body
 * contains / does not contain text. Header values may use {Variable}
 * references; never store secret values in the test file itself.
 */
export interface HttpCheckStep extends StepBase {
  type: 'api.httpCheck';
  url: string;
  /** Defaults to GET. Only GET and HEAD are supported (read-only checks). */
  method?: 'GET' | 'HEAD';
  /** Expected HTTP status code. Defaults to 200. */
  expectedStatus?: number;
  bodyContains?: string;
  bodyNotContains?: string;
  headers?: Record<string, string>;
  /** Map "status" / "body" to variable names. */
  output?: OutputMapping;
  /** Request time limit in milliseconds (default 15000). */
  timeoutMs?: number;
}

/**
 * Check that an email arrived: search a mail source (a local maildir
 * folder, a folder of .eml files, a single .eml/.mbox file, or a
 * mailbox source the host app injects) for a message matching every
 * given criterion. At least one criterion is required. With
 * timeoutMs above 0 the source is polled until a match arrives or
 * the time runs out.
 */
export interface EmailCheckStep extends StepBase {
  type: 'assert.emailReceived';
  /** Maildir / folder / .eml / .mbox path, resolved like data files. */
  source: string;
  subjectContains?: string;
  fromContains?: string;
  toContains?: string;
  bodyContains?: string;
  /** Map "subject" / "from" / "to" / "date" / "body" to variables. */
  output?: OutputMapping;
  /** How long to keep polling for the email. Default 0 (check once). */
  timeoutMs?: number;
  /** Delay between polls when timeoutMs is above 0. Default 1000. */
  pollIntervalMs?: number;
}


/** Optional metadata-first field reference shared by the newer UI steps. */
export interface FieldReference {
  object?: string;
  field?: string;
  fieldLabel?: string;
  label?: string;
}

export interface RelatedListActionStep extends StepBase {
  type: 'ui.relatedListAction';
  relatedList: string;
  action: string;
  rowText?: string;
}
export interface RelatedListAssertRowStep extends StepBase {
  type: 'ui.relatedListAssertRow';
  relatedList: string;
  rowText: string;
  shouldExist?: boolean;
}
export interface ListViewSelectStep extends StepBase {
  type: 'ui.listViewSelect';
  object?: string;
  listView: string;
}
export interface ListViewSearchStep extends StepBase {
  type: 'ui.listViewSearch';
  object?: string;
  searchText: string;
}
export interface TableRowClickStep extends StepBase {
  type: 'ui.tableRowClick';
  rowText: string;
  tableLabel?: string;
}
export interface TableRowAssertStep extends StepBase {
  type: 'ui.tableRowAssert';
  rowText: string;
  tableLabel?: string;
  column?: string;
  expected?: ValueExpression;
  contains?: string;
  shouldExist?: boolean;
}
export interface FrameSwitchStep extends StepBase {
  type: 'ui.frameSwitch';
  /** Frame name, title, or URL fragment; 'main' returns to the top page. */
  frame: string;
  children?: Step[];
}
export interface DragDropStep extends StepBase {
  type: 'ui.dragDrop';
  sourceLabel: string;
  targetLabel: string;
}
export interface FileUploadStep extends StepBase, FieldReference {
  type: 'ui.fileUpload';
  path: string;
}
export interface DatePickerStep extends StepBase {
  type: 'ui.datePicker';
  object: string;
  field: string;
  fieldLabel?: string;
  /** ISO date (YYYY-MM-DD) or datetime value. */
  value: ValueExpression;
}
export interface MultiSelectStep extends StepBase {
  type: 'ui.multiSelect';
  object: string;
  field: string;
  fieldLabel?: string;
  values: string[];
}
export interface SetCheckedStep extends StepBase, FieldReference {
  type: 'ui.setChecked';
  checked: boolean;
}
export interface AssertCheckedStep extends StepBase, FieldReference {
  type: 'ui.assertChecked';
  checked: boolean;
}
export interface SelectRadioStep extends StepBase, FieldReference {
  type: 'ui.selectRadio';
  value: ValueExpression;
}
export interface HoverStep extends StepBase { type: 'ui.hover'; label: string }
export interface KeyboardStep extends StepBase, FieldReference {
  type: 'ui.keyboard';
  key: string;
}
export interface ScrollToStep extends StepBase, FieldReference { type: 'ui.scrollTo' }
export interface WaitForTextStep extends StepBase {
  type: 'ui.waitForText'; text: string; timeoutMs?: number;
}
export interface WaitForElementStep extends StepBase, FieldReference {
  type: 'ui.waitForElement'; timeoutMs?: number;
}
export interface AssertVisibleStep extends StepBase, FieldReference { type: 'ui.assertVisible' }
export interface AssertHiddenStep extends StepBase, FieldReference { type: 'ui.assertHidden' }
export interface GetTextStep extends StepBase, FieldReference {
  type: 'ui.getText'; outputVariable: string;
}
export interface DoubleClickStep extends StepBase { type: 'ui.doubleClick'; label: string }
export interface RightClickStep extends StepBase { type: 'ui.rightClick'; label: string }
export interface ClearFieldStep extends StepBase {
  type: 'ui.clearField'; object: string; field: string; fieldLabel?: string;
}
export interface TypeTextStep extends StepBase {
  type: 'ui.typeText'; object: string; field: string; fieldLabel?: string; value: ValueExpression;
}
export interface SelectTabStep extends StepBase { type: 'ui.selectTab'; label: string }
export interface AssertTextStep extends StepBase {
  type: 'ui.assertText'; text: string; shouldExist?: boolean;
}
export interface AssertUrlStep extends StepBase {
  type: 'ui.assertUrl'; contains?: string; equals?: string;
}
export interface RefreshPageStep extends StepBase { type: 'ui.refreshPage' }
export interface GoBackStep extends StepBase { type: 'ui.goBack' }

export interface ApiUpsertStep extends StepBase {
  type: 'api.upsert'; object: string; externalIdField: string;
  fields: FieldValues; output?: OutputMapping;
}
export interface CompositeRequest {
  method: string;
  /** Salesforce REST path, for example /services/data/v62.0/sobjects/Account. */
  url: string;
  referenceId?: string;
  body?: Record<string, unknown>;
}
export interface ApiCompositeStep extends StepBase {
  type: 'api.composite'; requests: CompositeRequest[];
  /** Roll every subrequest back when one fails. Defaults to false. */
  allOrNone?: boolean;
  output?: OutputMapping;
}
export interface ApiToolingQueryStep extends StepBase {
  type: 'api.toolingQuery'; query: string; assert?: Assertion[]; output?: OutputMapping;
}
export interface ApiMetadataDeployCheckStep extends StepBase {
  type: 'api.metadataDeployCheck'; deployId?: string;
  expectedStatus?: string; output?: OutputMapping;
}
export interface ApiSearchStep extends StepBase {
  type: 'api.search'; query: string; assert?: Assertion[]; output?: OutputMapping;
}
export interface ApiDescribeStep extends StepBase {
  type: 'api.describe'; object: string; output?: OutputMapping;
}
export interface ApiLimitsStep extends StepBase { type: 'api.limits'; output?: OutputMapping }
export interface ApiCloneRecordStep extends StepBase {
  type: 'api.cloneRecord'; object: string; recordId: string;
  fields?: FieldValues; output?: OutputMapping;
}
export interface GlobalSearchStep extends StepBase {
  type: 'salesforce.globalSearch'; searchText: string;
}
export interface OpenAppStep extends StepBase {
  type: 'salesforce.openApp'; appName: string;
}

export interface RandomStringStep extends StepBase {
  type: 'data.randomString'; variable: string; length?: number; prefix?: string;
}
export interface RandomNumberStep extends StepBase {
  type: 'data.randomNumber'; variable: string; min?: number; max?: number;
}
export interface RandomDateStep extends StepBase {
  type: 'data.randomDate'; variable: string; from?: string; to?: string;
}
export type TransformOperation =
  | 'uppercase' | 'lowercase' | 'trim' | 'length' | 'reverse'
  | 'substring' | 'replace' | 'append' | 'prepend';
export interface TransformStep extends StepBase {
  type: 'data.transform'; variable: string; value: ValueExpression;
  operation: TransformOperation; argument?: string; replacement?: string;
}
export interface TodayStep extends StepBase {
  type: 'data.today'; variable: string; offsetDays?: number;
}
export interface UuidStep extends StepBase { type: 'data.uuid'; variable: string }
export interface IncrementStep extends StepBase {
  type: 'data.increment'; variable: string; by?: number;
}
export interface SetVariableFromSoqlStep extends StepBase {
  type: 'data.setVariableFromSoql'; query: string; field: string; variable: string;
}
export interface JoinListStep extends StepBase {
  type: 'data.joinList'; variable: string; sourceVariable: string; separator?: string;
}
export interface SplitTextStep extends StepBase {
  type: 'data.splitText'; variable: string; value: ValueExpression; separator?: string;
}

export interface AssertContainsStep extends StepBase {
  type: 'assert.contains'; actual: ValueExpression; contains: string;
}
export interface AssertNotContainsStep extends StepBase {
  type: 'assert.notContains'; actual: ValueExpression; contains: string;
}
export interface AssertNotEqualsStep extends StepBase {
  type: 'assert.notEquals'; actual: ValueExpression; notEquals: ValueExpression;
}
export interface AssertGreaterThanStep extends StepBase {
  type: 'assert.greaterThan'; actual: ValueExpression; expected: ValueExpression;
}
export interface AssertLessThanStep extends StepBase {
  type: 'assert.lessThan'; actual: ValueExpression; expected: ValueExpression;
}
export interface AssertMatchesStep extends StepBase {
  type: 'assert.matches'; actual: ValueExpression; pattern: string;
}
export interface AssertEmptyStep extends StepBase {
  type: 'assert.empty'; actual: ValueExpression;
}
export interface AssertNotEmptyStep extends StepBase {
  type: 'assert.notEmpty'; actual: ValueExpression;
}

export interface WaitStep extends StepBase { type: 'utility.wait'; durationMs: number }
export interface RepeatStep extends StepBase {
  type: 'control.repeat'; times: number; children: Step[];
}
export interface TryCatchStep extends StepBase {
  type: 'control.tryCatch'; children: Step[]; catchChildren?: Step[];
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
  | ReadSqliteStep
  | AssertValueStep
  | AssertLabelStep
  | AssertMessageStep
  | AssertCountStep
  | AssertApiResultStep
  | CommentStep
  | FailStep
  | LogStep
  | CustomJsStep
  | RelatedListActionStep | RelatedListAssertRowStep | ListViewSelectStep
  | ListViewSearchStep | TableRowClickStep | TableRowAssertStep
  | FrameSwitchStep | DragDropStep | FileUploadStep | DatePickerStep
  | MultiSelectStep | SetCheckedStep | AssertCheckedStep | SelectRadioStep
  | HoverStep | KeyboardStep | ScrollToStep | WaitForTextStep
  | WaitForElementStep | AssertVisibleStep | AssertHiddenStep | GetTextStep
  | DoubleClickStep | RightClickStep | ClearFieldStep | TypeTextStep
  | SelectTabStep | AssertTextStep | AssertUrlStep | RefreshPageStep
  | GoBackStep | ApiUpsertStep | ApiCompositeStep | ApiToolingQueryStep
  | ApiMetadataDeployCheckStep | ApiSearchStep | ApiDescribeStep
  | ApiLimitsStep | ApiCloneRecordStep | GlobalSearchStep | OpenAppStep
  | RandomStringStep | RandomNumberStep | RandomDateStep | TransformStep
  | TodayStep | UuidStep | IncrementStep | SetVariableFromSoqlStep
  | JoinListStep | SplitTextStep | AssertContainsStep
  | AssertNotContainsStep | AssertNotEqualsStep | AssertGreaterThanStep
  | AssertLessThanStep | AssertMatchesStep | AssertEmptyStep
  | AssertNotEmptyStep | WaitStep | RepeatStep | TryCatchStep
  | CallTestStep
  | HttpCheckStep
  | EmailCheckStep;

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
  'data.readSqlite',
  'assert.value',
  'assert.label',
  'assert.message',
  'assert.count',
  'assert.apiResult',
  'utility.comment',
  'utility.fail',
  'utility.log',
  'utility.customJs',
  'ui.relatedListAction', 'ui.relatedListAssertRow', 'ui.listViewSelect',
  'ui.listViewSearch', 'ui.tableRowClick', 'ui.tableRowAssert',
  'ui.frameSwitch', 'ui.dragDrop', 'ui.fileUpload', 'ui.datePicker',
  'ui.multiSelect', 'ui.setChecked', 'ui.assertChecked', 'ui.selectRadio',
  'ui.hover', 'ui.keyboard', 'ui.scrollTo', 'ui.waitForText',
  'ui.waitForElement', 'ui.assertVisible', 'ui.assertHidden', 'ui.getText',
  'ui.doubleClick', 'ui.rightClick', 'ui.clearField', 'ui.typeText',
  'ui.selectTab', 'ui.assertText', 'ui.assertUrl', 'ui.refreshPage',
  'ui.goBack', 'api.upsert', 'api.composite', 'api.toolingQuery',
  'api.metadataDeployCheck', 'api.search', 'api.describe', 'api.limits',
  'api.cloneRecord', 'salesforce.globalSearch', 'salesforce.openApp',
  'data.randomString', 'data.randomNumber', 'data.randomDate',
  'data.transform', 'data.today', 'data.uuid', 'data.increment',
  'data.setVariableFromSoql', 'data.joinList', 'data.splitText',
  'assert.contains', 'assert.notContains', 'assert.notEquals',
  'assert.greaterThan', 'assert.lessThan', 'assert.matches',
  'assert.empty', 'assert.notEmpty', 'utility.wait', 'control.repeat',
  'control.tryCatch',
  'test.call',
  'api.httpCheck',
  'assert.emailReceived',
];

/** One input a callable test declares for its callers. */
export interface CallableInput {
  /** Variable name the called test reads, for example CompanyName. */
  name: string;
  /**
   * Value used when the caller passes nothing. An input without a
   * default is required: the caller must pass it.
   */
  defaultValue?: ScalarValue;
}

/**
 * Parameters a test declares for Call Test steps: inputs callers may
 * (or must) pass in, and output variable names callers may read back.
 */
export interface CallableDeclaration {
  inputs: CallableInput[];
  outputs: string[];
}

/** A parsed OrgSaathi test file. */
export interface TestCase {
  formatVersion: 1;
  name: string;
  description?: string;
  /** Default connection name for steps that do not name one. */
  connection?: string;
  /**
   * Salesforce Lightning app developer name this test records/runs in
   * (for example "standard__Sales" or a custom app name). The Step
   * Builder opens directly in this app. Absent means org home.
   */
  salesforceApp?: string;
  /** Initial variables available to every step. */
  variables?: Record<string, ScalarValue>;
  /**
   * Name or path of a test that runs before this one (for example to
   * seed data), resolved by the Runner's test loader. It shares this
   * test's variables, so values it sets are available to the steps.
   * When setup fails, this test's steps are skipped and teardown
   * still runs.
   */
  setupTest?: string;
  /**
   * Name or path of a test that always runs after this one, even when
   * setup or the steps fail (for example to clean up data). It shares
   * this test's variables.
   */
  teardownTest?: string;
  /** Inputs/outputs declared for Call Test steps that call this test. */
  callable?: CallableDeclaration;
  steps: Step[];
}

/**
 * Page objects: a named screen plus the fields captured on it.
 * Metadata (object + field API name) stays the primary identification;
 * `selector` and `frame` are fallbacks for custom components only.
 * Stored as one JSON file per project, for example page-objects.json:
 * { "formatVersion": 1, "pageObjects": [ { "name": "Lead New",
 *   "object": "Lead", "fields": [ { "name": "LastName",
 *   "label": "Last Name", "object": "Lead", "field": "LastName" } ] } ] }
 */
export interface PageObjectField {
  /** Stable name used by steps (pageObjectField). */
  name: string;
  /** Visible label captured from the page. */
  label: string;
  object?: string;
  /** Field API name, when metadata resolved it. */
  field?: string;
  /** Fallback CSS selector for custom components; never the primary locator. */
  selector?: string;
  /** Frame name/title/URL fragment the field lives in, when known. */
  frame?: string;
  kind?: string;
}

export interface PageObject {
  /** Screen name, for example "Lead New". */
  name: string;
  object?: string;
  fields: PageObjectField[];
}

export interface PageObjectFile {
  formatVersion: 1;
  pageObjects: PageObject[];
}

export interface PageObjectValidation {
  valid: boolean;
  errors: string[];
  value?: PageObjectFile;
}

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Validate a parsed page-object file; errors carry JSON paths. */
export function validatePageObjectFile(input: unknown): PageObjectValidation {
  const errors: string[] = [];
  if (!isRecordValue(input)) return { valid: false, errors: ['Page object file must be a JSON object.'] };
  if (input.formatVersion !== 1) {
    errors.push(`formatVersion: must be 1; got ${JSON.stringify(input.formatVersion)}.`);
  }
  if (!Array.isArray(input.pageObjects)) {
    errors.push('pageObjects: is required and must be an array.');
    return { valid: false, errors };
  }
  const screenNames = new Set<string>();
  input.pageObjects.forEach((pageObject, i) => {
    const at = `pageObjects[${i}]`;
    if (!isRecordValue(pageObject)) { errors.push(`${at}: each page object must be an object.`); return; }
    if (typeof pageObject.name !== 'string' || !pageObject.name.trim()) {
      errors.push(`${at}.name: is required (the screen name).`);
    } else if (screenNames.has(pageObject.name)) {
      errors.push(`${at}.name: duplicate page object "${pageObject.name}".`);
    } else screenNames.add(pageObject.name);
    if (!Array.isArray(pageObject.fields)) {
      errors.push(`${at}.fields: is required and must be an array.`);
      return;
    }
    const fieldNames = new Set<string>();
    pageObject.fields.forEach((field, j) => {
      const fat = `${at}.fields[${j}]`;
      if (!isRecordValue(field)) { errors.push(`${fat}: each field must be an object.`); return; }
      for (const key of ['name', 'label'] as const) {
        if (typeof field[key] !== 'string' || !(field[key] as string).trim()) {
          errors.push(`${fat}.${key}: is required and must be a non-empty string.`);
        }
      }
      if (typeof field.name === 'string') {
        if (fieldNames.has(field.name)) errors.push(`${fat}.name: duplicate field "${field.name}" on this screen.`);
        fieldNames.add(field.name);
      }
      for (const key of ['object', 'field', 'selector', 'frame', 'kind'] as const) {
        if (field[key] !== undefined && typeof field[key] !== 'string') {
          errors.push(`${fat}.${key}: must be a string when present.`);
        }
      }
    });
  });
  return errors.length
    ? { valid: false, errors }
    : { valid: true, errors: [], value: input as unknown as PageObjectFile };
}

/** Parse and validate page-object JSON text; throws a readable error. */
export function parsePageObjectFile(json: string): PageObjectFile {
  let parsed: unknown;
  try { parsed = JSON.parse(json); }
  catch (error) {
    throw new Error(`Page object file is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  const result = validatePageObjectFile(parsed);
  if (!result.valid || !result.value) {
    throw new Error(`Page object file is invalid: ${result.errors.join(' ')}`);
  }
  return result.value;
}

export function serializePageObjectFile(file: PageObjectFile): string {
  const result = validatePageObjectFile(file);
  if (!result.valid) throw new Error(`Page object file is invalid: ${result.errors.join(' ')}`);
  return JSON.stringify(file, null, 2) + '\n';
}

/** Find one field by page object (screen) name and field name or label. */
export function findPageObjectField(
  file: PageObjectFile | PageObject[],
  pageObjectName: string,
  fieldName: string,
): { pageObject: PageObject; field: PageObjectField } | undefined {
  const list = Array.isArray(file) ? file : file.pageObjects;
  const pageObject = list.find((entry) => entry.name === pageObjectName);
  if (!pageObject) return undefined;
  const field = pageObject.fields.find(
    (entry) => entry.name === fieldName || entry.label === fieldName || entry.field === fieldName,
  );
  return field ? { pageObject, field } : undefined;
}

/**
 * Add or replace one captured field on a screen, returning a new file.
 * The input file is not modified.
 */
export function upsertPageObjectField(
  file: PageObjectFile,
  screenName: string,
  field: PageObjectField,
  object?: string,
): PageObjectFile {
  if (!screenName.trim()) throw new Error('A page object needs a screen name to save a field to.');
  if (!field.name.trim() || !field.label.trim()) {
    throw new Error('A page object field needs both a name and a visible label.');
  }
  const pageObjects = file.pageObjects.map((entry) => ({
    ...entry,
    fields: entry.fields.map((f) => ({ ...f })),
  }));
  let pageObject = pageObjects.find((entry) => entry.name === screenName);
  if (!pageObject) {
    pageObject = { name: screenName, ...(object ? { object } : {}), fields: [] };
    pageObjects.push(pageObject);
  } else if (object && !pageObject.object) pageObject.object = object;
  const existing = pageObject.fields.findIndex((entry) => entry.name === field.name);
  if (existing >= 0) pageObject.fields[existing] = { ...field };
  else pageObject.fields.push({ ...field });
  const next: PageObjectFile = { formatVersion: 1, pageObjects };
  const result = validatePageObjectFile(next);
  if (!result.valid) throw new Error(`Page object file is invalid: ${result.errors.join(' ')}`);
  return next;
}

