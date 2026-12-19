# OrgSaathi CLI

Command line for OrgSaathi test files, built for CI pipelines.
Copy-ready pipeline examples (GitHub Actions, Jenkins, GitLab CI,
Azure DevOps) and the Salesforce JWT setup guide live in
[`docs/ci/`](../../docs/ci/README.md).

## Commands

```bash
# Validate a test case file (readable errors, exit code 1 when invalid)
orgsaathi validate path/to/test.testcase.json

# Preview a test as a plain-English step list without running it
orgsaathi run path/to/test.testcase.json --dry-run

# Run a test (HTML report, failure screenshots, run video)
orgsaathi run path/to/test.testcase.json --report report.html --video videos/

# CI run: JWT bearer auth, JUnit XML + HTML reports from one run
orgsaathi run path/to/test.testcase.json --auth jwt \
  --junit reports/results.xml --report reports/report.html

# Data-driven run: CSV, Excel, or SQLite rows
orgsaathi run path/to/test.testcase.json --data rows.csv
orgsaathi run path/to/test.testcase.json --data rows.db --data-table leads
orgsaathi run path/to/test.testcase.json --data rows.db \
  --data-query "SELECT LastName, Company FROM leads"

# Generate and clean up tagged test data (Lead/Account/Contact/Case)
orgsaathi data generate --object Lead --count 50 --tag ci-1234 --seed 42 --auth jwt
orgsaathi data cleanup --tag ci-1234 --auth jwt
orgsaathi data generate --object Lead --count 50 --tag ci-1234 --dry-run

# Test Management cycles and dashboard export over a JSON state file
orgsaathi cycle due --state tm.json
orgsaathi cycle run --state tm.json --cycle <id> --project . --auth jwt
orgsaathi dashboard export --state tm.json --out dashboard.csv
```

## Salesforce auth

Credentials come from the environment and are never printed.

- `--auth token` (default): `ORGSAATHI_INSTANCE_URL` +
  `ORGSAATHI_ACCESS_TOKEN`.
- `--auth jwt` (recommended for CI): OAuth JWT bearer flow with
  `ORGSAATHI_JWT_CLIENT_ID`, `ORGSAATHI_JWT_USERNAME`, and
  `ORGSAATHI_JWT_PRIVATE_KEY_PATH` (path to the PEM private key file),
  plus optional `ORGSAATHI_LOGIN_URL` for sandboxes/My Domain.
  Missing variables are reported by name, never by value.

## Reports

- `--report report.html` — self-contained HTML report (embeds the run
  video when `--video <dir>` is used).
- `--report junit`, `--report junit=<file>`, or `--junit <file>` —
  JUnit XML for CI test-results views. `--junit` together with
  `--report <file>.html` writes both from one run.

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Success — every test passed. |
| `1` | A test failed, a test file was invalid, or a data/file problem occurred. |
| `2` | Usage or configuration error — bad flags, missing environment variables, or rejected auth settings. |

## Linked tests, SQLite steps, and API steps

- A test file may name a `setupTest` and a `teardownTest` (test name
  or file, resolved next to the main test file; `Seed` finds
  `Seed.testcase.json`). Setup runs first and shares variables with
  the main test; if setup fails the main steps are skipped and
  teardown still runs. Teardown always runs last, even on failure.
  Setup/teardown/Call Test cycles are reported with the full chain.
- A test may declare `callable` inputs (with optional defaults;
  inputs without a default are required) and outputs for Call Test
  steps. Unknown or missing inputs fail with the declared names.
- `data.readSqlite` steps read a table or a single read-only SELECT
  from a local SQLite file into a list variable. `data.databaseQuery`
  is SQLite-only: its `connection` is the path to a `.db` / `.sqlite`
  file, and other databases fail with a clear error. Relative paths
  resolve next to the test file.
- API steps run against the connected org: composite requests,
  Tooling queries, SOSL search (`FIND {{Acme}} ...` — double braces
  are literal), org limits, metadata deployment checks, and
  `salesforce.apex` static method calls (no parameters = no-argument
  method; parameters are passed as one `Map<String, String>`).
  API steps inside setup/teardown/called tests also trigger the
  Salesforce auth requirement.
