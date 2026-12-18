# Example: Data-Driven Lead Creation

One test, many rows. Each CSV row supplies `{LastName}`, `{Company}`,
`{Email}`, and `{Status}`; the test creates the Lead, asserts its
Status by SOQL, and deletes it.

```bash
orgsaathi validate examples/data-driven-leads/data-driven-leads.testcase.json
orgsaathi run examples/data-driven-leads/data-driven-leads.testcase.json --data examples/data-driven-leads/leads.csv --report report.html
```
