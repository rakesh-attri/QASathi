import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SalesforceAgentClient,
  conversationReportToText,
  keywordIntentScore,
  runConversationTest,
  validateConversationTest,
} from "../src/index.js";
import type { AgentClient, ConversationTest } from "../src/index.js";

function scriptedClient(replies: string[]): AgentClient {
  let i = 0;
  return {
    async start() {},
    async send() { return { text: replies[Math.min(i++, replies.length - 1)], latencyMs: 12 }; },
    async end() {},
  };
}

const orderTest: ConversationTest = {
  formatVersion: 1,
  name: "Order status conversation",
  variables: { CustomerName: "Rakesh" },
  turns: [
    {
      user: "Hi, I am {CustomerName}. Where is my order?",
      expect: { contains: ["order"], intent: "order_status", intentKeywords: ["order", "shipped", "tracking"] },
      capture: { OrderId: "order (ORD-\\d+)" },
    },
    {
      user: "Thanks. Can I return order {OrderId}?",
      expect: { contains: ["return"], notContains: ["cannot help"], maxLatencyMs: 5000 },
    },
  ],
};

test("conversation passes with contains, keyword intent, capture, and variables", async () => {
  const seen: string[] = [];
  const client: AgentClient = {
    async start() {},
    async send(message: string) {
      seen.push(message);
      return seen.length === 1
        ? { text: "Your order ORD-1234 has shipped; here is the tracking link.", latencyMs: 20 }
        : { text: "Yes, you can return it within 30 days.", latencyMs: 15 };
    },
    async end() {},
  };
  const report = await runConversationTest(orderTest, client);
  assert.equal(report.status, "passed");
  assert.deepEqual(report.summary, { total: 2, passed: 2, failed: 0 });
  assert.equal(report.variables.OrderId, "ORD-1234");
  assert.match(seen[0], /Rakesh/);
  assert.match(seen[1], /ORD-1234/);
  assert.match(conversationReportToText(report), /2\/2 turns passed/);
});

test("failed assertions are reported per turn with readable detail", async () => {
  const report = await runConversationTest(orderTest, scriptedClient([
    "I cannot help with that.",
    "No returns ever.",
  ]));
  assert.equal(report.status, "failed");
  assert.equal(report.summary.failed, 2);
  const details = report.turns.flatMap((t) => t.assertions.filter((a) => !a.passed).map((a) => a.detail));
  assert.ok(details.some((d) => d.includes('should contain "order"')));
  assert.ok(details.some((d) => d.includes("Keyword intent score")));
  assert.ok(details.some((d) => d.includes("Could not capture {OrderId}")));
});

test("injected classifier judges intent; reported intent wins over scoring", async () => {
  const test1: ConversationTest = {
    formatVersion: 1, name: "Intent via classifier",
    turns: [{ user: "hello", expect: { intent: "greeting" } }],
  };
  const judged = await runConversationTest(test1, scriptedClient(["Hey there!"]), {
    classifyIntent: async () => ({ intent: "greeting", confidence: 0.93 }),
  });
  assert.equal(judged.status, "passed");

  const reported: AgentClient = {
    async start() {},
    async send() { return { text: "anything", intent: "billing" }; },
    async end() {},
  };
  const mismatch = await runConversationTest(test1, reported);
  assert.equal(mismatch.status, "failed");
  assert.match(mismatch.turns[0].assertions[0].detail, /reported intent "billing"/);
});

test("validation and keyword scoring helpers", () => {
  assert.deepEqual(validateConversationTest(orderTest), []);
  const problems = validateConversationTest({ formatVersion: 2, name: "", turns: [] });
  assert.ok(problems.length >= 3);
  assert.equal(keywordIntentScore("order shipped", "order_status", ["order", "shipped", "tracking"]), 2 / 3);
  assert.equal(keywordIntentScore("nothing relevant", "order_status"), 0);
});

test("Salesforce Agent API client: session lifecycle with mocked fetch", async () => {
  const calls: Array<{ url: string; method: string; auth: string | null }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), method: init.method ?? "GET", auth: (init.headers as Record<string, string>).Authorization });
    if (String(url).endsWith("/sessions")) {
      return new Response(JSON.stringify({ sessionId: "sess-1" }), { status: 201 });
    }
    if (String(url).endsWith("/messages")) {
      return new Response(JSON.stringify({
        messages: [{ message: "Your order ORD-9 has shipped.", intent: "order_status" }],
      }), { status: 200 });
    }
    return new Response(null, { status: 204 });
  }) as typeof fetch;

  const client = new SalesforceAgentClient({
    instanceUrl: "https://example.my.salesforce.com",
    agentId: "0Xx000000000001",
    getAccessToken: async () => "test-token",
    fetchImpl,
  });
  const report = await runConversationTest(
    {
      formatVersion: 1, name: "Agent API conversation",
      turns: [{ user: "Where is my order?", expect: { contains: ["shipped"], intent: "order_status" } }],
    },
    client,
  );
  assert.equal(report.status, "passed");
  assert.equal(calls.length, 3);
  assert.match(calls[0].url, /\/agent\/0Xx000000000001\/sessions$/);
  assert.match(calls[1].url, /\/sessions\/sess-1\/messages$/);
  assert.equal(calls[2].method, "DELETE");
  assert.ok(calls.every((c) => c.auth === "Bearer test-token"));
});

test("Salesforce Agent API client surfaces HTTP errors readably", async () => {
  const client = new SalesforceAgentClient({
    instanceUrl: "https://example.my.salesforce.com",
    agentId: "0Xx000000000001",
    getAccessToken: async () => "test-token",
    fetchImpl: (async () => new Response(JSON.stringify([{ message: "Agent not found" }]), { status: 404 })) as typeof fetch,
  });
  await assert.rejects(
    () => runConversationTest({ formatVersion: 1, name: "x", turns: [{ user: "hi" }] }, client),
    /Agent API start failed with HTTP 404/,
  );
});
