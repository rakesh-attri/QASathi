# Getting Started

## For users

1. Download the Windows installer (`OrgSaathi-Setup-<version>.exe`)
   from GitHub Releases when a release is published, and run it. The
   installer is per-user; no admin rights needed.
2. Create the External Client App in your sandbox or developer org:
   [oauth-setup.md](oauth-setup.md).
3. Open OrgSaathi, go to **Connections**, paste the Consumer Key,
   and connect. Metadata fetches automatically.
4. Create a test, launch **Step Builder**, right-click fields to
   capture steps, and press Add & Do.
5. Press **Run** and read the report in **Executions**.

The full walkthrough is in the [user guide](user-guide.md). Common
problems are covered in [troubleshooting.md](troubleshooting.md) and
the [FAQ](faq.md).

## For developers (build from source)

Prerequisites: Node.js 20+ and npm. Windows 10/11 for the desktop
app target; development also works on Linux.

```bash
git clone https://github.com/rakesh-attri/QASathi.git
cd QASathi
npm install
npx playwright install chromium
npm run build
npm test
```

Run the desktop app from `apps/desktop/` after building, or use the
CLI directly:

```bash
node apps/cli/dist/src/cli.js validate examples/account-crud/account-crud.testcase.json
node apps/cli/dist/src/cli.js run examples/lead-conversion/lead-conversion.testcase.json --dry-run
```

Never test against production data. Use a sandbox or developer org.

## More documentation

- [User guide](user-guide.md) — connect, record, run, reports,
  Test Management, AI Authoring, CLI, CI
- [OAuth setup](oauth-setup.md) — External Client App, step by step
- [Architecture](architecture.md) — how the app is put together
- [Roadmap](roadmap.md) — phases and acceptance criteria
- [Release guide](release.md) — packaging, signing, auto-update
- [Examples](../examples/) — validated example projects
