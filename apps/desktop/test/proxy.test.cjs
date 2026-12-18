'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  parseProxyEnv,
  applyProxyToSession,
  installProxyLoginHandler,
  configureProxyFromEnv,
} = require('../dist-electron/services/proxy-service.js');

test('no proxy env means no config (normal user machine untouched)', () => {
  assert.equal(parseProxyEnv({}), undefined);
  assert.equal(parseProxyEnv({ https_proxy: '' }), undefined);
  assert.equal(parseProxyEnv({ https_proxy: '   ' }), undefined);
  assert.equal(parseProxyEnv({ https_proxy: 'not a url' }), undefined);
});

test('parses authenticated https_proxy with host, port, credentials', () => {
  const config = parseProxyEnv({
    https_proxy: 'http://proxy-user:s3cret@proxy.example.com:3128',
  });
  assert.equal(config.server, 'http://proxy.example.com:3128');
  assert.equal(config.host, 'proxy.example.com');
  assert.equal(config.port, '3128');
  assert.equal(config.username, 'proxy-user');
  assert.equal(config.password, 's3cret');
  assert.equal(config.bypassRules, undefined);
});

test('https_proxy wins over HTTPS_PROXY; http variants are fallback', () => {
  assert.equal(
    parseProxyEnv({
      https_proxy: 'http://a.example.com:8080',
      HTTPS_PROXY: 'http://b.example.com:8080',
    }).host,
    'a.example.com',
  );
  assert.equal(
    parseProxyEnv({ HTTP_PROXY: 'http://c.example.com:8080' }).host,
    'c.example.com',
  );
});

test('percent-encoded credentials are decoded; default port applied', () => {
  const config = parseProxyEnv({
    https_proxy: 'http://user%40corp:p%40ss%3Aword@proxy.example.com',
  });
  assert.equal(config.username, 'user@corp');
  assert.equal(config.password, 'p@ss:word');
  assert.equal(config.port, '80');
  assert.equal(config.server, 'http://proxy.example.com:80');
});

test('no_proxy becomes semicolon bypass rules', () => {
  const config = parseProxyEnv({
    https_proxy: 'http://proxy.example.com:3128',
    no_proxy: 'localhost, 127.0.0.1,,.internal.example.com',
  });
  assert.equal(
    config.bypassRules,
    'localhost;127.0.0.1;.internal.example.com',
  );
});

function fakeSession() {
  return {
    proxyConfig: undefined,
    async setProxy(config) {
      this.proxyConfig = config;
    },
  };
}

function fakeApp() {
  return {
    loginHandler: undefined,
    registrations: 0,
    on(event, listener) {
      this.registrations += 1;
      if (event === 'login') this.loginHandler = listener;
    },
  };
}

test('applyProxyToSession sets proxy rules and bypass list', async () => {
  const session = fakeSession();
  const config = parseProxyEnv({
    https_proxy: 'http://proxy-user:s3cret@proxy.example.com:3128',
    no_proxy: 'localhost',
  });
  await applyProxyToSession(session, config);
  assert.deepEqual(session.proxyConfig, {
    proxyRules: 'http://proxy.example.com:3128',
    proxyBypassRules: 'localhost',
  });
});

test('login handler answers proxy auth only, never website auth', () => {
  const app = fakeApp();
  installProxyLoginHandler(
    app,
    parseProxyEnv({ https_proxy: 'http://proxy-user:s3cret@proxy.example.com:3128' }),
  );

  let prevented = false;
  let callbackArgs;
  app.loginHandler(
    { preventDefault: () => { prevented = true; } },
    null,
    null,
    { isProxy: true },
    (...args) => { callbackArgs = args; },
  );
  assert.equal(prevented, true);
  assert.deepEqual(callbackArgs, ['proxy-user', 's3cret']);

  app.loginHandler(
    { preventDefault: () => {} },
    null,
    null,
    { isProxy: false },
    (...args) => { callbackArgs = args; },
  );
  assert.deepEqual(callbackArgs, []);
});

test('installing the login handler twice does not stack handlers', () => {
  const app = fakeApp();
  const config = parseProxyEnv({ https_proxy: 'http://u:p@proxy.example.com:3128' });
  installProxyLoginHandler(app, config);
  installProxyLoginHandler(app, config);
  assert.equal(app.registrations, 1);
});

test('configureProxyFromEnv is a no-op without env, applies with env', async () => {
  const app = fakeApp();
  const untouched = fakeSession();
  assert.equal(await configureProxyFromEnv(app, [untouched], {}), undefined);
  assert.equal(untouched.proxyConfig, undefined);
  assert.equal(app.loginHandler, undefined);

  const session = fakeSession();
  const config = await configureProxyFromEnv(app, [session], {
    https_proxy: 'http://u:p@proxy.example.com:3128',
  });
  assert.equal(config.host, 'proxy.example.com');
  assert.equal(session.proxyConfig.proxyRules, 'http://proxy.example.com:3128');
  assert.equal(typeof app.loginHandler, 'function');
});
