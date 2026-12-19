# Running OrgSaathi tests in CI

Copy-ready pipelines for the four common CI systems live next to this
file:

| System | File | Copy it to |
| --- | --- | --- |
| GitHub Actions | [`github-actions.yml`](github-actions.yml) | `.github/workflows/orgsaathi.yml` |
| Jenkins | [`jenkins/Jenkinsfile`](jenkins/Jenkinsfile) | `Jenkinsfile` in your repo root |
| GitLab CI | [`gitlab/.gitlab-ci.yml`](gitlab/.gitlab-ci.yml) | `.gitlab-ci.yml` in your repo root |
| Azure DevOps | [`azure/azure-pipelines.yml`](azure/azure-pipelines.yml) | `azure-pipelines.yml` in your repo root |

Each example does the same thing:

1. Checks out your repo (test cases in `tests/*.testcase.json` — adjust
   the glob to your layout) and OrgSaathi itself, then builds the CLI.
   If you already install OrgSaathi another way, delete those steps and
   set `ORGSAATHI_CLI=orgsaathi`.
2. Installs the Playwright Chromium browser the CLI drives.
3. Writes the JWT private key from the CI secret store to a temporary
   file with `0600` permissions.
4. Generates tagged test data (`data generate`), runs every test case
   with JUnit + HTML reports and failure screenshots, then cleans the
   generated data up (`data cleanup`) even when tests fail.
5. Publishes the JUnit XML to the CI test-results view and uploads the
   HTML report, screenshots, and videos as build artifacts.

## Salesforce authentication: JWT bearer (recommended for CI)

CI should not hold a password or a long-lived access token. Use the
OAuth 2.0 JWT bearer flow: a connected app trusts an RSA certificate,
and OrgSaathi signs a short-lived assertion with the matching private
key to get an access token for one pre-authorized user.

One-time Salesforce setup:

1. Generate an RSA key pair and a self-signed certificate, for example:
   `openssl req -x509 -newkey rsa:2048 -keyout orgsaathi-ci.key -out orgsaathi-ci.crt -days 365 -nodes -subj "/CN=OrgSaathi CI"`
2. In Salesforce Setup, create a **Connected App** (or External Client
   App) with OAuth enabled, **Use digital signatures** checked, and
   upload `orgsaathi-ci.crt`. Enable the `api` scope (and
   `refresh_token` is *not* needed for JWT bearer).
3. Set **Permitted Users** to "Admin approved users are pre-authorized"
   and add the profile or permission set of the CI user.
4. Note the app's **Consumer Key**.

Then store these CI secrets (names are the same in every example):

| Secret | Value |
| --- | --- |
| `ORGSAATHI_JWT_CLIENT_ID` | Connected app consumer key |
| `ORGSAATHI_JWT_USERNAME` | Username of the pre-authorized CI user |
| `ORGSAATHI_JWT_PRIVATE_KEY` | Contents of `orgsaathi-ci.key` (the PEM private key). The examples write it to a file and point `ORGSAATHI_JWT_PRIVATE_KEY_PATH` at that file. |
| `ORGSAATHI_LOGIN_URL` | Optional. `https://test.salesforce.com` for sandboxes, or your My Domain URL. Defaults to production login. |

Keep the private key only in the CI secret store — never commit it.
Rotate it by uploading a new certificate to the connected app and
updating the secret.

### Alternative: access token

For a quick trial you can skip JWT and pass
`ORGSAATHI_INSTANCE_URL` + `ORGSAATHI_ACCESS_TOKEN` with
`--auth token` (the default). Access tokens expire, so this is not
suitable for scheduled pipelines.

## Exit codes

The CLI is designed for pipelines:

| Code | Meaning |
| --- | --- |
| `0` | Success — every test passed. |
| `1` | A test failed, a test file was invalid, or a data/file problem occurred. |
| `2` | Usage or configuration error — bad flags, missing environment variables, or rejected auth settings. Error messages name the missing variables, never their values. |

## Reports and artifacts

- **JUnit XML** — `--report junit=<file>` (also `--report junit` for
  `orgsaathi-results.xml`, or `--junit <file>`). One test suite per
  test case, one test case per step, so CI points at the exact step
  that failed. GitHub Actions needs a test-reporter action to display
  it; Jenkins (`junit` step), GitLab (`artifacts:reports:junit`), and
  Azure (`PublishTestResults@2`) read it natively.
- **HTML report** — `--report report.html`, self-contained, with the
  run video embedded when `--video <dir>` is used.
- **Screenshots** — failure screenshots land in
  `orgsaathi-screenshots/` by default (`--screenshots <dir>` to change).
- **Video** — `--video <dir>` records a WebM of the run.

Upload all of these as artifacts on failure (the examples do), so a
red build is debuggable without re-running it.

## Test data

`orgsaathi data generate --object Lead --count 50 --tag <tag> --seed 42`
creates realistic records in bulk batches. The seed makes the data
deterministic; the tag is written into every record's Description so
`orgsaathi data cleanup --tag <tag>` deletes exactly what was created.
Use a per-build tag (the examples use the CI build id). Both commands
support `--dry-run`; generate's dry run needs no org connection and
prints a sample record.

Data-driven runs accept CSV, Excel (`.xlsx`), and SQLite
(`--data rows.db --data-table leads` or
`--data-query "SELECT ... FROM leads"`) row sources.

## Validating these examples locally

```bash
node docs/ci/validate-examples.mjs
```

This parses the three YAML examples, structurally checks all four
files (jobs/stages, JUnit publishing, cleanup-on-failure; the
Jenkinsfile gets brace/structure checks only — there is no
Groovy/Jenkins runtime in this repo), verifies every OrgSaathi
command uses a real subcommand and known flags, and runs each
example's command form locally in dry-run mode
(`data generate` / `run` / `data cleanup` with `--dry-run`, no org
touched) when the CLI is built.

Honest proof level: the examples are validated locally as above;
they have **not** been executed on real GitHub/GitLab/Jenkins/Azure
runners from this repo. The first real run on each system — with
your secrets and org — is the remaining proof, and the dry-run step
in the validator is the closest local equivalent.
