/**
 * OrgSaathi AI Agent Testing.
 *
 * Conversation tests for Salesforce AI agents: a scripted sequence of
 * user turns, each with expectations on the agent reply. The runner
 * talks to an injected AgentClient, so the same test runs against the
 * Salesforce Agent API client below, a staging endpoint, or a fake.
 */

export interface TurnExpectation {
  /** Reply must contain each of these (case-insensitive). */
  contains?: string[];
  /** Reply must contain none of these (case-insensitive). */
  notContains?: string[];
  /** Expected intent label, checked by classifier or keyword scoring. */
  intent?: string;
  /** Keywords that evidence the intent; used by the built-in scorer. */
  intentKeywords?: string[];
  /** Minimum keyword-score (0..1) when no classifier is injected. Default 0.5. */
  intentThreshold?: number;
  /** Regular expression the reply must match. */
  matches?: string;
  /** Reply must arrive within this many milliseconds. */
  maxLatencyMs?: number;
}

export interface ConversationTurn {
  /** What the simulated user says. Supports {Variable} references. */
  user: string;
  expect?: TurnExpectation;
  /** Capture reply fragments into variables, e.g. { OrderId: "order (\\w+)" }. */
  capture?: Record<string, string>;
}

export interface ConversationTest {
  formatVersion: 1;
  name: string;
  agent?: string;
  variables?: Record<string, string>;
  turns: ConversationTurn[];
}

export interface AgentReply {
  text: string;
  intent?: string;
  latencyMs?: number;
  raw?: unknown;
}

/** One conversation session with an agent. */
export interface AgentClient {
  start(test: ConversationTest): Promise<void>;
  send(message: string): Promise<AgentReply>;
  end(): Promise<void>;
}

/** Optional external intent classifier (an LLM judge, a model, ...). */
export type IntentClassifier = (
  reply: string,
  expectedIntent: string,
) => Promise<{ intent: string; confidence: number }> | { intent: string; confidence: number };

export interface AssertionResult {
  kind: "contains" | "notContains" | "intent" | "matches" | "maxLatencyMs" | "capture";
  passed: boolean;
  detail: string;
}

export interface TurnResult {
  index: number;
  user: string;
  reply?: string;
  status: "passed" | "failed";
  latencyMs: number;
  assertions: AssertionResult[];
  error?: string;
}

export interface ConversationReport {
  testName: string;
  status: "passed" | "failed";
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  turns: TurnResult[];
  summary: { total: number; passed: number; failed: number };
  variables: Record<string, string>;
}

/** Validate a parsed conversation test file; returns readable problems. */
export function validateConversationTest(value: unknown): string[] {
  const problems: string[] = [];
  if (!value || typeof value !== "object") return ["Conversation test must be a JSON object."];
  const test = value as Partial<ConversationTest>;
  if (test.formatVersion !== 1) problems.push("formatVersion must be 1.");
  if (!test.name?.trim()) problems.push("name is required.");
  if (!Array.isArray(test.turns) || test.turns.length === 0) {
    problems.push("turns must contain at least one turn.");
    return problems;
  }
  test.turns.forEach((turn, i) => {
    if (!turn?.user?.trim()) problems.push(`turns[${i}].user is required.`);
    if (turn?.expect?.matches) {
      try { new RegExp(turn.expect.matches); }
      catch { problems.push(`turns[${i}].expect.matches is not a valid regular expression.`); }
    }
    for (const [name, pattern] of Object.entries(turn?.capture ?? {})) {
      try { new RegExp(pattern); }
      catch { problems.push(`turns[${i}].capture.${name} is not a valid regular expression.`); }
    }
  });
  return problems;
}

/**
 * Built-in intent scoring: fraction of evidence keywords present in the
 * reply. Deterministic and offline; inject a classifier for semantic
 * judging. With no keywords, the intent label's own words are evidence.
 */
export function keywordIntentScore(reply: string, intent: string, keywords?: string[]): number {
  const evidence = (keywords?.length ? keywords : intent.split(/[\s_-]+/))
    .map((k) => k.trim().toLowerCase()).filter(Boolean);
  if (evidence.length === 0) return 0;
  const haystack = reply.toLowerCase();
  const hits = evidence.filter((k) => haystack.includes(k)).length;
  return hits / evidence.length;
}

function interpolate(text: string, variables: Record<string, string>): string {
  return text.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_m, name: string) => {
    if (!(name in variables)) throw new Error(`Variable {${name}} has no value yet.`);
    return variables[name];
  });
}

export interface ConversationRunOptions {
  classifyIntent?: IntentClassifier;
  /** Stop the conversation at the first failed turn. Default false. */
  stopOnFailure?: boolean;
  now?: () => number;
}

/** Run one conversation test against an agent client. */
export async function runConversationTest(
  test: ConversationTest,
  client: AgentClient,
  options: ConversationRunOptions = {},
): Promise<ConversationReport> {
  const problems = validateConversationTest(test);
  if (problems.length) throw new Error(`Invalid conversation test: ${problems.join(" ")}`);
  const now = options.now ?? Date.now;
  const startedMs = now();
  const variables: Record<string, string> = { ...(test.variables ?? {}) };
  const turns: TurnResult[] = [];
  await client.start(test);
  try {
    for (let i = 0; i < test.turns.length; i++) {
      const turn = test.turns[i];
      const turnStart = now();
      let user = turn.user;
      try {
        user = interpolate(turn.user, variables);
        const reply = await client.send(user);
        const latencyMs = reply.latencyMs ?? Math.max(0, now() - turnStart);
        const assertions = await checkExpectations(turn.expect, reply, latencyMs, options);
        for (const [name, pattern] of Object.entries(turn.capture ?? {})) {
          const match = reply.text.match(new RegExp(pattern, "i"));
          if (match?.[1] ?? match?.[0]) {
            variables[name] = (match[1] ?? match[0]).trim();
            assertions.push({ kind: "capture", passed: true, detail: `Captured {${name}} = ${variables[name]}` });
          } else {
            assertions.push({ kind: "capture", passed: false, detail: `Could not capture {${name}} from the reply.` });
          }
        }
        const passed = assertions.every((a) => a.passed);
        turns.push({ index: i, user, reply: reply.text, status: passed ? "passed" : "failed", latencyMs, assertions });
        if (!passed && options.stopOnFailure) break;
      } catch (err) {
        turns.push({
          index: i, user, status: "failed", latencyMs: Math.max(0, now() - turnStart),
          assertions: [], error: err instanceof Error ? err.message : String(err),
        });
        if (options.stopOnFailure) break;
      }
    }
  } finally {
    await client.end().catch(() => { /* ending must not mask results */ });
  }
  const finishedMs = now();
  const passed = turns.filter((t) => t.status === "passed").length;
  return {
    testName: test.name,
    status: passed === turns.length && turns.length === test.turns.length ? "passed" : "failed",
    startedAt: new Date(startedMs).toISOString(),
    finishedAt: new Date(finishedMs).toISOString(),
    durationMs: Math.max(0, finishedMs - startedMs),
    turns,
    summary: { total: turns.length, passed, failed: turns.length - passed },
    variables,
  };
}

async function checkExpectations(
  expect: TurnExpectation | undefined,
  reply: AgentReply,
  latencyMs: number,
  options: ConversationRunOptions,
): Promise<AssertionResult[]> {
  if (!expect) return [];
  const out: AssertionResult[] = [];
  const lower = reply.text.toLowerCase();
  for (const needle of expect.contains ?? []) {
    const ok = lower.includes(needle.toLowerCase());
    out.push({ kind: "contains", passed: ok, detail: ok ? `Reply contains "${needle}".` : `Reply should contain "${needle}" but did not.` });
  }
  for (const needle of expect.notContains ?? []) {
    const ok = !lower.includes(needle.toLowerCase());
    out.push({ kind: "notContains", passed: ok, detail: ok ? `Reply correctly omits "${needle}".` : `Reply must not contain "${needle}".` });
  }
  if (expect.matches) {
    const ok = new RegExp(expect.matches, "i").test(reply.text);
    out.push({ kind: "matches", passed: ok, detail: ok ? `Reply matches /${expect.matches}/.` : `Reply does not match /${expect.matches}/.` });
  }
  if (expect.intent) {
    if (reply.intent) {
      const ok = reply.intent.toLowerCase() === expect.intent.toLowerCase();
      out.push({ kind: "intent", passed: ok, detail: `Agent reported intent "${reply.intent}", expected "${expect.intent}".` });
    } else if (options.classifyIntent) {
      const judged = await options.classifyIntent(reply.text, expect.intent);
      const ok = judged.intent.toLowerCase() === expect.intent.toLowerCase();
      out.push({ kind: "intent", passed: ok, detail: `Classifier judged "${judged.intent}" (${judged.confidence.toFixed(2)}), expected "${expect.intent}".` });
    } else {
      const score = keywordIntentScore(reply.text, expect.intent, expect.intentKeywords);
      const threshold = expect.intentThreshold ?? 0.5;
      out.push({
        kind: "intent", passed: score >= threshold,
        detail: `Keyword intent score for "${expect.intent}" is ${score.toFixed(2)} (needs ${threshold}).`,
      });
    }
  }
  if (expect.maxLatencyMs !== undefined) {
    const ok = latencyMs <= expect.maxLatencyMs;
    out.push({ kind: "maxLatencyMs", passed: ok, detail: `Reply took ${latencyMs}ms (limit ${expect.maxLatencyMs}ms).` });
  }
  return out;
}

/** Plain-text conversation report. */
export function conversationReportToText(report: ConversationReport): string {
  const lines = [`${report.status.toUpperCase()} ${report.testName}`];
  for (const turn of report.turns) {
    lines.push(`  ${turn.status === "passed" ? "PASS" : "FAIL"} turn ${turn.index + 1}: "${turn.user}"`);
    if (turn.reply) lines.push(`       agent: "${turn.reply}"`);
    if (turn.error) lines.push(`       error: ${turn.error}`);
    for (const a of turn.assertions.filter((x) => !x.passed)) lines.push(`       ${a.detail}`);
  }
  lines.push(`${report.summary.passed}/${report.summary.total} turns passed in ${report.durationMs}ms`);
  return lines.join("\n") + "\n";
}

/* ------------------------------------------------------------------ */
/* Salesforce Agent API client                                         */
/* ------------------------------------------------------------------ */

export interface SalesforceAgentClientOptions {
  /** Org instance URL, e.g. https://example.my.salesforce.com */
  instanceUrl: string;
  /** Agent (bot) id from Setup. */
  agentId: string;
  /** Supplies a fresh access token; never stored or logged here. */
  getAccessToken: () => Promise<string> | string;
  fetchImpl?: typeof fetch;
  /** API version segment. Default v62.0. */
  apiVersion?: string;
  /**
   * Endpoint templates, overridable because agent APIs evolve between
   * releases. Placeholders: {instanceUrl} {apiVersion} {agentId} {sessionId}.
   */
  endpoints?: { start?: string; message?: string; end?: string };
}

const DEFAULT_ENDPOINTS = {
  start: "{instanceUrl}/services/data/{apiVersion}/agent/{agentId}/sessions",
  message: "{instanceUrl}/services/data/{apiVersion}/agent/{agentId}/sessions/{sessionId}/messages",
  end: "{instanceUrl}/services/data/{apiVersion}/agent/{agentId}/sessions/{sessionId}",
};

function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_m, k: string) => values[k] ?? `{${k}}`);
}

/**
 * Client for a Salesforce AI agent conversation session: start a
 * session, exchange messages, end the session. Response parsing is
 * tolerant of the shapes the API has used (messages array, message
 * string, intent fields) so release changes fail loudly only when no
 * reply text can be found at all.
 */
export class SalesforceAgentClient implements AgentClient {
  private sessionId: string | null = null;
  private readonly options: SalesforceAgentClientOptions;
  private readonly fetchImpl: typeof fetch;

  constructor(options: SalesforceAgentClientOptions) {
    if (!options.instanceUrl || !options.agentId) {
      throw new Error("SalesforceAgentClient requires instanceUrl and agentId.");
    }
    this.options = options;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private url(kind: keyof typeof DEFAULT_ENDPOINTS): string {
    const template = this.options.endpoints?.[kind] ?? DEFAULT_ENDPOINTS[kind];
    return fill(template, {
      instanceUrl: this.options.instanceUrl.replace(/\/$/, ""),
      apiVersion: this.options.apiVersion ?? "v62.0",
      agentId: this.options.agentId,
      sessionId: this.sessionId ?? "",
    });
  }

  private async request(kind: keyof typeof DEFAULT_ENDPOINTS, method: string, body?: unknown): Promise<unknown> {
    const token = await this.options.getAccessToken();
    const res = await this.fetchImpl(this.url(kind), {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let parsed: unknown = undefined;
    if (text) { try { parsed = JSON.parse(text); } catch { parsed = text; } }
    if (!res.ok) {
      const detail = typeof parsed === "string" ? parsed : JSON.stringify(parsed ?? {});
      throw new Error(`Agent API ${kind} failed with HTTP ${res.status}: ${detail.slice(0, 300)}`);
    }
    return parsed;
  }

  async start(test: ConversationTest): Promise<void> {
    const data = (await this.request("start", "POST", {
      externalSessionKey: `orgsaathi-${Date.now()}`,
      instanceConfig: { endpoint: this.options.instanceUrl },
      streamingCapabilities: { chunkTypes: ["Text"] },
      variables: Object.entries(test.variables ?? {}).map(([name, value]) => ({ name, value })),
    })) as Record<string, unknown> | undefined;
    const sessionId = data?.sessionId ?? data?.id;
    if (typeof sessionId !== "string" || !sessionId) {
      throw new Error("Agent API did not return a session id when starting the conversation.");
    }
    this.sessionId = sessionId;
  }

  async send(message: string): Promise<AgentReply> {
    if (!this.sessionId) throw new Error("Agent session not started. Call start() first.");
    const started = Date.now();
    const data = (await this.request("message", "POST", {
      message: { sequenceId: Date.now(), type: "Text", text: message },
      variables: [],
    })) as Record<string, unknown> | undefined;
    const text = extractReplyText(data);
    if (text === null) throw new Error("Agent API reply contained no message text.");
    return { text, intent: extractIntent(data), latencyMs: Date.now() - started, raw: data };
  }

  async end(): Promise<void> {
    if (!this.sessionId) return;
    try { await this.request("end", "DELETE"); } finally { this.sessionId = null; }
  }
}

function extractReplyText(data: Record<string, unknown> | undefined): string | null {
  if (!data) return null;
  const messages = data.messages;
  if (Array.isArray(messages)) {
    const texts = messages
      .map((m) => (m && typeof m === "object" ? (m as Record<string, unknown>).message ?? (m as Record<string, unknown>).text : m))
      .filter((t): t is string => typeof t === "string" && t.trim() !== "");
    if (texts.length) return texts.join("\n");
  }
  for (const key of ["message", "text", "reply", "response"]) {
    if (typeof data[key] === "string" && (data[key] as string).trim()) return data[key] as string;
  }
  return null;
}

function extractIntent(data: Record<string, unknown> | undefined): string | undefined {
  if (!data) return undefined;
  if (typeof data.intent === "string") return data.intent;
  const messages = data.messages;
  if (Array.isArray(messages)) {
    for (const m of messages) {
      if (m && typeof m === "object" && typeof (m as Record<string, unknown>).intent === "string") {
        return (m as Record<string, unknown>).intent as string;
      }
    }
  }
  return undefined;
}

export * from "./mock-server.js";
