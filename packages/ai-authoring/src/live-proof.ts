import { generateSteps, OpenAiCompatibleProvider, type FetchLike } from './provider.js';
import type { OrgMetadataSummary, ParsedSteps } from './types.js';

/**
 * Live-proof harness for AI Authoring.
 *
 * Proves the full path — prompt build, provider HTTP call, reply
 * parsing, core validation — against a real OpenAI-compatible
 * endpoint using a bring-your-own key from the environment:
 *
 *   ORGSAATHI_AI_API_KEY   (or OPENAI_API_KEY)  required
 *   ORGSAATHI_AI_MODEL                          default "gpt-4o-mini"
 *   ORGSAATHI_AI_BASE_URL                       default OpenAI v1
 *
 * With no key in the environment the harness reports `skipped` with
 * a clear reason instead of failing, so CI without secrets stays
 * green and honest. The key is read once, handed to the provider,
 * and never printed, returned, or stored.
 */

export interface LiveProofOptions {
  env?: Record<string, string | undefined>;
  /** Plain-language request to generate. */
  request?: string;
  connection?: string;
  /** Org metadata the model may reference. */
  metadata?: OrgMetadataSummary;
  /** Injected fetch (tests point this at a mock provider server). */
  fetch?: FetchLike;
}

export type LiveProofResult =
  | { status: 'skipped'; reason: string }
  | {
      status: 'proved';
      model: string;
      baseUrl: string;
      steps: ParsedSteps['steps'];
      warnings: string[];
    };

/** Standard Lead fields: the smallest real metadata a proof needs. */
export const LIVE_PROOF_METADATA: OrgMetadataSummary = {
  objects: [
    {
      apiName: 'Lead',
      label: 'Lead',
      fields: [
        { apiName: 'LastName', label: 'Last Name', type: 'string', required: true, updateable: true, createable: true },
        { apiName: 'Company', label: 'Company', type: 'string', required: true, updateable: true, createable: true },
        {
          apiName: 'Status', label: 'Status', type: 'picklist',
          picklistValues: ['New', 'Working - Contacted', 'Qualified'],
          updateable: true, createable: true,
        },
      ],
    },
  ],
};

export async function runAiAuthoringLiveProof(
  options: LiveProofOptions = {},
): Promise<LiveProofResult> {
  const env = options.env ?? process.env;
  const apiKey = env.ORGSAATHI_AI_API_KEY ?? env.OPENAI_API_KEY;
  if (!apiKey?.trim()) {
    return {
      status: 'skipped',
      reason:
        'AI Authoring live proof skipped: no API key in the environment. ' +
        'Set ORGSAATHI_AI_API_KEY (bring your own key) and re-run to prove the ' +
        'request/response/validation path against a real provider.',
    };
  }
  const model = env.ORGSAATHI_AI_MODEL?.trim() || 'gpt-4o-mini';
  const baseUrl = env.ORGSAATHI_AI_BASE_URL?.trim() || 'https://api.openai.com/v1';
  const provider = new OpenAiCompatibleProvider({
    apiKey,
    model,
    baseUrl,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  const parsed = await generateSteps(
    provider,
    {
      request: options.request ?? 'Create a lead with last name Sharma and company Acme, then verify its status is New',
      connection: options.connection ?? 'ProofEnv',
    },
    options.metadata ?? LIVE_PROOF_METADATA,
  );
  if (parsed.steps.length === 0) {
    throw new Error(
      'AI Authoring live proof failed: the provider replied but no valid steps survived ' +
        `validation. Warnings: ${parsed.warnings.join(' ') || 'none'}`,
    );
  }
  return { status: 'proved', model, baseUrl, steps: parsed.steps, warnings: parsed.warnings };
}
