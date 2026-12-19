import { OpenAiCompatibleProvider, type FetchLike } from './provider.js';

/**
 * Bring-your-own-key settings shape.
 *
 * The persisted settings deliberately have NO apiKey field: the key is
 * supplied per session (environment variable or OS credential store),
 * held in memory only, and never written to project files, settings
 * JSON, logs, or error messages. Validation rejects a settings object
 * that tries to carry a key, so a key cannot be committed by accident.
 */
export interface AiAuthoringSettings {
  /** Only OpenAI-compatible endpoints are supported today. */
  provider: 'openai-compatible';
  /** Model id, for example "gpt-4o-mini". */
  model: string;
  /** Base URL of the endpoint. Default https://api.openai.com/v1 */
  baseUrl?: string;
  /**
   * Name of the environment variable the key is read from at run
   * time. Default ORGSAATHI_AI_API_KEY. This stores the variable
   * NAME, never the key itself.
   */
  apiKeyEnvVar?: string;
  /** Sampling temperature 0..2. Default 0.2. */
  temperature?: number;
}

export const DEFAULT_AI_SETTINGS: AiAuthoringSettings = {
  provider: 'openai-compatible',
  model: 'gpt-4o-mini',
  baseUrl: 'https://api.openai.com/v1',
  apiKeyEnvVar: 'ORGSAATHI_AI_API_KEY',
  temperature: 0.2,
};

const SECRET_FIELD = /^(api[-_]?key|apikey|secret|token|password|authorization)$/i;

/** Validate settings; returns every problem found, in plain words. */
export function validateAiSettings(settings: unknown): string[] {
  if (!settings || typeof settings !== 'object') {
    return ['AI settings must be an object with provider and model.'];
  }
  const record = settings as Record<string, unknown>;
  const problems: string[] = [];
  for (const field of Object.keys(record)) {
    if (SECRET_FIELD.test(field)) {
      problems.push(
        `AI settings must not contain "${field}": the API key is never stored. ` +
          'Keep it in an environment variable (see apiKeyEnvVar) or your OS credential store.',
      );
    }
  }
  if (record.provider !== 'openai-compatible') {
    problems.push('AI provider must be "openai-compatible" (the only supported shape today).');
  }
  if (typeof record.model !== 'string' || !record.model.trim()) {
    problems.push('AI settings need a model name, for example "gpt-4o-mini".');
  }
  if (record.baseUrl !== undefined) {
    if (typeof record.baseUrl !== 'string') {
      problems.push('AI baseUrl must be a string URL.');
    } else {
      try {
        const url = new URL(record.baseUrl);
        if (url.protocol !== 'https:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
          problems.push('AI baseUrl must use https so the API key is not sent in plain text.');
        }
        if (url.username || url.password) {
          problems.push('AI baseUrl must not embed credentials; the key travels in the Authorization header only.');
        }
      } catch {
        problems.push(`AI baseUrl is not a valid URL: ${record.baseUrl}`);
      }
    }
  }
  if (
    record.apiKeyEnvVar !== undefined &&
    (typeof record.apiKeyEnvVar !== 'string' || !/^[A-Z_][A-Z0-9_]*$/.test(record.apiKeyEnvVar))
  ) {
    problems.push('apiKeyEnvVar must be an environment variable name like ORGSAATHI_AI_API_KEY.');
  }
  if (
    record.temperature !== undefined &&
    (typeof record.temperature !== 'number' || record.temperature < 0 || record.temperature > 2)
  ) {
    problems.push('AI temperature must be a number between 0 and 2.');
  }
  return problems;
}

export interface AiSettingsFromEnv {
  settings: AiAuthoringSettings;
  /** True when a key is present in the environment. The key itself is not returned. */
  hasKey: boolean;
  /** Name of the variable the key would be read from. */
  apiKeyEnvVar: string;
}

/**
 * Read settings from the environment:
 *   ORGSAATHI_AI_MODEL, ORGSAATHI_AI_BASE_URL,
 *   ORGSAATHI_AI_API_KEY (or OPENAI_API_KEY) — presence only reported.
 */
export function aiSettingsFromEnv(
  env: Record<string, string | undefined> = process.env,
): AiSettingsFromEnv {
  const settings: AiAuthoringSettings = {
    provider: 'openai-compatible',
    model: env.ORGSAATHI_AI_MODEL?.trim() || DEFAULT_AI_SETTINGS.model,
    baseUrl: env.ORGSAATHI_AI_BASE_URL?.trim() || DEFAULT_AI_SETTINGS.baseUrl,
    apiKeyEnvVar: 'ORGSAATHI_AI_API_KEY',
  };
  return {
    settings,
    hasKey: Boolean(env.ORGSAATHI_AI_API_KEY?.trim() || env.OPENAI_API_KEY?.trim()),
    apiKeyEnvVar: 'ORGSAATHI_AI_API_KEY',
  };
}

/**
 * Build a provider from validated settings plus the session key.
 * The key is passed separately, never read from the settings object.
 */
export function providerFromSettings(
  settings: AiAuthoringSettings,
  apiKey: string,
  options: { fetch?: FetchLike } = {},
): OpenAiCompatibleProvider {
  const problems = validateAiSettings(settings);
  if (problems.length) {
    throw new Error(`AI settings are invalid: ${problems.join(' ')}`);
  }
  if (!apiKey?.trim()) {
    throw new Error(
      `AI Authoring needs your own API key (set ${settings.apiKeyEnvVar ?? 'ORGSAATHI_AI_API_KEY'}). ` +
        'It stays in memory for this session and is never saved.',
    );
  }
  return new OpenAiCompatibleProvider({
    apiKey,
    model: settings.model,
    ...(settings.baseUrl ? { baseUrl: settings.baseUrl } : {}),
    ...(settings.temperature !== undefined ? { temperature: settings.temperature } : {}),
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
}
