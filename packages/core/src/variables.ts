import type { OutputMapping, ScalarValue } from './types.js';

/** Values available to steps, keyed by variable name (without braces). */
export type VariableContext = Record<string, unknown>;

const REFERENCE = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
const WHOLE_REFERENCE = /^\{([A-Za-z_][A-Za-z0-9_]*)\}$/;

export class MissingVariableError extends Error {
  readonly variable: string;
  constructor(variable: string) {
    super(
      `Variable {${variable}} has no value. ` +
        'Check the spelling, or add a step that sets it before this step runs.',
    );
    this.name = 'MissingVariableError';
    this.variable = variable;
  }
}

function lookup(name: string, context: VariableContext): unknown {
  if (!Object.prototype.hasOwnProperty.call(context, name)) {
    throw new MissingVariableError(name);
  }
  return context[name];
}

/** Names of every `{Variable}` referenced anywhere inside a value. */
export function findVariableReferences(value: unknown): string[] {
  const found = new Set<string>();
  const visit = (current: unknown): void => {
    if (typeof current === 'string') {
      for (const match of current.matchAll(REFERENCE)) found.add(match[1]);
    } else if (Array.isArray(current)) {
      current.forEach(visit);
    } else if (typeof current === 'object' && current !== null) {
      Object.values(current).forEach(visit);
    }
  };
  visit(value);
  return [...found];
}

/**
 * Resolve `{Variable}` references inside one string.
 * `{{` and `}}` produce literal braces.
 * Throws MissingVariableError for a variable with no value.
 */
export function resolveString(template: string, context: VariableContext): string {
  const OPEN = '\u0000';
  const CLOSE = '\u0001';
  return template
    .replaceAll('{{', OPEN)
    .replaceAll('}}', CLOSE)
    .replace(REFERENCE, (_match, name: string) => String(lookup(name, context)))
    .replaceAll(OPEN, '{')
    .replaceAll(CLOSE, '}');
}

/**
 * Deep-resolve variable references in any JSON-like value.
 * A string that is exactly one reference (`"{LeadId}"`) returns the
 * variable's raw value, preserving numbers, booleans, and objects;
 * references embedded in longer strings are substituted as text.
 */
export function resolveValue<T>(value: T, context: VariableContext): T {
  if (typeof value === 'string') {
    const whole = WHOLE_REFERENCE.exec(value);
    if (whole) return lookup(whole[1], context) as T;
    return resolveString(value, context) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => resolveValue(item, context)) as T;
  }
  if (typeof value === 'object' && value !== null) {
    const result: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      result[key] = resolveValue(child, context);
    }
    return result as T;
  }
  return value;
}

/**
 * Apply a step's output mapping to its result, returning a new context.
 * Example: output `{ "id": "LeadId" }` with result `{ id: "00Q..." }`
 * sets `LeadId` for later steps. The input context is not modified.
 */
export function collectOutputs(
  output: OutputMapping | undefined,
  result: Record<string, unknown>,
  context: VariableContext,
): VariableContext {
  if (!output) return context;
  const next: VariableContext = { ...context };
  for (const [resultField, variable] of Object.entries(output)) {
    if (!Object.prototype.hasOwnProperty.call(result, resultField)) {
      throw new Error(
        `Step output "${resultField}" was not present in the step result, ` +
          `so variable {${variable}} could not be set.`,
      );
    }
    next[variable] = result[resultField];
  }
  return next;
}

/** Initial context for a run, from a test case's declared variables. */
export function initialContext(
  variables: Record<string, ScalarValue> | undefined,
): VariableContext {
  return { ...(variables ?? {}) };
}
