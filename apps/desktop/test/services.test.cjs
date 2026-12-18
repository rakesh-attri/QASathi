'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  SalesforceService,
  DEFAULT_REDIRECT_URI,
} = require('../dist-electron/services/salesforce-service.js');
const { ProjectService } = require('../dist-electron/services/project-service.js');

function memoryStorage({ persisted = true } = {}) {
  let saved = null;
  return {
    load: () => saved,
    save: (connection) => {
      if (persisted) saved = connection;
      return persisted;
    },
    clear: () => {
      saved = null;
    },
    peek: () => saved,
  };
}

function tokenFetch(calls) {
  return async (url, init) => {
    calls.push({ url: String(url), body: String(init?.body ?? '') });
    return new Response(
      JSON.stringify({
        access_token: 'access-token-value',
        refresh_token: 'refresh-token-value',
        instance_url: 'https://example.my.salesforce.com',
        token_type: 'Bearer',
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };
}

test('connect builds a PKCE authorize URL and exchanges the code', async () => {
  const opened = [];
  const fetchCalls = [];
  const storage = memoryStorage();
  let loopbackOptions;
  const service = new SalesforceService({
    openExternal: async (url) => opened.push(url),
    storage,
    fetch: tokenFetch(fetchCalls),
    startLoopback: async (options) => {
      loopbackOptions = options;
      return {
        redirectUri: DEFAULT_REDIRECT_URI,
        port: options.port,
        waitForCode: async () => ({ code: 'auth-code', state: options.expectedState }),
        close: async () => undefined,
      };
    },
  });

  const status = await service.connect({ clientId: 'client-123', environment: 'sandbox' });

  assert.equal(loopbackOptions.port, 1717);
  assert.equal(loopbackOptions.path, '/callback');
  const authorize = new URL(opened[0]);
  assert.equal(authorize.origin, 'https://test.salesforce.com');
  assert.equal(authorize.pathname, '/services/oauth2/authorize');
  assert.equal(authorize.searchParams.get('response_type'), 'code');
  assert.equal(authorize.searchParams.get('client_id'), 'client-123');
  assert.equal(authorize.searchParams.get('redirect_uri'), 'http://localhost:1717/callback');
  assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(authorize.searchParams.get('code_challenge'));
  assert.equal(authorize.searchParams.get('state'), loopbackOptions.expectedState);
  assert.equal(authorize.searchParams.get('scope'), 'full refresh_token');

  assert.equal(fetchCalls.length, 1);
  assert.match(fetchCalls[0].url, /test\.salesforce\.com\/services\/oauth2\/token/);
  const body = new URLSearchParams(fetchCalls[0].body);
  assert.equal(body.get('grant_type'), 'authorization_code');
  assert.equal(body.get('code'), 'auth-code');
  assert.equal(body.get('redirect_uri'), 'http://localhost:1717/callback');
  assert.ok(body.get('code_verifier'));

  assert.deepEqual(status, {
    connected: true,
    instanceUrl: 'https://example.my.salesforce.com',
    environment: 'sandbox',
    refreshTokenStored: 'safe-storage',
  });
  assert.equal(storage.peek().refreshToken, 'refresh-token-value');
});

test('connect keeps the refresh token in memory only when secure storage is unavailable', async () => {
  const storage = memoryStorage({ persisted: false });
  const service = new SalesforceService({
    openExternal: async () => undefined,
    storage,
    fetch: tokenFetch([]),
    startLoopback: async (options) => ({
      redirectUri: DEFAULT_REDIRECT_URI,
      port: options.port,
      waitForCode: async () => ({ code: 'auth-code', state: options.expectedState }),
      close: async () => undefined,
    }),
  });

  const status = await service.connect({ clientId: 'client-123', environment: 'production' });
  assert.equal(status.connected, true);
  assert.equal(status.refreshTokenStored, 'memory-only');
  assert.match(status.warning, /memory only/);
  assert.equal(storage.peek(), null);
});

test('connect rejects an empty client ID and a non-localhost redirect', async () => {
  const service = new SalesforceService({
    openExternal: async () => undefined,
    storage: memoryStorage(),
  });
  await assert.rejects(
    service.connect({ clientId: '  ', environment: 'production' }),
    /Consumer Key/,
  );
  await assert.rejects(
    service.connect({
      clientId: 'client-123',
      environment: 'production',
      redirectUri: 'https://example.com/callback',
    }),
    /localhost/,
  );
});

test('describe refreshes silently from a stored connection and disconnect clears it', async () => {
  const storage = memoryStorage();
  storage.save({
    clientId: 'client-123',
    environment: 'production',
    instanceUrl: 'https://example.my.salesforce.com',
    refreshToken: 'stored-refresh',
  });
  const calls = [];
  const service = new SalesforceService({
    openExternal: async () => undefined,
    storage,
    fetch: async (url, init) => {
      calls.push(String(url));
      if (String(url).includes('/oauth2/token')) {
        return new Response(
          JSON.stringify({
            access_token: 'fresh-access',
            refresh_token: 'rotated-refresh',
            instance_url: 'https://example.my.salesforce.com',
            token_type: 'Bearer',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer fresh-access');
      return new Response(
        JSON.stringify({ name: 'Lead', label: 'Lead', fields: [] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    },
  });

  assert.equal(service.status().connected, true);
  const describe = await service.describeObject('Lead');
  assert.equal(describe.name, 'Lead');
  assert.equal(storage.peek().refreshToken, 'rotated-refresh');

  const after = service.disconnect();
  assert.deepEqual(after, { connected: false, refreshTokenStored: 'none' });
  assert.equal(storage.peek(), null);
  await assert.rejects(service.describeObject('Lead'), /No Salesforce org is connected/);
});

const validTestCase = {
  formatVersion: 1,
  name: 'Create and Convert Lead',
  connection: 'DemoEnv',
  steps: [{ id: 's1', type: 'salesforce.connect', connection: 'DemoEnv' }],
};

test('project open validates and returns the test case; cancel returns null', async () => {
  const files = new Map([['/tmp/lead.testcase.json', JSON.stringify(validTestCase)]]);
  const io = {
    read: async (path) => files.get(path),
    write: async (path, contents) => files.set(path, contents),
  };
  const service = new ProjectService(
    { showOpen: async () => '/tmp/lead.testcase.json', showSave: async () => null },
    io,
  );
  const opened = await service.open();
  assert.equal(opened.path, '/tmp/lead.testcase.json');
  assert.equal(opened.testCase.name, 'Create and Convert Lead');

  const cancelling = new ProjectService(
    { showOpen: async () => null, showSave: async () => null },
    io,
  );
  assert.equal(await cancelling.open(), null);
  assert.equal(await cancelling.save(validTestCase), null);
});

test('project open rejects invalid JSON and invalid test files readably', async () => {
  const ioFor = (contents) => ({
    read: async () => contents,
    write: async () => undefined,
  });
  const dialogs = { showOpen: async () => '/tmp/bad.json', showSave: async () => null };
  await assert.rejects(
    new ProjectService(dialogs, ioFor('not json')).open(),
    /not valid JSON/,
  );
  await assert.rejects(
    new ProjectService(dialogs, ioFor(JSON.stringify({ formatVersion: 1, steps: [] }))).open(),
    /has problems/,
  );
});

test('project save validates, writes pretty JSON, and suggests a file name', async () => {
  const files = new Map();
  let suggested;
  const service = new ProjectService(
    {
      showOpen: async () => null,
      showSave: async (defaultFileName) => {
        suggested = defaultFileName;
        return `/tmp/${defaultFileName}`;
      },
    },
    {
      read: async (path) => files.get(path),
      write: async (path, contents) => files.set(path, contents),
    },
  );
  const saved = await service.save(validTestCase);
  assert.equal(suggested, 'create-and-convert-lead.testcase.json');
  assert.equal(saved.path, '/tmp/create-and-convert-lead.testcase.json');
  assert.deepEqual(JSON.parse(files.get(saved.path)), validTestCase);
  await assert.rejects(service.save({ formatVersion: 1, name: 'x', steps: [] }), /before saving/);
});
