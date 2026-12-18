# OrgSaathi Troubleshooting

## `redirect_uri_mismatch` when connecting

Salesforce matches the redirect URI against the External Client App
Callback URL values exactly, including trailing slashes. Make sure
all three lines are present, one per line:

```text
https://localhost:1717/callback
https://localhost
http://localhost:1717/callback
```

The desktop app's loopback listener uses
`http://localhost:1717/callback`; missing that line is the most
common cause. After editing the app, allow up to 30 minutes for the
change to propagate. Full setup: [oauth-setup.md](oauth-setup.md).

## `invalid_client_id` right after creating the app

A new External Client App can take up to 15 minutes to become ready
for authentication. Wait and retry. Also confirm you copied the
Consumer Key, not the Consumer Secret.

## `OAUTH_APPROVAL_ERROR_GENERIC` on approval

Check that Permitted Users is "Admin approved users are
pre-authorized", your profile or a permission set containing your
user is assigned, IP Relaxation is "Relax IP restrictions", and the
selected scopes are identity, api, and refresh_token. Also confirm
Device Flow is off and Authorization Code and Credentials Flow is on;
enabling device flow disables the other flows for that app.

## Metadata looks stale or a new field is missing

Open **Explorer** and click **Refresh Metadata**. Metadata is fetched
automatically on connect and cached per connection; the cache is
reused on restart and re-fetched when older than 24 hours. The status
bar shows fetch progress and object/field counts. If capture falls
back to bundled metadata, the draft panel says so — connect and let
the fetch finish, then capture again.

## A field is not identified, or the wrong field is suggested

OrgSaathi never guesses silently: ambiguity returns candidates in the
draft step. Check the page context (object and screen) in the draft
panel, refresh metadata, and confirm the field label in your org.
Labels that include the object name, such as "Lead Status" for
`Lead.Status`, are handled automatically.

## Chromium is missing for test runs

The Runner uses Playwright's Chromium. From source, install it once:

```bash
npx playwright install chromium
```

In CI, add the same step before running tests. The packaged Windows
installer bundles the browser strategy described in
[release.md](release.md). Video recording additionally needs the
Playwright ffmpeg component (`npx playwright install ffmpeg`); if it
is missing, the run continues without video and warns clearly.

## CLI run says environment variables are missing

Real CLI runs need `ORGSAATHI_INSTANCE_URL` and
`ORGSAATHI_ACCESS_TOKEN`. Tokens are read from the environment only
and never printed. Use `--dry-run` to preview steps without an org.

## A test fails with a plain-language explanation

Read the explanation first: it states what was expected, what was
found, and where execution stopped, with a screenshot. Common causes
are missing required fields, picklist values that do not exist in the
org, and variables referenced before an earlier step produced them
(the error names the missing variable).
