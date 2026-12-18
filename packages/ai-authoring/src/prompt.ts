import { STEP_TYPES } from '@orgsaathi/palette';
import type {
  AuthoringPrompt,
  AuthoringRequest,
  OrgMetadataSummary,
} from './types.js';

export interface PromptOptions {
  /** Cap on objects included in the metadata summary. Default 40. */
  maxObjects?: number;
  /** Cap on fields per object in the summary. Default 60. */
  maxFieldsPerObject?: number;
  /** Cap on picklist values shown per field. Default 12. */
  maxPicklistValues?: number;
}

/**
 * Compact, deterministic text summary of org metadata for the prompt.
 * Only objects/fields listed here may be referenced by generated steps.
 */
export function summarizeMetadata(
  metadata: OrgMetadataSummary,
  options: PromptOptions = {},
): string {
  const maxObjects = options.maxObjects ?? 40;
  const maxFields = options.maxFieldsPerObject ?? 60;
  const maxValues = options.maxPicklistValues ?? 12;
  const lines: string[] = [];
  const objects = metadata.objects.slice(0, maxObjects);
  for (const object of objects) {
    lines.push(`Object ${object.apiName} ("${object.label}"):`);
    for (const field of object.fields.slice(0, maxFields)) {
      const flags = [
        field.required ? 'required' : '',
        field.updateable === false ? 'read-only' : '',
      ].filter(Boolean);
      const values = field.picklistValues?.length
        ? ` values: ${field.picklistValues.slice(0, maxValues).join(' | ')}`
        : '';
      lines.push(
        `  - ${field.apiName} ("${field.label}", ${field.type}` +
          `${flags.length ? `, ${flags.join(', ')}` : ''})${values}`,
      );
    }
    if (object.fields.length > maxFields) {
      lines.push(`  - …and ${object.fields.length - maxFields} more fields (not listed; do not use them)`);
    }
  }
  if (metadata.objects.length > maxObjects) {
    lines.push(`…and ${metadata.objects.length - maxObjects} more objects (not listed; do not use them)`);
  }
  return lines.length ? lines.join('\n') : '(no org metadata available)';
}

/** Step catalogue text: every available palette id with its parameters. */
export function stepCatalogue(): string {
  return STEP_TYPES.filter((definition) => definition.status === 'available')
    .map((definition) => {
      const params = definition.parameters
        .map((param) => `${param.name}${param.required ? '' : '?'}: ${param.type}`)
        .join(', ');
      return `- ${definition.id} (${definition.label}): ${definition.description} Parameters: ${params || 'none'}.`;
    })
    .join('\n');
}

/**
 * Build the constrained instruction that turns a plain-language request
 * plus org metadata into OrgSaathi step JSON. The model may only emit
 * palette step types and metadata-listed objects/fields; anything else
 * is flagged by the parser, never silently accepted.
 */
export function buildAuthoringPrompt(
  input: AuthoringRequest,
  metadata: OrgMetadataSummary,
  options: PromptOptions = {},
): AuthoringPrompt {
  const connection = input.connection ?? 'DemoEnv';
  const system = [
    'You are the AI Authoring assistant inside OrgSaathi, a Salesforce test automation tool.',
    'You convert a plain-language request into OrgSaathi test steps.',
    '',
    'Reply with JSON only, in exactly this shape:',
    '{"steps": [ ... ]}',
    'No markdown fences, no commentary before or after the JSON.',
    '',
    'Hard rules:',
    '- Use only the step types in the catalogue below. Never invent a step type.',
    '- Reference only objects and fields listed in the org metadata below, by API name.',
    '  If the request needs a field that is not listed, omit that step and add a',
    '  utility.comment step explaining what is missing. Never invent a field API name.',
    '- Identify fields metadata-first: every field step carries "object" and "field"',
    '  (field API name). Never emit CSS selectors or XPath.',
    '- Group screen interactions under a ui.screen parent step with children.',
    '- Start with a salesforce.connect step unless existing steps already connect.',
    `- The connection name is "${connection}".`,
    '- Use {Variable} references for values produced by earlier steps, and map',
    '  created record ids with "output": {"id": "SomeId"}.',
    '- Never include passwords, security tokens, or any secret. Sign-in is OAuth.',
    '- Give every step a short unique "id" such as "ai-1", "ai-2".',
    '- Prefer api.create/api.soql steps for data setup and verification, and UI',
    '  steps for the behaviour actually under test.',
    '',
    'Step catalogue:',
    stepCatalogue(),
  ].join('\n');

  const existing = input.existingSteps?.length
    ? [
        '',
        'Existing steps in the test (new steps are appended after these; do not repeat them):',
        JSON.stringify(input.existingSteps),
      ]
    : [];

  const user = [
    'Org metadata (the only objects and fields you may reference):',
    summarizeMetadata(metadata, options),
    ...existing,
    '',
    `Request: ${input.request.trim()}`,
  ].join('\n');

  return {
    system,
    user,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
  };
}
