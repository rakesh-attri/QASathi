/**
 * OrgSaathi step palette.
 *
 * Data-driven definitions of every built-in step type, grouped for the
 * drag-and-drop palette in Studio. The community can add step types by
 * adding definitions here; the engine reads this catalogue instead of
 * hard-coding step metadata. Categories and step types follow
 * docs/technical-plan.md section 8.
 */

export type StepCategory =
  | 'Control'
  | 'UI'
  | 'Salesforce'
  | 'Data'
  | 'Assert'
  | 'Utility';

/** Palette categories in display order. */
export const STEP_CATEGORIES: readonly StepCategory[] = [
  'Control',
  'UI',
  'Salesforce',
  'Data',
  'Assert',
  'Utility',
];

export type ParameterType =
  | 'string'
  | 'number'
  | 'boolean'
  | 'value' // scalar that may contain {Variable} references
  | 'field-values' // object of field API name -> value
  | 'output-mapping' // object of result field -> variable name
  | 'assertions' // array of { field, equals/notEquals/contains }
  | 'string-list' // array of strings
  | 'step-list'; // nested child steps

export interface StepParameter {
  name: string;
  type: ParameterType;
  required: boolean;
  description: string;
}

export interface StepTypeDefinition {
  /** Stable id, matching the `type` field in test files. */
  id: string;
  label: string;
  category: StepCategory;
  description: string;
  parameters: StepParameter[];
  /** True when the step contains nested child steps. */
  hasChildren?: boolean;
  /** 'planned' step types are defined but not yet executable. */
  status: 'available' | 'planned';
}

const p = (
  name: string,
  type: ParameterType,
  required: boolean,
  description: string,
): StepParameter => ({ name, type, required, description });

const OBJECT = p('object', 'string', true, 'Salesforce object API name, for example Lead.');
const FIELD = p('field', 'string', true, 'Field API name, resolved metadata-first.');
const FIELD_LABEL = p('fieldLabel', 'string', false, 'Human label captured from the page.');
const VALUE = p('value', 'value', true, 'Value to use; may contain {Variable} references.');
const OUTPUT = p('output', 'output-mapping', false, 'Map result fields to variables.');
const CHILDREN = p('children', 'step-list', true, 'Nested steps.');
const ASSERTIONS = p('assert', 'assertions', false, 'Assertions against the result.');

export const STEP_TYPES: readonly StepTypeDefinition[] = [
  // ---- Control -------------------------------------------------------
  {
    id: 'control.if',
    label: 'If',
    category: 'Control',
    description: 'Run child steps only when the condition is true.',
    parameters: [
      p('condition', 'string', true, 'Condition expression, may use {Variable} references.'),
      CHILDREN,
      p('elseChildren', 'step-list', false, 'Steps to run when the condition is false.'),
    ],
    hasChildren: true,
    status: 'available',
  },
  {
    id: 'control.forEach',
    label: 'For Each',
    category: 'Control',
    description: 'Run child steps once for every item in a list variable.',
    parameters: [
      p('items', 'string', true, 'List to iterate, referenced as {Name}.'),
      p('itemVariable', 'string', true, 'Variable that receives each item.'),
      CHILDREN,
    ],
    hasChildren: true,
    status: 'available',
  },
  {
    id: 'control.while',
    label: 'While',
    category: 'Control',
    description: 'Repeat child steps while the condition stays true.',
    parameters: [
      p('condition', 'string', true, 'Condition expression.'),
      p('maxIterations', 'number', false, 'Safety limit on repetitions.'),
      CHILDREN,
    ],
    hasChildren: true,
    status: 'available',
  },
  {
    id: 'control.switch',
    label: 'Switch',
    category: 'Control',
    description: 'Run the case whose value matches the expression.',
    parameters: [
      p('expression', 'string', true, 'Expression to match against case values.'),
      p('cases', 'step-list', true, 'Cases, each with a value and child steps.'),
      p('defaultChildren', 'step-list', false, 'Steps when no case matches.'),
    ],
    hasChildren: true,
    status: 'available',
  },
  {
    id: 'control.break',
    label: 'Break',
    category: 'Control',
    description: 'Break out of the enclosing loop.',
    parameters: [],
    status: 'available',
  },
  {
    id: 'control.group',
    label: 'Group Steps',
    category: 'Control',
    description: 'Group related steps under one checklist heading.',
    parameters: [p('groupName', 'string', true, 'Group heading.'), CHILDREN],
    hasChildren: true,
    status: 'available',
  },
  {
    id: 'control.finally',
    label: 'Finally',
    category: 'Control',
    description: 'Steps that always run, even when earlier steps fail. Ideal for teardown.',
    parameters: [CHILDREN],
    hasChildren: true,
    status: 'available',
  },

  // ---- UI ------------------------------------------------------------
  {
    id: 'ui.screen',
    label: 'On Screen',
    category: 'UI',
    description: 'Screen context; the Runner navigates here before child steps run.',
    parameters: [
      OBJECT,
      p('screen', 'string', true, 'Screen name, for example New or Record Detail.'),
      p('recordId', 'string', false, 'Record id, may be a {Variable} reference.'),
      CHILDREN,
    ],
    hasChildren: true,
    status: 'available',
  },
  {
    id: 'ui.setField',
    label: 'Set Field',
    category: 'UI',
    description: 'Set a field value, identified by object and field API name.',
    parameters: [OBJECT, FIELD, FIELD_LABEL, VALUE],
    status: 'available',
  },
  {
    id: 'ui.click',
    label: 'Click',
    category: 'UI',
    description: 'Click a button or link by its label.',
    parameters: [p('label', 'string', true, 'Button or link label.')],
    status: 'available',
  },
  {
    id: 'ui.select',
    label: 'Select',
    category: 'UI',
    description: 'Choose a picklist value.',
    parameters: [OBJECT, FIELD, FIELD_LABEL, VALUE],
    status: 'available',
  },
  {
    id: 'ui.lookup',
    label: 'Lookup',
    category: 'UI',
    description: 'Search and select a lookup record.',
    parameters: [OBJECT, FIELD, FIELD_LABEL, VALUE],
    status: 'available',
  },
  {
    id: 'ui.readAssert',
    label: 'Read / Assert',
    category: 'UI',
    description: 'Read a field value and optionally assert it.',
    parameters: [
      OBJECT,
      FIELD,
      FIELD_LABEL,
      p('expected', 'value', false, 'Expected value; omit to only read.'),
      p('contains', 'string', false, 'Expected substring of the field value.'),
      OUTPUT,
    ],
    status: 'available',
  },
  {
    id: 'ui.waitFor',
    label: 'Wait For',
    category: 'UI',
    description: 'Wait until a label or field appears.',
    parameters: [
      p('label', 'string', false, 'Text or button label to wait for.'),
      p('field', 'string', false, 'Field API name to wait for.'),
      p('timeoutMs', 'number', false, 'Timeout in milliseconds.'),
    ],
    status: 'available',
  },
  {
    id: 'ui.screenshot',
    label: 'Screenshot',
    category: 'UI',
    description: 'Capture a screenshot into the run report.',
    parameters: [p('screenshotName', 'string', false, 'Name shown in the report.')],
    status: 'available',
  },

  // ---- Salesforce ------------------------------------------------------
  {
    id: 'salesforce.connect',
    label: 'Connect',
    category: 'Salesforce',
    description: 'Sign in to an org connection with OAuth and open the app.',
    parameters: [p('connection', 'string', true, 'Connection name.')],
    status: 'available',
  },
  {
    id: 'api.create',
    label: 'Create Object',
    category: 'Salesforce',
    description: 'Create a record through the API.',
    parameters: [
      OBJECT,
      p('fields', 'field-values', true, 'Field values keyed by API name.'),
      OUTPUT,
    ],
    status: 'available',
  },
  {
    id: 'api.read',
    label: 'Read Object',
    category: 'Salesforce',
    description: 'Read a record through the API and optionally assert fields.',
    parameters: [
      OBJECT,
      p('recordId', 'string', true, 'Record id, may be a {Variable} reference.'),
      p('fields', 'string-list', false, 'Fields to read; empty reads all.'),
      ASSERTIONS,
      OUTPUT,
    ],
    status: 'available',
  },
  {
    id: 'api.update',
    label: 'Update Object',
    category: 'Salesforce',
    description: 'Update a record through the API.',
    parameters: [
      OBJECT,
      p('recordId', 'string', true, 'Record id, may be a {Variable} reference.'),
      p('fields', 'field-values', true, 'Field values keyed by API name.'),
    ],
    status: 'available',
  },
  {
    id: 'api.delete',
    label: 'Delete Object',
    category: 'Salesforce',
    description: 'Delete a record through the API. Ideal for teardown.',
    parameters: [
      OBJECT,
      p('recordId', 'string', true, 'Record id, may be a {Variable} reference.'),
    ],
    status: 'available',
  },
  {
    id: 'api.soql',
    label: 'SOQL Query',
    category: 'Salesforce',
    description: 'Run a SOQL query and optionally assert result fields.',
    parameters: [
      p('query', 'string', true, 'SOQL query; may contain {Variable} references.'),
      ASSERTIONS,
      OUTPUT,
    ],
    status: 'available',
  },
  {
    id: 'salesforce.convertLead',
    label: 'Convert Lead',
    category: 'Salesforce',
    description: 'Convert a Lead into an Account, Contact, and optionally an Opportunity.',
    parameters: [
      p('leadId', 'string', true, 'Lead record id, may be a {Variable} reference.'),
      p('createOpportunity', 'boolean', false, 'Create an Opportunity on conversion. Defaults to true.'),
      OUTPUT,
    ],
    status: 'available',
  },
  {
    id: 'salesforce.apex',
    label: 'Run Apex',
    category: 'Salesforce',
    description: 'Call an Apex class method through the API.',
    parameters: [
      p('className', 'string', true, 'Apex class name.'),
      p('method', 'string', false, 'Method name.'),
      p('parameters', 'field-values', false, 'Method parameters.'),
      OUTPUT,
    ],
    status: 'planned',
  },
  {
    id: 'salesforce.navigate',
    label: 'Navigate',
    category: 'Salesforce',
    description: 'Navigate to an object list, a record, or a URL.',
    parameters: [
      p('object', 'string', false, 'Object API name.'),
      p('recordId', 'string', false, 'Record id, may be a {Variable} reference.'),
      p('url', 'string', false, 'Relative Lightning URL.'),
    ],
    status: 'available',
  },

  // ---- Data ------------------------------------------------------------
  {
    id: 'data.setVariable',
    label: 'Set Variable',
    category: 'Data',
    description: 'Store a value in a variable for later steps.',
    parameters: [
      p('variable', 'string', true, 'Variable name, without braces.'),
      VALUE,
    ],
    status: 'available',
  },
  {
    id: 'data.readCsv',
    label: 'Read CSV',
    category: 'Data',
    description: 'Read a CSV file into a list variable for data-driven tests.',
    parameters: [
      p('path', 'string', true, 'Path relative to the project folder.'),
      p('outputVariable', 'string', true, 'Variable that receives the rows.'),
    ],
    status: 'available',
  },
  {
    id: 'data.readExcel',
    label: 'Read Excel',
    category: 'Data',
    description: 'Read an Excel sheet into a list variable.',
    parameters: [
      p('path', 'string', true, 'Path relative to the project folder.'),
      p('outputVariable', 'string', true, 'Variable that receives the rows.'),
    ],
    status: 'available',
  },
  {
    id: 'data.readJson',
    label: 'Read JSON',
    category: 'Data',
    description: 'Read a JSON file into a variable.',
    parameters: [
      p('path', 'string', true, 'Path relative to the project folder.'),
      p('outputVariable', 'string', true, 'Variable that receives the data.'),
    ],
    status: 'available',
  },
  {
    id: 'data.databaseQuery',
    label: 'Database Query',
    category: 'Data',
    description: 'Query an external database into a variable.',
    parameters: [
      p('connection', 'string', true, 'Database connection name.'),
      p('query', 'string', true, 'SQL query.'),
      p('outputVariable', 'string', true, 'Variable that receives the rows.'),
    ],
    status: 'planned',
  },

  // ---- Assert ----------------------------------------------------------
  {
    id: 'assert.value',
    label: 'Assert Value',
    category: 'Assert',
    description: 'Assert a value equals or contains an expected value.',
    parameters: [
      p('actual', 'value', true, 'Actual value, usually a {Variable} reference.'),
      p('equals', 'value', false, 'Expected value.'),
      p('contains', 'string', false, 'Expected substring.'),
    ],
    status: 'available',
  },
  {
    id: 'assert.label',
    label: 'Assert Label',
    category: 'Assert',
    description: 'Assert a field label matches the expected text.',
    parameters: [
      OBJECT,
      FIELD,
      p('expectedLabel', 'string', true, 'Expected label text.'),
    ],
    status: 'available',
  },
  {
    id: 'assert.message',
    label: 'Assert Message',
    category: 'Assert',
    description: 'Assert a toast or validation message is shown.',
    parameters: [p('expectedMessage', 'string', true, 'Expected message text.')],
    status: 'available',
  },
  {
    id: 'assert.count',
    label: 'Assert Count',
    category: 'Assert',
    description: 'Assert a list variable has the expected number of items.',
    parameters: [
      p('variable', 'string', true, 'List variable name, without braces.'),
      p('equals', 'number', true, 'Expected item count.'),
    ],
    status: 'available',
  },
  {
    id: 'assert.apiResult',
    label: 'Assert API Result',
    category: 'Assert',
    description: 'Assert fields of the most recent API result.',
    parameters: [
      p('assert', 'assertions', true, 'Assertions against the result.'),
    ],
    status: 'available',
  },

  // ---- Utility ---------------------------------------------------------
  {
    id: 'utility.comment',
    label: 'Comment',
    category: 'Utility',
    description: 'A note in the checklist; does nothing at run time.',
    parameters: [p('text', 'string', true, 'Comment text.')],
    status: 'available',
  },
  {
    id: 'utility.fail',
    label: 'Fail Test',
    category: 'Utility',
    description: 'Fail the test immediately with a message.',
    parameters: [p('message', 'string', true, 'Failure message.')],
    status: 'available',
  },
  {
    id: 'utility.log',
    label: 'Log',
    category: 'Utility',
    description: 'Write a message to the run log.',
    parameters: [p('message', 'string', true, 'Message; may contain {Variable} references.')],
    status: 'available',
  },
  {
    id: 'utility.customJs',
    label: 'Custom JavaScript',
    category: 'Utility',
    description: 'Sandboxed JavaScript step with a typed API.',
    parameters: [
      p('code', 'string', true, 'JavaScript source.'),
      OUTPUT,
    ],
    status: 'available',
  },
];

/** Look up one step type definition by id. */
export function getStepType(id: string): StepTypeDefinition | undefined {
  return STEP_TYPES.find((definition) => definition.id === id);
}

/** Step types in one category, in palette display order. */
export function stepTypesInCategory(category: StepCategory): StepTypeDefinition[] {
  return STEP_TYPES.filter((definition) => definition.category === category);
}
