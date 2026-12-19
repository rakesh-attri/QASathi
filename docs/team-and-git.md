# Teams and Git: Sharing an OrgSaathi Project

OrgSaathi is local-first: a project is a folder of JSON test files
plus the in-app Test Management state. Teams share that folder with
git — no server, no accounts to provision, and every change is
reviewable in a pull request. This guide covers roles, the audit
log, branching, and handling merge conflicts in JSON tests.

## Roles and permissions

Test Management enforces three roles on every mutation when the host
supplies an actor (desktop profile or CLI flags). With no actor, the
app behaves as the single local user (admin), so solo use is
unchanged.

| Capability | Viewer | Editor | Admin |
|---|---|---|---|
| Read plans, cycles, defects, dashboard, audit log | ✅ | ✅ | ✅ |
| Create/edit plans, suites, cycles, items, runs, defects, schedules | — | ✅ | ✅ |
| Link defects to external trackers (e.g. Jira) | — | ✅ | ✅ |
| Add members, change roles, remove members | — | — | ✅ |

Rules that protect the team from locking itself out:

- The last admin cannot be demoted or removed; promote someone else
  first.
- A denied mutation changes nothing and says who was denied and why
  ("Vi Viewer (role: viewer) cannot create test plans. Viewers are
  read-only; ask an editor or admin to make this change.").

Roles are a guardrail inside the app, not a security boundary: anyone
with write access to the git repository can edit the files directly.
Use repository permissions (who can push/merge) as the real boundary,
and roles to prevent accidents inside the app.

## Audit log

Every mutation appends an immutable entry to the Test Management
state: who (id, name, role), when, the action (`plan.created`,
`cycle.completed`, `defect.statusChanged`, `run.recorded`,
`member.roleChanged`, …), the entity, and a human-readable detail.
The log is persisted with the state and is queryable by actor,
action, entity, and time range. Because it lives in the shared state
file, `git blame` plus the audit log together answer "who changed
this, and when" even across machines.

The log is append-only by design — entries are never edited or
deleted by the app. It will grow; archive old state files with the
release they belong to rather than truncating history.

## What to commit

Commit:

- `*.testcase.json` test files (one test per file — see conflicts).
- The Test Management state file (plans, cycles, defects, members,
  audit log), if the team shares plans and results.
- Project configuration that contains **no secrets**: connection
  names, environment names, schedules.

Never commit:

- Salesforce credentials, access tokens, Jira API tokens, webhook
  secrets, or LLM API keys. OrgSaathi never stores these in test
  files (the validator rejects secret-shaped keys); keep them in
  environment variables or your OS credential store.
- Run artifacts that are large or machine-specific: videos,
  screenshots, `release/`, `node_modules/`. Commit a run report only
  when it is evidence for a specific review.

## Branching model

A lightweight model that fits test authoring:

- `main` — always-valid tests. Protected: pull request + one review,
  and CI validation (`orgsaathi validate` on changed test files, or
  the full suite) must pass.
- `test/<name>` — authoring or repairing one test or suite, e.g.
  `test/lead-conversion`. Short-lived; merge when the test passes
  against a sandbox.
- `cycle/<name>` — optional, for a release cycle where results and
  defects are being recorded by several people; merge back when the
  cycle completes so `main` carries the final state.

Keep branches short. Test files are small; the longer a branch lives,
the more likely two people edit the same plan or cycle.

## Merge conflicts in JSON tests

One test per file keeps most conflicts away. When they happen:

1. **Different steps edited** — git usually merges cleanly. Re-run
   validation and a dry run before merging; a clean textual merge can
   still be a broken test (e.g. a variable renamed in one branch).
2. **Same step edited** — pick the version that matches the current
   org metadata, then re-apply the other change by hand in Step
   Builder. Never keep both copies of a step with the same `id`;
   duplicate ids break reporting and self-healing.
3. **Step ids** — ids are stable identity. When resolving, keep the
   id of the step that already has run history; give genuinely new
   steps new ids.
4. **Test Management state file** — this is the conflict-prone file
   because plans/cycles/audit share one JSON document. Prefer
   recording results on a `cycle/<name>` branch with one person
   merging, and resolve state conflicts by taking the side with the
   newer `updatedAt` per entity, then unioning the audit log entries
   (they are append-only, so union is always safe). After resolving,
   open the project and check the dashboard totals look sane before
   pushing.
5. **Formatting** — keep test files pretty-printed with 2-space
   indent (the app writes them that way). Reformatting a whole file
   in an unrelated change creates unreviewable diffs.

## CODEOWNERS example

Route reviews to the people who own each area. Place this in
`.github/CODEOWNERS` in the **project** repository (not the
OrgSaathi repo) and adjust handles:

```gitignore
# Default: QA lead reviews everything
*                       @your-org/qa-leads

# Test areas
/tests/leads/           @your-org/sales-qa
/tests/accounts/        @your-org/sales-qa @your-org/crm-admins
/tests/billing/         @your-org/billing-qa

# Shared plans, cycles, defects, audit log: leads only
/test-management.json   @your-org/qa-leads

# Connection/environment configuration (no secrets in here)
/orgsaathi.config.json  @your-org/crm-admins
```

Pair CODEOWNERS with branch protection on `main` (require review
from code owners + passing validation) and the role model above:
repository rules decide who *can* merge, app roles decide who *does*
what day to day, and the audit log records it.
