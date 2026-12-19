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

## Proof against a mock Agent API

`startMockAgentServer(handler)` starts a real HTTP server speaking
the session/message/end shapes `SalesforceAgentClient` expects, so a
conversation test exercises the actual client, auth header, and JSON
parsing with no org or credentials:

```ts
const mock = await startMockAgentServer((message) =>
  message.includes('order')
    ? { text: 'Your order ORD-123 has shipped.', intent: 'order_status' }
    : 'I did not understand.');
const client = new SalesforceAgentClient({
  instanceUrl: mock.url, agentId: 'mock-agent',
  getAccessToken: () => 'proof-token',
});
const report = await runConversationTest(conversation, client);
await mock.close();
```

The test suite uses it for both a passing conversation (contains,
intent, capture, `{Variable}` interpolation) and a failing one
(assertion details in the report).
