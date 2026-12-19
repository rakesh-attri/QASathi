# @orgsaathi/integrations

Integrations for OrgSaathi Test Management:

- **Jira** (`JiraClient`): create an issue from a defect, store the
  issue key on the defect (`externalRef`), sync status both ways.
  Config is validated with every problem reported at once; the API
  token is held in memory only and never appears in errors.
- **Interchange**: export plans/cases/results as CSV and XML in the
  shapes common test-management tools import; import generic CSV
  test cases (header aliases, row-level errors, stable refs).
- **Webhooks**: signed `run.finished` JSON payloads
  (`X-OrgSaathi-Signature: sha256=<hmac>` when a secret is set).

See `docs/integrations.md` for usage examples.
