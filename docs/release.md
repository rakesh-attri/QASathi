# OrgSaathi Release Guide

How OrgSaathi is packaged, signed, published, and updated. Packaging uses
electron-builder; configuration lives in the `build` field of
`apps/desktop/package.json`.

## Targets

| Platform | Target | Notes |
|---|---|---|
| Windows 10/11 x64 | NSIS installer, per-user | Primary target. `perMachine: false`, assisted installer, desktop + Start Menu shortcuts |
| Linux x64 | AppImage | Development and CI verification |
| macOS | DMG | Configured, not yet a release target |

- App ID: `com.orgsaathi.app`
- Product name: `OrgSaathi`
- Icon source: `apps/desktop/build/icon.svg`, generated `icon.png` (1024)
  and multi-size `icon.ico` beside it
- Installer artifact: `OrgSaathi-Setup-<version>.exe`
- Release criteria from the technical plan: cold start under 3 seconds on a
  mid-range laptop, installer under 250 MB

## Build commands

From `apps/desktop/`:

```bash
npm run package     # build + electron-builder --dir (unpacked app)
npm run dist:win    # build + Windows NSIS installer
npm run dist:linux  # build + Linux AppImage
```

Output lands in `apps/desktop/release/` (gitignored). Electron is pinned to
an exact version in `package.json`; electron-builder requires this because
it downloads platform binaries for a specific Electron release.

### Building the Windows installer

The NSIS installer is best built on Windows (or in CI on a Windows runner).
Cross-building from Linux needs Wine for the NSIS/resource steps and is not
the supported path. The Linux `--dir` build is the local smoke test that
packaging configuration, asar contents, and the icon are valid.

## Auto-update

- `electron-updater` checks GitHub Releases (`rakesh-attri/QASathi`) on
  startup, packaged builds only. Development builds never check.
- Channel: stable by default; `ORGSAATHI_UPDATE_CHANNEL=beta` opts into
  prereleases. `ORGSAATHI_DISABLE_UPDATES=1` disables checks entirely.
- Updates download in the background and install on quit.
- Publishing a release must include the electron-builder update metadata
  (`latest.yml` for Windows) alongside the installer, or installed apps
  cannot discover the update. Build with `--publish always` in CI, or upload
  the metadata files manually with the GitHub release.

## Code signing

Unsigned installers trigger Windows SmartScreen warnings, so releases are
code-signed before public launch:

1. Obtain an OV or EV code-signing certificate (EV avoids SmartScreen
   reputation building; OV builds reputation over downloads).
2. In CI, provide the certificate via secrets — electron-builder reads
   `CSC_LINK` (path or URL to the `.pfx`) and `CSC_KEY_PASSWORD`. Never commit
   the certificate or password.
3. electron-builder signs the app executable and the NSIS installer
   automatically when those variables are present.
4. Verify after signing: `signtool verify /pa OrgSaathi-Setup-<version>.exe`
   on Windows, and install on a clean Windows VM to confirm no SmartScreen
   block beyond the expected first-run prompt for OV certificates.
5. Timestamping is on by default in electron-builder; keep it on so
   signatures stay valid after certificate expiry.

macOS signing/notarization is out of scope until macOS becomes a release
target.

## Playwright Chromium bundling

The Runner needs a Chromium browser. Strategy:

- **Bundle Chromium with the installer** so the first test run works
  offline and the browser version is pinned to the Playwright version.
  Ship it as an electron-builder `extraResources` entry outside the asar,
  and point Playwright at it with `executablePath` (the driver already
  supports `ORGSAATHI_CHROMIUM_PATH`).
- Size is the trade-off: Chromium adds roughly 150–180 MB uncompressed.
  The 250 MB installer budget is tracked against this; NSIS LZMA
  compression brings the download well below the unpacked size.
- Download the browser at packaging time in CI
  (`npx playwright install chromium` with `PLAYWRIGHT_BROWSERS_PATH` set to
  a staging folder), never at user install time.
- Fallback order at runtime: bundled Chromium, then
  `ORGSAATHI_CHROMIUM_PATH`, then a system Chrome/Edge channel. This keeps
  developer machines and CI working without the bundle.
- Upgrade Playwright and its Chromium together, deliberately, each quarter,
  and re-run the regression suite before release.

## CI

A CI workflow draft exists outside the repo at
`~/workspace/orgsaathi/ci.yml.pending` (build-and-test on Ubuntu: install,
typecheck, test, build). It is not committed yet because pushing workflow
files needs the GitHub `workflow` token scope. When that authorization is
granted:

1. Commit the draft as `.github/workflows/ci.yml`.
2. Add a release workflow on version tags (`v*`):
   - Windows runner for the NSIS installer (with signing secrets),
   - Ubuntu runner for tests and the AppImage,
   - `electron-builder --publish always` so installers and `latest.yml`
     land on the GitHub release together.
3. Cache npm and the Playwright browser download between runs.

## Release checklist

1. Bump `version` in `apps/desktop/package.json` (and workspace packages if
   they changed). The updater compares against this version.
2. Run the full test suite and typecheck; all green.
3. Run the Create and Convert Lead reference project against a developer org.
4. Build the Windows installer on Windows/CI with signing secrets present.
5. Check installer size against the 250 MB budget; check cold start.
6. Install on a clean Windows VM: first launch, connect an org, run a test.
7. Publish the GitHub release with installer + `latest.yml`; mark beta
   releases as prereleases so only the beta channel receives them.
8. Verify auto-update from the previous version on a test machine.
9. Update release notes: features, fixes, known issues, upgrade notes.

## CI execution depth (Wave C)

- **JWT bearer auth** for headless CI: `orgsaathi run --auth jwt` with
  `ORGSAATHI_JWT_CLIENT_ID`, `ORGSAATHI_JWT_USERNAME`,
  `ORGSAATHI_JWT_PRIVATE_KEY_PATH` (optional `ORGSAATHI_LOGIN_URL`).
  RS256 assertion signing lives in `@orgsaathi/salesforce`; secrets are
  never printed, and missing variables are reported by name only.
- **JUnit XML reports**: `--report junit[=<file>]` or `--junit <file>`;
  combined with `--report <file>.html` both formats come from one run.
  Exit codes: 0 pass, 1 test/validation/file failure, 2 usage/config
  (including auth setup).
- **Copy-ready CI examples** in `docs/ci/` (GitHub Actions, Jenkins,
  GitLab CI, Azure DevOps) with secrets, JWT setup, JUnit publishing,
  and HTML/screenshot/video artifacts.
- **Test data factory**: `orgsaathi data generate/cleanup` with seeded
  deterministic records (Lead/Account/Contact/Case), bulk composite
  batches, tag-based cleanup, and `--dry-run`. SQLite row source for
  data-driven runs via `--data rows.db --data-table/--data-query`
  (node:sqlite; clear error where unavailable).
- **Desktop runner options** exposed for the settings UI: parallel
  `startMany` with concurrency, retry with flaky marking,
  screenshot-on-every-step, and embedded-runner video from captured
  frames assembled with ffmpeg (frames kept + warning when ffmpeg is
  missing; video is never faked). For packaged builds, bundle ffmpeg
  or accept the frames-only fallback.
