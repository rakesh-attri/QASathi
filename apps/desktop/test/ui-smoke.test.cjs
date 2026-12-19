'use strict';

/**
 * Automated UI smoke suite: launches the real Electron app headlessly
 * (xvfb) with a fresh user-data dir, clicks every rail item and header
 * button, and asserts a visible effect for each. A dead button fails
 * this suite, so dead clicks cannot ship again.
 *
 * Skips cleanly when Electron/xvfb are unavailable (e.g. some CI
 * images); on a dev machine it runs for real.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DESKTOP = path.join(__dirname, '..');
const ELECTRON = path.join(DESKTOP, '..', '..', 'node_modules', '.bin', 'electron');
const PORT = 9231;
const hasXvfb = spawnSync('which', ['xvfb-run']).status === 0;
const hasElectron = fs.existsSync(ELECTRON);
const skip = !hasXvfb || !hasElectron
  ? `needs xvfb-run and electron (xvfb=${hasXvfb}, electron=${hasElectron})`
  : false;

let child;
let cdp;
let userData;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, what, timeoutMs = 60000) {
  const start = Date.now();
  for (;;) {
    try {
      const value = await fn();
      if (value) return value;
    } catch { /* retry */ }
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${what}`);
    await wait(800);
  }
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) entry.reject(new Error(JSON.stringify(msg.error)));
        else entry.resolve(msg.result);
      }
    });
  }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });
    return new Cdp(ws);
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  async eval(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression, awaitPromise: true, returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error('eval failed: ' +
        (result.exceptionDetails.exception?.description ?? '').slice(0, 300));
    }
    return result.result.value;
  }
}

const clickText = (text) => `(() => {
  const els = [...document.querySelectorAll('button')];
  const el = els.find(e => (e.innerText || '').trim() === ${JSON.stringify(text)})
    || els.find(e => (e.innerText || '').includes(${JSON.stringify(text)}));
  if (!el) return 'NOT_FOUND';
  el.click();
  return 'CLICKED';
})()`;

const clickLabel = (label) => `(() => {
  const el = document.querySelector('[aria-label=${JSON.stringify(label)}]');
  if (!el) return 'NOT_FOUND';
  el.click();
  return 'CLICKED';
})()`;

async function bodyHas(text) {
  return cdp.eval(`document.body.innerText.includes(${JSON.stringify(text)})`);
}

async function clickAndExpect(name, action, expectedText) {
  const clicked = await cdp.eval(action);
  assert.equal(clicked, 'CLICKED', `${name}: button not found`);
  try {
    await waitFor(async () => (await bodyHas(expectedText)) || null,
      `${name} to show "${expectedText}"`, 15000);
  } catch (error) {
    const body = await cdp.eval(`document.body.innerText.slice(0, 800)`);
    throw new Error(`${error.message}\nBody: ${body.replace(/\n+/g, ' | ')}`);
  }
}

before(async () => {
  if (skip) return;
  userData = fs.mkdtempSync(path.join(os.tmpdir(), 'orgsaathi-ui-smoke-'));
  child = spawn('xvfb-run', [
    '-a', '-s', '-screen 0 1440x900x24',
    ELECTRON, '.', '--no-sandbox',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${userData}`,
  ], { cwd: DESKTOP, env: { ...process.env }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  const target = await waitFor(async () => {
    const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
    const list = await res.json();
    return list.find((t) => t.type === 'page' && /index\.html/.test(t.url));
  }, 'renderer target');
  cdp = await Cdp.connect(target.webSocketDebuggerUrl);
  await waitFor(async () => (await bodyHas('Create project')) || null, 'Projects home');
});

after(() => {
  if (child) {
    try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill('SIGTERM'); }
  }
  if (userData) fs.rmSync(userData, { recursive: true, force: true });
});

test('fresh launch: Projects home, no dummy or seed data', { skip }, async () => {
  assert.equal(await bodyHas('Create project'), true);
  assert.equal(await bodyHas('Recent projects'), true);
  assert.equal(await bodyHas('Create and Convert Lead'), false, 'no seeded test');
  assert.equal(await bodyHas('DemoEnv'), false, 'no seeded connection');
  assert.equal(await bodyHas('Sales Regression Suite'), false, 'no seeded project');
  assert.equal(await bodyHas('Sharma'), false, 'no seeded step data');
});

test('create project from Projects home opens empty welcome', { skip }, async () => {
  await cdp.eval(`(() => {
    const input = document.querySelector('input[placeholder*="Sales Regression"]')
      || document.querySelector('.projects-home input');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'Smoke Project');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return input.value;
  })()`);
  await clickAndExpect('Create project', clickText('Create project'), 'Create your first test');
  assert.equal(await bodyHas('No connection yet'), true);
  assert.equal(await bodyHas('No tests yet'), true);
});

test('state logic: Run/Save/Palette/Step Builder disabled with hints when no test', { skip }, async () => {
  const states = await cdp.eval(`(() => {
    const byText = (t) => [...document.querySelectorAll('button')]
      .find(e => (e.innerText || '').trim() === t);
    const info = (t) => { const b = byText(t); return b ? { disabled: b.disabled, title: b.title } : null; };
    return { run: info('Run test'), save: info('Save'), palette: info('Palette'), builder: info('Step Builder') };
  })()`);
  assert.equal(states.run.disabled, true);
  assert.match(states.run.title, /Create or open a test first/);
  assert.equal(states.save.disabled, true);
  assert.match(states.save.title, /Create or open a test first/);
  assert.equal(states.palette.disabled, true);
  assert.equal(states.builder.disabled, true);
});

test('New test dialog creates and opens the test', { skip }, async () => {
  await clickAndExpect('Create your first test', clickText('Create your first test'), 'New test case');
  const dialog = await cdp.eval(`Boolean(document.querySelector('.name-dialog'))`);
  assert.equal(dialog, true, 'name dialog must appear (window.prompt is dead in Electron)');
  await cdp.eval(`(() => {
    const input = document.querySelector('.name-dialog input');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'Smoke Lead Test');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return input.value;
  })()`);
  await clickAndExpect('Create test submit', clickText('Create test'), 'Smoke Lead Test');
  await waitFor(async () => (await cdp.eval(`!document.querySelector('.name-dialog')`)) || null,
    'create dialog to close', 15000);
  const dialogGone = await cdp.eval(`!document.querySelector('.name-dialog')`);
  assert.equal(dialogGone, true, 'dialog closes after create');
});

test('New folder dialog creates a folder', { skip }, async () => {
  await clickAndExpect('New folder', `(() => {
    const els = [...document.querySelectorAll('.tree-toolbar button')];
    const el = els.find(e => (e.innerText || '').includes('New folder'));
    if (!el) return 'NOT_FOUND'; el.click(); return 'CLICKED'; })()`, 'Create folder');
  await cdp.eval(`(() => {
    const input = document.querySelector('.name-dialog input');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'Smoke Folder');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return input.value;
  })()`);
  await clickAndExpect('Create folder submit', clickText('Create folder'), 'Smoke Folder');
});

test('every rail item shows a distinct view', { skip }, async () => {
  await clickAndExpect('Files rail', clickText('Files'), 'Project files');
  assert.equal(await bodyHas('Smoke Lead Test'), true, 'Files lists the test file');
  await clickAndExpect('Plans rail', clickText('Plans'), 'Test Management');
  await clickAndExpect('Executions rail', clickText('Executions'), 'Run history');
  await clickAndExpect('Explorer rail', clickText('Explorer'), 'Org Explorer');
  await clickAndExpect('Settings rail', clickText('Settings'), 'Environment Profiles');
  await clickAndExpect('Tests rail', clickText('Tests'), 'All Tests');
});

test('tree and editor tabs respond', { skip }, async () => {
  await clickAndExpect('Recent tab', clickText('Recent'), 'Smoke Lead Test');
  await clickAndExpect('Favourites tab', clickText('Favourites'), 'No favourites yet');
  await clickAndExpect('All Tests tab', clickText('All Tests'), 'Smoke Lead Test');
  await clickAndExpect('Assertions tab', clickText('Result Assertions'), 'Result Assertions');
  await clickAndExpect('Data tab', clickText('Data Sources'), 'Data Sources');
  await clickAndExpect('Step Settings tab', clickText('Step Settings'), 'Smoke Lead Test');
});

test('header panels open and close', { skip }, async () => {
  await clickAndExpect('Palette', clickText('Palette'), 'Step Palette');
  await clickAndExpect('Close palette', clickLabel('Close palette'), 'Smoke Lead Test');
  await clickAndExpect('Connections', clickText('Connections'), 'Consumer Key');
  await clickAndExpect('Close connections', clickLabel('Close connections'), 'Smoke Lead Test');
  await clickAndExpect('AI Assistant', clickText('AI Assistant'), 'AI Authoring');
  await clickAndExpect('Add Step', clickText('Add Step'), 'Step Palette');
  await cdp.eval(clickLabel('Close palette'));
  await wait(600);
});

test('assertion steps are configurable in the editor', { skip }, async () => {
  // Palette -> Assert Message: expectedMessage field must be editable.
  await clickAndExpect('Palette for assert', clickText('Palette'), 'Step Palette');
  await clickAndExpect('Assert Message tile', clickText('Assert Message'), 'ExpectedMessage');
  const setField = async (label, value) => cdp.eval(`(() => {
    const labels = [...document.querySelectorAll('.editor-card label, .editor-card .field-label')];
    const lab = labels.find(l => (l.innerText || '').trim().toLowerCase().startsWith(${JSON.stringify(label)}.toLowerCase()));
    const input = lab ? lab.querySelector('input') : null;
    if (!input) return 'NOT_FOUND';
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return input.value + '|' + (lab.innerText || '').trim();
  })()`);
  assert.match(await setField('expectedMessage', 'Lead was created'), /^Lead was created\|/);
  assert.equal(await bodyHas('Check the message "Lead was created" is shown'), true,
    'checklist wording updates from the edited expected message');
  // Palette -> Read / Assert: optional expected + contains fields exist.
  await clickAndExpect('Palette for read assert', clickText('Palette'), 'Step Palette');
  await clickAndExpect('Read / Assert tile', clickText('Read / Assert'), 'Expected (Optional)');
  assert.equal(await bodyHas('Contains (Optional)'), true, 'contains field shown');
  assert.match(await setField('expected', 'New'), /^New\|/);
  await wait(800);
  const inputValues = await cdp.eval(`JSON.stringify([...document.querySelectorAll('.editor-card input')].map(x=>x.value))`);
  assert.equal(await bodyHas('Check the Status field equals New'), true,
    'readAssert wording shows expected value, inputs=' + inputValues);
});

test('transport controls respond', { skip }, async () => {
  await clickAndExpect('Next step', clickLabel('Next step'), 'Selected step');
  await clickAndExpect('Previous step', clickLabel('Previous step'), 'Selected step');
  const stopState = await cdp.eval(`(() => {
    const b = document.querySelector('[aria-label="Stop"]');
    return b ? { disabled: b.disabled, title: b.title } : null;
  })()`);
  assert.equal(stopState.disabled, true, 'Stop disabled when no run in progress');
  assert.match(stopState.title, /No run in progress/);
});

test('Save persists and confirms visibly', { skip }, async () => {
  await clickAndExpect('Save', clickText('Save'), 'Saved');
});

test('Step Builder disabled without connection, with meaningful hint', { skip }, async () => {
  const state = await cdp.eval(`(() => {
    const b = [...document.querySelectorAll('button')]
      .find(e => (e.innerText || '').trim() === 'Step Builder');
    return b ? { disabled: b.disabled, title: b.title } : null;
  })()`);
  assert.equal(state.disabled, true, 'Step Builder must be disabled without a connection');
  assert.match(state.title, /Connect an org first/);
  const run = await cdp.eval(`(() => {
    const b = [...document.querySelectorAll('button')]
      .find(e => (e.innerText || '').trim() === 'Run test');
    return b ? { disabled: b.disabled, title: b.title } : null;
  })()`);
  assert.equal(run.disabled, true, 'Run must be disabled without a connection');
  assert.match(run.title, /Connect an org first/);
});

test('validations: duplicate and invalid test names show plain-English errors', { skip }, async () => {
  await clickAndExpect('New test', clickText('New test'), 'New test case');
  const setName = async (value) => cdp.eval(
    "(() => { const input = document.querySelector('.name-dialog input');" +
    " const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;" +
    ' setter.call(input, ' + JSON.stringify(value) + ');' +
    " input.dispatchEvent(new Event('input', { bubbles: true })); return input.value; })()");
  await setName('Smoke Lead Test');
  await clickAndExpect('duplicate submit', clickText('Create test'), 'already exists');
  await setName('Bad/Name');
  await clickAndExpect('invalid submit', clickText('Create test'), 'cannot contain');
  await setName('');
  await clickAndExpect('empty submit', clickText('Create test'), 'is required');
  await cdp.eval(clickText('Cancel'));
  await wait(600);
});

test('Step Builder target is Lightning home, not Leads', { skip: false }, () => {
  const app = fs.readFileSync(path.join(DESKTOP, 'src', 'renderer', 'App.tsx'), 'utf8');
  assert.match(app, /openCaptureOrg\('\/lightning\/page\/home'\)/);
  assert.doesNotMatch(app, /openCaptureOrg\('\/lightning\/o\/Lead/);
});

test('no dummy data in normal launch paths', { skip: false }, () => {
  const data = fs.readFileSync(path.join(DESKTOP, 'src', 'renderer', 'data.ts'), 'utf8');
  assert.doesNotMatch(data, /demoInitialSteps|demoTestCase|demoConnections|leadMetadata/);
  const app = fs.readFileSync(path.join(DESKTOP, 'src', 'renderer', 'App.tsx'), 'utf8');
  assert.doesNotMatch(app, /bundled demo metadata/);
});
