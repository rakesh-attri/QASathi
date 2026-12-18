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
