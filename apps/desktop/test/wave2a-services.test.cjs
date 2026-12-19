'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { AuditService, defectAuditEntries } = require('../dist-electron/services/audit-service.js');
const {
  AdminGuardsService,
  destructiveSteps,
  validateAdminGuards,
} = require('../dist-electron/services/admin-guards-service.js');
const { DataFactoryService } = require('../dist-electron/services/data-factory-service.js');
const { JiraConfigService } = require('../dist-electron/services/jira-config-service.js');
const { RunnerService } = require('../dist-electron/services/runner-service.js');
const { createWave2aHandlers } = require('../dist-electron/wave2a-ipc.js');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'orgsaathi-wave2a-'));
}

function memoryStore(initial = null) {
  let value = initial;
  return {
    read: (fallback) => value ?? fallback,
    write: (next) => { value = next; },
    peek: () => value,
  };
}

/* ---------------- Audit ---------------- */

test('audit log appends JSONL in the project and lists newest first', async () => {
  const root = tempDir();
  const audit = new AuditService({ projectRoot: () => root, actorName: () => 'Tester' });
  await audit.append({
    action: 'org.connected',
    detail: 'Connected to QA Org.',
    entityType: 'member',
    entityId: 'QA Org',
    org: 'https://qa.my.salesforce.com',
  });
  await audit.append({
    action: 'run.finished',
    detail: 'Run of "Create Lead" passed.',
    entityType: 'run',
    entityId: 'run-1',
  });
  const file = path.join(root, '.orgsaathi', 'audit.jsonl');
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
  assert.equal(lines.length, 2);
  const entries = await audit.list({ limit: 200 });
  assert.equal(entries.length, 2);
  assert.equal(entries[0].action, 'run.finished');
  assert.equal(entries[1].actor, 'Tester');
  assert.equal(entries[1].org, 'https://qa.my.salesforce.com');
  await assert.rejects(() => audit.list({ limit: 0 }), /between 1 and 1000/);
});

test('audit log without a project and corrupt lines fail readably', async () => {
  const noProject = new AuditService({ projectRoot: () => null });
  await assert.rejects(() => noProject.list(), /Open or create a project first/);
  const root = tempDir();
  fs.mkdirSync(path.join(root, '.orgsaathi'), { recursive: true });
  fs.writeFileSync(path.join(root, '.orgsaathi', 'audit.jsonl'), 'not json\n');
  const audit = new AuditService({ projectRoot: () => root });
  await assert.rejects(() => audit.list(), /corrupt at line 1/);
});

test('defect audit diff reports created, status-changed and removed defects', () => {
  const before = { defects: [{ id: 'd1', title: 'Old bug', status: 'open', severity: 'major' }, { id: 'd2', title: 'Gone', status: 'open' }] };
  const after = { defects: [{ id: 'd1', title: 'Old bug', status: 'fixed', severity: 'major' }, { id: 'd3', title: 'New bug', status: 'open', severity: 'critical' }] };
  const entries = defectAuditEntries(before, after);
  assert.deepEqual(entries.map((e) => e.action), ['defect.statusChanged', 'defect.created', 'defect.removed']);
  assert.match(entries[0].detail, /open to fixed/);
  assert.deepEqual(defectAuditEntries(after, after), []);
});

/* ---------------- Admin guards ---------------- */

test('admin guards default to production rails on and persist validated values', () => {
  const store = memoryStore();
  const guards = new AdminGuardsService({ store: () => store });
  assert.deepEqual(guards.get(), { allowedOrgs: [], prodGuard: true, blockDestructiveInProd: true });
  const saved = guards.save({
    allowedOrgs: ['https://qa.my.salesforce.com/'],
    prodGuard: false,
    blockDestructiveInProd: true,
  });
  assert.deepEqual(saved.allowedOrgs, ['https://qa.my.salesforce.com']);
  assert.deepEqual(store.peek(), saved);
  assert.throws(
    () => validateAdminGuards({ allowedOrgs: ['http://qa.my.salesforce.com'], prodGuard: true, blockDestructiveInProd: true }),
    /must use https/,
  );
  assert.throws(
    () => validateAdminGuards({ allowedOrgs: ['not a url'], prodGuard: true, blockDestructiveInProd: true }),
    /not a valid org instance URL/,
  );
});

test('admin guards enforce allowed orgs, prod confirm and destructive block', async () => {
  const store = memoryStore({
    allowedOrgs: ['https://qa--sandbox.sandbox.my.salesforce.com', 'https://acme.my.salesforce.com'],
    prodGuard: true,
    blockDestructiveInProd: true,
  });
  const guards = new AdminGuardsService({ store: () => store });
  // Sandbox on the list: allowed without confirmation.
  await guards.enforce(
    { name: 'QA', instanceUrl: 'https://qa--sandbox.sandbox.my.salesforce.com', environment: 'sandbox' },
    { action: 'run tests' },
  );
  // Org not on the list: refused even in a sandbox.
  await assert.rejects(
    () => guards.enforce(
      { name: 'Other', instanceUrl: 'https://other.sandbox.my.salesforce.com', environment: 'sandbox' },
      { action: 'run tests' },
    ),
    /not on this project's allowed-orgs list/,
  );
  // Production without confirmation: refused (fail closed).
  await assert.rejects(
    () => guards.enforce(
      { name: 'Prod', instanceUrl: 'https://acme.my.salesforce.com', environment: 'production' },
      { action: 'run tests', confirm: async () => false },
    ),
    /production guard requires explicit confirmation/,
  );
  // Production with dialog confirmation or explicit flag: allowed.
  await guards.enforce(
    { name: 'Prod', instanceUrl: 'https://acme.my.salesforce.com', environment: 'production' },
    { action: 'run tests', confirm: async () => true },
  );
  await guards.enforce(
    { name: 'Prod', instanceUrl: 'https://acme.my.salesforce.com', environment: 'production' },
    { action: 'run tests', confirmProduction: true },
  );
  // Destructive in production: blocked even when confirmed.
  await assert.rejects(
    () => guards.enforce(
      { name: 'Prod', instanceUrl: 'https://acme.my.salesforce.com', environment: 'production' },
      { action: 'run tests', destructive: true, confirmProduction: true },
    ),
    /block destructive actions/,
  );
});

test('destructiveSteps finds api.delete in nested children', () => {
  const testCase = {
    steps: [
      { type: 'ui.screen', children: [{ type: 'api.delete', object: 'Lead' }] },
      { type: 'control.if', children: [], elseChildren: [{ type: 'api.delete', object: 'Case' }] },
      { type: 'api.create', object: 'Lead' },
    ],
  };
  assert.deepEqual(destructiveSteps(testCase), ['api.delete Lead', 'api.delete Case']);
});

/* ---------------- Data factory ---------------- */

function fakeDataApi() {
  const calls = { created: [], deleted: [], queries: [] };
  let nextId = 1;
  return {
    calls,
    async createRecords(object, records) {
      calls.created.push({ object, records });
      return records.map((record) => {
        if (record.LastName === 'Fail Me') {
          return { success: false, errors: [{ message: 'REQUIRED_FIELD_MISSING: Company' }] };
        }
        return { id: `00Q${nextId++}`, success: true, errors: [] };
      });
    },
    async deleteRecords(ids) {
      calls.deleted.push(ids);
      return ids.map((id) => ({ id, success: true, errors: [] }));
    },
    async query(soql) {
      calls.queries.push(soql);
      return { records: [] };
    },
    async queryAll(soql) {
      calls.queries.push(soql);
      return soql.includes('Lead') ? [{ Id: '00QEXTERNAL' }] : [];
    },
  };
}

test('data factory generates tagged records with {n}, lists and cleans up', async () => {
  const root = tempDir();
  const api = fakeDataApi();
  const service = new DataFactoryService({
    connection: async () => ({ instanceUrl: 'https://qa.my.salesforce.com', environment: 'sandbox', api }),
    projectRoot: () => root,
  });
  const records = await service.generate({
    object: 'Lead',
    count: 3,
    tag: 'nightly-1',
    fields: { LastName: 'Test {n}', Company: 'Acme {n}' },
  });
  assert.equal(records.length, 3);
  assert.equal(records[0].name, 'Test 1');
  assert.equal(records[2].name, 'Test 3');
  const sent = api.calls.created[0].records;
  assert.equal(sent[1].LastName, 'Test 2');
  assert.match(sent[0].Description, /\[orgsaathi:nightly-1\]/);
  assert.ok(sent[0].Email, 'seeded factory fields are kept under the overlay');
  assert.equal(service.list().length, 3);
  assert.equal(service.list('nightly-1').length, 3);
  assert.equal(service.list('other').length, 0);

  const cleanup = await service.cleanup('nightly-1');
  // 3 registry records + 1 org-side tag match from the sweep.
  assert.equal(cleanup.deleted, 4);
  assert.deepEqual(cleanup.failed, []);
  assert.equal(service.list().length, 0);
});

test('data factory without a connection errors meaningfully, never fakes records', async () => {
  const service = new DataFactoryService({
    connection: async () => null,
    projectRoot: () => tempDir(),
  });
  await assert.rejects(
    () => service.generate({ object: 'Lead', count: 1, tag: 't', fields: { LastName: 'X' } }),
    /No Salesforce org is connected/,
  );
  await assert.rejects(() => service.cleanup('t'), /No Salesforce org is connected/);
  await assert.rejects(
    () => service.generate({ object: 'Lead', count: 0, tag: 't', fields: { LastName: 'X' } }),
    /between 1 and 200/,
  );
  await assert.rejects(
    () => service.generate({ object: 'Lead', count: 1, tag: '', fields: { LastName: 'X' } }),
    /Tag is required/,
  );
});

test('data factory partial failure reports created count and keeps registry', async () => {
  const root = tempDir();
  const api = fakeDataApi();
  const service = new DataFactoryService({
    connection: async () => ({ instanceUrl: 'https://qa.my.salesforce.com', environment: 'sandbox', api }),
    projectRoot: () => root,
  });
  await assert.rejects(
    () => service.generate({
      object: 'Custom__c',
      count: 2,
      tag: 'partial',
      fields: { LastName: 'Fail Me' },
    }),
    /No Custom__c records were created/,
  );
  assert.equal(service.list().length, 0);
  // Custom object with exact panel fields works and is tracked.
  const created = await service.generate({
    object: 'Custom__c',
    count: 1,
    tag: 'partial',
    fields: { Name: 'Widget {n}' },
  });
  assert.equal(created[0].name, 'Widget 1');
  assert.equal(service.list('partial').length, 1);
});

/* ---------------- Jira config ---------------- */

function fakeCipher(available = true) {
  return {
    available: () => available,
    encrypt: (plain) => Buffer.from(`enc:${plain}`, 'utf8').toString('base64'),
    decrypt: (cipher) => Buffer.from(cipher, 'base64').toString('utf8').replace(/^enc:/, ''),
  };
}

test('jira config stores token encrypted only and never returns it', async () => {
  const store = memoryStore();
  const jira = new JiraConfigService({ store: () => store, cipher: fakeCipher() });
  assert.equal(jira.get(), null);
  const saved = await jira.save({
    baseUrl: 'https://team.atlassian.net/',
    email: 'qa@example.com',
    projectKey: 'qa',
    apiToken: 'secret-token-value',
  });
  assert.deepEqual(saved, {
    baseUrl: 'https://team.atlassian.net',
    email: 'qa@example.com',
    projectKey: 'QA',
    tokenSet: true,
  });
  assert.ok(!JSON.stringify(store.peek()).includes('secret-token-value'));
  assert.ok(!JSON.stringify(jira.get()).includes('secret-token-value'));
  // Saving again without a token keeps the stored one.
  const again = await jira.save({
    baseUrl: 'https://team.atlassian.net',
    email: 'qa@example.com',
    projectKey: 'QA',
  });
  assert.equal(again.tokenSet, true);
});

test('jira config refuses plain-text token storage and validates input', async () => {
  const store = memoryStore();
  const jira = new JiraConfigService({ store: () => store, cipher: fakeCipher(false) });
  await assert.rejects(
    () => jira.save({
      baseUrl: 'https://team.atlassian.net',
      email: 'qa@example.com',
      projectKey: 'QA',
      apiToken: 'secret-token-value',
    }),
    /never stores tokens in plain text/,
  );
  assert.equal(store.peek(), null);
  const jira2 = new JiraConfigService({ store: () => memoryStore(), cipher: fakeCipher() });
  await assert.rejects(
    () => jira2.save({ baseUrl: 'http://team.atlassian.net', email: 'nope', projectKey: 'QA', apiToken: 'x' }),
    /Jira is not configured correctly/,
  );
});

test('jira test connection reports account and project, errors without leaking token', async () => {
  const store = memoryStore();
  const seen = [];
  const fetchOk = async (url, init) => {
    seen.push({ url: String(url), auth: init.headers.Authorization });
    const body = String(url).endsWith('/myself')
      ? { displayName: 'QA Bot', emailAddress: 'qa@example.com' }
      : { name: 'Quality' };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const jira = new JiraConfigService({ store: () => store, cipher: fakeCipher(), fetch: fetchOk });
  const result = await jira.testConnection({
    baseUrl: 'https://team.atlassian.net',
    email: 'qa@example.com',
    projectKey: 'QA',
    apiToken: 'secret-token-value',
  });
  assert.deepEqual(result, { account: 'QA Bot', projectName: 'Quality' });
  assert.ok(seen.every((call) => call.auth.startsWith('Basic ')));

  const fetch401 = async () => new Response(
    JSON.stringify({ errorMessages: ['Unauthorized'] }),
    { status: 401, headers: { 'Content-Type': 'application/json' } },
  );
  const jiraBad = new JiraConfigService({ store: () => store, cipher: fakeCipher(), fetch: fetch401 });
  await assert.rejects(
    () => jiraBad.testConnection({
      baseUrl: 'https://team.atlassian.net',
      email: 'qa@example.com',
      projectKey: 'QA',
      apiToken: 'secret-token-value',
    }),
    (error) => /HTTP 401/.test(error.message) && !error.message.includes('secret-token-value'),
  );
});

/* ---------------- Wave 2A IPC handlers ---------------- */

test('wave2a handlers wire panels end to end and enforce guards', async () => {
  const root = tempDir();
  const audit = new AuditService({ projectRoot: () => root, actorName: () => 'Tester' });
  const guardsStore = memoryStore({
    allowedOrgs: [],
    prodGuard: true,
    blockDestructiveInProd: true,
  });
  const guards = new AdminGuardsService({ store: () => guardsStore });
  const api = fakeDataApi();
  const dataFactory = new DataFactoryService({
    connection: async () => ({ instanceUrl: 'https://acme.my.salesforce.com', environment: 'production', api }),
    projectRoot: () => root,
  });
  const jira = new JiraConfigService({ store: () => memoryStore(), cipher: fakeCipher() });
  const runner = new RunnerService({
    session: async () => ({
      instanceUrl: 'https://acme.my.salesforce.com',
      accessToken: 'token',
      frontDoorUrl: 'https://acme.my.salesforce.com/frontdoor',
    }),
    runsDir: path.join(root, 'runs'),
    onEvent: () => {},
    createDrivers: async () => ({ ui: { click: async () => {}, setField: async () => {}, readField: async () => '' }, api: {} }),
  });
  let confirmAnswer = false;
  const handlers = createWave2aHandlers({
    isProjectOpen: () => true,
    guards,
    audit,
    dataFactory,
    jira,
    runner,
    activeTarget: () => ({
      name: 'Prod',
      instanceUrl: 'https://acme.my.salesforce.com',
      environment: 'production',
    }),
    personaTarget: () => { throw new Error('That connection no longer exists.'); },
    confirmProduction: async () => confirmAnswer,
    showSavePdf: async (name) => path.join(root, name),
  });

  // Data factory generate + list + audit entry.
  const generated = await handlers['data-factory:generate']({
    object: 'Lead', count: 2, tag: 'ipc-tag', fields: { LastName: 'Test {n}' },
  });
  assert.equal(generated.ok, true);
  assert.equal(generated.value.length, 2);
  const listed = await handlers['data-factory:list']();
  assert.equal(listed.value.length, 2);

  // Guards get/save round-trip.
  const guardsNow = await handlers['admin-guards:get']();
  assert.equal(guardsNow.value.prodGuard, true);
  const guardsSaved = await handlers['admin-guards:save']({
    allowedOrgs: ['https://acme.my.salesforce.com'],
    prodGuard: true,
    blockDestructiveInProd: true,
  });
  assert.equal(guardsSaved.ok, true);

  // Jira save/get through handlers; token never in results.
  const jiraSaved = await handlers['jira:config-save']({
    baseUrl: 'https://team.atlassian.net',
    email: 'qa@example.com',
    projectKey: 'QA',
    apiToken: 'secret-token-value',
  });
  assert.equal(jiraSaved.ok, true);
  assert.ok(!JSON.stringify(jiraSaved).includes('secret-token-value'));

  // Debug start in production is refused without confirmation...
  const testCase = {
    formatVersion: 1,
    name: 'Guarded',
    steps: [{ id: 's1', type: 'data.setVariable', variable: 'A', value: '1' }],
  };
  const refused = await handlers['debug:start']({ testCase });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /production guard/);
  // ...and allowed once the user confirms in the dialog.
  confirmAnswer = true;
  const started = await handlers['debug:start']({ testCase });
  assert.equal(started.ok, true);
  assert.equal(started.value.status, 'paused');
  const resumed = await handlers['debug:resume'](started.value.sessionId);
  assert.equal(resumed.ok, true);
  await new Promise((resolve) => setTimeout(resolve, 50));
  const state = await handlers['debug:state'](started.value.sessionId);
  assert.equal(state.value.status, 'finished');
  assert.equal(state.value.record.status, 'passed');

  // PDF export writes a real PDF file.
  const exported = await handlers['runner:export-pdf-report'](state.value.record.id);
  assert.equal(exported.ok, true);
  const pdf = fs.readFileSync(exported.value.path);
  assert.equal(pdf.subarray(0, 4).toString(), '%PDF');

  // Audit log has the actions, newest first.
  const auditEntries = await handlers['audit:list']({ limit: 50 });
  const actions = auditEntries.value.map((entry) => entry.action);
  assert.ok(actions.includes('data.generated'));
  assert.ok(actions.includes('guards.updated'));
  assert.ok(actions.includes('jira.configured'));
  assert.ok(actions.includes('run.started'));
  assert.ok(actions.includes('run.reportExported'));
});
