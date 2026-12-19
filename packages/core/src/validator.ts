import { KNOWN_STEP_TYPES, type StepType, type TestCase } from './types.js';

export interface ValidationResult {
  valid: boolean;
  /** Human-readable problems, each prefixed with a JSON path. */
  errors: string[];
  /** The test case, present only when `valid` is true. */
  value?: TestCase;
}

const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SECRET_KEYS = new Set([
  'password',
  'securitytoken',
  'security_token',
  'token',
  'accesstoken',
  'access_token',
  'refreshtoken',
  'refresh_token',
  'secret',
  'clientsecret',
  'client_secret',
]);

/**
 * Required parameters per step type.
 *
 * This table mirrors the required parameters in the step palette
 * definitions (packages/palette). Core deliberately does not import
 * the palette: core is the foundation package every other package
 * builds on, and a core -> palette dependency would invert that
 * direction (and couple test-file validation to the Studio catalogue).
 * When a palette definition gains or drops a required parameter,
 * update this table in the same change. Every known step type is
 * listed, including the ones with no required parameters, so adding a
 * step type without a validation rule is a compile error.
 *
 * Kinds: string (non-empty), value (scalar, may hold {Variable}
 * references), number, boolean, field-values (non-empty object),
 * assertions (non-empty array), string-list (non-empty array of
 * strings), step-list (non-empty array of steps), requests (composite
 * API requests). Cross-field rules (for example "label or field")
 * live in checkStep below.
 */
type RequiredKind =
  | 'string'
  | 'value'
  | 'number'
  | 'boolean'
  | 'field-values'
  | 'assertions'
  | 'string-list'
  | 'step-list'
  | 'requests';

interface RequiredParameter {
  name: string;
  kind: RequiredKind;
}

const req = (name: string, kind: RequiredKind = 'string'): RequiredParameter => ({
  name,
  kind,
});
const OBJECT = req('object');
const FIELD = req('field');
const VALUE = req('value', 'value');
const CHILDREN = req('children', 'step-list');
const VARIABLE = req('variable');
const OUTPUT_VARIABLE = req('outputVariable');
const ACTUAL = req('actual', 'value');
const PATH = req('path');
const QUERY = req('query');
const LABEL = req('label');
const CHECKED = req('checked', 'boolean');

const REQUIRED_PARAMETERS: Record<StepType, readonly RequiredParameter[]> = {
  'salesforce.connect': [req('connection')],
  'salesforce.navigate': [], // object, recordId, or url: see checkStep
  'salesforce.apex': [req('className')],
  'salesforce.convertLead': [req('leadId')],
  'salesforce.globalSearch': [req('searchText')],
  'salesforce.openApp': [req('appName')],
  'ui.screen': [OBJECT, req('screen'), CHILDREN],
  'ui.setField': [OBJECT, FIELD, VALUE],
  'ui.click': [LABEL],
  'ui.select': [OBJECT, FIELD, VALUE],
  'ui.lookup': [OBJECT, FIELD, VALUE],
  'ui.readAssert': [OBJECT, FIELD], // plus expected, contains, or output
  'ui.waitFor': [], // label or field: see checkStep
  'ui.screenshot': [],
  'ui.relatedListAction': [req('relatedList'), req('action')],
  'ui.relatedListAssertRow': [req('relatedList'), req('rowText')],
  'ui.listViewSelect': [req('listView')],
  'ui.listViewSearch': [req('searchText')],
  'ui.tableRowClick': [req('rowText')],
  'ui.tableRowAssert': [req('rowText')],
  'ui.frameSwitch': [req('frame')],
  'ui.dragDrop': [req('sourceLabel'), req('targetLabel')],
  'ui.fileUpload': [PATH], // plus a target: see checkStep
  'ui.datePicker': [OBJECT, FIELD, VALUE],
  'ui.multiSelect': [OBJECT, FIELD, req('values', 'string-list')],
  'ui.setChecked': [CHECKED], // plus a target: see checkStep
  'ui.assertChecked': [CHECKED],
  'ui.selectRadio': [VALUE],
  'ui.hover': [LABEL],
  'ui.keyboard': [req('key')],
  'ui.scrollTo': [], // a target: see checkStep
  'ui.waitForText': [req('text')],
  'ui.waitForElement': [], // a target: see checkStep
  'ui.assertVisible': [],
  'ui.assertHidden': [],
  'ui.getText': [OUTPUT_VARIABLE],
  'ui.doubleClick': [LABEL],
  'ui.rightClick': [LABEL],
  'ui.clearField': [OBJECT, FIELD],
  'ui.typeText': [OBJECT, FIELD, VALUE],
  'ui.selectTab': [LABEL],
  'ui.assertText': [req('text')],
  'ui.assertUrl': [], // contains or equals: see checkStep
  'ui.refreshPage': [],
  'ui.goBack': [],
  'api.create': [OBJECT, req('fields', 'field-values')],
  'api.read': [OBJECT, req('recordId')],
  'api.update': [OBJECT, req('recordId'), req('fields', 'field-values')],
  'api.delete': [OBJECT, req('recordId')],
  'api.soql': [QUERY],
  'api.upsert': [OBJECT, req('externalIdField'), req('fields', 'field-values')],
  'api.composite': [req('requests', 'requests')],
  'api.toolingQuery': [QUERY],
  'api.metadataDeployCheck': [],
  'api.search': [QUERY],
  'api.describe': [OBJECT],
  'api.limits': [],
  'api.cloneRecord': [OBJECT, req('recordId')],
  'control.if': [req('condition'), CHILDREN],
  'control.forEach': [req('items'), req('itemVariable'), CHILDREN],
  'control.while': [req('condition'), CHILDREN],
  'control.switch': [req('expression'), req('cases', 'step-list')],
  'control.break': [],
  'control.group': [req('groupName'), CHILDREN],
  'control.finally': [CHILDREN],
  'control.repeat': [req('times', 'number'), CHILDREN],
  'control.tryCatch': [CHILDREN],
  'data.setVariable': [VARIABLE, VALUE],
  'data.readCsv': [PATH, OUTPUT_VARIABLE],
  'data.readExcel': [PATH, OUTPUT_VARIABLE],
  'data.readJson': [PATH, OUTPUT_VARIABLE],
  'data.databaseQuery': [req('connection'), QUERY, OUTPUT_VARIABLE],
  'data.readSqlite': [PATH, OUTPUT_VARIABLE], // plus exactly one of table / query
  'data.randomString': [VARIABLE],
  'data.randomNumber': [VARIABLE],
  'data.randomDate': [VARIABLE],
  'data.transform': [VARIABLE, VALUE, req('operation')],
  'data.today': [VARIABLE],
  'data.uuid': [VARIABLE],
  'data.increment': [VARIABLE],
  'data.setVariableFromSoql': [QUERY, FIELD, VARIABLE],
  'data.joinList': [VARIABLE, req('sourceVariable')],
  'data.splitText': [VARIABLE, VALUE],
  'assert.value': [ACTUAL], // plus equals or contains: see checkStep
  'assert.label': [OBJECT, FIELD, req('expectedLabel')],
  'assert.message': [req('expectedMessage')],
  'assert.count': [VARIABLE, req('equals', 'number')],
  'assert.apiResult': [req('assert', 'assertions')],
  'assert.contains': [ACTUAL, req('contains')],
  'assert.notContains': [ACTUAL, req('contains')],
  'assert.notEquals': [ACTUAL, req('notEquals', 'value')],
  'assert.greaterThan': [ACTUAL, req('expected', 'value')],
  'assert.lessThan': [ACTUAL, req('expected', 'value')],
  'assert.matches': [ACTUAL, req('pattern')],
  'assert.empty': [ACTUAL],
  'assert.notEmpty': [ACTUAL],
  'utility.comment': [req('text')],
  'utility.fail': [req('message')],
  'utility.log': [req('message')],
  'utility.customJs': [req('code')],
  'utility.wait': [req('durationMs', 'number')],
  'test.call': [req('test')],
  'api.httpCheck': [req('url')],
  'assert.emailReceived': [req('source')],
};

/** Required parameter names per step type, for editors and checks. */
export const STEP_REQUIRED_PARAMETERS: Readonly<
  Record<StepType, readonly string[]>
> = Object.fromEntries(
  Object.entries(REQUIRED_PARAMETERS).map(([type, params]) => [
    type,
    params.map((param) => param.name),
  ]),
) as unknown as Record<StepType, readonly string[]>;

/** Step types whose target is a field reference (object/field, label, or page object). */
const FIELD_REFERENCE_TYPES: ReadonlySet<StepType> = new Set([
  'ui.fileUpload',
  'ui.setChecked',
  'ui.assertChecked',
  'ui.selectRadio',
  'ui.keyboard',
  'ui.scrollTo',
  'ui.waitForElement',
  'ui.assertVisible',
  'ui.assertHidden',
  'ui.getText',
]);

const VARIABLE_PARAMETERS = new Set([
  'variable',
  'itemVariable',
  'outputVariable',
  'sourceVariable',
]);

const TRANSFORM_OPERATIONS = new Set([
  'uppercase',
  'lowercase',
  'trim',
  'length',
  'reverse',
  'substring',
  'replace',
  'append',
  'prepend',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function checkNoSecrets(value: unknown, path: string, errors: string[]): void {
  if (Array.isArray(value)) {
    value.forEach((item, i) => checkNoSecrets(item, `${path}[${i}]`, errors));
    return;
  }
  if (!isRecord(value)) return;
  for (const [key, child] of Object.entries(value)) {
    const childPath = path ? `${path}.${key}` : key;
    if (SECRET_KEYS.has(key.toLowerCase())) {
      errors.push(
        `${childPath}: secrets must never be stored in a test file; ` +
          'sign in with OAuth instead.',
      );
    }
    checkNoSecrets(child, childPath, errors);
  }
}

function checkOutputMapping(
  step: Record<string, unknown>,
  path: string,
  errors: string[],
): void {
  if (step.output === undefined) return;
  if (!isRecord(step.output)) {
    errors.push(`${path}.output: must be an object mapping result fields to variable names.`);
    return;
  }
  for (const [resultField, variable] of Object.entries(step.output)) {
    if (typeof variable !== 'string' || !VARIABLE_NAME.test(variable)) {
      errors.push(
        `${path}.output.${resultField}: "${String(variable)}" is not a valid ` +
          'variable name (letters, digits, underscore; must not start with a digit).',
      );
    }
  }
}

function checkAssertions(
  step: Record<string, unknown>,
  path: string,
  errors: string[],
): void {
  if (step.assert === undefined) return;
  if (!Array.isArray(step.assert)) {
    errors.push(`${path}.assert: must be an array of assertions.`);
    return;
  }
  step.assert.forEach((assertion, i) => {
    const at = `${path}.assert[${i}]`;
    if (!isRecord(assertion)) {
      errors.push(`${at}: each assertion must be an object like { "field": "Status", "equals": "New" }.`);
      return;
    }
    if (typeof assertion.field !== 'string' || assertion.field.length === 0) {
      errors.push(`${at}.field: is required and must be a non-empty string.`);
    }
    if (
      assertion.equals === undefined &&
      assertion.notEquals === undefined &&
      assertion.contains === undefined
    ) {
      errors.push(`${at}: give at least one of "equals", "notEquals", or "contains".`);
    }
  });
}

function checkRequiredParameter(
  step: Record<string, unknown>,
  path: string,
  stepType: StepType,
  param: RequiredParameter,
  errors: string[],
): void {
  const value = step[param.name];
  const at = `${path}.${param.name}`;
  const required = (detail: string) =>
    errors.push(`${at}: is required for ${stepType} and ${detail}.`);
  switch (param.kind) {
    case 'string':
      if (!isNonEmptyString(value)) required('must be a non-empty string');
      else if (VARIABLE_PARAMETERS.has(param.name) && !VARIABLE_NAME.test(value)) {
        errors.push(
          `${at}: "${value}" is not a valid variable name (letters, digits, ` +
            'underscore; must not start with a digit, and no braces).',
        );
      }
      break;
    case 'value':
      if (
        value === undefined ||
        (typeof value === 'object' && value !== null)
      ) {
        required('must be a value (text, number, or true/false; {Variable} references are allowed)');
      }
      break;
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        required('must be a number');
      }
      break;
    case 'boolean':
      if (typeof value !== 'boolean') required('must be true or false');
      break;
    case 'field-values':
      if (!isRecord(value) || Object.keys(value).length === 0) {
        required('must name at least one field, like { "LastName": "Sharma" }');
      }
      break;
    case 'assertions':
      if (!Array.isArray(value) || value.length === 0) {
        required('must be an array with at least one assertion');
      }
      break;
    case 'string-list':
      if (
        !Array.isArray(value) ||
        value.length === 0 ||
        value.some((item) => !isNonEmptyString(item))
      ) {
        required('must be a list with at least one non-empty text value');
      }
      break;
    case 'step-list':
      // Presence is reported here; the steps themselves are checked by
      // the children/cases handling in checkStep.
      if (!Array.isArray(value) || value.length === 0) {
        required(
          param.name === 'cases'
            ? 'must contain at least one case'
            : 'must be an array with at least one step',
        );
      }
      break;
    case 'requests':
      checkCompositeRequests(value, at, errors);
      break;
  }
}

function checkCompositeRequests(value: unknown, at: string, errors: string[]): void {
  if (!Array.isArray(value) || value.length === 0) {
    errors.push(
      `${at}: is required for api.composite and must be a list with at least ` +
        'one request, like [{ "method": "GET", "url": "/services/data/v62.0/limits" }].',
    );
    return;
  }
  const referenceIds = new Set<string>();
  value.forEach((request, i) => {
    const requestAt = `${at}[${i}]`;
    if (!isRecord(request)) {
      errors.push(`${requestAt}: each composite request must be an object with "method" and "url".`);
      return;
    }
    if (
      !isNonEmptyString(request.method) ||
      !['GET', 'POST', 'PATCH', 'PUT', 'DELETE'].includes(request.method.toUpperCase())
    ) {
      errors.push(`${requestAt}.method: must be one of GET, POST, PATCH, PUT, or DELETE.`);
    }
    if (!isNonEmptyString(request.url)) {
      errors.push(
        `${requestAt}.url: is required and must be a Salesforce REST path, ` +
          'for example "/services/data/v62.0/sobjects/Account".',
      );
    }
    if (request.referenceId !== undefined) {
      if (
        typeof request.referenceId !== 'string' ||
        !/^[A-Za-z_][A-Za-z0-9_]*$/.test(request.referenceId)
      ) {
        errors.push(
          `${requestAt}.referenceId: must start with a letter or underscore and ` +
            'contain only letters, digits, and underscore.',
        );
      } else if (referenceIds.has(request.referenceId)) {
        errors.push(`${requestAt}.referenceId: "${request.referenceId}" is used twice; reference ids must be unique.`);
      } else {
        referenceIds.add(request.referenceId);
      }
    }
    if (request.body !== undefined && !isRecord(request.body)) {
      errors.push(`${requestAt}.body: must be an object of field values when present.`);
    }
  });
}

/** Cross-field rules the per-parameter table cannot express. */
function checkCrossFieldRules(
  step: Record<string, unknown>,
  path: string,
  stepType: StepType,
  errors: string[],
): void {
  if (FIELD_REFERENCE_TYPES.has(stepType)) {
    const hasField = isNonEmptyString(step.field);
    const hasLabel = isNonEmptyString(step.label) || isNonEmptyString(step.fieldLabel);
    const hasPageObject =
      isNonEmptyString(step.pageObject) && isNonEmptyString(step.pageObjectField);
    if (!hasField && !hasLabel && !hasPageObject) {
      errors.push(
        `${path}: ${stepType} needs a target: give object + field, a label, ` +
          'or pageObject + pageObjectField so the Runner knows which element to use.',
      );
    }
    if (
      (step.pageObject !== undefined) !== (step.pageObjectField !== undefined) &&
      !hasPageObject
    ) {
      errors.push(
        `${path}: a page object reference needs both pageObject (screen name) ` +
          'and pageObjectField (field name).',
      );
    }
  }
  switch (stepType) {
    case 'salesforce.navigate':
      if (
        !isNonEmptyString(step.object) &&
        !isNonEmptyString(step.recordId) &&
        !isNonEmptyString(step.url)
      ) {
        errors.push(
          `${path}: salesforce.navigate needs somewhere to go: give an object, ` +
            'a recordId, or a url.',
        );
      }
      break;
    case 'ui.waitFor':
      if (!isNonEmptyString(step.label) && !isNonEmptyString(step.field)) {
        errors.push(`${path}: ui.waitFor needs a label or a field to wait for.`);
      }
      break;
    case 'ui.readAssert':
      if (
        step.expected === undefined &&
        step.contains === undefined &&
        step.output === undefined
      ) {
        errors.push(
          `${path}: ui.readAssert needs something to do: give expected or ` +
            'contains to check the value, or output to store it in a variable.',
        );
      }
      break;
    case 'ui.assertUrl':
      if (!isNonEmptyString(step.contains) && !isNonEmptyString(step.equals)) {
        errors.push(`${path}: ui.assertUrl needs contains or equals to check the page URL against.`);
      }
      break;
    case 'assert.value':
      if (step.equals === undefined && step.contains === undefined) {
        errors.push(`${path}: assert.value needs equals or contains to check the value against.`);
      }
      break;
    case 'data.readSqlite': {
      const hasTable = isNonEmptyString(step.table);
      const hasQuery = isNonEmptyString(step.query);
      if (hasTable === hasQuery) {
        errors.push(
          `${path}: data.readSqlite needs exactly one of table (read every row) ` +
            'or query (a single read-only SELECT statement).',
        );
      }
      break;
    }
    case 'data.transform':
      if (
        isNonEmptyString(step.operation) &&
        !TRANSFORM_OPERATIONS.has(step.operation)
      ) {
        errors.push(
          `${path}.operation: "${step.operation}" is not a known transform. Use ` +
            'uppercase, lowercase, trim, length, reverse, substring, replace, append, or prepend.',
        );
      }
      break;
    case 'ui.lookup':
      if (
        step.match !== undefined &&
        step.match !== 'exact' &&
        step.match !== 'contains'
      ) {
        errors.push(`${path}.match: must be "exact" or "contains" when present.`);
      }
      break;
    case 'assert.count':
      if (
        typeof step.equals === 'number' &&
        (!Number.isInteger(step.equals) || step.equals < 0)
      ) {
        errors.push(`${path}.equals: expected count must be a whole number of 0 or more.`);
      }
      break;
    case 'utility.wait':
      if (typeof step.durationMs === 'number' && step.durationMs < 0) {
        errors.push(`${path}.durationMs: wait duration must not be negative.`);
      }
      break;
    case 'control.repeat':
      if (
        typeof step.times === 'number' &&
        (!Number.isInteger(step.times) || step.times < 0)
      ) {
        errors.push(`${path}.times: repeat count must be a whole number of 0 or more.`);
      }
      break;
    case 'data.randomNumber':
      if (
        typeof step.min === 'number' &&
        typeof step.max === 'number' &&
        step.max < step.min
      ) {
        errors.push(`${path}: data.randomNumber min (${step.min}) must not be greater than max (${step.max}).`);
      }
      break;
    case 'test.call':
      if (step.inputs !== undefined) {
        if (!isRecord(step.inputs)) {
          errors.push(`${path}.inputs: must be an object of input variable names to values.`);
        } else {
          for (const name of Object.keys(step.inputs)) {
            if (!VARIABLE_NAME.test(name)) {
              errors.push(`${path}.inputs.${name}: "${name}" is not a valid input variable name for the called test.`);
            }
          }
        }
      }
      break;
    case 'api.httpCheck': {
      if (
        step.method !== undefined &&
        step.method !== 'GET' &&
        step.method !== 'HEAD'
      ) {
        errors.push(
          `${path}.method: must be "GET" or "HEAD" when present; ` +
            'the external API check is read-only.',
        );
      }
      if (
        step.expectedStatus !== undefined &&
        (typeof step.expectedStatus !== 'number' ||
          !Number.isInteger(step.expectedStatus) ||
          step.expectedStatus < 100 ||
          step.expectedStatus > 599)
      ) {
        errors.push(
          `${path}.expectedStatus: must be an HTTP status code between 100 and 599 when present.`,
        );
      }
      if (
        step.headers !== undefined &&
        (!isRecord(step.headers) ||
          Object.values(step.headers).some((value) => typeof value !== 'string'))
      ) {
        errors.push(
          `${path}.headers: must be an object of header names to text values when present (use {Variable} references for values set at run time).`,
        );
      }
      break;
    }
    case 'assert.emailReceived': {
      const criteria = ['subjectContains', 'fromContains', 'toContains', 'bodyContains'] as const;
      if (!criteria.some((name) => isNonEmptyString(step[name]))) {
        errors.push(
          `${path}: assert.emailReceived needs at least one of subjectContains, ` +
            'fromContains, toContains, or bodyContains, so it checks for a specific email.',
        );
      }
      break;
    }
    default:
      break;
  }
  // Optional parameters with a fixed shape, checked only when present.
  for (const name of ['createOpportunity', 'shouldExist', 'allOrNone', 'skipOnError', 'captureScreenshot'] as const) {
    if (step[name] !== undefined && typeof step[name] !== 'boolean') {
      errors.push(`${path}.${name}: must be true or false when present.`);
    }
  }
  for (const name of [
    'timeoutMs',
    'maxIterations',
    'length',
    'min',
    'max',
    'offsetDays',
    'by',
    'pollIntervalMs',
    'assertCount',
  ] as const) {
    if (
      step[name] !== undefined &&
      (typeof step[name] !== 'number' || !Number.isFinite(step[name] as number))
    ) {
      errors.push(`${path}.${name}: must be a number when present.`);
    }
  }
  if (
    step.parameters !== undefined &&
    (!Array.isArray(step.parameters) ||
      step.parameters.some(
        (value) => value !== null && typeof value === 'object',
      ))
  ) {
    errors.push(
      `${path}.parameters: must be a list of text, number, true/false, or null values bound to ? placeholders.`,
    );
  }
}

function checkStep(
  step: unknown,
  path: string,
  errors: string[],
  seenIds: Set<string>,
): void {
  if (!isRecord(step)) {
    errors.push(`${path}: each step must be an object with a "type".`);
    return;
  }
  const type = step.type;
  if (typeof type !== 'string' || type.length === 0) {
    errors.push(`${path}.type: is required, for example "ui.setField".`);
    return;
  }
  if (!KNOWN_STEP_TYPES.includes(type as StepType)) {
    errors.push(
      `${path}.type: unknown step type "${type}". ` +
        `Known types: ${KNOWN_STEP_TYPES.join(', ')}.`,
    );
    return;
  }
  const stepType = type as StepType;

  if (step.id !== undefined) {
    if (typeof step.id !== 'string' || step.id.length === 0) {
      errors.push(`${path}.id: must be a non-empty string when present.`);
    } else if (seenIds.has(step.id)) {
      errors.push(`${path}.id: duplicate step id "${step.id}"; ids must be unique.`);
    } else {
      seenIds.add(step.id);
    }
  }
  if (step.disabled !== undefined && typeof step.disabled !== 'boolean') {
    errors.push(`${path}.disabled: must be true or false.`);
  }

  for (const param of REQUIRED_PARAMETERS[stepType]) {
    // A page-object reference identifies the element on its own, so
    // object/field are not also required (the Runner resolves them
    // from page-objects.json). Live proof 2026-12-19: page-object
    // lookup/setField steps were rejected before they could run.
    if (
      (param.name === 'object' || param.name === 'field') &&
      isNonEmptyString(step.pageObject) &&
      isNonEmptyString(step.pageObjectField)
    ) {
      continue;
    }
    // A record screen is identified by object + recordId; "screen"
    // only distinguishes New/List/Edit when there is no record.
    if (
      stepType === 'ui.screen' &&
      param.name === 'screen' &&
      isNonEmptyString(step.recordId)
    ) {
      continue;
    }
    checkRequiredParameter(step, path, stepType, param, errors);
  }
  checkCrossFieldRules(step, path, stepType, errors);
  checkOutputMapping(step, path, errors);
  checkAssertions(step, path, errors);

  for (const key of [
    'children',
    'elseChildren',
    'catchChildren',
    'defaultChildren',
  ] as const) {
    if (step[key] === undefined) continue;
    if (!Array.isArray(step[key])) {
      errors.push(`${path}.${key}: must be an array of steps.`);
    } else {
      (step[key] as unknown[]).forEach((child, i) =>
        checkStep(child, `${path}.${key}[${i}]`, errors, seenIds),
      );
    }
  }
  if (stepType === 'control.switch' && Array.isArray(step.cases)) {
    step.cases.forEach((switchCase, i) => {
      const at = `${path}.cases[${i}]`;
      if (!isRecord(switchCase) || switchCase.value === undefined) {
        errors.push(`${at}.value: each switch case needs a "value".`);
        return;
      }
      if (!Array.isArray(switchCase.children) || switchCase.children.length === 0) {
        errors.push(`${at}.children: each switch case needs a "children" array with at least one step.`);
        return;
      }
      switchCase.children.forEach((child, j) =>
        checkStep(child, `${at}.children[${j}]`, errors, seenIds),
      );
    });
  }
}

function checkLinkedTest(
  input: Record<string, unknown>,
  key: 'setupTest' | 'teardownTest',
  errors: string[],
): void {
  const value = input[key];
  if (value === undefined) return;
  const label = key === 'setupTest' ? 'setup test' : 'teardown test';
  if (!isNonEmptyString(value)) {
    errors.push(`${key}: must be the name or path of the ${label} when present.`);
    return;
  }
  if (typeof input.name === 'string' && value.trim() === input.name.trim()) {
    errors.push(`${key}: a test cannot use itself as its ${label}. Pick a different test.`);
  }
}

function checkCallable(input: Record<string, unknown>, errors: string[]): void {
  if (input.callable === undefined) return;
  if (!isRecord(input.callable)) {
    errors.push(
      'callable: must be an object like { "inputs": [{ "name": "CompanyName" }], "outputs": ["LeadId"] }.',
    );
    return;
  }
  const { inputs, outputs } = input.callable;
  if (!Array.isArray(inputs)) {
    errors.push('callable.inputs: is required and must be an array (use [] for no inputs).');
  } else {
    const names = new Set<string>();
    inputs.forEach((declared, i) => {
      const at = `callable.inputs[${i}]`;
      if (!isRecord(declared) || !isNonEmptyString(declared.name)) {
        errors.push(`${at}.name: each callable input needs a variable name, for example "CompanyName".`);
        return;
      }
      if (!VARIABLE_NAME.test(declared.name)) {
        errors.push(
          `${at}.name: "${declared.name}" is not a valid variable name (letters, ` +
            'digits, underscore; must not start with a digit).',
        );
      } else if (names.has(declared.name)) {
        errors.push(`${at}.name: input "${declared.name}" is listed twice.`);
      } else {
        names.add(declared.name);
      }
      if (
        declared.defaultValue !== undefined &&
        typeof declared.defaultValue === 'object' &&
        declared.defaultValue !== null
      ) {
        errors.push(`${at}.defaultValue: must be text, a number, or true/false when present.`);
      }
    });
  }
  if (!Array.isArray(outputs)) {
    errors.push('callable.outputs: is required and must be an array (use [] for no outputs).');
  } else {
    const names = new Set<string>();
    outputs.forEach((output, i) => {
      const at = `callable.outputs[${i}]`;
      if (typeof output !== 'string' || !VARIABLE_NAME.test(output)) {
        errors.push(
          `${at}: "${String(output)}" is not a valid variable name (letters, ` +
            'digits, underscore; must not start with a digit).',
        );
      } else if (names.has(output)) {
        errors.push(`${at}: output "${output}" is listed twice.`);
      } else {
        names.add(output);
      }
    });
  }
}

/**
 * Validate a parsed test file. Returns readable errors with JSON paths
 * so a user editing the file by hand can find each problem.
 */
export function validateTestCase(input: unknown): ValidationResult {
  const errors: string[] = [];

  if (!isRecord(input)) {
    return { valid: false, errors: ['Test file must be a JSON object.'] };
  }

  checkNoSecrets(input, '', errors);

  if (input.formatVersion !== 1) {
    errors.push(
      `formatVersion: must be 1 (this build understands format version 1); ` +
        `got ${JSON.stringify(input.formatVersion)}.`,
    );
  }
  if (typeof input.name !== 'string' || input.name.trim().length === 0) {
    errors.push('name: is required and must be a non-empty string.');
  }
  if (input.description !== undefined && typeof input.description !== 'string') {
    errors.push('description: must be a string when present.');
  }
  if (input.connection !== undefined && typeof input.connection !== 'string') {
    errors.push('connection: must be a connection name string when present.');
  }
  if (
    input.salesforceApp !== undefined &&
    (typeof input.salesforceApp !== 'string' ||
      !/^[A-Za-z][A-Za-z0-9_]*(__[A-Za-z][A-Za-z0-9_]*)?$/.test(input.salesforceApp))
  ) {
    errors.push(
      'salesforceApp: must be a Lightning app developer name using letters, ' +
        'numbers and underscores (for example standard__Sales), with no spaces.',
    );
  }
  if (input.variables !== undefined) {
    if (!isRecord(input.variables)) {
      errors.push('variables: must be an object of initial variable values.');
    } else {
      for (const [name, value] of Object.entries(input.variables)) {
        if (!VARIABLE_NAME.test(name)) {
          errors.push(`variables.${name}: "${name}" is not a valid variable name.`);
        }
        if (typeof value === 'object' && value !== null) {
          errors.push(`variables.${name}: initial variable values must be text, a number, or true/false.`);
        }
      }
    }
  }
  checkLinkedTest(input, 'setupTest', errors);
  checkLinkedTest(input, 'teardownTest', errors);
  checkCallable(input, errors);

  if (!Array.isArray(input.steps)) {
    errors.push('steps: is required and must be an array of steps.');
  } else if (input.steps.length === 0) {
    errors.push('steps: must contain at least one step.');
  } else {
    const seenIds = new Set<string>();
    input.steps.forEach((step, i) => checkStep(step, `steps[${i}]`, errors, seenIds));
  }

  if (errors.length > 0) return { valid: false, errors };
  return { valid: true, errors: [], value: input as unknown as TestCase };
}
