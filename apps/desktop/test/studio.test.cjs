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
  ProjectStore,
  RecentProjectsService,
  PROJECT_FILE,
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
  // First run: no seeded profile claiming a connected environment.
  assert.equal(service.active(), null);
  assert.deepEqual(service.list().profiles, []);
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

test('first run: clean defaults, no demo seed data', () => {
  const dir = tmpDir();
  const settings = new SettingsService(path.join(dir, 'settings.json'));
  assert.equal(settings.get().defaultConnectionName, '');

  const profiles = new ProfilesService(path.join(dir, 'profiles.json'));
  assert.deepEqual(profiles.list(), { profiles: [], activeId: null });
  assert.equal(profiles.active(), null);

  // Empty project folder: no preloaded tests.
  const tree = new ProjectTreeService(path.join(dir, 'project'));
  assert.deepEqual(tree.list(), []);

  // Creating a test before connecting an org must not invent a
  // DemoEnv connection or a connect step.
  const nodes = tree.createTest('', 'My First Test', '');
  assert.equal(nodes.length, 1);
  const created = tree.read(nodes[0].path);
  assert.equal(created.testCase.name, 'My First Test');
  assert.equal(created.testCase.connection, undefined);
  assert.equal(created.testCase.steps.length, 1);
  assert.equal(created.testCase.steps[0].type, 'utility.comment');
});

test('project-first: metadata lives in orgsaathi.project.json inside the folder', () => {
  const dir = tmpDir();
  const folder = path.join(dir, 'sales-regression');
  assert.equal(ProjectStore.exists(folder), false);
  assert.throws(() => ProjectStore.open(folder), /not an OrgSaathi project/);

  const store = ProjectStore.create(folder, 'Sales Regression');
  assert.equal(store.name, 'Sales Regression');
  assert.ok(fs.existsSync(path.join(folder, PROJECT_FILE)));
  assert.throws(() => ProjectStore.create(folder, 'Again'), /already contains/);

  // Settings, profiles and connections persist as project-file sections.
  const settings = new SettingsService(store.section('settings'));
  settings.update({ defaultConnectionName: 'QA Org' });
  const profiles = new ProfilesService(store.section('profiles'));
  profiles.save({ id: 'qa', name: 'QA Sandbox', connection: 'QA Org', variables: {} });
  profiles.setActive('qa');
  const cipher = {
    available: () => true,
    encrypt: (plain) => Buffer.from(plain).toString('base64'),
    decrypt: (cipherText) => Buffer.from(cipherText, 'base64').toString(),
  };
  const personas = new PersonaService(store.section('connections'), cipher);
  personas.upsert('QA Org', {
    clientId: 'client-1',
    environment: 'sandbox',
    instanceUrl: 'https://qa.my.salesforce.com',
    refreshToken: 'token-qa',
  });

  const raw = JSON.parse(fs.readFileSync(path.join(folder, PROJECT_FILE), 'utf8'));
  assert.equal(raw.name, 'Sales Regression');
  assert.equal(raw.settings.defaultConnectionName, 'QA Org');
  assert.equal(raw.profiles.activeId, 'qa');
  assert.equal(raw.connections.personas[0].name, 'QA Org');
  assert.ok(!JSON.stringify(raw).includes('token-qa'), 'no plaintext token in project file');

  // Reopening the project restores everything, including the sign-in.
  const reopened = ProjectStore.open(folder);
  assert.equal(new SettingsService(reopened.section('settings')).get().defaultConnectionName, 'QA Org');
  assert.equal(new ProfilesService(reopened.section('profiles')).active().name, 'QA Sandbox');
  const reopenedPersonas = new PersonaService(reopened.section('connections'), cipher);
  assert.equal(reopenedPersonas.activeConnection().refreshToken, 'token-qa');
  reopened.rename('Sales Regression Suite');
  assert.equal(ProjectStore.open(folder).name, 'Sales Regression Suite');

  // Recent projects registry: paths only, most recent first.
  const recents = new RecentProjectsService(path.join(dir, 'recent-projects.json'));
  recents.touch('Sales Regression Suite', folder);
  recents.touch('Other', path.join(dir, 'other'));
  recents.touch('Sales Regression Suite', folder);
  assert.deepEqual(recents.list().map((r) => r.name), ['Sales Regression Suite', 'Other']);
  recents.remove(folder);
  assert.deepEqual(recents.list().map((r) => r.name), ['Other']);
});
