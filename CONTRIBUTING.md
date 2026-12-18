# Contributing to OrgSaathi

Thank you for helping build a free, open-source Salesforce test
automation tool. Contributions of every size are welcome: bug reports,
docs, step types, cloud coverage, translations, and code.

## Ground rules

- **English everywhere** — code, comments, docs, issues, and commits.
  OrgSaathi is built for an international community.
- **Original work only.** Do not copy code, copy, icons, screenshots, or
  module names from any commercial product. Layout patterns that are
  industry-standard are fine; branding and text must be our own.
- **Never commit secrets.** No Salesforce passwords, tokens, session IDs,
  or org credentials in code, tests, issues, or screenshots. OrgSaathi
  uses OAuth only.
- Be kind. See [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## Ways to contribute

1. **Try the roadmap** — pick an open issue labelled `good first issue`.
2. **Add a step type** — the palette is designed to grow; propose new
   steps in an issue first so the step format stays consistent.
3. **Improve docs** — clarity fixes are real contributions.
4. **Report field-identification failures** — if capture misidentifies a
   field in your org, a sanitised report (object, field type, page type)
   helps more than anything. Never include real customer data.

## Development setup

The application scaffold lands with the P0 spike. Until then, this
repository holds the plan, architecture, and design documents under
`docs/`. Setup instructions will be added to
[docs/getting-started.md](docs/getting-started.md) as the code arrives.

## Pull requests

- One logical change per pull request.
- Describe what changed and how you verified it. Screenshots or a short
  video for UI changes, please.
- Update docs in the same pull request when behaviour changes.
- By contributing, you agree your work is licensed under the MIT licence.
