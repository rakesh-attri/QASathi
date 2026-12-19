'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { persistSeedRefreshToken } = require('../dist-electron/services/seed-token.js');

function seedEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orgsaathi-seed-'));
  const file = path.join(dir, '.refresh');
  fs.writeFileSync(file, 'old-token', { mode: 0o644 });
  return {
    file,
    env: {
      ORGSAATHI_SEED_REFRESH_TOKEN_FILE: file,
      ORGSAATHI_SEED_INSTANCE_URL: 'https://example.my.salesforce.com',
      ORGSAATHI_SEED_CLIENT_ID: 'client-1',
    },
  };
}

const connection = (overrides = {}) => ({
  clientId: 'client-1',
  environment: 'production',
  instanceUrl: 'https://example.my.salesforce.com',
  refreshToken: 'rotated-token',
  ...overrides,
});

test('rotated token for the seeded connection is persisted back, mode 600', () => {
  const { file, env } = seedEnv();
  assert.equal(persistSeedRefreshToken(connection(), env), true);
  assert.equal(fs.readFileSync(file, 'utf8'), 'rotated-token');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test('a different org rotation never overwrites the seed file', () => {
  const { file, env } = seedEnv();
  assert.equal(
    persistSeedRefreshToken(
      connection({ instanceUrl: 'https://other.my.salesforce.com' }),
      env,
    ),
    false,
  );
  assert.equal(
    persistSeedRefreshToken(connection({ clientId: 'client-2' }), env),
    false,
  );
  assert.equal(fs.readFileSync(file, 'utf8'), 'old-token');
});

test('no seed file configured is a no-op', () => {
  assert.equal(persistSeedRefreshToken(connection(), {}), false);
});
