import { buildAuthoringPrompt, type PromptOptions } from './prompt.js';
import { parseGeneratedSteps } from './parse.js';
import type {
  AuthoringRequest,
  ChatMessage,
  LlmProvider,
  OrgMetadataSummary,
  ParsedSteps,
} from './types.js';

export type FetchLike = typeof fetch;

export interface OpenAiCompatibleOptions {
  /** Bring-your-own API key. Held in memory only; never logged or stored. */
  apiKey: string;
  /** Model id, for example "gpt-4o-mini". */
  model: string;
  /** Base URL of an OpenAI-compatible API. Default https://api.openai.com/v1 */
  baseUrl?: string;
  /** Injected fetch for tests and non-standard runtimes. */
  fetch?: FetchLike;
  /** Sampling temperature. Default 0.2 for stable step JSON. */
  temperature?: number;
}

/**
 * OpenAI-compatible chat completions provider. Works with any endpoint
 * that speaks POST {baseUrl}/chat/completions. The API key is supplied
 * by the caller per session and is only ever sent to that endpoint.
 */
export class OpenAiCompatibleProvider implements LlmProvider {
  readonly #apiKey: string;
  readonly #model: string;
  readonly #baseUrl: string;
  readonly #fetch: FetchLike;
  readonly #temperature: number;

  constructor(options: OpenAiCompatibleOptions) {
    if (!options.apiKey) {
      throw new Error(
        'AI Authoring needs your own LLM API key. Add a key to generate steps; ' +
          'it stays in memory for this session and is never saved.',
      );
    }
    if (!options.model) throw new Error('AI Authoring needs a model name.');
    this.#apiKey = options.apiKey;
    this.#model = options.model;
    this.#baseUrl = (options.baseUrl ?? 'https://api.openai.com/v1').replace(/\/+$/, '');
    this.#fetch = options.fetch ?? fetch;
    this.#temperature = options.temperature ?? 0.2;
  }

  async complete(messages: ChatMessage[]): Promise<string> {
    let response: Response;
    try {
      response = await this.#fetch(`${this.#baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.#apiKey}`,
        },
        body: JSON.stringify({
          model: this.#model,
          temperature: this.#temperature,
          messages,
        }),
      });
    } catch (cause) {
      throw new Error(
        `Could not reach the AI provider at ${this.#baseUrl}. Check the base URL and your connection.`,
        { cause },
      );
    }

    const payload: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const detail =
        payload && typeof payload === 'object' && 'error' in payload
          ? JSON.stringify((payload as { error: unknown }).error)
          : `HTTP ${response.status}`;
      throw new Error(`The AI provider rejected the request: ${detail}`);
    }
    const content = (
      payload as {
        choices?: Array<{ message?: { content?: unknown } }>;
      } | undefined
    )?.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || content.length === 0) {
      throw new Error('The AI provider returned an empty reply, so no steps were generated.');
    }
    return content;
  }
}

/**
 * End-to-end generation: build the constrained prompt, call the
 * provider, and parse/validate/repair the reply into draft steps.
 * The result is a draft for review — nothing is saved or run here.
 */
export async function generateSteps(
  provider: LlmProvider,
  input: AuthoringRequest,
  metadata: OrgMetadataSummary,
  options: PromptOptions = {},
): Promise<ParsedSteps> {
  if (!input.request.trim()) {
    return { steps: [], warnings: ['Describe the test you want first, then generate.'] };
  }
  const prompt = buildAuthoringPrompt(input, metadata, options);
  const reply = await provider.complete(prompt.messages);
  return parseGeneratedSteps(reply, metadata);
}
