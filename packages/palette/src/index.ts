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
  | 'composite-requests' // array of { method, url, referenceId?, body? }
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
    description: 'Search and select a lookup record by exact or partial name match.',
    parameters: [
      OBJECT, FIELD, FIELD_LABEL, VALUE,
      p('searchText', 'string', false, 'Text typed into the lookup search box; defaults to the value.'),
      p('match', 'string', false, "Result matching: 'exact' (default) or 'contains'."),
      p('pageObject', 'string', false, 'Page object (screen) name for locator fallback.'),
      p('pageObjectField', 'string', false, 'Field name inside the page object.'),
    ],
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
      p('method', 'string', true, 'Static Apex method name to call.'),
      p('parameters', 'field-values', false, 'Method parameters.'),
      OUTPUT,
    ],
    status: 'available',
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
    description: 'Query a local SQLite database file into a variable.',
    parameters: [
      p('connection', 'string', true, 'Path to a local SQLite database file (.db, .sqlite, .sqlite3), relative to the project folder.'),
      p('query', 'string', true, 'A single read-only SELECT statement.'),
      p('outputVariable', 'string', true, 'Variable that receives the rows.'),
    ],
    status: 'available',
  },
  {
    id: 'data.readSqlite',
    label: 'Read SQLite',
    category: 'Data',
    description: 'Read rows from a local SQLite database file into a list variable. Give exactly one of table or query.',
    parameters: [
      p('path', 'string', true, 'Path to a local SQLite database file (.db, .sqlite, .sqlite3), relative to the project folder.'),
      p('outputVariable', 'string', true, 'Variable that receives the rows.'),
      p('table', 'string', false, 'Table to read every row from. Give exactly one of table or query.'),
      p('query', 'string', false, 'A single read-only SELECT statement. Give exactly one of table or query.'),
    ],
    status: 'available',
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

  // ---- Wave B: locator, table, frame and data depth ------------------
  {
    id: 'ui.relatedListAction',
    label: 'Related List Action',
    category: 'UI',
    description: 'Click an action (for example New) in a related list, optionally on one row.',
    parameters: [
      p('relatedList', 'string', true, 'Related list heading, for example Contacts.'),
      p('action', 'string', true, 'Action label to click.'),
      p('rowText', 'string', false, 'Row text to scope the action to.'),
    ],
    status: 'available',
  },
  {
    id: 'ui.relatedListAssertRow',
    label: 'Related List Assert Row',
    category: 'UI',
    description: 'Check a row is present (or absent) in a related list.',
    parameters: [
      p('relatedList', 'string', true, 'Related list heading.'),
      p('rowText', 'string', true, 'Text expected in the row.'),
      p('shouldExist', 'boolean', false, 'Set false to check the row is absent.'),
    ],
    status: 'available',
  },
  {
    id: 'ui.listViewSelect',
    label: 'Select List View',
    category: 'UI',
    description: 'Choose a list view by name on an object list page.',
    parameters: [
      p('object', 'string', false, 'Object API name.'),
      p('listView', 'string', true, 'List view name.'),
    ],
    status: 'available',
  },
  {
    id: 'ui.listViewSearch',
    label: 'Search List View',
    category: 'UI',
    description: 'Type into the list view search box and run the search.',
    parameters: [
      p('object', 'string', false, 'Object API name.'),
      p('searchText', 'string', true, 'Text to search for; may contain {Variable} references.'),
    ],
    status: 'available',
  },
  {
    id: 'ui.tableRowClick',
    label: 'Click Table Row',
    category: 'UI',
    description: 'Click the table row containing the given text.',
    parameters: [
      p('rowText', 'string', true, 'Text identifying the row.'),
      p('tableLabel', 'string', false, 'Table heading or label, to scope the search.'),
    ],
    status: 'available',
  },
  {
    id: 'ui.tableRowAssert',
    label: 'Assert Table Row',
    category: 'UI',
    description: 'Check a table row exists and optionally check a cell value.',
    parameters: [
      p('rowText', 'string', true, 'Text identifying the row.'),
      p('tableLabel', 'string', false, 'Table heading or label.'),
      p('column', 'string', false, 'Column heading to check.'),
      p('expected', 'value', false, 'Expected cell value.'),
      p('contains', 'string', false, 'Expected substring in the row.'),
      p('shouldExist', 'boolean', false, 'Set false to check the row is absent.'),
    ],
    status: 'available',
  },
  {
    id: 'ui.frameSwitch',
    label: 'Switch Frame',
    category: 'UI',
    description: 'Switch into an iframe (for example a Visualforce page) for child steps; use frame \'main\' to return.',
    parameters: [
      p('frame', 'string', true, 'Frame name, title, or URL fragment; \'main\' returns to the top page.'),
      p('children', 'step-list', false, 'Steps to run inside the frame.'),
    ],
    hasChildren: true,
    status: 'available',
  },
  {
    id: 'ui.dragDrop',
    label: 'Drag and Drop',
    category: 'UI',
    description: 'Drag one element onto another (HTML5 drag events plus mouse movement).',
    parameters: [
      p('sourceLabel', 'string', true, 'Label or text of the element to drag.'),
      p('targetLabel', 'string', true, 'Label or text of the drop target.'),
    ],
    status: 'available',
  },
  {
    id: 'ui.fileUpload',
    label: 'Upload File',
    category: 'UI',
    description: 'Set the file on a file-upload field.',
    parameters: [
      p('object', 'string', false, 'Object API name, when the field is metadata-identified.'),
      p('field', 'string', false, 'Field API name, resolved metadata-first.'),
      p('fieldLabel', 'string', false, 'Human label captured from the page.'),
      p('label', 'string', false, 'Visible label, when there is no metadata field.'),
      p('pageObject', 'string', false, 'Page object (screen) name for locator fallback.'),
      p('pageObjectField', 'string', false, 'Field name inside the page object.'),
      p('path', 'string', true, 'File path, relative to the project folder.'),
    ],
    status: 'available',
  },
  {
    id: 'ui.datePicker',
    label: 'Set Date',
    category: 'UI',
    description: 'Set a date or datetime field through its date picker input.',
    parameters: [
      p('object', 'string', true, 'Salesforce object API name, for example Lead.'),
      p('field', 'string', true, 'Field API name, resolved metadata-first.'),
      p('fieldLabel', 'string', false, 'Human label captured from the page.'),
      p('value', 'value', true, 'ISO date YYYY-MM-DD; may contain {Variable} references.'),
    ],
    status: 'available',
  },
  {
    id: 'ui.multiSelect',
    label: 'Multi-Select Picklist',
    category: 'UI',
    description: 'Choose several values in a multi-select picklist.',
    parameters: [
      p('object', 'string', true, 'Salesforce object API name, for example Lead.'),
      p('field', 'string', true, 'Field API name, resolved metadata-first.'),
      p('fieldLabel', 'string', false, 'Human label captured from the page.'),
      p('values', 'string-list', true, 'Values to select.'),
    ],
    status: 'available',
  },
  {
    id: 'ui.setChecked',
    label: 'Set Checkbox / Toggle',
    category: 'UI',
    description: 'Check or uncheck a checkbox or toggle switch.',
    parameters: [
      p('object', 'string', false, 'Object API name, when the field is metadata-identified.'),
      p('field', 'string', false, 'Field API name, resolved metadata-first.'),
      p('fieldLabel', 'string', false, 'Human label captured from the page.'),
      p('label', 'string', false, 'Visible label, when there is no metadata field.'),
      p('pageObject', 'string', false, 'Page object (screen) name for locator fallback.'),
      p('pageObjectField', 'string', false, 'Field name inside the page object.'),
      p('checked', 'boolean', true, 'True to check, false to uncheck.'),
    ],
    status: 'available',
  },
  {
    id: 'ui.assertChecked',
    label: 'Assert Checkbox / Toggle',
    category: 'UI',
    description: 'Check a checkbox or toggle is checked or unchecked.',
    parameters: [
      p('object', 'string', false, 'Object API name, when the field is metadata-identified.'),
      p('field', 'string', false, 'Field API name, resolved metadata-first.'),
      p('fieldLabel', 'string', false, 'Human label captured from the page.'),
      p('label', 'string', false, 'Visible label, when there is no metadata field.'),
      p('pageObject', 'string', false, 'Page object (screen) name for locator fallback.'),
      p('pageObjectField', 'string', false, 'Field name inside the page object.'),
      p('checked', 'boolean', true, 'Expected checked state.'),
    ],
    status: 'available',
  },
  {
    id: 'ui.selectRadio',
    label: 'Select Radio Option',
    category: 'UI',
    description: 'Choose one option in a radio group.',
    parameters: [
      p('object', 'string', false, 'Object API name, when the field is metadata-identified.'),
      p('field', 'string', false, 'Field API name, resolved metadata-first.'),
      p('fieldLabel', 'string', false, 'Human label captured from the page.'),
      p('label', 'string', false, 'Visible label, when there is no metadata field.'),
      p('pageObject', 'string', false, 'Page object (screen) name for locator fallback.'),
      p('pageObjectField', 'string', false, 'Field name inside the page object.'),
      p('value', 'value', true, 'Option label to select.'),
    ],
    status: 'available',
  },
  {
    id: 'ui.hover',
    label: 'Hover',
    category: 'UI',
    description: 'Hover the pointer over an element by label.',
    parameters: [
      p('label', 'string', true, 'Element label or text.'),
    ],
    status: 'available',
  },
  {
    id: 'ui.keyboard',
    label: 'Press Key',
    category: 'UI',
    description: 'Press a keyboard key, optionally after focusing a field.',
    parameters: [
      p('object', 'string', false, 'Object API name, when the field is metadata-identified.'),
      p('field', 'string', false, 'Field API name, resolved metadata-first.'),
      p('fieldLabel', 'string', false, 'Human label captured from the page.'),
      p('label', 'string', false, 'Visible label, when there is no metadata field.'),
      p('pageObject', 'string', false, 'Page object (screen) name for locator fallback.'),
      p('pageObjectField', 'string', false, 'Field name inside the page object.'),
      p('key', 'string', true, 'Key name, for example Enter, Tab, Escape, ArrowDown.'),
    ],
    status: 'available',
  },
  {
    id: 'ui.scrollTo',
    label: 'Scroll To Element',
    category: 'UI',
    description: 'Scroll an element into view.',
    parameters: [
      p('object', 'string', false, 'Object API name, when the field is metadata-identified.'),
      p('field', 'string', false, 'Field API name, resolved metadata-first.'),
      p('fieldLabel', 'string', false, 'Human label captured from the page.'),
      p('label', 'string', false, 'Visible label, when there is no metadata field.'),
      p('pageObject', 'string', false, 'Page object (screen) name for locator fallback.'),
      p('pageObjectField', 'string', false, 'Field name inside the page object.'),
    ],
    status: 'available',
  },
  {
    id: 'ui.waitForText',
    label: 'Wait For Text',
    category: 'UI',
    description: 'Wait until text appears on the page.',
    parameters: [
      p('text', 'string', true, 'Text to wait for.'),
      p('timeoutMs', 'number', false, 'Timeout in milliseconds.'),
    ],
    status: 'available',
  },
  {
    id: 'ui.waitForElement',
    label: 'Wait For Element',
    category: 'UI',
    description: 'Wait until a field or labelled element appears.',
    parameters: [
      p('object', 'string', false, 'Object API name, when the field is metadata-identified.'),
      p('field', 'string', false, 'Field API name, resolved metadata-first.'),
      p('fieldLabel', 'string', false, 'Human label captured from the page.'),
      p('label', 'string', false, 'Visible label, when there is no metadata field.'),
      p('pageObject', 'string', false, 'Page object (screen) name for locator fallback.'),
      p('pageObjectField', 'string', false, 'Field name inside the page object.'),
      p('timeoutMs', 'number', false, 'Timeout in milliseconds.'),
    ],
    status: 'available',
  },
  {
    id: 'ui.assertVisible',
    label: 'Assert Visible',
    category: 'UI',
    description: 'Check an element is visible on the page.',
    parameters: [
      p('object', 'string', false, 'Object API name, when the field is metadata-identified.'),
      p('field', 'string', false, 'Field API name, resolved metadata-first.'),
      p('fieldLabel', 'string', false, 'Human label captured from the page.'),
      p('label', 'string', false, 'Visible label, when there is no metadata field.'),
      p('pageObject', 'string', false, 'Page object (screen) name for locator fallback.'),
      p('pageObjectField', 'string', false, 'Field name inside the page object.'),
    ],
    status: 'available',
  },
  {
    id: 'ui.assertHidden',
    label: 'Assert Hidden',
    category: 'UI',
    description: 'Check an element is hidden or absent.',
    parameters: [
      p('object', 'string', false, 'Object API name, when the field is metadata-identified.'),
      p('field', 'string', false, 'Field API name, resolved metadata-first.'),
      p('fieldLabel', 'string', false, 'Human label captured from the page.'),
      p('label', 'string', false, 'Visible label, when there is no metadata field.'),
      p('pageObject', 'string', false, 'Page object (screen) name for locator fallback.'),
      p('pageObjectField', 'string', false, 'Field name inside the page object.'),
    ],
    status: 'available',
  },
  {
    id: 'ui.getText',
    label: 'Get Text Into Variable',
    category: 'UI',
    description: 'Read element or field text into a variable.',
    parameters: [
      p('object', 'string', false, 'Object API name, when the field is metadata-identified.'),
      p('field', 'string', false, 'Field API name, resolved metadata-first.'),
      p('fieldLabel', 'string', false, 'Human label captured from the page.'),
      p('label', 'string', false, 'Visible label, when there is no metadata field.'),
      p('pageObject', 'string', false, 'Page object (screen) name for locator fallback.'),
      p('pageObjectField', 'string', false, 'Field name inside the page object.'),
      p('outputVariable', 'string', true, 'Variable that receives the text.'),
    ],
    status: 'available',
  },
  {
    id: 'ui.doubleClick',
    label: 'Double Click',
    category: 'UI',
    description: 'Double-click an element by label.',
    parameters: [
      p('label', 'string', true, 'Element label or text.'),
    ],
    status: 'available',
  },
  {
    id: 'ui.rightClick',
    label: 'Right Click',
    category: 'UI',
    description: 'Right-click an element by label to open its context menu.',
    parameters: [
      p('label', 'string', true, 'Element label or text.'),
    ],
    status: 'available',
  },
  {
    id: 'ui.clearField',
    label: 'Clear Field',
    category: 'UI',
    description: 'Clear a field value.',
    parameters: [
      p('object', 'string', true, 'Salesforce object API name, for example Lead.'),
      p('field', 'string', true, 'Field API name, resolved metadata-first.'),
      p('fieldLabel', 'string', false, 'Human label captured from the page.'),
    ],
    status: 'available',
  },
  {
    id: 'ui.typeText',
    label: 'Type Text',
    category: 'UI',
    description: 'Type text into a field key by key, appending to its value.',
    parameters: [
      p('object', 'string', true, 'Salesforce object API name, for example Lead.'),
      p('field', 'string', true, 'Field API name, resolved metadata-first.'),
      p('fieldLabel', 'string', false, 'Human label captured from the page.'),
      p('value', 'value', true, 'Text to type; may contain {Variable} references.'),
    ],
    status: 'available',
  },
  {
    id: 'ui.selectTab',
    label: 'Select Tab',
    category: 'UI',
    description: 'Open a tab by its label.',
    parameters: [
      p('label', 'string', true, 'Tab label.'),
    ],
    status: 'available',
  },
  {
    id: 'ui.assertText',
    label: 'Assert Page Text',
    category: 'UI',
    description: 'Check text is shown (or not shown) anywhere on the page.',
    parameters: [
      p('text', 'string', true, 'Expected text.'),
      p('shouldExist', 'boolean', false, 'Set false to check the text is absent.'),
    ],
    status: 'available',
  },
  {
    id: 'ui.assertUrl',
    label: 'Assert URL',
    category: 'UI',
    description: 'Check the current page URL.',
    parameters: [
      p('contains', 'string', false, 'Expected URL fragment.'),
      p('equals', 'string', false, 'Expected full URL.'),
    ],
    status: 'available',
  },
  {
    id: 'ui.refreshPage',
    label: 'Refresh Page',
    category: 'UI',
    description: 'Reload the current page and wait for it to settle.',
    parameters: [],
    status: 'available',
  },
  {
    id: 'ui.goBack',
    label: 'Go Back',
    category: 'UI',
    description: 'Go back to the previous page.',
    parameters: [],
    status: 'available',
  },
  {
    id: 'api.upsert',
    label: 'Upsert Object',
    category: 'Salesforce',
    description: 'Create or update a record matched by an external id field.',
    parameters: [
      p('object', 'string', true, 'Object API name.'),
      p('externalIdField', 'string', true, 'External id field API name.'),
      p('fields', 'field-values', true, 'Field values keyed by API name, including the external id.'),
      p('output', 'output-mapping', false, 'Map result fields to variables.'),
    ],
    status: 'available',
  },
  {
    id: 'api.composite',
    label: 'Composite API Request',
    category: 'Salesforce',
    description: 'Send several API requests in one composite call.',
    parameters: [
      p('requests', 'composite-requests', true, 'Requests, each with method, url, and optional referenceId and body.'),
      p('allOrNone', 'boolean', false, 'Roll every subrequest back when one fails.'),
      p('output', 'output-mapping', false, 'Map result fields to variables.'),
    ],
    status: 'available',
  },
  {
    id: 'api.toolingQuery',
    label: 'Tooling Query',
    category: 'Salesforce',
    description: 'Query Tooling API objects such as Apex classes and triggers.',
    parameters: [
      p('query', 'string', true, 'Tooling SOQL query.'),
      p('assert', 'assertions', false, 'Assertions against the first result.'),
      p('output', 'output-mapping', false, 'Map result fields to variables.'),
    ],
    status: 'available',
  },
  {
    id: 'api.metadataDeployCheck',
    label: 'Check Metadata Deployment',
    category: 'Salesforce',
    description: 'Check a metadata deployment status, optionally asserting it.',
    parameters: [
      p('deployId', 'string', false, 'Deployment id; omit for the latest deployment.'),
      p('expectedStatus', 'string', false, 'Expected status, for example Succeeded.'),
      p('output', 'output-mapping', false, 'Map result fields to variables.'),
    ],
    status: 'available',
  },
  {
    id: 'api.search',
    label: 'Search Records (SOSL)',
    category: 'Salesforce',
    description: 'Search records across objects with SOSL.',
    parameters: [
      p('query', 'string', true, 'SOSL search query.'),
      p('assert', 'assertions', false, 'Assertions against the first result.'),
      p('output', 'output-mapping', false, 'Map result fields to variables.'),
    ],
    status: 'available',
  },
  {
    id: 'api.describe',
    label: 'Describe Object',
    category: 'Salesforce',
    description: 'Read object metadata (label, fields) through the API.',
    parameters: [
      p('object', 'string', true, 'Object API name.'),
      p('output', 'output-mapping', false, 'Map result fields (name, label, fieldCount) to variables.'),
    ],
    status: 'available',
  },
  {
    id: 'api.limits',
    label: 'Check API Limits',
    category: 'Salesforce',
    description: 'Read org API limits and remaining usage.',
    parameters: [
      p('output', 'output-mapping', false, 'Map limit values to variables.'),
    ],
    status: 'available',
  },
  {
    id: 'api.cloneRecord',
    label: 'Clone Object',
    category: 'Salesforce',
    description: 'Copy a record through the API, with optional field overrides.',
    parameters: [
      p('object', 'string', true, 'Object API name.'),
      p('recordId', 'string', true, 'Record id to clone.'),
      p('fields', 'field-values', false, 'Field overrides for the copy.'),
      p('output', 'output-mapping', false, 'Map result fields to variables.'),
    ],
    status: 'available',
  },
  {
    id: 'salesforce.globalSearch',
    label: 'Global Search',
    category: 'Salesforce',
    description: 'Use the Salesforce global search box.',
    parameters: [
      p('searchText', 'string', true, 'Text to search for.'),
    ],
    status: 'available',
  },
  {
    id: 'salesforce.openApp',
    label: 'Open App',
    category: 'Salesforce',
    description: 'Open a Salesforce app by name from the App Launcher.',
    parameters: [
      p('appName', 'string', true, 'App name, for example Sales.'),
    ],
    status: 'available',
  },
  {
    id: 'data.randomString',
    label: 'Random String',
    category: 'Data',
    description: 'Generate a random string into a variable, for unique test data.',
    parameters: [
      p('variable', 'string', true, 'Variable that receives the string.'),
      p('length', 'number', false, 'Length of the random part (default 8).'),
      p('prefix', 'string', false, 'Text placed before the random part.'),
    ],
    status: 'available',
  },
  {
    id: 'data.randomNumber',
    label: 'Random Number',
    category: 'Data',
    description: 'Generate a random whole number into a variable.',
    parameters: [
      p('variable', 'string', true, 'Variable that receives the number.'),
      p('min', 'number', false, 'Smallest value (default 0).'),
      p('max', 'number', false, 'Largest value (default 999999).'),
    ],
    status: 'available',
  },
  {
    id: 'data.randomDate',
    label: 'Random Date',
    category: 'Data',
    description: 'Generate a random date into a variable.',
    parameters: [
      p('variable', 'string', true, 'Variable that receives the date (YYYY-MM-DD).'),
      p('from', 'string', false, 'Earliest date YYYY-MM-DD (default today).'),
      p('to', 'string', false, 'Latest date YYYY-MM-DD (default 30 days after from).'),
    ],
    status: 'available',
  },
  {
    id: 'data.transform',
    label: 'Transform Value',
    category: 'Data',
    description: 'Transform a value: uppercase, lowercase, trim, length, reverse, substring, replace, append, or prepend.',
    parameters: [
      p('variable', 'string', true, 'Variable that receives the result.'),
      p('value', 'value', true, 'Value to transform; may contain {Variable} references.'),
      p('operation', 'string', true, 'Transform operation name.'),
      p('argument', 'string', false, 'Operation argument (substring start, text to replace, or text to add).'),
      p('replacement', 'string', false, 'Replacement text for the replace operation.'),
    ],
    status: 'available',
  },
  {
    id: 'data.today',
    label: 'Today\'s Date',
    category: 'Data',
    description: 'Set a variable to today\'s date, optionally offset by days.',
    parameters: [
      p('variable', 'string', true, 'Variable that receives the date.'),
      p('offsetDays', 'number', false, 'Days to add or subtract.'),
    ],
    status: 'available',
  },
  {
    id: 'data.uuid',
    label: 'Unique Id',
    category: 'Data',
    description: 'Generate a unique id (UUID) into a variable.',
    parameters: [
      p('variable', 'string', true, 'Variable that receives the id.'),
    ],
    status: 'available',
  },
  {
    id: 'data.increment',
    label: 'Increment Variable',
    category: 'Data',
    description: 'Add a number to a numeric variable (counters in loops).',
    parameters: [
      p('variable', 'string', true, 'Numeric variable to increase.'),
      p('by', 'number', false, 'Amount to add (default 1).'),
    ],
    status: 'available',
  },
  {
    id: 'data.setVariableFromSoql',
    label: 'Set Variable From SOQL',
    category: 'Data',
    description: 'Run a SOQL query and store one field of the first record in a variable.',
    parameters: [
      p('query', 'string', true, 'SOQL query; may contain {Variable} references.'),
      p('field', 'string', true, 'Field to read from the first record.'),
      p('variable', 'string', true, 'Variable that receives the value.'),
    ],
    status: 'available',
  },
  {
    id: 'data.joinList',
    label: 'Join List',
    category: 'Data',
    description: 'Join a list variable into one text variable.',
    parameters: [
      p('variable', 'string', true, 'Variable that receives the joined text.'),
      p('sourceVariable', 'string', true, 'List variable to join.'),
      p('separator', 'string', false, 'Separator between items (default comma).'),
    ],
    status: 'available',
  },
  {
    id: 'data.splitText',
    label: 'Split Text',
    category: 'Data',
    description: 'Split text into a list variable.',
    parameters: [
      p('variable', 'string', true, 'Variable that receives the list.'),
      p('value', 'value', true, 'Text to split.'),
      p('separator', 'string', false, 'Separator (default comma).'),
    ],
    status: 'available',
  },
  {
    id: 'assert.contains',
    label: 'Assert Contains',
    category: 'Assert',
    description: 'Assert a value contains expected text.',
    parameters: [
      p('actual', 'value', true, 'Actual value, usually a {Variable} reference.'),
      p('contains', 'string', true, 'Expected substring.'),
    ],
    status: 'available',
  },
  {
    id: 'assert.notContains',
    label: 'Assert Does Not Contain',
    category: 'Assert',
    description: 'Assert a value does not contain text.',
    parameters: [
      p('actual', 'value', true, 'Actual value.'),
      p('contains', 'string', true, 'Text that must be absent.'),
    ],
    status: 'available',
  },
  {
    id: 'assert.notEquals',
    label: 'Assert Not Equals',
    category: 'Assert',
    description: 'Assert a value does not equal an expected value.',
    parameters: [
      p('actual', 'value', true, 'Actual value.'),
      p('notEquals', 'value', true, 'Value it must not equal.'),
    ],
    status: 'available',
  },
  {
    id: 'assert.greaterThan',
    label: 'Assert Greater Than',
    category: 'Assert',
    description: 'Assert a numeric value is greater than an expected number.',
    parameters: [
      p('actual', 'value', true, 'Actual value.'),
      p('expected', 'value', true, 'Number it must exceed.'),
    ],
    status: 'available',
  },
  {
    id: 'assert.lessThan',
    label: 'Assert Less Than',
    category: 'Assert',
    description: 'Assert a numeric value is less than an expected number.',
    parameters: [
      p('actual', 'value', true, 'Actual value.'),
      p('expected', 'value', true, 'Number it must stay below.'),
    ],
    status: 'available',
  },
  {
    id: 'assert.matches',
    label: 'Assert Matches Pattern',
    category: 'Assert',
    description: 'Assert a value matches a regular expression pattern.',
    parameters: [
      p('actual', 'value', true, 'Actual value.'),
      p('pattern', 'string', true, 'Regular expression pattern.'),
    ],
    status: 'available',
  },
  {
    id: 'assert.empty',
    label: 'Assert Empty',
    category: 'Assert',
    description: 'Assert a value is empty.',
    parameters: [
      p('actual', 'value', true, 'Actual value.'),
    ],
    status: 'available',
  },
  {
    id: 'assert.notEmpty',
    label: 'Assert Not Empty',
    category: 'Assert',
    description: 'Assert a value is not empty.',
    parameters: [
      p('actual', 'value', true, 'Actual value.'),
    ],
    status: 'available',
  },
  {
    id: 'utility.wait',
    label: 'Wait',
    category: 'Utility',
    description: 'Pause for a fixed time. Prefer Wait For Text or Wait For Element where possible.',
    parameters: [
      p('durationMs', 'number', true, 'Pause length in milliseconds.'),
    ],
    status: 'available',
  },
  {
    id: 'control.repeat',
    label: 'Repeat',
    category: 'Control',
    description: 'Repeat child steps a fixed number of times.',
    parameters: [
      p('times', 'number', true, 'Number of repetitions.'),
      p('children', 'step-list', true, 'Steps to repeat.'),
    ],
    hasChildren: true,
    status: 'available',
  },
  {
    id: 'control.tryCatch',
    label: 'Try / Recover',
    category: 'Control',
    description: 'Run child steps; if one fails, run the recovery steps instead of stopping.',
    parameters: [
      p('children', 'step-list', true, 'Steps to try.'),
      p('catchChildren', 'step-list', false, 'Recovery steps run when a child fails.'),
    ],
    hasChildren: true,
    status: 'available',
  },
  {
    id: 'test.call',
    label: 'Call Test',
    category: 'Utility',
    description: 'Call another test as a reusable step, with inputs and outputs.',
    parameters: [
      p('test', 'string', true, 'Name or path of the callable test.'),
      p('inputs', 'field-values', false, 'Input variables passed to the called test.'),
      p('output', 'output-mapping', false, 'Map called-test variables back to this test.'),
    ],
    status: 'available',
  },

  // ---- Wave 2B: external API and email checks ------------------------
  {
    id: 'api.httpCheck',
    label: 'External API Check',
    category: 'Utility',
    description:
      'Check an external HTTP API (not Salesforce): send a read-only GET or HEAD request and check the status code and body text.',
    parameters: [
      p('url', 'string', true, 'Full http:// or https:// address to check; may contain {Variable} references.'),
      p('method', 'string', false, "Request method: 'GET' (default) or 'HEAD'. Read-only checks only."),
      p('expectedStatus', 'number', false, 'Expected HTTP status code, 100-599. Defaults to 200.'),
      p('bodyContains', 'string', false, 'Text the response body must contain (GET only).'),
      p('bodyNotContains', 'string', false, 'Text the response body must not contain (GET only).'),
      p('headers', 'field-values', false, 'Request headers, header name to value. Use {Variable} references for values set at run time; never store secret values in the test file.'),
      p('output', 'output-mapping', false, 'Map "status" or "body" to variables.'),
      p('timeoutMs', 'number', false, 'Request time limit in milliseconds (default 15000).'),
    ],
    status: 'available',
  },
  {
    id: 'assert.emailReceived',
    label: 'Assert Email Received',
    category: 'Assert',
    description:
      'Check an email arrived in a mail source (maildir folder, folder of .eml files, or a single .eml/.mbox file). Give at least one of subject, from, to, or body contains.',
    parameters: [
      p('source', 'string', true, 'Maildir, folder, .eml, or .mbox path, relative to the project folder.'),
      p('subjectContains', 'string', false, 'Text the subject must contain. At least one contains criterion is required.'),
      p('fromContains', 'string', false, 'Text the sender must contain. At least one contains criterion is required.'),
      p('toContains', 'string', false, 'Text the recipient must contain. At least one contains criterion is required.'),
      p('bodyContains', 'string', false, 'Text the body must contain. At least one contains criterion is required.'),
      p('output', 'output-mapping', false, 'Map "subject", "from", "to", "date", or "body" to variables.'),
      p('timeoutMs', 'number', false, 'How long to keep polling for the email. Default 0 (check once).'),
      p('pollIntervalMs', 'number', false, 'Delay between polls when timeoutMs is above 0. Default 1000.'),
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
