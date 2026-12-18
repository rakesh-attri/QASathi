import {
  validateTestCase,
  type Step as CoreStep,
  type TestCase,
  type ValidationResult,
} from '@orgsaathi/core';
import type { StepTypeDefinition } from '@orgsaathi/palette';
import type { DraftResult, OrgMetadata } from '@orgsaathi/capture';
import bundledTestCase from './create-and-convert-lead.testcase.json';

export type StepStatus = 'passed' | 'pending' | 'running' | 'failed' | 'skipped';

/** A core step plus the run state Studio shows in the checklist. */
export interface UiStep {
  id: string;
  core: CoreStep;
  status: StepStatus;
  children?: UiStep[];
}

export interface TreeNode {
  id: string;
  label: string;
  kind: 'folder' | 'test';
  children?: TreeNode[];
  badge?: string;
}

export interface Connection {
  id: string;
  name: string;
  environment: 'Production' | 'Sandbox';
  status: 'Connected' | 'Not connected' | 'Awaiting sign-in';
  instanceUrl?: string;
}

/**
 * The bundled example test case (a copy of
 * examples/create-and-convert-lead/create-and-convert-lead.testcase.json),
 * parsed and checked by the real core validator at startup.
 */
export const validation: ValidationResult = validateTestCase(bundledTestCase);

export const testCase: TestCase = validation.value ?? {
  formatVersion: 1,
  name: 'Untitled test',
  steps: [],
};

function toUiStep(step: CoreStep, fallbackId: string): UiStep {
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

export const initialSteps: UiStep[] = testCase.steps.map((step, i) =>
  toUiStep(step, `step-${i + 1}`),
);

/** Convert a loaded test case into checklist steps. */
export function toUiSteps(loaded: TestCase): UiStep[] {
  return loaded.steps.map((step, i) => toUiStep(step, `step-${i + 1}`));
}

export function countSteps(steps: UiStep[]): number {
  return steps.reduce((n, s) => n + 1 + (s.children ? countSteps(s.children) : 0), 0);
}

export const testTree: TreeNode[] = [
  {
    id: 'sales',
    label: 'Sales',
    kind: 'folder',
    children: [
      {
        id: 'lead-convert',
        label: testCase.name,
        kind: 'test',
        badge: String(countSteps(initialSteps)),
      },
      { id: 'opp-stage', label: 'Opportunity Stage Path', kind: 'test', badge: '9' },
      { id: 'quote-approval', label: 'Quote Approval Flow', kind: 'test', badge: '14' },
    ],
  },
  {
    id: 'service',
    label: 'Service',
    kind: 'folder',
    children: [
      { id: 'case-escalation', label: 'Case Escalation Rules', kind: 'test', badge: '7' },
      { id: 'knowledge', label: 'Knowledge Article Publish', kind: 'test', badge: '6' },
    ],
  },
  {
    id: 'api',
    label: 'API and Data',
    kind: 'folder',
    children: [
      { id: 'seed-accounts', label: 'Seed Test Accounts', kind: 'test', badge: '4' },
      { id: 'cleanup', label: 'Cleanup Test Data', kind: 'test', badge: '3' },
    ],
  },
];

export const initialConnections: Connection[] = [
  { id: 'conn-demo', name: 'DemoEnv', environment: 'Sandbox', status: 'Connected' },
  { id: 'conn-qa', name: 'QA Org', environment: 'Sandbox', status: 'Not connected' },
];

/** Sensible starter values for a draft step created from the palette. */
const PARAM_DEFAULTS: Record<string, unknown> = {
  connection: 'DemoEnv',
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
  fields: { LastName: 'Sharma', Company: 'Acme' },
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
  message: 'Log message',
  code: '// Custom JavaScript step\nreturn true;',
  timeoutMs: 10000,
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
  const children = Array.isArray(core.children) ? [] : undefined;
  return {
    id,
    core: core as unknown as CoreStep,
    status: 'pending',
    ...(children ? { children } : {}),
  };
}

/**
 * Bundled Lead metadata for Step Builder capture resolution. In the
 * full product this comes from the connected org's Describe cache;
 * note the metadata label for Status is bare ("Status") while the
 * Lightning UI label is object-prefixed ("Lead Status").
 */
export const leadMetadata: OrgMetadata = {
  objects: [
    {
      apiName: 'Lead',
      label: 'Lead',
      fields: [
        {
          apiName: 'Status',
          label: 'Status',
          type: 'picklist',
          picklistValues: ['New', 'Working - Contacted', 'Nurturing', 'Qualified'],
        },
        { apiName: 'LastName', label: 'Last Name', type: 'string', required: true },
        { apiName: 'Company', label: 'Company', type: 'string', required: true },
        { apiName: 'Email', label: 'Email', type: 'email' },
        { apiName: 'Phone', label: 'Phone', type: 'phone' },
      ],
    },
  ],
};

/** Convert a captured draft step into a checklist step. */
export function draftToUiStep(draft: DraftResult, value: string, passed: boolean): UiStep {
  draftCounter += 1;
  const id = `capture-${draftCounter}`;
  const step = draft.step;
  let core: Record<string, unknown>;
  if (step.type === 'ui.click') {
    core = { id, type: 'ui.click', label: step.label ?? '' };
  } else if (step.type === 'ui.assert') {
    core = {
      id,
      type: 'ui.readAssert',
      object: step.object ?? '',
      field: step.field ?? '',
      fieldLabel: step.label,
      expected: value,
    };
  } else {
    core = {
      id,
      type: 'ui.setField',
      object: step.object ?? '',
      field: step.field ?? '',
      fieldLabel: step.label,
      value,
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
