import type { Step } from '@orgsaathi/core';
import type {
  HealingSuggestion,
  MetadataFieldSummary,
  OrgMetadataSummary,
} from './types.js';

function normalize(value: string): string {
  return value
    .replace(/__c$/i, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function tokens(value: string): Set<string> {
  return new Set(normalize(value).split(' ').filter(Boolean));
}

function levenshtein(a: string, b: string): number {
  const rows = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j += 1) rows[0]![j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      rows[i]![j] = Math.min(
        rows[i - 1]![j]! + 1,
        rows[i]![j - 1]! + 1,
        rows[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
  }
  return rows[a.length]![b.length]!;
}

/** 0..1 similarity between the failed reference and a candidate field. */
function similarity(wanted: string, candidate: MetadataFieldSummary, objectApiName: string): number {
  const want = normalize(wanted);
  const label = normalize(candidate.label);
  const api = normalize(candidate.apiName);
  // Lightning prefixes the object name in UI labels: "Lead Status" for
  // the field whose metadata label is bare "Status".
  const objectPrefix = normalize(objectApiName);
  const stripped = want.startsWith(`${objectPrefix} `)
    ? want.slice(objectPrefix.length + 1)
    : want;
  if (want === label || want === api || stripped === label || stripped === api) return 1;

  const wantTokens = tokens(stripped);
  const candidateTokens = new Set([...tokens(candidate.label), ...tokens(candidate.apiName)]);
  const shared = [...wantTokens].filter((token) => candidateTokens.has(token)).length;
  const tokenScore = wantTokens.size
    ? shared / Math.max(wantTokens.size, candidateTokens.size)
    : 0;
  const distance = Math.min(levenshtein(stripped, label), levenshtein(stripped, api));
  const editScore = 1 - distance / Math.max(stripped.length, label.length, api.length, 1);
  return Math.max(tokenScore, editScore * 0.9);
}

interface FieldRef {
  object?: string;
  field?: string;
  fieldLabel?: string;
}

function fieldRefOf(step: Step): FieldRef {
  const record = step as unknown as Record<string, unknown>;
  return {
    ...(typeof record.object === 'string' ? { object: record.object } : {}),
    ...(typeof record.field === 'string' ? { field: record.field } : {}),
    ...(typeof record.fieldLabel === 'string' ? { fieldLabel: record.fieldLabel } : {}),
  };
}

/**
 * Propose a metadata-backed repair for a step whose field locator
 * failed. This only ever proposes: the caller must ask the user
 * before applying, and the original step is returned unchanged.
 */
export function suggestLocatorRepair(
  failedStep: Step,
  metadata: OrgMetadataSummary,
  failureMessage?: string,
): HealingSuggestion {
  const ref = fieldRefOf(failedStep);
  const wanted = ref.fieldLabel ?? ref.field;
  if (!wanted) {
    return {
      status: 'none',
      original: failedStep,
      confidence: 0,
      reasoning:
        'This step does not reference a field, so there is no locator to repair. ' +
        'Review the failure message and edit the step manually.',
      alternatives: [],
    };
  }

  const scored: Array<{
    object: string;
    field: MetadataFieldSummary;
    confidence: number;
  }> = [];
  for (const object of metadata.objects) {
    for (const field of object.fields) {
      let confidence = similarity(wanted, field, object.apiName);
      // Prefer the same object; cross-object matches need to be strong.
      if (ref.object && object.apiName !== ref.object) confidence *= 0.75;
      if (field.updateable === false) confidence *= 0.9;
      if (confidence >= 0.45) scored.push({ object: object.apiName, field, confidence });
    }
  }
  scored.sort((a, b) => b.confidence - a.confidence);

  const best = scored[0];
  const alternatives = scored.slice(1, 4).map((entry) => ({
    object: entry.object,
    field: entry.field.apiName,
    label: entry.field.label,
    confidence: Math.round(entry.confidence * 100) / 100,
  }));

  if (!best) {
    return {
      status: 'none',
      original: failedStep,
      confidence: 0,
      reasoning:
        `No field in the current org metadata looks like "${wanted}"` +
        `${ref.object ? ` on ${ref.object}` : ''}. The field may have been ` +
        'renamed or removed; refresh metadata and pick the field again in Step Builder.',
      alternatives,
    };
  }

  if (best.object === ref.object && best.field.apiName === ref.field && best.confidence >= 0.99) {
    return {
      status: 'none',
      original: failedStep,
      confidence: 1,
      reasoning:
        `${best.object}.${best.field.apiName} still exists in the org metadata, so the ` +
        'locator is not stale. The failure is more likely timing, permissions, or a ' +
        'changed page layout — re-run with a screenshot before changing the step.' +
        (failureMessage ? ` Failure said: ${failureMessage}` : ''),
      alternatives,
    };
  }

  const proposedStep = {
    ...(failedStep as unknown as Record<string, unknown>),
    object: best.object,
    field: best.field.apiName,
    fieldLabel: best.field.label,
  } as unknown as Step;
  const confidence = Math.round(best.confidence * 100) / 100;
  return {
    status: 'suggested',
    original: failedStep,
    proposedStep,
    confidence,
    reasoning:
      `The step referenced ${ref.object ? `${ref.object}.` : ''}${ref.field ?? wanted}, ` +
      `which no longer matches the org metadata. The closest current field is ` +
      `${best.object}.${best.field.apiName} ("${best.field.label}", ${best.field.type}) ` +
      `at ${Math.round(confidence * 100)}% confidence. Review before applying — ` +
      'OrgSaathi never rewrites a test silently.',
    alternatives,
  };
}
