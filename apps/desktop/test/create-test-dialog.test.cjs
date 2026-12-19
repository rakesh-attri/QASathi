'use strict';

// Regression: Electron does not implement window.prompt/window.confirm,
// so create-test buttons that relied on them silently did nothing on
// Windows. Name entry must stay in an in-app dialog.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ProjectTreeService } = require('../dist-electron/services/studio-service.js');

test('renderer never uses window.prompt or window.confirm', () => {
  const rendererDir = path.join(__dirname, '..', 'src', 'renderer');
  for (const file of fs.readdirSync(rendererDir)) {
    if (!/\.(tsx|ts)$/.test(file)) continue;
    const source = fs.readFileSync(path.join(rendererDir, file), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    assert.doesNotMatch(source, /window\.prompt\s*\(/, `${file} uses window.prompt`);
    assert.doesNotMatch(source, /window\.confirm\s*\(/, `${file} uses window.confirm`);
  }
});

test('create-test dialog is wired to tree creation', () => {
  const app = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'renderer', 'App.tsx'), 'utf8');
  assert.match(app, /function NameDialog/);
  assert.match(app, /Create your first test/);
  assert.match(app, /treeCreateTest/);
});

test('creating a test writes a readable test case file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orgsaathi-create-'));
  const tree = new ProjectTreeService(dir);
  const nodes = tree.createTest('', 'Verify Create Flow', '');
  const created = nodes.find((n) => n.label === 'Verify Create Flow');
  assert.ok(created, 'created test appears in the tree');
  const { testCase } = tree.read(created.path);
  assert.equal(testCase.name, 'Verify Create Flow');
  assert.ok(testCase.steps.length >= 1);
});

test('step builder browser gets most of the window width', () => {
  const main = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'main', 'main.ts'), 'utf8');
  assert.match(main, /panelWidth = 380/);
  assert.match(main, /width - railWidth - panelWidth/);
  assert.doesNotMatch(main, /width - 330 - 400/);
});

test('creating a test stores the chosen Salesforce app', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orgsaathi-app-'));
  const tree = new ProjectTreeService(dir);
  tree.createFolder('', 'Sales Tests');
  const nodes = tree.createTest('Sales Tests', 'App Test', '', 'standard__Service');
  const folder = nodes.find((n) => n.label === 'Sales Tests');
  const created = folder.children.find((n) => n.label === 'App Test');
  assert.ok(created, 'test created inside chosen folder');
  const { testCase } = tree.read(created.path);
  assert.equal(testCase.salesforceApp, 'standard__Service');
  assert.throws(
    () => tree.createTest('', 'Bad App Test', '', 'Sales App!'),
    /salesforceApp/,
    'invalid app name rejected with meaningful error',
  );
});

test('step builder shows no dummy draft before capture', () => {
  const app = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'renderer', 'App.tsx'), 'utf8');
  assert.doesNotMatch(app, /Lead New|Lead Layout|Lead Status \(Status\)|Session 4/);
  assert.match(app, /Right-click a field, button, or text in the org to capture a step/);
  assert.match(app, /salesforceAppTargetPath\(currentTest\?\.salesforceApp\)/,
    'Step Builder opens the test app');
  const apps = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'renderer', 'salesforce-apps.ts'), 'utf8');
  assert.match(apps, /standard__Sales/);
  assert.match(apps, /\/lightning\/app\//);
});
