# @orgsaathi/mcp-server

Model Context Protocol (MCP) server for OrgSaathi: lets an MCP client
(an AI assistant or IDE) inspect a project, validate tests, see the
step palette, run a test through the CLI, and read the last run
report. Transport is stdio with newline-delimited JSON-RPC 2.0; no
extra runtime dependency.

## Tools

| Tool | What it does |
|---|---|
| `list_tests` | Every `*.testcase.json` in the project: path, name, step count, validation status/errors |
| `validate_test` | Validate one test by project-relative `path`, or inline JSON `content` |
| `run_test` | Run a test through the OrgSaathi CLI (`dryRun: true` only prints the plain-English steps) |
| `list_palette_steps` | Step palette catalogue, optionally filtered by `category` (Control, UI, Salesforce, Data, Assert, Utility) |
| `get_last_run_report` | Most recent report in the project (`reports/` or `*report*.json/html`), parsed when JSON |

File access is confined to the project directory: a tool argument
pointing outside it is refused. Real runs use the Salesforce
environment variables of the server process (the same ones the CLI
uses); nothing is stored by the server.

## Run it

```bash
npm run build --workspace=@orgsaathi/mcp-server
node packages/mcp-server/dist/main.js --project /path/to/your/project
# or: ORGSAATHI_PROJECT_DIR=/path/to/your/project orgsaathi-mcp
```

`run_test` needs the CLI built (`npm run build
--workspace=@orgsaathi/cli`) or `ORGSAATHI_CLI_PATH` pointing at its
entry file; without it the tool explains exactly that instead of
failing obscurely.

## Client configuration example

Generic MCP client configuration (adjust paths to your checkout):

```json
{
  "mcpServers": {
    "orgsaathi": {
      "command": "node",
      "args": [
        "/path/to/QASathi/packages/mcp-server/dist/main.js",
        "--project",
        "/path/to/your/orgsaathi-project"
      ],
      "env": {
        "ORGSAATHI_INSTANCE_URL": "https://your-org.my.salesforce.com"
      }
    }
  }
}
```

Pass Salesforce credentials through your client's secret/env
mechanism, never by committing them in a config file. For
validation, palette, and dry-run use, no credentials are needed at
all.

## Proof

`test/live-client.test.ts` spawns the real server process and talks
to it as an MCP client does — newline-delimited JSON-RPC 2.0 over
stdio: `initialize`, `notifications/initialized`, `ping`,
`tools/list`, and `tools/call` (`list_tests`, `validate_test`,
`list_palette_steps`, plus unknown-tool and unknown-method errors).
No MCP SDK is bundled with this repo, so the test client is a minimal
JSON-RPC client; the wire protocol exercised is the real one. A
third-party MCP host (editor/assistant) has not been run against it
from this repo.
