# @orgsaathi/ai-authoring

AI Authoring foundation for OrgSaathi: plain-language requests become
draft test steps, using the user's own LLM API key.

- `buildAuthoringPrompt(request, metadata)` builds a constrained
  instruction: palette step types only, metadata-listed objects/fields
  only, metadata-first field references, JSON-only reply.
- `OpenAiCompatibleProvider` calls any OpenAI-compatible
  `/chat/completions` endpoint through an injected fetch. The API key is
  supplied by the caller per session, held in memory only, and never
  logged or stored.
- `generateSteps(provider, request, metadata)` runs the full flow and
  returns draft steps plus warnings for review. Nothing is saved or run.
- `parseGeneratedSteps(text, metadata)` extracts JSON from fenced or
  prose-wrapped replies, repairs missing/duplicate ids and type
  shorthand, validates against the core validator and palette, and flags
  unknown objects/fields in warnings — flagged, never silently renamed.
- `suggestLocatorRepair(step, metadata)` proposes a metadata-backed
  repair for a failed field locator with reasoning and alternatives.
  It only proposes; the user confirms before anything changes.

## Proof harness and self-healing approval

- `runAiAuthoringLiveProof()` proves the full path (prompt → provider
  HTTP call → parse → core validation) with a bring-your-own key from
  the environment: `ORGSAATHI_AI_API_KEY` (or `OPENAI_API_KEY`),
  optional `ORGSAATHI_AI_MODEL` and `ORGSAATHI_AI_BASE_URL`. With no
  key it returns `{ status: 'skipped', reason }` instead of failing,
  so CI without secrets stays green and honest. The key is never
  printed, returned, or stored. Tests prove the same path end-to-end
  against a mock provider server over real HTTP.
- Self-healing approval flow: `createHealingProposal(suggestion)` →
  `approveHealingProposal(proposal, steps, { decidedBy })` returns a
  new steps array with the locator repaired (original untouched), or
  `rejectHealingProposal(...)` returns the steps unchanged. A
  proposal can be decided exactly once, and the decider is recorded.

## Settings shape (bring your own key)

Persisted settings deliberately have **no API key field**:

```ts
import {
  validateAiSettings, aiSettingsFromEnv, providerFromSettings,
} from '@orgsaathi/ai-authoring';

const settings = {
  provider: 'openai-compatible',          // only supported shape today
  model: 'gpt-4o-mini',
  baseUrl: 'https://api.openai.com/v1',   // https required (localhost exempt)
  apiKeyEnvVar: 'ORGSAATHI_AI_API_KEY',   // variable NAME, never the key
  temperature: 0.2,
};
validateAiSettings(settings); // [] when valid; rejects any apiKey/secret field

const { settings: fromEnv, hasKey } = aiSettingsFromEnv(process.env);
// hasKey reports presence only; the key itself is never returned.
const provider = providerFromSettings(fromEnv, process.env.ORGSAATHI_AI_API_KEY!);
```

The key is supplied per session (environment variable or OS
credential store), held in memory only, sent only to the configured
endpoint, and never written to project files, settings JSON, logs,
or error messages. Validation also rejects base URLs with embedded
credentials. With no key available, generation is unavailable and
the live-proof harness reports `skipped` — nothing blocks.
