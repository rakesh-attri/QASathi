import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  TestManagementService,
  emptyState,
  type Defect,
} from '@orgsaathi/test-management';
import {
  JiraClient,
  buildRunFinishedPayload,
  defectStatusFromJira,
  exportCasesCsv,
  exportPlansCsv,
  exportResultsCsv,
  exportToXml,
  importTestCasesCsv,
  importedCasesToTestRefs,
  notifyRunFinished,
  validateJiraConfig,
  validateWebhookConfig,
} from '../src/index.js';

const defect: Defect = {
  id: 'defect-1',
  title: 'Lead save fails, "Company" required',
  description: 'Saving a lead without Company shows no error.',
  severity: 'critical',
  status: 'open',
  testId: 'create-lead',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

function jiraWith(handler: (url: string, init: RequestInit) => Response) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const client = new JiraClient({
    baseUrl: 'https://example.atlassian.net/',
    email: 'qa@example.com',
    apiToken: 'test-token-not-real',
    projectKey: 'qa',
    fetch: (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return handler(url, init);
    }) as typeof fetch,
  });
  return { client, calls };
}

test('jira config validation reports every problem at once', () => {
  const problems = validateJiraConfig({ baseUrl: 'http://example.com', email: 'nope' });
  assert.equal(problems.length, 4);
  assert.match(problems.join(' '), /https/);
  assert.match(problems.join(' '), /API token/);
  assert.throws(
    () => new JiraClient({ baseUrl: '', email: '', apiToken: '', projectKey: '' }),
    /Jira is not configured correctly/,
  );
  assert.deepEqual(validateJiraConfig({
    baseUrl: 'https://example.atlassian.net', email: 'qa@example.com',
    apiToken: 'x', projectKey: 'QA',
  }), []);
});

test('create issue from defect, link key stored on defect', async () => {
  const { client, calls } = jiraWith(() =>
    new Response(JSON.stringify({ key: 'QA-42' }), { status: 201 }));
  const copy = structuredClone(defect);
  const ref = await client.createAndLinkDefect(copy);
  assert.equal(ref.key, 'QA-42');
  assert.equal(copy.externalRef?.key, 'QA-42');
  assert.equal(copy.externalRef?.url, 'https://example.atlassian.net/browse/QA-42');
  const body = JSON.parse(String(calls[0]!.init.body));
  assert.equal(calls[0]!.url, 'https://example.atlassian.net/rest/api/3/issue');
  assert.equal(body.fields.project.key, 'QA');
  assert.equal(body.fields.issuetype.name, 'Bug');
  assert.equal(body.fields.priority.name, 'Highest');
  assert.match(JSON.stringify(body.fields.description), /OrgSaathi defect defect-1/);
  const auth = (calls[0]!.init.headers as Record<string, string>).Authorization;
  assert.equal(Buffer.from(auth.replace('Basic ', ''), 'base64').toString(), 'qa@example.com:test-token-not-real');
  await assert.rejects(client.createAndLinkDefect(copy), /already linked to Jira issue QA-42/);
});

test('sync pulls jira status onto defect; push uses matching transition', async () => {
  const copy: Defect = { ...structuredClone(defect), externalRef: { provider: 'jira', key: 'QA-42' } };
  const { client } = jiraWith((url, init) => {
    if (url.includes('/transitions') && init.method === 'POST') return new Response(null, { status: 204 });
    if (url.includes('/transitions')) {
      return new Response(JSON.stringify({
        transitions: [{ id: '31', name: 'Done', to: { name: 'Done' } }],
      }), { status: 200 });
    }
    return new Response(JSON.stringify({
      fields: { status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } } },
    }), { status: 200 });
  });
  const synced = await client.syncDefectStatus(copy);
  assert.deepEqual(
    { from: synced.from, to: synced.to, changed: synced.changed, external: synced.externalStatus },
    { from: 'open', to: 'in-progress', changed: true, external: 'In Progress' },
  );
  assert.equal(copy.externalRef?.externalStatus, 'In Progress');
  copy.status = 'fixed';
  const pushed = await client.pushDefectStatus(copy);
  assert.equal(pushed.transitionedTo, 'Done');
  assert.equal(defectStatusFromJira('Reopened'), 'reopened');
  assert.equal(defectStatusFromJira('To Do', 'new'), 'open');
  await assert.rejects(client.syncDefectStatus(structuredClone(defect)), /not linked/);
});

test('jira HTTP errors are readable and never contain the token', async () => {
  const { client } = jiraWith(() =>
    new Response(JSON.stringify({ errorMessages: ['Issue type is required'] }), { status: 400 }));
  await assert.rejects(client.createIssueFromDefect(defect), (error: Error) => {
    assert.match(error.message, /HTTP 400.*Issue type is required/);
    assert.doesNotMatch(error.message, /test-token-not-real/);
    return true;
  });
});

function seededState() {
  const svc = new TestManagementService(emptyState());
  const plan = svc.createPlan({ name: 'Regression, Q1', environment: 'Sandbox' });
  const suite = svc.createSuite({
    planId: plan.id, name: 'Leads',
    tests: [{ testId: 'create-lead', name: 'Create <lead> & verify', path: 'tests/create-lead.testcase.json' }],
  });
  const cycle = svc.createCycle({ planId: plan.id, name: 'Cycle 1' });
  const item = svc.itemsForCycle(cycle.id)[0]!;
  svc.recordRun({ cycleItemId: item.id, status: 'failed', durationMs: 1200, message: 'Save failed' });
  const d = svc.createDefect({ title: 'Lead save fails', cycleItemId: item.id });
  svc.setDefectExternalRef(d.id, { provider: 'jira', key: 'QA-42' });
  assert.equal(suite.name, 'Leads');
  return svc.state;
}

test('CSV/XML export covers plans, cases and results with escaping', () => {
  const state = seededState();
  assert.match(exportPlansCsv(state), /"Regression, Q1"/);
  const cases = exportCasesCsv(state);
  assert.match(cases, /ID,Title,Section,Plan,Type,Path,Latest Result/);
  assert.match(cases, /create-lead,Create <lead> & verify,Leads,"Regression, Q1"/);
  assert.match(cases, /failed/);
  const results = exportResultsCsv(state);
  assert.match(results, /Cycle 1/);
  assert.match(results, /QA-42/, 'linked tracker key appears on the result row');
  const xml = exportToXml(state);
  assert.match(xml, /<section name="Leads">/);
  assert.match(xml, /<title>Create &lt;lead&gt; &amp; verify<\/title>/);
  assert.match(xml, /<result [^>]*status="failed">/);
});

test('generic CSV import maps headers, reports bad rows, refs dedupe', () => {
  const csv = [
    'Title,Section,Steps,Expected Result,Priority',
    '"Create lead, happy path",Leads,"Open New, fill Company","Lead saved",High',
    ',Leads,Missing title row,,',
    'Create lead, happy path,Leads,,,',
  ].join('\n');
  // Third row title is unquoted so it splits; use a quoted duplicate instead.
  const result = importTestCasesCsv(csv.replace('Create lead, happy path,Leads', '"Create lead, happy path",Leads'));
  assert.equal(result.cases.length, 2);
  assert.equal(result.cases[0]?.steps, 'Open New, fill Company');
  assert.equal(result.cases[0]?.expected, 'Lead saved');
  assert.deepEqual(result.errors, [{ row: 2, message: 'Row has no title; skipped.' }]);
  const refs = importedCasesToTestRefs(result.cases);
  assert.notEqual(refs[0]?.testId, refs[1]?.testId);
  assert.throws(() => importTestCasesCsv('Foo,Bar\n1,2'), /no title column/);
  assert.throws(() => importTestCasesCsv('  '), /empty/);
});

test('webhook sends signed run-finished payload; failures are readable', async () => {
  const payload = buildRunFinishedPayload({
    testName: 'Create lead', status: 'failed', durationMs: 1200,
    summary: { total: 5, passed: 4, failed: 1, skipped: 0 },
    cycle: { id: 'cycle-1', name: 'Cycle 1' },
  });
  assert.equal(payload.event, 'run.finished');
  let seen: { url: string; init: RequestInit } | undefined;
  const result = await notifyRunFinished({
    url: 'https://hooks.example.com/orgsaathi',
    secret: 'receiver-secret',
    fetch: (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return new Response('ok', { status: 200 });
    }) as typeof fetch,
  }, payload);
  assert.equal(result.status, 200);
  const headers = seen!.init.headers as Record<string, string>;
  assert.equal(headers['X-OrgSaathi-Event'], 'run.finished');
  const expected = `sha256=${createHmac('sha256', 'receiver-secret').update(String(seen!.init.body)).digest('hex')}`;
  assert.equal(headers['X-OrgSaathi-Signature'], expected);
  assert.equal(JSON.parse(String(seen!.init.body)).test.name, 'Create lead');

  assert.match(validateWebhookConfig({ url: 'http://example.com/hook' }).join(' '), /https/);
  await assert.rejects(
    notifyRunFinished({
      url: 'https://hooks.example.com/x',
      fetch: (async () => new Response('nope', { status: 500 })) as typeof fetch,
    }, payload),
    /HTTP 500.*nope/,
  );
});
