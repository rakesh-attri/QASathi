# @orgsaathi/ai-agent-testing

Conversation tests for Salesforce AI agents. A test is a JSON file of
user turns with expectations (contains / notContains / intent /
regex / latency), variable capture from replies, and `{Variable}`
references in later turns.

```json
{
  "formatVersion": 1,
  "name": "Order status conversation",
  "turns": [
    { "user": "Where is my order?",
      "expect": { "contains": ["shipped"], "intent": "order_status",
                  "intentKeywords": ["order", "shipped", "tracking"] },
      "capture": { "OrderId": "order (ORD-\\d+)" } },
    { "user": "Can I return order {OrderId}?",
      "expect": { "contains": ["return"] } }
  ]
}
```

Intent is checked, in order, from the agent's reported intent, an
injected classifier, or deterministic keyword scoring.
`SalesforceAgentClient` runs the same test against a live agent
session; endpoint templates are overridable as the Agent API evolves.
