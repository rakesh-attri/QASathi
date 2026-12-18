# OrgSaathi FAQ

**Is OrgSaathi really free?**
Yes. The full tool — Studio, Step Builder, Runner, Test Management,
AI Authoring, and CLI — is open source under the MIT licence. No
licence fees, trials, or seat counting. Optional hosted services may
come later; the core tool will not be locked.

**Does OrgSaathi ask for my Salesforce password?**
Never. Sign-in uses OAuth 2.0 with PKCE in your system browser, so
your password, MFA, and SSO stay between you and Salesforce. There is
no username/password/security-token form anywhere in the app.

**Do I need to install anything in my Salesforce org?**
Only the External Client App used for OAuth sign-in
([oauth-setup.md](oauth-setup.md)). Test Management lives inside
OrgSaathi, not in your org.

**Do I need a browser extension to record tests?**
No. The browser is embedded in the app. Right-click a field, get a
pre-filled step, press Add & Do.

**How do tests survive Salesforce releases and layout changes?**
Steps store the object and field API name resolved from org metadata.
Accessible label is the fallback; DOM structure is the last resort,
and any fallback is visible in the step.

**Where are my tests stored?**
As JSON files in your project folder, one file per test case,
diff-friendly in Git. Secrets are never stored in test files; the
validator rejects secret-looking keys.

**Which orgs should I test against?**
Sandboxes and developer orgs. Never run test suites against
production data. Production connections are opt-in and labelled.

**Can I run tests in CI?**
Yes, with the `orgsaathi` CLI. See the CI section of the
[user guide](user-guide.md). Exit codes are 0 pass, 1 fail, 2 usage.

**Does AI Authoring need a subscription?**
No. Bring your own LLM API key. The key is held in memory only and
never saved or logged. Generated steps are validated against your
org metadata; unknown fields are flagged, not invented.

**Which platforms are supported?**
Windows 10/11 x64 is the primary target, with an NSIS installer.
Linux builds exist for development and CI; macOS is configured but
not yet a release target.

**How is this different from quote-only tools?**
Self-serve download, published source, metadata-first capture without
an extension, readable failures with screenshots and video, and
OAuth-first sign-in. See [plan.md](plan.md) for the full positioning.
