import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  TestManagementService,
  emptyState,
  type Defect,
} from '@orgsaathi/test-management';
import {
  JiraClient,
  buildRunFinishedPayload,
  exportCasesCsv,
  importTestCasesCsv,
  importedCasesToTestRefs,
  notifyRunFinished,
} from '../src/index.js';

/**
 * Full HTTP round-trips against local mock servers: a Jira-shaped API
 * (auth-checked, stateful) and a webhook receiver. This is the proof
 * level available without a real Jira site: real sockets, real JSON,
 * the client's own fetch — only the server is a stand-in.
 */

interface MockJira {
  baseUrl: string;
  requests: Array<{ method: string; path: string; body: unknown }>;
  setStatus(key: string, name: string, category: string): void;
  close(): Promise<void>;
}

async function startMockJira(expectedToken: string): Promise<MockJira> {
  const issues = new Map<string, { summary: string; status: string; category: string }>();
  const requests: MockJira['requests'] = [];
  let counter = 100;
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const body = raw ? JSON.parse(raw) : undefined;
      const url = new URL(req.url ?? '/', 'http://localhost');
      requests.push({ method: req.method ?? '', path: url.pathname, body });
      const send = (status: number, payload?: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(payload === undefined ? '' : JSON.stringify(payload));
      };
      const auth = req.headers.authorization ?? '';
      const decoded = Buffer.from(auth.replace('Basic ', ''), 'base64').toString('utf8');
      if (!decoded.endsWith(`:${expectedToken}`)) {
        send(401, { errorMessages: ['You are not authenticated.'] });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/rest/api/3/issue') {
        const fields = (body as { fields?: { summary?: string; project?: { key?: string } } })?.fields;
        if (!fields?.summary || fields.project?.key !== 'QA') {
          send(400, { errorMessages: ['Summary and project QA are required.'] });
          return;
        }
        counter += 1;
        const key = `QA-${counter}`;
        issues.set(key, { summary: fields.summary, status: 'To Do', category: 'new' });
        send(201, { key });
        return;
      }
      const issueMatch = /^\/rest\/api\/3\/issue\/([^/]+)$/.exec(url.pathname);
      if (req.method === 'GET' && issueMatch) {
        const issue = issues.get(decodeURIComponent(issueMatch[1]!));
        if (!issue) return send(404, { errorMessages: ['Issue does not exist.'] });
        send(200, { fields: { status: { name: issue.status, statusCategory: { key: issue.category } } } });
        return;
      }
      const transitionsMatch = /^\/rest\/api\/3\/issue\/([^/]+)\/transitions$/.exec(url.pathname);
      if (transitionsMatch) {
        const issue = issues.get(decodeURIComponent(transitionsMatch[1]!));
        if (!issue) return send(404, { errorMessages: ['Issue does not exist.'] });
        if (req.method === 'GET') {
          send(200, {
            transitions: [
              { id: '11', name: 'Start', to: { name: 'In Progress' } },
              { id: '31', name: 'Done', to: { name: 'Done' } },
            ],
          });
          return;
        }
        if (req.method === 'POST') {
          const id = (body as { transition?: { id?: string } })?.transition?.id;
          if (id === '31') { issue.status = 'Done'; issue.category = 'done'; }
          else if (id === '11') { issue.status = 'In Progress'; issue.category = 'indeterminate'; }
          else return send(400, { errorMessages: ['Unknown transition.'] });
          send(204);
          return;
        }
      }
      send(404, { errorMessages: [`No mock route for ${req.method} ${url.pathname}`] });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    setStatus(key, name, category) {
      const issue = issues.get(key);
      if (issue) { issue.status = name; issue.category = category; }
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const defect = (): Defect => ({
  id: 'defect-1',
  title: 'Lead save fails without Company',
  description: 'No validation error is shown.',
  severity: 'major',
  status: 'open',
  testId: 'create-lead',
  createdAt: '2026-12-19T10:00:00.000Z',
  updatedAt: '2026-12-19T10:00:00.000Z',
});

test('jira full round-trip against a local mock server', async () => {
  const jira = await startMockJira('mock-token');
  try {
    const client = new JiraClient({
      baseUrl: jira.baseUrl,
      email: 'qa@example.com',
      apiToken: 'mock-token',
      projectKey: 'QA',
    });
    const d = defect();
    const ref = await client.createAndLinkDefect(d);
    assert.equal(ref.key, 'QA-101');
    assert.equal(d.externalRef?.url, `${jira.baseUrl}/browse/QA-101`);

    // Someone moves it in Jira; sync pulls the status back.
    jira.setStatus('QA-101', 'In Progress', 'indeterminate');
    const synced = await client.syncDefectStatus(d);
    assert.deepEqual([synced.from, synced.to, synced.changed], ['open', 'in-progress', true]);

    // Fix locally; push drives the workflow transition on the server.
    d.status = 'fixed';
    const pushed = await client.pushDefectStatus(d);
    assert.equal(pushed.transitionedTo, 'Done');
    const after = await client.syncDefectStatus(d);
    assert.equal(after.externalStatus, 'Done');
    // "Done" maps to closed; only Fixed/Resolved names map to fixed.
    assert.equal(after.to, 'closed');

    assert.deepEqual(
      jira.requests.map((r) => `${r.method} ${r.path}`),
      [
        'POST /rest/api/3/issue',
        'GET /rest/api/3/issue/QA-101',
        'GET /rest/api/3/issue/QA-101/transitions',
        'POST /rest/api/3/issue/QA-101/transitions',
        'GET /rest/api/3/issue/QA-101',
      ],
    );
  } finally {
    await jira.close();
  }
});

test('jira bad auth and bad config fail readably, token never leaks', async () => {
  const jira = await startMockJira('right-token');
  try {
    const wrong = new JiraClient({
      baseUrl: jira.baseUrl,
      email: 'qa@example.com',
      apiToken: 'wrong-token-value',
      projectKey: 'QA',
    });
    await assert.rejects(wrong.createIssueFromDefect(defect()), (error: Error) => {
      assert.match(error.message, /HTTP 401/);
      assert.match(error.message, /Check the email and API token/);
      assert.doesNotMatch(error.message, /wrong-token-value/);
      return true;
    });
    // Unknown issue key: 404 with the project/issue hint.
    const d = { ...defect(), externalRef: { provider: 'jira', key: 'QA-999' } };
    const right = new JiraClient({
      baseUrl: jira.baseUrl, email: 'qa@example.com', apiToken: 'right-token', projectKey: 'QA',
    });
    await assert.rejects(right.syncDefectStatus(d), /HTTP 404.*Check the project key and issue key/);
  } finally {
    await jira.close();
  }
  assert.throws(
    () => new JiraClient({ baseUrl: 'not a url', email: 'nope', apiToken: '', projectKey: '' }),
    /Jira is not configured correctly/,
  );
  // Unreachable server: readable connection error, no token.
  const dead = new JiraClient({
    baseUrl: 'http://127.0.0.1:1', email: 'qa@example.com', apiToken: 'tok', projectKey: 'QA', timeoutMs: 2000,
  });
  await assert.rejects(dead.createIssueFromDefect(defect()), /Could not reach Jira/);
});

test('generic CSV export/import round-trip preserves cases', () => {
  const svc = new TestManagementService(emptyState());
  const plan = svc.createPlan({ name: 'Regression' });
  svc.createSuite({
    planId: plan.id,
    name: 'Leads',
    tests: [
      { testId: 'create-lead', name: 'Create lead, happy path', path: 'tests/create-lead.testcase.json' },
      { testId: 'convert-lead', name: 'Convert "qualified" lead' },
    ],
  });
  svc.createSuite({
    planId: plan.id,
    name: 'Accounts',
    tests: [{ testId: 'create-account', name: 'Create account' }],
  });

  const exported = exportCasesCsv(svc.state);
  const imported = importTestCasesCsv(exported);
  assert.deepEqual(imported.errors, []);
  assert.deepEqual(
    imported.cases.map((c) => [c.title, c.section, c.type]),
    [
      ['Create lead, happy path', 'Leads', 'Automated'],
      ['Convert "qualified" lead', 'Leads', 'Automated'],
      ['Create account', 'Accounts', 'Automated'],
    ],
  );

  // Import -> refs -> new suite -> export again: titles/sections stable.
  const svc2 = new TestManagementService(emptyState());
  const plan2 = svc2.createPlan({ name: 'Imported' });
  for (const section of ['Leads', 'Accounts']) {
    const cases = imported.cases.filter((c) => c.section === section);
    svc2.createSuite({ planId: plan2.id, name: section, tests: importedCasesToTestRefs(cases) });
  }
  const reimported = importTestCasesCsv(exportCasesCsv(svc2.state));
  assert.deepEqual(
    reimported.cases.map((c) => [c.title, c.section]),
    imported.cases.map((c) => [c.title, c.section]),
  );
});

test('scheduler tick + webhook notification against a local receiver', async () => {
  const received: Array<{ headers: Record<string, string | string[] | undefined>; body: string }> = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      received.push({ headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('ok');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    let clock = new Date(2026, 11, 21, 8, 0);
    const svc = new TestManagementService(emptyState(), { now: () => clock });
    const plan = svc.createPlan({ name: 'Regression' });
    svc.createSuite({ planId: plan.id, name: 'Leads', tests: [{ testId: 't1', name: 'Create lead' }] });
    svc.createSchedule({ planId: plan.id, name: 'Nightly regression', frequency: 'daily', time: '09:00' });

    clock = new Date(2026, 11, 21, 9, 5);
    const tick = await svc.runSchedulerTick(clock, async (cycle, schedule) => {
      await notifyRunFinished(
        { url: `http://127.0.0.1:${port}/hook`, secret: 'receiver-secret' },
        buildRunFinishedPayload({
          testName: schedule.name,
          status: 'passed',
          cycle: { id: cycle.id, name: cycle.name },
          plan: { id: plan.id, name: plan.name },
          message: `Cycle ${cycle.name} created by schedule ${schedule.name}.`,
        }),
      );
    });
    assert.equal(tick.createdCycles.length, 1);
    assert.deepEqual(tick.notifications.map((n) => n.ok), [true]);
    assert.equal(received.length, 1);
    const payload = JSON.parse(received[0]!.body);
    assert.equal(payload.event, 'run.finished');
    assert.equal(payload.cycle.id, tick.createdCycles[0]?.id);
    assert.match(payload.message, /created by schedule/);
    const expected = `sha256=${createHmac('sha256', 'receiver-secret').update(received[0]!.body).digest('hex')}`;
    assert.equal(received[0]!.headers['x-orgsaathi-signature'], expected);
    assert.equal(received[0]!.headers['x-orgsaathi-event'], 'run.finished');

    // A tick with nothing due sends nothing.
    const idle = await svc.runSchedulerTick(clock, async () => {
      throw new Error('must not be called');
    });
    assert.deepEqual(idle.createdCycles, []);
    assert.equal(received.length, 1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
