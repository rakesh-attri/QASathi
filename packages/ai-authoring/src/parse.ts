import {
  KNOWN_STEP_TYPES,
  validateTestCase,
  type Step,
  type StepType,
} from '@orgsaathi/core';
import { getStepType } from '@orgsaathi/palette';
import type { OrgMetadataSummary, ParsedSteps } from './types.js';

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
  'apikey',
  'api_key',
]);

/** Common model shorthand mapped to real palette ids. */
const TYPE_ALIASES: Record<string, StepType> = {
  connect: 'salesforce.connect',
  screen: 'ui.screen',
  setfield: 'ui.setField',
  'ui.setfield': 'ui.setField',
  click: 'ui.click',
  select: 'ui.select',
  lookup: 'ui.lookup',
  assert: 'ui.readAssert',
  create: 'api.create',
  soql: 'api.soql',
  comment: 'utility.comment',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Extract a JSON value from a model reply: fenced blocks, prose around
 * the JSON, and trailing commas are all tolerated. Returns undefined
 * when nothing parseable is found.
 */
export function extractJson(text: string): unknown {
  const candidates: string[] = [];
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence?.[1]) candidates.push(fence[1]);
  candidates.push(text);
  const firstBrace = text.indexOf('{');
  const firstBracket = text.indexOf('[');
  const starts = [firstBrace, firstBracket].filter((i) => i >= 0);
  if (starts.length) {
    const start = Math.min(...starts);
    const end = Math.max(text.lastIndexOf('}'), text.lastIndexOf(']'));
    if (end > start) candidates.push(text.slice(start, end + 1));
  }
  for (const candidate of candidates) {
    for (const attempt of [candidate, candidate.replace(/,\s*([}\]])/g, '$1')]) {
      try {
        return JSON.parse(attempt) as unknown;
      } catch {
        // try the next candidate / repair
      }
    }
  }
  return undefined;
}

interface RepairState {
  warnings: string[];
  seenIds: Set<string>;
  counter: number;
  metadata?: OrgMetadataSummary;
}

function flagMetadataRefs(
  step: Record<string, unknown>,
  path: string,
  state: RepairState,
): void {
  if (!state.metadata) return;
  const objectName = typeof step.object === 'string' ? step.object : undefined;
  if (!objectName) return;
  const object = state.metadata.objects.find((o) => o.apiName === objectName);
  if (!object) {
    state.warnings.push(
      `${path}: unknown object "${objectName}" — not in the org metadata. ` +
        'The step was kept as generated; review it before running.',
    );
    return;
  }
  const checkField = (fieldName: unknown, at: string) => {
    if (typeof fieldName !== 'string' || fieldName.length === 0) return;
    if (!object.fields.some((f) => f.apiName === fieldName)) {
      state.warnings.push(
        `${at}: unknown field "${objectName}.${fieldName}" — not in the org metadata. ` +
          'It was flagged, not renamed; pick a real field before running.',
      );
    }
  };
  checkField(step.field, `${path}.field`);
  if (isRecord(step.fields)) {
    for (const fieldName of Object.keys(step.fields)) {
      checkField(fieldName, `${path}.fields.${fieldName}`);
    }
  }
  if (Array.isArray(step.assert)) {
    step.assert.forEach((assertion, i) => {
      if (isRecord(assertion)) checkField(assertion.field, `${path}.assert[${i}].field`);
    });
  }
}

/**
 * Repair one raw step in place-ish: alias the type, assign a missing or
 * duplicate id, strip secret-looking keys, coerce numeric strings, and
 * recurse into children. Returns null when the step cannot be kept.
 */
function repairStep(raw: unknown, path: string, state: RepairState): Record<string, unknown> | null {
  if (!isRecord(raw)) {
    state.warnings.push(`${path}: dropped a step that was not a JSON object.`);
    return null;
  }
  const step: Record<string, unknown> = { ...raw };

  for (const key of Object.keys(step)) {
    if (SECRET_KEYS.has(key.toLowerCase())) {
      delete step[key];
      state.warnings.push(`${path}.${key}: removed a secret-looking value; secrets never belong in a test.`);
    }
  }

  const rawType = typeof step.type === 'string' ? step.type : '';
  const aliased = TYPE_ALIASES[rawType.toLowerCase()];
  const type = (aliased ?? rawType) as StepType;
  if (!KNOWN_STEP_TYPES.includes(type) || !getStepType(type)) {
    state.warnings.push(
      `${path}: dropped a step with unknown type "${rawType || '(missing)'}"; ` +
        'only palette step types are accepted.',
    );
    return null;
  }
  if (aliased && aliased !== rawType) {
    state.warnings.push(`${path}.type: repaired "${rawType}" to "${aliased}".`);
  }
  step.type = type;

  state.counter += 1;
  const existingId = typeof step.id === 'string' && step.id.length > 0 ? step.id : undefined;
  if (!existingId || state.seenIds.has(existingId)) {
    const id = `ai-${state.counter}`;
    state.warnings.push(
      existingId
        ? `${path}.id: duplicate id "${existingId}" replaced with "${id}".`
        : `${path}.id: missing id assigned as "${id}".`,
    );
    step.id = id;
  }
  state.seenIds.add(step.id as string);

  for (const numericKey of ['timeoutMs', 'maxIterations']) {
    if (typeof step[numericKey] === 'string' && step[numericKey] !== '') {
      const coerced = Number(step[numericKey]);
      if (Number.isFinite(coerced)) step[numericKey] = coerced;
    }
  }
  if (type === 'assert.count' && typeof step.equals === 'string') {
    const coerced = Number(step.equals);
    if (Number.isFinite(coerced)) step.equals = coerced;
  }

  flagMetadataRefs(step, path, state);

  for (const key of ['children', 'elseChildren', 'defaultChildren'] as const) {
    if (Array.isArray(step[key])) {
      step[key] = (step[key] as unknown[])
        .map((child, i) => repairStep(child, `${path}.${key}[${i}]`, state))
        .filter((child): child is Record<string, unknown> => child !== null);
    }
  }
  if (type === 'control.switch' && Array.isArray(step.cases)) {
    step.cases = step.cases.map((switchCase, i) => {
      if (!isRecord(switchCase) || !Array.isArray(switchCase.children)) return switchCase;
      return {
        ...switchCase,
        children: switchCase.children
          .map((child, j) => repairStep(child, `${path}.cases[${i}].children[${j}]`, state))
          .filter((child): child is Record<string, unknown> => child !== null),
      };
    });
  }
  return step;
}

/**
 * Parse a model reply into validated OrgSaathi steps.
 *
 * Accepts {"steps": [...]}, a bare step array, or a whole test case.
 * Every kept step passes the core validator (as part of a test case)
 * and names a palette step type. Common model mistakes are repaired
 * with a warning; unknown objects/fields are flagged in warnings and
 * kept verbatim — never silently renamed or invented. Steps that
 * cannot be made valid are dropped with a warning.
 */
export function parseGeneratedSteps(
  text: string,
  metadata?: OrgMetadataSummary,
): ParsedSteps {
  const warnings: string[] = [];
  const parsed = extractJson(text);
  if (parsed === undefined) {
    return {
      steps: [],
      warnings: ['The model reply did not contain parseable JSON, so no steps were generated.'],
    };
  }

  let rawSteps: unknown[] | undefined;
  if (Array.isArray(parsed)) rawSteps = parsed;
  else if (isRecord(parsed) && Array.isArray(parsed.steps)) rawSteps = parsed.steps;
  else if (isRecord(parsed) && typeof parsed.type === 'string') rawSteps = [parsed];
  if (!rawSteps || rawSteps.length === 0) {
    return {
      steps: [],
      warnings: ['The model reply contained no steps. Try a more specific request.'],
    };
  }

  const state: RepairState = {
    warnings,
    seenIds: new Set(),
    counter: 0,
    ...(metadata ? { metadata } : {}),
  };
  let steps = rawSteps
    .map((raw, i) => repairStep(raw, `steps[${i}]`, state))
    .filter((step): step is Record<string, unknown> => step !== null);

  // Validate with the core validator; drop steps it rejects (by index
  // path) and re-validate, so one bad step cannot sink the whole draft.
  for (let attempt = 0; attempt < 10 && steps.length > 0; attempt += 1) {
    const result = validateTestCase({
      formatVersion: 1,
      name: 'AI Authoring draft',
      steps,
    });
    if (result.valid) break;
    const badIndexes = new Set<number>();
    for (const error of result.errors) {
      const match = error.match(/^steps\[(\d+)\]/);
      if (match?.[1] !== undefined) badIndexes.add(Number(match[1]));
    }
    if (badIndexes.size === 0) {
      warnings.push(...result.errors.map((e) => `Validation: ${e}`));
      steps = [];
      break;
    }
    for (const error of result.errors) {
      warnings.push(`Dropped an invalid generated step — ${error}`);
    }
    steps = steps.filter((_, i) => !badIndexes.has(i));
  }

  return { steps: steps as unknown as Step[], warnings };
}
