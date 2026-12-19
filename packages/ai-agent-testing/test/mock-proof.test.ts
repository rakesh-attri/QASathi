import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SalesforceAgentClient,
  conversationReportToText,
  runConversationTest,
  startMockAgentServer,
  type ConversationTest,
} from '../src/index.js';

const conversation: ConversationTest = {
  formatVersion: 1,
  name: 'Order status conversation',
  agent: 'mock-agent',
  turns: [
    {
      user: 'Where is my order?',
      expect: { contains: ['shipped'], intent: 'order_status' },
      capture: { OrderId: 'order (ORD-\\d+)' },
    },
    {
      user: 'Can I return order {OrderId}?',
      expect: { contains: ['return'], notContains: ['cannot'] },
    },
  ],
};

test('conversation proof against the mock Agent API server (pass)', async () => {
  const mock = await startMockAgentServer((message) => {
    if (message.includes('Where is my order')) {
      return { text: 'Your order ORD-123 has shipped and arrives Friday.', intent: 'order_status' };
    }
    if (message.includes('ORD-123')) {
      return { text: 'Yes, you can return order ORD-123 within 30 days.' };
    }
    return { text: 'I did not understand.' };
  });
  try {
    const client = new SalesforceAgentClient({
      instanceUrl: mock.url,
      agentId: 'mock-agent',
      getAccessToken: () => 'proof-token-not-real',
    });
    const report = await runConversationTest(conversation, client);
    assert.equal(report.status, 'passed', conversationReportToText(report));
    assert.equal(report.summary.passed, 2);
    assert.equal(report.variables.OrderId, 'ORD-123', 'capture fed the next turn');
    // Real HTTP lifecycle: start, two messages, end — all authorized.
    assert.deepEqual(mock.requests.map((r) => r.method), ['POST', 'POST', 'POST', 'DELETE']);
    assert.ok(mock.requests.every((r) => r.authorizationPresent));
    assert.match(mock.requests[0]!.path, /\/agent\/mock-agent\/sessions$/);
  } finally {
    await mock.close();
  }
});

test('conversation proof against the mock Agent API server (assertion failure)', async () => {
  const mock = await startMockAgentServer(() => 'Your order is still being prepared.');
  try {
    const client = new SalesforceAgentClient({
      instanceUrl: mock.url,
      agentId: 'mock-agent',
      getAccessToken: () => 'proof-token-not-real',
    });
    const report = await runConversationTest(conversation, client);
    assert.equal(report.status, 'failed');
    const first = report.turns[0]!;
    assert.equal(first.status, 'failed');
    assert.ok(first.assertions.some((a) => a.kind === 'contains' && !a.passed));
    assert.ok(first.assertions.some((a) => a.kind === 'capture' && !a.passed));
    assert.match(conversationReportToText(report), /FAIL turn 1/);
  } finally {
    await mock.close();
  }
});
