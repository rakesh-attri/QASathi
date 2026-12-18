# @orgsaathi/salesforce

Framework-free TypeScript Salesforce client for OrgSaathi.

Includes:

- OAuth 2.0 authorization-code flow with PKCE helpers
- One-shot loopback callback server with state validation and timeout
- Token exchange and refresh with readable typed errors
- Front-door URL builder for embedded-browser sessions
- Typed REST client for SOQL, CRUD, and describe calls
- Serializable in-memory metadata cache with field lookup by API name
  and label

OrgSaathi never asks for or stores a Salesforce password. Users sign in
on Salesforce's own login page; this package receives only OAuth tokens.

## Development

```bash
npm run typecheck --workspace @orgsaathi/salesforce
npm run test --workspace @orgsaathi/salesforce
npm run build --workspace @orgsaathi/salesforce
```

Tests use mocked fetch responses and a local loopback server. They do
not contact Salesforce and require no credentials.
