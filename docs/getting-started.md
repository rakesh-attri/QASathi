# Getting Started

OrgSaathi is in early development and has no public release yet. This
page will grow with the code.

## For users

When the first release lands, you will be able to:

1. Download the Windows installer from GitHub Releases.
2. Connect a Salesforce sandbox or developer org with OAuth.
3. Create a test, right-click fields in the embedded browser to capture
   steps, and press Add & Do.
4. Run the test and read the report — every step with its status and
   screenshot.

## For developers

The application scaffold arrives with the P0 spike (Electron + React +
TypeScript). Planned prerequisites:

- Windows 10/11 for the desktop app; the CLI runner will also target
  Linux for CI.
- Node.js LTS and npm.
- A Salesforce developer org or sandbox for capture/runner testing.
  Never test against production data.

Build and run instructions will be added here as soon as the scaffold
is committed. Until then, the design and roadmap documents in this
folder are the source of truth:

- [Architecture](architecture.md)
- [Roadmap](roadmap.md)
- [Design](design.md)
- [Final Plan](plan.md)
