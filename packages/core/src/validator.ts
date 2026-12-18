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

/** Required string parameters per step type. */
const REQUIRED_STRINGS: Partial<Record<StepType, string[]>> = {
  'salesforce.connect': ['connection'],
  'salesforce.apex': ['className'],
  'salesforce.convertLead': ['leadId'],
  'ui.screen': ['object', 'screen'],
  'ui.setField': ['object', 'field'],
  'ui.click': ['label'],
  'ui.select': ['object', 'field'],
  'ui.lookup': ['object', 'field'],
  'ui.readAssert': ['object', 'field'],
  'api.create': ['object'],
  'api.read': ['object', 'recordId'],
  'api.update': ['object', 'recordId'],
  'api.delete': ['object', 'recordId'],
  'api.soql': ['query'],
  'control.if': ['condition'],
  'control.forEach': ['items', 'itemVariable'],
  'control.while': ['condition'],
  'control.switch': ['expression'],
  'control.group': ['groupName'],
  'data.setVariable': ['variable'],
  'data.readCsv': ['path', 'outputVariable'],
  'data.readExcel': ['path', 'outputVariable'],
  'data.readJson': ['path', 'outputVariable'],
  'data.databaseQuery': ['connection', 'query', 'outputVariable'],
  'assert.label': ['object', 'field', 'expectedLabel'],
  'assert.message': ['expectedMessage'],
  'assert.count': ['variable'],
  'utility.comment': ['text'],
  'utility.fail': ['message'],
  'utility.log': ['message'],
  'utility.customJs': ['code'],
  'test.call': ['test'],
};

/** Step types that must carry a `children` array. */
const CHILDREN_REQUIRED: ReadonlySet<string> = new Set([
  'ui.screen',
  'control.if',
  'control.forEach',
  'control.while',
  'control.group',
  'control.finally',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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

  for (const param of REQUIRED_STRINGS[stepType] ?? []) {
    const value = step[param];
    if (typeof value !== 'string' || value.length === 0) {
      errors.push(`${path}.${param}: is required for ${stepType} and must be a non-empty string.`);
    }
  }

  if (
    stepType === 'ui.setField' ||
    stepType === 'ui.select' ||
    stepType === 'ui.lookup' ||
    stepType === 'data.setVariable' ||
    stepType === 'assert.value'
  ) {
    const valueKey = stepType === 'assert.value' ? 'actual' : 'value';
    if (step[valueKey] === undefined) {
      errors.push(`${path}.${valueKey}: is required for ${stepType}.`);
    }
  }
  if (stepType === 'api.create' || stepType === 'api.update') {
    if (!isRecord(step.fields) || Object.keys(step.fields).length === 0) {
      errors.push(`${path}.fields: is required for ${stepType} and must name at least one field.`);
    }
  }
  if (
    stepType === 'salesforce.convertLead' &&
    step.createOpportunity !== undefined &&
    typeof step.createOpportunity !== 'boolean'
  ) {
    errors.push(`${path}.createOpportunity: must be true or false when present.`);
  }
  if (stepType === 'assert.count' && typeof step.equals !== 'number') {
    errors.push(`${path}.equals: is required for assert.count and must be a number.`);
  }
  if (stepType === 'assert.apiResult' && !Array.isArray(step.assert)) {
    errors.push(`${path}.assert: is required for assert.apiResult and must be an array.`);
  }
  if (stepType === 'data.setVariable' && typeof step.variable === 'string') {
    if (!VARIABLE_NAME.test(step.variable)) {
      errors.push(`${path}.variable: "${step.variable}" is not a valid variable name.`);
    }
  }

  checkOutputMapping(step, path, errors);
  checkAssertions(step, path, errors);

  if (CHILDREN_REQUIRED.has(stepType)) {
    if (!Array.isArray(step.children)) {
      errors.push(`${path}.children: is required for ${stepType} and must be an array of steps.`);
    } else if (step.children.length === 0) {
      errors.push(`${path}.children: must contain at least one step.`);
    } else {
      step.children.forEach((child, i) =>
        checkStep(child, `${path}.children[${i}]`, errors, seenIds),
      );
    }
  }
  for (const key of ['elseChildren', 'defaultChildren'] as const) {
    if (step[key] !== undefined) {
      if (!Array.isArray(step[key])) {
        errors.push(`${path}.${key}: must be an array of steps.`);
      } else {
        (step[key] as unknown[]).forEach((child, i) =>
          checkStep(child, `${path}.${key}[${i}]`, errors, seenIds),
        );
      }
    }
  }
  if (stepType === 'control.switch') {
    if (!Array.isArray(step.cases) || step.cases.length === 0) {
      errors.push(`${path}.cases: is required for control.switch with at least one case.`);
    } else {
      step.cases.forEach((switchCase, i) => {
        const at = `${path}.cases[${i}]`;
        if (!isRecord(switchCase) || switchCase.value === undefined) {
          errors.push(`${at}.value: each switch case needs a "value".`);
          return;
        }
        if (!Array.isArray(switchCase.children)) {
          errors.push(`${at}.children: each switch case needs a "children" array of steps.`);
          return;
        }
        switchCase.children.forEach((child, j) =>
          checkStep(child, `${at}.children[${j}]`, errors, seenIds),
        );
      });
    }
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
  if (input.connection !== undefined && typeof input.connection !== 'string') {
    errors.push('connection: must be a connection name string when present.');
  }
  if (input.variables !== undefined && !isRecord(input.variables)) {
    errors.push('variables: must be an object of initial variable values.');
  }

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
