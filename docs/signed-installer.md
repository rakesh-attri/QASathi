# Signed Installer and Auto-Update

How OrgSaathi gets a signed Windows installer, a Linux AppImage, and
working auto-update through GitHub Releases. This complements the
release guide; the packaging configuration itself lives in the
`build` field of `apps/desktop/package.json` (owned by the desktop
app) — this document records the reviewed configuration, the exact
environment variables signing needs, and the CI workflow that ties
it together.

## Reviewed electron-builder configuration

Current `build` config in `apps/desktop/package.json`, reviewed for
release readiness:

| Setting | Value | Verdict |
|---|---|---|
| `appId` | `com.orgsaathi.app` | Good; stable identity for updater + shortcuts |
| `productName` | `OrgSaathi` | Good |
| `asar` | `true` | Good; Chromium must stay outside asar (see release guide) |
| `directories.output` | `release` | Good; gitignored |
| `files` | `dist/**`, `dist-electron/**`, `mock/**`, `package.json` | Good; no source or test files shipped |
| `win.target` | NSIS x64 | Good; primary target |
| `win.icon` | `build/icon.ico` | Good; multi-size icon present |
| `nsis.oneClick` | `false` (assisted) | Good for enterprise users who choose install dir |
| `nsis.perMachine` | `false` (per-user) | Good; no admin prompt, auto-update can install silently |
| `nsis.artifactName` | `OrgSaathi-Setup-${version}.${ext}` | Good; versioned, predictable download name |
| `linux.target` | AppImage | Good for dev/CI verification |
| `mac.target` | DMG | Configured only; not a release target yet |
| `publish` | GitHub `rakesh-attri/QASathi`, `releaseType: release` | Good; baked into `app-update.yml` at packaging time |

Gaps to close in the desktop package before a public signed launch
(documented here because that file is desktop-owned):

1. **`win.signAndEditExecutable`** — leave at the default (`true`) so
   both the app executable and the NSIS installer are signed. Do not
   set it to `false`; an unsigned inner exe still triggers SmartScreen.
2. **Publisher name** — once a certificate exists, set
   `win.publisherName` to the certificate subject exactly, so
   electron-updater can verify downloaded updates are from the same
   publisher. Mismatch here silently breaks auto-update.
3. **Timestamp server** — electron-builder timestamps by default
   (RFC 3161). Keep it; signatures must outlive the certificate.
4. **Chromium bundling** — `extraResources` entry for the Playwright
   Chromium build, per the release guide, is not in the config yet.
   Without it the first run needs a browser download or a system
   Chrome/Edge channel.
5. **Version source** — the updater compares against
   `apps/desktop/package.json` `version`. Tag, package version, and
   release name must agree (`v0.2.0` tag ↔ `"version": "0.2.0"`).

## Certificate environment variables

electron-builder reads signing credentials from the environment.
Never commit a certificate or password; in CI they are repository
secrets.

| Variable | Meaning |
|---|---|
| `CSC_LINK` | Path, URL, or base64 of the code-signing certificate (`.pfx` / `.p12`) |
| `CSC_KEY_PASSWORD` | Password for that certificate |
| `WIN_CSC_LINK` | Windows-specific override of `CSC_LINK` (takes precedence on Windows) |
| `WIN_CSC_KEY_PASSWORD` | Windows-specific override of `CSC_KEY_PASSWORD` |
| `CSC_IDENTITY_AUTO_DISCOVERY` | Set `false` to stop electron-builder hunting the local keychain/store (useful on CI for unsigned dry runs) |
| `GH_TOKEN` | Only needed for `electron-builder --publish`; the workflow below publishes with the built-in `GITHUB_TOKEN` instead |

Certificate choice: an **EV** certificate gives immediate SmartScreen
reputation; an **OV** certificate builds reputation over downloads
and early users see a warning. Either works with the variables
above. Azure Trusted Signing is the cheaper modern alternative and
integrates via electron-builder's `win.azureSignOptions`; adopting
it is a desktop-config change, not a workflow change.

Local signed build (Windows):

```powershell
$env:CSC_LINK = "C:\secure\orgsaathi-codesign.pfx"
$env:CSC_KEY_PASSWORD = "<from your password manager>"
cd apps\desktop
npm run dist:win
```

Verify afterwards:

```powershell
signtool verify /pa release\OrgSaathi-Setup-<version>.exe
# or: Get-AuthenticodeSignature release\*.exe
```

## Auto-update via GitHub Releases

Already wired in the desktop app (`update-service`): packaged builds
only, `electron-updater` against GitHub Releases, background download,
install on quit, `ORGSAATHI_UPDATE_CHANNEL=beta` opts into
prereleases, `ORGSAATHI_DISABLE_UPDATES=1` disables checks.

For an update to be discoverable, each GitHub Release must contain,
next to the installer:

- `latest.yml` (Windows) and `latest-linux.yml` (Linux) — the
  electron-builder update metadata with version, file name, and hash;
- the `.blockmap` file for differential Windows downloads.

Publishing only the `.exe` is the classic silent failure: installed
apps never see the new version. The workflow uploads all of these.

## CI release workflow

`.github/workflows/release.yml`:

- Triggers on `v*` tags (and manually via workflow_dispatch, with an
  explicit publish opt-in).
- `test` job: install, typecheck, full workspace test suite.
- `build-windows` (Windows runner): builds the app, packages NSIS.
  Signing steps are **gated on secrets presence**: with
  `CSC_LINK`/`CSC_KEY_PASSWORD` set the installer is signed and the
  signature verified (`Get-AuthenticodeSignature` must be `Valid`);
  without them the build still succeeds unsigned and emits a loud
  warning plus a job-summary note, so a missing secret never looks
  like a signed release.
- `build-linux` (Ubuntu runner): AppImage + `latest-linux.yml`.
- `publish`: downloads both artifact sets and creates the GitHub
  Release with installers and update metadata together.

### Scope blocker for pushing the workflow

Pushing files under `.github/workflows/` requires a GitHub token
with the **`workflow` scope**; the current authorization does not
include it. The workflow file is written and reviewed in the working
tree but cannot be pushed until that scope is granted. Once granted,
commit `.github/workflows/release.yml` as-is; no other change is
needed. The same applies to the CI workflow draft mentioned in the
release guide.
