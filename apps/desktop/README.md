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
# Projects home (fresh profile, no project open, no demo data):
ORGSAATHI_SCREENSHOT=$PWD/screenshots/projects-home.png \
  xvfb-run -a electron . --no-sandbox
# Inside a new empty project:
ORGSAATHI_PROJECT_DIR=/tmp/my-project \
ORGSAATHI_SCREENSHOT=$PWD/screenshots/inside-project.png \
  xvfb-run -a electron . --no-sandbox
# Studio with the example test — demo data is opt-in only:
ORGSAATHI_DEMO_STUDIO=1 ORGSAATHI_SCREENSHOT=$PWD/screenshots/studio.png \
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

## Org metadata and Org Explorer

Metadata is fetched automatically after a successful connect: describe
global first, then object describes in background batches (history,
share, feed and change-event shadow objects are skipped), with
progress shown in the status bar and the Org Explorer. The cache is
persisted as JSON in `userData/metadata-cache`, keyed by instance URL
and API version; on restart it loads instantly and re-fetches only
when stale (older than 24 hours) or when you click Refresh Metadata.
Step Builder capture resolves against the fetched metadata, falling
back to bundled demo metadata (with a visible note) before the first
fetch. For screenshots without an org, run with
`ORGSAATHI_DEMO_METADATA=1 ORGSAATHI_OPEN_EXPLORER=1`.

## Packaging readiness

- `win.signtoolOptions.publisherName` is the placeholder
  `OrgSaathi contributors`, matching the `author` field.
  (electron-builder 26 moved this under `signtoolOptions`; a plain
  `win.publisherName` fails config validation.) Before the first
  signed release it
  must be replaced with the exact code-signing certificate subject,
  or electron-updater will reject downloaded updates as coming from
  a different publisher.
- No Playwright Chromium `extraResources` bundle: desktop runs drive
  Electron's embedded browser (same engine as Step Builder capture),
  so there is no separate Chromium to ship. The playwright-driver
  `executablePath` / `ORGSAATHI_CHROMIUM_PATH` configuration serves
  the CLI only.
- ffmpeg is optional: drop a build into `vendor/ffmpeg/` before
  packaging and it ships via `extraResources` to
  `resources/ffmpeg/`; the Runner resolves it (or
  `ORGSAATHI_FFMPEG_PATH`, or ffmpeg on PATH) to assemble run-video
  frames. Without ffmpeg the frames are kept and the run record
  carries a warning — a video is never faked. See `vendor/README.md`.
