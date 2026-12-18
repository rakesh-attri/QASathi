'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  SettingsService,
  ProfilesService,
  PersonaService,
  ProjectTreeService,
} = require('../dist-electron/services/studio-service.js');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'orgsaathi-studio-'));
}

test('settings persist with defaults and validation of values', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'settings.json');
  const service = new SettingsService(file);
  assert.equal(service.get().density, 'comfortable');
  assert.equal(service.get().runner.recordVideo, true);
  service.update({ density: 'compact', runner: { pauseOnError: false } });
  const reloaded = new SettingsService(file);
  assert.equal(reloaded.get().density, 'compact');
  assert.equal(reloaded.get().runner.pauseOnError, false);
  assert.equal(reloaded.get().runner.screenshotOnFailure, true);
  // Invalid values fall back to safe defaults.
  fs.writeFileSync(file, JSON.stringify({ density: 'huge', defaultEnvironment: 'moon' }));
  const sanitized = new SettingsService(file);
  assert.equal(sanitized.get().density, 'comfortable');
  assert.equal(sanitized.get().defaultEnvironment, 'sandbox');
});

test('environment profiles CRUD, active selection, variable sanitizing', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'profiles.json');
  const service = new ProfilesService(file);
  assert.equal(service.active().name, 'Sandbox');
  service.save({
    id: 'qa',
    name: 'QA Sandbox',
    connection: 'QA Org',
    variables: { TestCompany: 'Acme QA', 'bad name': 'x', '9lives': 'y' },
  });
  service.setActive('qa');
  const reloaded = new ProfilesService(file);
  assert.equal(reloaded.active().name, 'QA Sandbox');
  assert.deepEqual(reloaded.active().variables, { TestCompany: 'Acme QA' });
  reloaded.remove('qa');
  assert.notEqual(reloaded.list().activeId, 'qa');
  assert.throws(() => reloaded.setActive('missing'), /no longer exists/);
});

test('personas store encrypted tokens, switch active, never expose tokens', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'personas.json');
  const cipher = {
    available: () => true,
    encrypt: (plain) => Buffer.from(plain).toString('base64'),
    decrypt: (cipherText) => Buffer.from(cipherText, 'base64').toString(),
  };
  const service = new PersonaService(file, cipher);
  service.upsert('DemoEnv', {
    clientId: 'client-1',
    environment: 'sandbox',
    instanceUrl: 'https://demo.my.salesforce.com',
    refreshToken: 'token-demo',
  });
  service.upsert('Sales User', {
    clientId: 'client-2',
    environment: 'production',
    instanceUrl: 'https://sales.my.salesforce.com',
    refreshToken: 'token-sales',
  });
  const list = service.list();
  assert.equal(list.length, 2);
  assert.equal(list.find((p) => p.active).name, 'Sales User');
  assert.ok(!JSON.stringify(list).includes('token-'));
  assert.ok(!fs.readFileSync(file, 'utf8').includes('token-demo'));
  const demo = list.find((p) => p.name === 'DemoEnv');
  const connection = service.activate(demo.id);
  assert.equal(connection.refreshToken, 'token-demo');
  assert.equal(service.list().find((p) => p.active).name, 'DemoEnv');
  service.remove(demo.id);
  assert.equal(service.list().length, 1);
});

test('personas without secure storage keep tokens in memory only', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'personas.json');
  const cipher = { available: () => false, encrypt: () => '', decrypt: () => '' };
  const service = new PersonaService(file, cipher);
  service.upsert('DemoEnv', {
    clientId: 'client-1',
    environment: 'sandbox',
    instanceUrl: 'https://demo.my.salesforce.com',
    refreshToken: 'token-memory',
  });
  assert.equal(service.list()[0].tokenStored, 'memory-only');
  assert.ok(!fs.readFileSync(file, 'utf8').includes('token-memory'));
  // A fresh process has no token and activation explains that.
  const reloaded = new PersonaService(file, cipher);
  assert.equal(reloaded.list()[0].tokenStored, 'none');
  assert.throws(() => reloaded.activate(reloaded.list()[0].id), /no stored sign-in/);
});

test('project tree create, rename, duplicate, delete with validation', () => {
  const dir = tmpDir();
  const tree = new ProjectTreeService(path.join(dir, 'project'));
  tree.createFolder('', 'Sales');
  let nodes = tree.createTest('Sales', 'Create and Convert Lead', 'DemoEnv');
  assert.equal(nodes[0].children[0].label, 'Create and Convert Lead');
  assert.equal(nodes[0].children[0].badge, '1');
  const rel = nodes[0].children[0].path;
  const opened = tree.read(rel);
  assert.equal(opened.testCase.name, 'Create and Convert Lead');
  assert.equal(opened.testCase.connection, 'DemoEnv');

  nodes = tree.duplicate(rel);
  assert.equal(nodes[0].children.length, 2);
  assert.ok(nodes[0].children.some((n) => n.label === 'Create and Convert Lead copy'));

  nodes = tree.rename(rel, 'Lead Conversion E2E');
  assert.ok(nodes[0].children.some((n) => n.label === 'Lead Conversion E2E'));
  const renamed = nodes[0].children.find((n) => n.label === 'Lead Conversion E2E');
  assert.equal(tree.read(renamed.path).testCase.name, 'Lead Conversion E2E');

  nodes = tree.remove(renamed.path);
  assert.equal(nodes[0].children.length, 1);
  nodes = tree.remove('Sales');
  assert.equal(nodes.length, 0);
  assert.throws(() => tree.createTest('', '  ', 'DemoEnv'), /name/);
  assert.throws(() => tree.read('../outside.testcase.json'), /outside the project/);
});
