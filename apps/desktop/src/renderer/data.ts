import {
  validateTestCase,
  type Step as CoreStep,
  type TestCase,
  type ValidationResult,
} from '@orgsaathi/core';
import type { StepTypeDefinition } from '@orgsaathi/palette';
import bundledTestCase from './create-and-convert-lead.testcase.json';

export type StepStatus = 'passed' | 'pending' | 'running';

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
