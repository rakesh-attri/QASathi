# Example: Create and Convert Lead

Creates a Lead through the UI, asserts it is not converted, converts it
with the `salesforce.convertLead` step, then asserts `IsConverted = true`
by SOQL. Converted Account, Contact, and Opportunity IDs land in
`{AccountId}`, `{ContactId}`, and `{OpportunityId}`.

```bash
orgsaathi validate examples/lead-conversion/lead-conversion.testcase.json
orgsaathi run examples/lead-conversion/lead-conversion.testcase.json --dry-run
```

Run it for real against a sandbox or developer org only. Clean up the
converted records afterwards if your org should stay tidy.
