import type { Step } from '@orgsaathi/core';

/**
 * AI Authoring types. The package is framework-free and provider-agnostic:
 * the caller supplies the API key and (optionally) fetch, and the key is
 * never stored or logged here.
 */

/** One field in the metadata summary sent to the model. */
export interface MetadataFieldSummary {
  apiName: string;
  label: string;
  type: string;
  picklistValues?: string[];
  required?: boolean;
  updateable?: boolean;
  createable?: boolean;
}

/** One object in the metadata summary sent to the model. */
export interface MetadataObjectSummary {
  apiName: string;
  label: string;
  fields: MetadataFieldSummary[];
}

/**
 * Org metadata summary, structurally compatible with the capture
 * package's OrgMetadata and the desktop metadata payload.
 */
export interface OrgMetadataSummary {
  objects: MetadataObjectSummary[];
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/** Anything that can turn chat messages into a model reply. */
export interface LlmProvider {
  complete(messages: ChatMessage[]): Promise<string>;
}

export interface AuthoringRequest {
  /** Plain-language description of the test the user wants. */
  request: string;
  /** Connection name the generated connect step should use. */
  connection?: string;
  /** Existing steps the new steps will be appended to, for context. */
  existingSteps?: Step[];
}

export interface AuthoringPrompt {
  system: string;
  user: string;
  messages: ChatMessage[];
}

export interface ParsedSteps {
  /** Validated, repaired steps ready for review. Never auto-saved. */
  steps: Step[];
  /**
   * Problems a human should review: unknown objects/fields (flagged, never
   * silently renamed), dropped invalid steps, repaired ids, and so on.
   */
  warnings: string[];
}

export interface HealingSuggestion {
  status: 'suggested' | 'none';
  /** The step that failed, unchanged. */
  original: Step;
  /** Proposed replacement step. Apply only after the user confirms. */
  proposedStep?: Step;
  /** 0..1 confidence in the proposed repair. */
  confidence: number;
  /** Plain-language explanation of why this repair was proposed. */
  reasoning: string;
  /** Other plausible fields, best first. */
  alternatives: Array<{
    object: string;
    field: string;
    label: string;
    confidence: number;
  }>;
}
