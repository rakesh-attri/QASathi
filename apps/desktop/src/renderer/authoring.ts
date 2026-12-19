/**
 * Core authoring logic for Studio: step validation, checklist step
 * operations (clone / rename / delete / disable / move), variable
 * discovery, and callable-test reference checks. Pure functions so the
 * UI stays declarative and every rule is click-verifiable in the app.
 */
import { stepWording, type Step as CoreStep } from '@orgsaathi/core';
import { getStepType, type StepTypeDefinition } from '@orgsaathi/palette';
import type { UiStep } from './data';

export const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const VARIABLE_REF = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

/**
 * `test.call` is a core step type the palette package does not list yet,
 * so Studio defines its authoring form locally.
 */
export const CALL_TEST_DEFINITION: StepTypeDefinition = {
  id: 'test.call',
  label: 'Call Test',
  category: 'Utility',
  description: 'Run another test from this project as a callable step.',
  parameters: [
    { name: 'test', type: 'string', required: true, description: 'Callable test in this project.' },
    { name: 'inputs', type: 'field-values', required: false, description: 'Input variables passed to the called test.' },
    { name: 'output', type: 'output-mapping', required: false, description: 'Called-test variable -> variable in this test.' },
  ],
  status: 'available',
};

/** Extra authoring-only parameters shown in the editor per step type. */
const EXTRA_PARAMS: Record<string, StepTypeDefinition['parameters']> = {
  'ui.lookup': [
    {
      name: 'searchText',
      type: 'value',
      required: true,
      description: 'Search text typed into the lookup before selecting.',
    },
  ],
  'data.readExcel': [
    { name: 'sheet', type: 'string', required: false, description: 'Sheet name; empty reads the first sheet.' },
  ],
};

/** Palette definition for a step type, including Studio-local types. */
export function definitionFor(type: string): StepTypeDefinition | undefined {
  const base = getStepType(type) ?? (type === 'test.call' ? CALL_TEST_DEFINITION : undefined);
  if (!base) return undefined;
  const extra = EXTRA_PARAMS[type];
  if (!extra) return base;
  // Lookup reads object -> field -> search text -> select value. The
  // palette may already define searchText; Studio requires it so the
  // search step is explicit, and never shows the field twice.
  const params = base.parameters.filter(
    (param) => !extra.some((entry) => entry.name === param.name),
  );
  for (const param of extra) {
    const at = params.findIndex((p) => p.name === 'value');
    if (at >= 0) params.splice(at, 0, param);
    else params.push(param);
  }
  return { ...base, parameters: params };
}

export type CoreRecord = Record<string, unknown>;
export const asRecord = (step: CoreStep): CoreRecord => step as unknown as CoreRecord;

const text = (value: unknown): string =>
  value === undefined || value === null ? '' : String(value);

export interface ValidationContext {
  /** Test names available in the open project (for test.call / setup). */
  projectTests?: string[] | undefined;
  /** Name of the test being edited (self-reference check). */
  currentTestName?: string | undefined;
  /**
   * Reference graph: test name -> names it calls / uses as setup or
   * teardown. Used to warn about cycles before they run forever.
   */
  referenceGraph?: Record<string, string[]> | undefined;
}

/** Would adding `from -> to` create a cycle in the reference graph? */
export function createsCycle(
  graph: Record<string, string[]>,
  from: string,
  to: string,
): boolean {
  const seen = new Set<string>();
  const stack = [to];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node === from) return true;
    if (seen.has(node)) continue;
    seen.add(node);
    stack.push(...(graph[node] ?? []));
  }
  return false;
}

/** Validate a callable / setup / teardown test reference by name. */
export function validateTestReference(
  target: string,
  kind: 'callable test' | 'setup test' | 'teardown test',
  ctx: ValidationContext,
): string | undefined {
  const name = target.trim();
  if (!name) return `Choose a ${kind} from this project.`;
  if (ctx.currentTestName && name === ctx.currentTestName) {
    return `A test cannot use itself as its ${kind}. Pick a different test.`;
  }
  if (ctx.projectTests && ctx.projectTests.length > 0 && !ctx.projectTests.includes(name)) {
    return `"${name}" is not a test in this project. It may have been renamed or deleted — pick an existing test.`;
  }
  if (
    ctx.referenceGraph &&
    ctx.currentTestName &&
    createsCycle(ctx.referenceGraph, ctx.currentTestName, name)
  ) {
    return `Cycle warning: "${name}" already leads back to "${ctx.currentTestName}", so this ${kind} would loop forever.`;
  }
  return undefined;
}

function checkRows(
  rows: unknown,
  kind: 'field-values' | 'output-mapping' | 'assertions',
  label: string,
  errors: Record<string, string>,
  param: string,
): void {
  if (kind === 'assertions') {
    if (rows === undefined) return;
    if (!Array.isArray(rows)) {
      errors[param] = `${label} must be a list of assertions.`;
      return;
    }
    const seen = new Set<string>();
    for (const row of rows as CoreRecord[]) {
      const field = text(row.field).trim();
      if (!field) {
        errors[param] = `Every ${label} row needs a field API name.`;
        return;
      }
      if (seen.has(field)) {
        errors[param] = `Field "${field}" is asserted twice. Keep one row per field.`;
        return;
      }
      seen.add(field);
      const op = ['equals', 'notEquals', 'contains'].find((k) => row[k] !== undefined);
      if (!op || text(row[op]).trim() === '') {
        errors[param] = `Assertion for "${field}" needs an expected value.`;
        return;
      }
    }
    return;
  }
  if (rows === undefined) return;
  if (typeof rows !== 'object' || rows === null || Array.isArray(rows)) {
    errors[param] = `${label} must be name/value rows.`;
    return;
  }
  for (const [key, value] of Object.entries(rows as CoreRecord)) {
    if (!key.trim()) {
      errors[param] = `Every ${label} row needs a name. Remove the blank row or fill it in.`;
      return;
    }
    if (kind === 'output-mapping' && !VARIABLE_NAME.test(text(value).trim())) {
      errors[param] =
        `"${text(value)}" is not a valid variable name for "${key}" ` +
        '(letters, digits and underscore; must not start with a digit).';
      return;
    }
  }
}

/**
 * Validate one step's parameters. Returns errors keyed by parameter
 * name (plus `_general` for cross-field problems) for inline display.
 */
export function validateStep(
  core: CoreStep,
  ctx: ValidationContext = {},
): Record<string, string> {
  const errors: Record<string, string> = {};
  const record = asRecord(core);
  const definition = definitionFor(core.type);

  for (const param of definition?.parameters ?? []) {
    const value = record[param.name];
    if (param.type === 'step-list') continue;
    if (param.type === 'field-values' || param.type === 'output-mapping' || param.type === 'assertions') {
      checkRows(value, param.type, param.name, errors, param.name);
      if (
        param.required &&
        (value === undefined ||
          (Array.isArray(value) && value.length === 0) ||
          (typeof value === 'object' && value !== null && Object.keys(value).length === 0))
      ) {
        errors[param.name] = `Add at least one ${param.name} row.`;
      }
      continue;
    }
    if (param.type === 'string-list') {
      const list = Array.isArray(value) ? value : [];
      if (param.required && list.filter((entry) => text(entry).trim()).length === 0) {
        errors[param.name] =
          `Add at least one ${param.name} entry, separated by commas.`;
      }
      continue;
    }
    if (param.type === 'composite-requests') {
      const requests = Array.isArray(value) ? (value as CoreRecord[]) : [];
      if (requests.length === 0) {
        errors[param.name] =
          'Add at least one request with a method and url, for example GET /services/data/v62.0/limits.';
      } else if (
        requests.some(
          (request) =>
            !['GET', 'POST', 'PATCH', 'PUT', 'DELETE'].includes(
              text(request.method).toUpperCase(),
            ) || text(request.url).trim() === '',
        )
      ) {
        errors[param.name] =
          'Every request needs a method (GET, POST, PATCH, PUT, or DELETE) and a url.';
      }
      continue;
    }
    if (param.type === 'boolean') {
      if (param.required && typeof value !== 'boolean') {
        errors[param.name] = `${param.name} must be checked or unchecked.`;
      }
      continue;
    }
    if (param.type === 'number') {
      if (value === undefined || value === '') {
        if (param.required) errors[param.name] = `${param.name} is required.`;
      } else if (typeof value !== 'number' || Number.isNaN(value)) {
        errors[param.name] = `${param.name} must be a number.`;
      } else if (param.name === 'timeoutMs' && value <= 0) {
        errors[param.name] = 'Timeout must be greater than 0 milliseconds.';
      } else if (param.name === 'maxIterations' && (!Number.isInteger(value) || value < 1)) {
        errors[param.name] = 'Max iterations must be a whole number of at least 1.';
      } else if (param.name === 'equals' && core.type === 'assert.count' &&
        (!Number.isInteger(value) || value < 0)) {
        errors[param.name] = 'Expected count must be a whole number of 0 or more.';
      } else if (param.name === 'durationMs' && value <= 0) {
        errors[param.name] = 'Wait duration must be greater than 0 milliseconds.';
      } else if (param.name === 'times' && (!Number.isInteger(value) || value < 1)) {
        errors[param.name] = 'Repeat count must be a whole number of at least 1.';
      } else if (param.name === 'length' && (!Number.isInteger(value) || value < 1)) {
        errors[param.name] = 'Length must be a whole number of at least 1.';
      }
      continue;
    }
    // string / value parameters
    const valueText = text(value).trim();
    if (param.required && valueText === '') {
      errors[param.name] =
        core.type === 'ui.lookup' && param.name === 'searchText'
          ? 'Search text is required: type what the Runner should search for in the lookup.'
          : core.type === 'ui.lookup' && param.name === 'value'
            ? 'Select value is required: the record name to pick from the lookup results.'
            : `${param.name} is required.`;
    }
  }

  // Variable-name parameters must be bare names, not {Braced} refs.
  for (const name of ['variable', 'itemVariable', 'outputVariable']) {
    const value = text(record[name]).trim();
    if (value && !VARIABLE_NAME.test(value)) {
      errors[name] =
        `"${value}" is not a valid variable name. Use letters, digits and ` +
        'underscore without braces, for example LeadStatus.';
    }
  }
  if (core.type === 'control.forEach') {
    const items = text(record.items).trim();
    if (items && !/^\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(items)) {
      errors.items = 'Items must reference a list variable like {Leads}.';
    }
  }
  if (core.type === 'ui.waitFor' && !text(record.label).trim() && !text(record.field).trim()) {
    errors._general = 'Give a label or a field to wait for — one of the two is required.';
  }
  if (
    core.type === 'salesforce.navigate' &&
    !text(record.object).trim() && !text(record.recordId).trim() && !text(record.url).trim()
  ) {
    errors._general = 'Choose where to navigate: an object, a record id, or a URL.';
  }
  if (core.type === 'assert.value' &&
    text(record.equals).trim() === '' && text(record.contains).trim() === '') {
    errors._general = 'Give an expected value: fill in equals or contains.';
  }
  if (core.type === 'control.switch') {
    const cases = Array.isArray(record.cases) ? (record.cases as CoreRecord[]) : [];
    if (cases.length === 0) {
      errors.cases = 'Add at least one case.';
    } else if (cases.some((c) => text(c.value).trim() === '')) {
      errors.cases = 'Every case needs a value to match.';
    } else if (
      cases.some(
        (c) => !Array.isArray(c.children) || (c.children as unknown[]).length === 0,
      )
    ) {
      errors.cases =
        'Every case needs at least one child step. Add a step to the empty case.';
    } else {
      const values = cases.map((c) => text(c.value));
      const dup = values.find((v, i) => values.indexOf(v) !== i);
      if (dup) errors.cases = `Case value "${dup}" appears twice. Case values must be unique.`;
    }
  }
  if (core.type === 'data.readSqlite') {
    const hasTable = text(record.table).trim() !== '';
    const hasQuery = text(record.query).trim() !== '';
    if (hasTable === hasQuery) {
      errors._general =
        'Give exactly one of table (read every row) or query (a single read-only SELECT statement).';
    }
  }
  // Target-style UI steps: every locator parameter is optional on
  // its own, but the step still needs one concrete target.
  const TARGET_STEP_TYPES = new Set([
    'ui.setChecked', 'ui.assertChecked', 'ui.selectRadio', 'ui.keyboard',
    'ui.scrollTo', 'ui.waitForElement', 'ui.assertVisible', 'ui.assertHidden',
    'ui.getText', 'ui.fileUpload',
  ]);
  if (TARGET_STEP_TYPES.has(core.type)) {
    const hasTarget =
      text(record.label).trim() !== '' ||
      (text(record.object).trim() !== '' && text(record.field).trim() !== '') ||
      text(record.pageObjectField).trim() !== '';
    if (!hasTarget) {
      errors._general =
        'Give this step a target: an object and field, a visible label, ' +
        'or a page-object field.';
    }
  }
  if (
    core.type === 'ui.assertUrl' &&
    text(record.contains).trim() === '' && text(record.equals).trim() === ''
  ) {
    errors._general = 'Give the URL text to check: fill in contains or equals.';
  }
  if (
    core.type === 'api.metadataDeployCheck' &&
    text(record.deployId).trim() === '' && text(record.expectedStatus).trim() === ''
  ) {
    errors._general =
      'Give a deploy id to check, or the expected deployment status.';
  }
  if (core.type === 'data.randomNumber') {
    const min = record.min;
    const max = record.max;
    if (typeof min === 'number' && typeof max === 'number' && min > max) {
      errors.max = 'Max must be greater than or equal to min.';
    }
  }
  if (core.type === 'data.transform') {
    const operation = text(record.operation).trim();
    const known = [
      'uppercase', 'lowercase', 'trim', 'length', 'reverse',
      'substring', 'replace', 'append', 'prepend',
    ];
    if (operation && !known.includes(operation)) {
      errors.operation =
        `"${operation}" is not a known transform. Use one of: ${known.join(', ')}.`;
    }
  }
  if (core.type === 'control.group' && text(record.groupName).trim() === '') {
    errors.groupName = 'Group name is required, for example "Create lead".';
  }
  if (core.type === 'test.call') {
    const problem = validateTestReference(text(record.test), 'callable test', ctx);
    if (problem) errors.test = problem;
    const inputs = (record.inputs ?? {}) as CoreRecord;
    for (const key of Object.keys(inputs)) {
      if (!VARIABLE_NAME.test(key)) {
        errors.inputs = `"${key}" is not a valid input variable name for the called test.`;
        break;
      }
    }
  }
  return errors;
}

/* ---------------- checklist step operations ---------------- */

let cloneCounter = 0;
function freshId(base: string): string {
  cloneCounter += 1;
  return `${base}-copy-${Date.now().toString(36)}-${cloneCounter}`;
}

/** Deep-clone a core step, giving the clone and its children fresh ids. */
export function cloneCoreStep(core: CoreStep): CoreStep {
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk);
    if (value && typeof value === 'object') {
      const out: CoreRecord = {};
      for (const [key, child] of Object.entries(value as CoreRecord)) {
        out[key] = key === 'id' && typeof child === 'string' ? freshId(child) : walk(child);
      }
      return out;
    }
    return value;
  };
  const cloned = walk(core) as CoreRecord;
  if (!cloned.id) cloned.id = freshId(core.type.replace(/\./g, '-'));
  return cloned as unknown as CoreStep;
}

export interface SiblingInfo {
  index: number;
  count: number;
}

/** Position of a step among its siblings, for move up/down state. */
export function siblingInfo(steps: UiStep[], id: string): SiblingInfo | null {
  const index = steps.findIndex((s) => s.id === id);
  if (index >= 0) return { index, count: steps.length };
  for (const step of steps) {
    if (step.children) {
      const found = siblingInfo(step.children, id);
      if (found) return found;
    }
  }
  return null;
}

function mapSiblings(
  steps: UiStep[],
  id: string,
  fn: (siblings: UiStep[], index: number) => UiStep[],
): UiStep[] | null {
  const index = steps.findIndex((s) => s.id === id);
  if (index >= 0) return fn(steps, index);
  let changed = false;
  const next = steps.map((step) => {
    if (!step.children || changed) return step;
    const mapped = mapSiblings(step.children, id, fn);
    if (!mapped) return step;
    changed = true;
    return { ...step, children: mapped };
  });
  return changed ? next : null;
}

export type StepOperation = 'clone' | 'delete' | 'moveUp' | 'moveDown';

export interface OperationResult {
  steps: UiStep[];
  /** Id to select after the operation (clone, neighbour, ...). */
  selectId?: string | undefined;
  message: string;
}

/**
 * Apply a structural operation to the step with `id`, wherever it sits
 * in the checklist tree. Returns null when the operation cannot apply
 * (for example moving the first step up) so callers can disable it.
 */
export function applyStepOperation(
  steps: UiStep[],
  id: string,
  operation: StepOperation,
  toUi: (core: CoreStep) => UiStep,
): OperationResult | null {
  let result: OperationResult | null = null;
  const next = mapSiblings(steps, id, (siblings, index) => {
    const step = siblings[index]!;
    if (operation === 'clone') {
      const clone = toUi(cloneCoreStep(step.core));
      result = {
        steps: [],
        selectId: clone.id,
        message: `Cloned step: ${stepWording(clone.core)}`,
      };
      return [...siblings.slice(0, index + 1), clone, ...siblings.slice(index + 1)];
    }
    if (operation === 'delete') {
      const neighbour = siblings[index + 1] ?? siblings[index - 1];
      result = {
        steps: [],
        ...(neighbour ? { selectId: neighbour.id } : {}),
        message: `Deleted step: ${stepWording(step.core)}`,
      };
      return siblings.filter((_, i) => i !== index);
    }
    const target = operation === 'moveUp' ? index - 1 : index + 1;
    if (target < 0 || target >= siblings.length) return siblings;
    const swapped = [...siblings];
    [swapped[index], swapped[target]] = [swapped[target]!, swapped[index]!];
    result = {
      steps: [],
      selectId: id,
      message: `Moved step ${operation === 'moveUp' ? 'up' : 'down'}: ${stepWording(step.core)}`,
    };
    return swapped;
  });
  if (!next || !result) return null;
  const finalResult = result as OperationResult;
  return { ...finalResult, steps: next };
}

/** Patch one step's core record in place in the tree (rename, disable, edit). */
export function patchStep(
  steps: UiStep[],
  id: string,
  patch: (core: CoreRecord) => CoreRecord,
): UiStep[] {
  return steps.map((step) => {
    if (step.id === id) {
      return { ...step, core: patch({ ...asRecord(step.core) }) as unknown as CoreStep };
    }
    return step.children ? { ...step, children: patchStep(step.children, id, patch) } : step;
  });
}

/** Insert a step after the selected one (or at the end / into a parent). */
export function insertStepAfter(
  steps: UiStep[],
  selectedId: string,
  newStep: UiStep,
): UiStep[] {
  if (!selectedId) return [...steps, newStep];
  const inserted = mapSiblings(steps, selectedId, (siblings, index) => [
    ...siblings.slice(0, index + 1),
    newStep,
    ...siblings.slice(index + 1),
  ]);
  return inserted ?? [...steps, newStep];
}

/** Insert a step before/after a target step (palette drag-and-drop). */
export function insertStepAt(
  steps: UiStep[],
  newStep: UiStep,
  targetId: string,
  position: 'before' | 'after',
): UiStep[] {
  const inserted = mapSiblings(steps, targetId, (siblings, index) =>
    position === 'before'
      ? [...siblings.slice(0, index), newStep, ...siblings.slice(index)]
      : [...siblings.slice(0, index + 1), newStep, ...siblings.slice(index + 1)],
  );
  return inserted ?? [...steps, newStep];
}

/** Ancestor chain (root first) for a step, for single-step runs. */
export function stepAncestors(steps: UiStep[], id: string): UiStep[] {
  for (const step of steps) {
    if (step.id === id) return [];
    if (step.children) {
      const found = stepAncestors(step.children, id);
      if (found.length > 0 || step.children.some((child) => child.id === id)) {
        return [step, ...found];
      }
    }
  }
  return [];
}

export interface GroupResult {
  steps: UiStep[];
  groupId: string;
  message: string;
}

/**
 * Group the selected steps into one control.group step. All selected
 * steps must sit at the same checklist level (same parent); returns
 * null otherwise so the caller can explain instead of guessing.
 */
export function groupSteps(
  steps: UiStep[],
  selectedIds: string[],
  groupName: string,
): GroupResult | null {
  const name = groupName.trim();
  if (selectedIds.length < 2 || !name) return null;
  const wanted = new Set(selectedIds);
  let result: GroupResult | null = null;
  const walk = (list: UiStep[]): UiStep[] | null => {
    const picked = list.filter((step) => wanted.has(step.id));
    if (picked.length === wanted.size) {
      const groupId = `group-${Date.now().toString(36)}-${picked.length}`;
      const group: UiStep = {
        id: groupId,
        core: {
          id: groupId,
          type: 'control.group',
          groupName: name,
          children: picked.map((step) => step.core),
        } as unknown as CoreStep,
        status: 'pending',
        children: picked,
      };
      const firstIndex = list.findIndex((step) => wanted.has(step.id));
      const rest = list.filter((step) => !wanted.has(step.id));
      result = {
        steps: [],
        groupId,
        message:
          `Grouped ${picked.length} steps into "${name}". ` +
          'Select the group and choose Ungroup to undo.',
      };
      return [...rest.slice(0, firstIndex), group, ...rest.slice(firstIndex)];
    }
    if (picked.length > 0) return null; // selection spans levels
    let changed = false;
    const next = list.map((step) => {
      if (!step.children || changed) return step;
      const mapped = walk(step.children);
      if (!mapped) return step;
      changed = true;
      return { ...step, children: mapped };
    });
    return changed ? next : null;
  };
  const next = walk(steps);
  if (!next || !result) return null;
  return { ...(result as GroupResult), steps: next };
}

/** Replace a group step with its children, in place. */
export function ungroupStep(steps: UiStep[], id: string): OperationResult | null {
  let result: OperationResult | null = null;
  const next = mapSiblings(steps, id, (siblings, index) => {
    const step = siblings[index]!;
    if (step.core.type !== 'control.group' || !step.children?.length) {
      return siblings;
    }
    const name = text(asRecord(step.core).groupName) || 'Group';
    result = {
      steps: [],
      selectId: step.children[0]!.id,
      message: `Ungrouped "${name}" back into ${step.children.length} steps.`,
    };
    return [
      ...siblings.slice(0, index),
      ...step.children,
      ...siblings.slice(index + 1),
    ];
  });
  if (!next || !result) return null;
  return { ...(result as OperationResult), steps: next };
}

/* ---------------- variables ---------------- */

export interface VariableUse {
  name: string;
  /** Where it is defined: test, profile, a step, or nowhere yet. */
  definedIn: 'test' | 'profile' | 'step' | 'undefined';
  /** Step wordings that reference {Name}. */
  usedBy: string[];
  /** Step wording that defines it, when defined by a step. */
  definedBy?: string | undefined;
}

function collectRefs(value: unknown, into: Set<string>): void {
  if (typeof value === 'string') {
    for (const match of value.matchAll(VARIABLE_REF)) into.add(match[1]!);
  } else if (Array.isArray(value)) {
    value.forEach((item) => collectRefs(item, into));
  } else if (value && typeof value === 'object') {
    Object.values(value as CoreRecord).forEach((item) => collectRefs(item, into));
  }
}

function definedByStep(core: CoreStep): string[] {
  const record = asRecord(core);
  const names: string[] = [];
  if (core.type === 'data.setVariable' && text(record.variable)) names.push(text(record.variable));
  if (text(record.outputVariable)) names.push(text(record.outputVariable));
  if (core.type === 'control.forEach' && text(record.itemVariable)) {
    names.push(text(record.itemVariable));
  }
  const output = record.output;
  if (output && typeof output === 'object' && !Array.isArray(output)) {
    for (const value of Object.values(output as CoreRecord)) {
      if (typeof value === 'string' && value) names.push(value);
    }
  }
  return names;
}

/** Every variable the test uses or defines, with its source. */
export function collectVariables(
  steps: UiStep[],
  testVariables: Record<string, unknown>,
  profileVariables: Record<string, string>,
): VariableUse[] {
  const byName = new Map<string, VariableUse>();
  const ensure = (name: string): VariableUse => {
    let entry = byName.get(name);
    if (!entry) {
      entry = { name, definedIn: 'undefined', usedBy: [] };
      byName.set(name, entry);
    }
    return entry;
  };
  for (const name of Object.keys(testVariables)) ensure(name).definedIn = 'test';
  for (const name of Object.keys(profileVariables)) {
    const entry = ensure(name);
    if (entry.definedIn === 'undefined') entry.definedIn = 'profile';
  }
  const walk = (list: UiStep[]) => {
    for (const step of list) {
      const wording = stepWording(step.core);
      for (const name of definedByStep(step.core)) {
        const entry = ensure(name);
        if (entry.definedIn === 'undefined') entry.definedIn = 'step';
        entry.definedBy = wording;
      }
      const refs = new Set<string>();
      // Children live in the UiStep tree; skip core.children to avoid
      // counting nested steps twice.
      const own: CoreRecord = { ...asRecord(step.core) };
      delete own.children;
      collectRefs(own, refs);
      for (const name of refs) ensure(name).usedBy.push(wording);
      if (step.children) walk(step.children);
      // else/default/case children only exist on the core record.
      const record = asRecord(step.core);
      for (const key of ['elseChildren', 'defaultChildren']) {
        const nested = record[key];
        if (Array.isArray(nested)) {
          for (const child of nested as CoreStep[]) {
            const childRefs = new Set<string>();
            collectRefs(child, childRefs);
            for (const name of childRefs) ensure(name).usedBy.push(stepWording(child));
          }
        }
      }
    }
  };
  walk(steps);
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** References a test file makes to other tests (call / setup / teardown). */
export function referencedTests(testCase: CoreRecord): string[] {
  const names = new Set<string>();
  for (const key of ['setupTest', 'teardownTest']) {
    if (typeof testCase[key] === 'string' && testCase[key]) names.add(testCase[key] as string);
  }
  const walk = (value: unknown) => {
    if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === 'object') {
      const record = value as CoreRecord;
      if (record.type === 'test.call' && typeof record.test === 'string' && record.test) {
        names.add(record.test);
      }
      Object.values(record).forEach(walk);
    }
  };
  walk(testCase.steps);
  return [...names];
}
