import type { Step as CoreStep, TestCase } from '@orgsaathi/core';
import type { StepTypeDefinition } from '@orgsaathi/palette';
import type { DraftResult, OrgMetadata } from '@orgsaathi/capture';

export type StepStatus = 'passed' | 'pending' | 'running' | 'failed' | 'skipped';

/** A core step plus the run state Studio shows in the checklist. */
export interface UiStep {
  id: string;
  core: CoreStep;
  status: StepStatus;
  children?: UiStep[];
}

export interface Connection {
  id: string;
  name: string;
  environment: 'Production' | 'Sandbox';
  status: 'Connected' | 'Not connected' | 'Awaiting sign-in';
  instanceUrl?: string;
}

export function toUiStep(step: CoreStep, fallbackId: string): UiStep {
  const children =
    'children' in step && Array.isArray(step.children)
      ? step.children.map((child, i) => toUiStep(child, `${fallbackId}-${i + 1}`))
      : undefined;
  return {
    id: step.id ?? fallbackId,
    core: step,
    status: 'pending',
    ...(children ? { children } : {}),
  };
}

/** Convert a loaded test case into checklist steps. */
export function toUiSteps(loaded: TestCase): UiStep[] {
  return loaded.steps.map((step, i) => toUiStep(step, `step-${i + 1}`));
}

export { toUiStep as uiStepFromCore };

export function countSteps(steps: UiStep[]): number {
  return steps.reduce((n, s) => n + 1 + (s.children ? countSteps(s.children) : 0), 0);
}

/** Sensible starter values for a draft step created from the palette. */
const PARAM_DEFAULTS: Record<string, unknown> = {
  connection: '',
  object: 'Lead',
  field: 'Status',
  screen: 'New',
  label: 'Save',
  value: 'New',
  expected: 'New',
  actual: '{LeadStatus}',
  equals: 'New',
  contains: 'New',
  expectedLabel: 'Lead Status',
  expectedMessage: 'Lead was created.',
  query: "SELECT Id, Status FROM Lead WHERE Id = '{LeadId}'",
  recordId: '{LeadId}',
  fields: {},
  assert: [{ field: 'Status', equals: 'New' }],
  condition: "{LeadStatus} equals 'New'",
  expression: '{LeadStatus}',
  items: '{Leads}',
  itemVariable: 'Lead',
  variable: 'LeadStatus',
  outputVariable: 'Rows',
  path: 'data/leads.csv',
  groupName: 'New group',
  className: 'LeadTestHelper',
  method: 'seed',
  url: '/lightning/o/Lead/list',
  text: 'Comment',
  searchText: 'Acm',
  test: '',
  inputs: {},
  sheet: '',
  message: 'Log message',
  code: '// Custom JavaScript step\nreturn true;',
  timeoutMs: 10000,
  checked: false,
  requests: [{ method: 'GET', url: '/services/data/v62.0/limits' }],
  maxIterations: 10,
  children: [],
  cases: [{ value: 'New', children: [] }],
};

let draftCounter = 0;

/** Build a draft core step from a palette definition. */
export function draftStepFromPalette(definition: StepTypeDefinition): UiStep {
  draftCounter += 1;
  const id = `draft-${draftCounter}`;
  const core: Record<string, unknown> = { id, type: definition.id };
  for (const param of definition.parameters) {
    if (param.required || param.name === 'children') {
      core[param.name] = PARAM_DEFAULTS[param.name] ?? '';
    }
  }
  if (definition.hasChildren && !('children' in core)) core.children = [];
  if (definition.id === 'assert.count') core.equals = 1;
  if (definition.id === 'ui.lookup') {
    // A lookup searches first, then selects the matching record.
    core.object = 'Opportunity';
    core.field = 'AccountId';
    core.fieldLabel = 'Account Name';
    core.searchText = 'Acm';
    core.value = 'Acme';
  }
  if (definition.id === 'test.call') {
    core.test = '';
    core.inputs = {};
    core.output = {};
  }
  if (definition.id === 'ui.setChecked' || definition.id === 'ui.assertChecked') {
    // A checkbox step needs a target plus an explicit checked value,
    // so a freshly added step already passes validation untouched.
    core.object = 'Lead';
    core.field = 'HasOptedOutOfEmail';
    core.checked = false;
  }
  if (definition.id === 'data.readSqlite') {
    core.path = 'data/data.db';
    core.table = 'leads';
  }
  if (definition.id === 'api.search') {
    // SOSL braces are doubled so they are not read as {Variable} refs.
    core.query = 'FIND {{Acme}} IN ALL FIELDS RETURNING Account(Id, Name)';
  }
  if (definition.id === 'api.toolingQuery') {
    core.query = 'SELECT Id, Name FROM ApexClass';
  }
  if (definition.id === 'data.databaseQuery') {
    // The connection is a local SQLite file path, not a named connection.
    core.connection = 'data/data.db';
    core.query = 'SELECT * FROM leads';
  }
  const children = Array.isArray(core.children) ? [] : undefined;
  return {
    id,
    core: core as unknown as CoreStep,
    status: 'pending',
    ...(children ? { children } : {}),
  };
}

/** Convert a captured draft step into a checklist step. */
export type CaptureInteraction = 'set' | 'clear' | 'click' | 'assert' | 'lookup';

/** Convert a captured draft step into a checklist step. The interaction
 * the user picked in the Step Builder wins over the captured default,
 * so choosing "Read / Assert" really creates an assertion step. */
export function draftToUiStep(
  draft: DraftResult,
  value: string,
  passed: boolean,
  interaction?: CaptureInteraction,
): UiStep {
  draftCounter += 1;
  const id = `capture-${draftCounter}`;
  const step = draft.step;
  const isReference = draft.form.fieldDetails.valueType === 'reference';
  const chosen: CaptureInteraction =
    interaction ??
    (step.type === 'ui.click'
      ? 'click'
      : step.type === 'ui.assert'
        ? 'assert'
        : isReference
          ? 'lookup'
          : 'set');
  let core: Record<string, unknown>;
  if (chosen === 'click') {
    core = { id, type: 'ui.click', label: step.label ?? '' };
  } else if (chosen === 'assert') {
    core = {
      id,
      type: 'ui.readAssert',
      object: step.object ?? '',
      field: step.field ?? '',
      fieldLabel: step.label,
      expected: value,
    };
  } else if (chosen === 'lookup' || (chosen === 'set' && isReference)) {
    // Reference fields are lookups: search text first, then select the
    // matching record by name.
    core = {
      id,
      type: 'ui.lookup',
      object: step.object ?? '',
      field: step.field ?? '',
      fieldLabel: step.label,
      searchText: value,
      value,
    };
  } else {
    core = {
      id,
      type: 'ui.setField',
      object: step.object ?? '',
      field: step.field ?? '',
      fieldLabel: step.label,
      value: chosen === 'clear' ? '' : value,
    };
  }
  return { id, core: core as unknown as CoreStep, status: passed ? 'passed' : 'pending' };
}

/** Convert fetched org metadata (main-process payload) to capture metadata. */
export function toOrgMetadata(objects: MetadataObjectPayload[]): OrgMetadata {
  return {
    objects: objects.map((object) => ({
      apiName: object.apiName,
      label: object.label,
      fields: object.fields.map((field) => ({
        apiName: field.apiName,
        label: field.label,
        type: field.type,
        picklistValues: field.picklistValues,
        required: field.required,
        updateable: field.updateable,
      })),
    })),
  };
}

/** Draft api.create step for an Org Explorer object, seeded from required fields. */
export function apiCreateStepFromObject(object: MetadataObjectPayload): UiStep {
  draftCounter += 1;
  const id = `explorer-${draftCounter}`;
  const fields: Record<string, string> = {};
  for (const field of object.fields) {
    if (!field.required || !field.createable) continue;
    fields[field.apiName] =
      field.picklistValues[0] ??
      (field.type === 'date' ? '2027-01-15' : field.type === 'email' ? 'lead@acme.example' : 'Acme');
  }
  if (Object.keys(fields).length === 0) {
    const nameField = object.fields.find((f) => f.apiName === 'Name' && f.createable);
    if (nameField) fields.Name = 'Acme';
  }
  const core = {
    id,
    type: 'api.create',
    object: object.apiName,
    fields,
    output: { id: `${object.apiName.replace(/__c$/, '')}Id` },
  };
  return { id, core: core as unknown as CoreStep, status: 'pending' };
}
