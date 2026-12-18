# OrgSaathi CLI

Command line for OrgSaathi test files, built for CI pipelines.

## Commands

```bash
# Validate a test case file (readable errors, exit code 1 when invalid)
orgsaathi validate path/to/test.testcase.json

# Preview a test as a plain-English step list without running it
orgsaathi run path/to/test.testcase.json --dry-run
```

Exit codes: `0` success, `1` validation or file problem, `2` usage error.

Full test execution from the CLI arrives with the Runner phase; `--dry-run`
is the supported preview until then.
