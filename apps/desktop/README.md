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

Security defaults: context isolation on, node integration off,
sandboxed renderer, minimal typed preload bridge.
