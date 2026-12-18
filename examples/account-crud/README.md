# Example: Account CRUD with Assertions

Creates an Account by API, reads it back with assertions, updates its
Type, verifies by SOQL, deletes it, and asserts it is gone. Shows
variable passing (`{AccountId}`) between steps.

```bash
orgsaathi validate examples/account-crud/account-crud.testcase.json
orgsaathi run examples/account-crud/account-crud.testcase.json --report report.html
```

Safe to run repeatedly: the test deletes the record it creates.
