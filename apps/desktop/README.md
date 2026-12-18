# @orgsaathi/desktop

Electron + React + TypeScript desktop app: Studio, Step Builder,
Runner, and Test Management for Salesforce test automation.

## Develop

```bash
npm install
npm run dev          # Vite dev server for the renderer
ORGSAATHI_DEV=1 npm start   # Electron window against the dev server
```

## Verify

```bash
npm run typecheck    # renderer + main process
npm run build        # Vite renderer build + main/preload compile
```

## Screenshot proof

```bash
npm run build
ORGSAATHI_SCREENSHOT=$PWD/screenshots/studio.png \
  xvfb-run -a electron . --no-sandbox
ORGSAATHI_OPEN_BUILDER=1 \
ORGSAATHI_SCREENSHOT=$PWD/screenshots/step-builder.png \
  xvfb-run -a electron . --no-sandbox
```

## Salesforce sign-in and project files

The Connections panel signs in with OAuth 2.0 authorization-code flow
and PKCE: the system browser opens Salesforce's own login page and
redirects back to a local loopback callback. OrgSaathi never asks for
a Salesforce password. The access token lives in memory only; the
refresh token is stored OS-encrypted with Electron `safeStorage`, and
is kept in memory only (with a warning) when secure storage is
unavailable — never written in plaintext.

The default redirect URI is `http://localhost:1717/callback`, because
the loopback callback server speaks plain HTTP on 127.0.0.1. That exact
value must be in the External Client App's Callback URL list (one URL
per line) in addition to any `https://` values used for manual proofs;
Salesforce matches redirect URIs exactly. See
[docs/oauth-setup.md](../../docs/oauth-setup.md) for app setup.

Header Open/Save buttons load and write test case JSON through native
dialogs; files are checked with the core validator on load and save.

Security defaults: context isolation on, node integration off,
sandboxed renderer, minimal typed preload bridge.
