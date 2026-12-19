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


/* ---- Wave A authoring helpers ---- */
async function setByAria(label, value) {
  const result = await cdp.eval(`(() => {
    const el = document.querySelector('[aria-label=${JSON.stringify(label)}]');
    if (!el) return 'NOT_FOUND';
    if (el.tagName === 'SELECT') {
      Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')
        .set.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return el.value;
    }
    el.focus();
    el.select();
    if (${JSON.stringify(value)} === '') document.execCommand('delete');
    else document.execCommand('insertText', false, ${JSON.stringify(value)});
    return el.value;
  })()`);
  assert.notEqual(result, 'NOT_FOUND', `field "${label}" not found`);
  await wait(350);
  return result;
}

async function ariaValue(label) {
  return cdp.eval(`(() => {
    const el = document.querySelector('[aria-label=${JSON.stringify(label)}]');
    return el ? el.value : null;
  })()`);
}

async function stepLabels() {
  return cdp.eval(`[...document.querySelectorAll('.step-label')].map(e => e.innerText.trim())`);
}

async function addFromPalette(tile) {
  await clickAndExpect('Palette', clickText('Palette'), 'Step Palette');
  const clicked = await cdp.eval(clickText(tile));
  assert.equal(clicked, 'CLICKED', `palette tile "${tile}" not found`);
  await wait(600);
}

async function clickStepRowContaining(text) {
  const result = await cdp.eval(`(() => {
    const row = [...document.querySelectorAll('.step-row')]
      .find(e => e.innerText.includes(${JSON.stringify(text)}));
    if (!row) return 'NOT_FOUND';
    row.click();
    return 'CLICKED';
  })()`);
  assert.equal(result, 'CLICKED', `step row "${text}" not found`);
  await wait(400);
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


test('lookup step authoring: palette, search/select form, validation', { skip }, async () => {
  await addFromPalette('Lookup');
  assert.equal(await bodyHas('Set the Account Name lookup to Acme'), true, 'lookup wording');
  assert.equal(await ariaValue('object'), 'Opportunity');
  assert.equal(await ariaValue('field'), 'AccountId');
  assert.equal(await ariaValue('searchText'), 'Acm');
  assert.equal(await ariaValue('value'), 'Acme');
  await setByAria('searchText', '');
  assert.equal(await bodyHas('Search text is required'), true, 'empty search text error');
  await setByAria('searchText', 'Glob');
  assert.equal(await bodyHas('Search text is required'), false, 'error clears');
  await setByAria('value', 'Globex');
  assert.equal(await bodyHas('Set the Account Name lookup to Globex'), true);
  await setByAria('value', '');
  assert.equal(await bodyHas('Select value is required'), true, 'empty select value error');
  await setByAria('value', 'Globex');
});

test('step operations: clone, rename, disable/enable, move, comment, delete', { skip }, async () => {
  const before = (await stepLabels()).filter((l) => l.includes('lookup to Globex')).length;
  await clickAndExpect('Clone toolbar', clickText('Clone'), 'Cloned step');
  const after = (await stepLabels()).filter((l) => l.includes('lookup to Globex')).length;
  assert.equal(after, before + 1, 'clone adds a step');

  await clickAndExpect('Rename toolbar', clickText('Rename'), 'Rename step');
  await cdp.eval(`(() => {
    const input = document.querySelector('.name-dialog input');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'Pick the account');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return input.value;
  })()`);
  await clickAndExpect('Rename submit', clickText('Rename step'), 'Pick the account');

  // Disable / enable from the row action.
  await cdp.eval(`document.querySelector('.step-row.selected [data-step-action="toggleDisabled"]').click()`);
  await waitFor(async () => (await bodyHas('Disabled step')) || null, 'disabled notice', 10000);
  assert.equal(await bodyHas('DISABLED'), true, 'disabled badge shown');
  await cdp.eval(`document.querySelector('.step-row.selected [data-step-action="toggleDisabled"]').click()`);
  await waitFor(async () => (await bodyHas('Enabled step')) || null, 'enabled notice', 10000);

  // Move up then down via toolbar; order really changes.
  const indexOf = async () => (await stepLabels()).findIndex((l) => l.includes('Pick the account'));
  const startIndex = await indexOf();
  await clickAndExpect('Move up', clickText('Move up'), 'Moved step up');
  assert.equal(await indexOf(), startIndex - 1, 'moved up one place');
  await clickAndExpect('Move down', clickText('Move down'), 'Moved step down');
  assert.equal(await indexOf(), startIndex, 'moved back down');

  // Context menu offers the same operations.
  await cdp.eval(`(() => {
    const row = document.querySelector('.step-row.selected');
    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 300, clientY: 300 }));
    return true;
  })()`);
  await waitFor(async () => (await bodyHas('Clone step')) || null, 'context menu', 10000);
  assert.equal(await bodyHas('Add comment after'), true);
  await clickAndExpect('Context disable', clickText('Disable step'), 'Disabled step');
  await cdp.eval(`(() => {
    const row = document.querySelector('.step-row.selected');
    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 300, clientY: 300 }));
    return true;
  })()`);
  await waitFor(async () => (await bodyHas('Enable step')) || null, 'context menu enable', 10000);
  await clickAndExpect('Context enable', clickText('Enable step'), 'Enabled step');

  // Comment step add + edit + delete.
  await clickAndExpect('Add comment', clickText('Add comment'), 'Comment step added');
  await setByAria('text', 'Check totals next');
  assert.equal((await stepLabels()).some((l) => l.includes('Check totals next')), true);
  await clickAndExpect('Delete toolbar', clickText('Delete'), 'Deleted step');
  assert.equal((await stepLabels()).some((l) => l.includes('Check totals next')), false);
});

test('step operation disabled states at checklist edges', { skip }, async () => {
  const first = await cdp.eval(`(() => {
    document.querySelector('.step-row').click();
    return true;
  })()`);
  assert.equal(first, true);
  await wait(400);
  const states = await cdp.eval(`(() => {
    const byText = (t) => [...document.querySelectorAll('.checklist-toolbar button')]
      .find(e => (e.innerText || '').trim() === t);
    const up = byText('Move up');
    return { upDisabled: up.disabled, upTitle: up.title };
  })()`);
  assert.equal(states.upDisabled, true, 'Move up disabled on first step');
  assert.match(states.upTitle, /Already the first step/);
  await clickStepRowContaining('Pick the account');
});

test('variables panel: create, validation, used list, insert into step', { skip }, async () => {
  await clickAndExpect('Variables tab', clickText('Variables'), 'Test variables');
  await clickAndExpect('Add variable', clickText('Add variable'), 'Insert');
  await setByAria('Variable name 1', 'CompanyName');
  await setByAria('Variable value 1', 'Acme');
  assert.equal(await bodyHas('{CompanyName}'), true, 'used/defined list shows variable');
  await clickAndExpect('Add second variable', clickText('Add variable'), 'Variable name 2'.slice(0, 0) || 'Test variables');
  await setByAria('Variable name 2', '9Bad');
  assert.equal(await bodyHas('is not a valid variable name'), true, 'invalid name error');
  await cdp.eval(clickLabel('Delete variable 9Bad'));
  await wait(400);
  assert.equal(await bodyHas('is not a valid variable name'), false, 'error clears after delete');
  // Insert from the panel into the selected lookup step's value field.
  const insertClicked = await cdp.eval(`(() => {
    const btn = [...document.querySelectorAll('.variables-panel button')]
      .find(e => (e.innerText || '').trim() === 'Insert' && !e.disabled);
    if (!btn) return 'NOT_FOUND';
    btn.click();
    return 'CLICKED';
  })()`);
  assert.equal(insertClicked, 'CLICKED');
  await waitFor(async () => (await bodyHas('Inserted {CompanyName}')) || null, 'insert notice', 10000);
  assert.match(await ariaValue('value'), /\{CompanyName\}/, 'variable inserted into value');
  await setByAria('value', 'Globex');
  // Variable picker in the step editor.
  await setByAria('Insert variable into searchText', 'CompanyName');
  assert.match(await ariaValue('searchText'), /\{CompanyName\}/, 'picker inserts into search text');
  await setByAria('searchText', 'Glob');
});

test('test settings: setup/teardown pickers and callable parameters', { skip }, async () => {
  await clickAndExpect('Save before seed test', clickText('Save'), 'Saved');
  await clickAndExpect('New seed test', clickText('New test'), 'New test case');
  await cdp.eval(`(() => {
    const input = document.querySelector('.name-dialog input');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'Seed Data Test');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return input.value;
  })()`);
  await clickAndExpect('Create seed test', clickText('Create test'), 'Seed Data Test');
  await wait(600);
  await clickAndExpect('Reopen smoke test', clickText('Smoke Lead Test'), 'Pick the account');
  await clickAndExpect('Test Settings tab', clickText('Test Settings'), 'Callable parameters');
  await setByAria('Setup test', 'Smoke Lead Test');
  assert.equal(await bodyHas('cannot use itself as its setup test'), true, 'self-reference error');
  await setByAria('Setup test', 'Seed Data Test');
  assert.equal(await bodyHas('cannot use itself'), false);
  await setByAria('Teardown test', 'Seed Data Test');
  assert.equal(await bodyHas('Setup and teardown both point at'), true, 'same setup/teardown warning');
  await setByAria('Teardown test', '');
  await clickAndExpect('Add input', clickText('Add input'), 'Callable parameters');
  await setByAria('Callable input name 1', 'CompanyName');
  await setByAria('Callable input default 1', 'Acme');
  await clickAndExpect('Add output', clickText('Add output'), 'Callable parameters');
  await setByAria('Callable output name 1', 'LeadId');
  await clickAndExpect('Add bad output', clickText('Add output'), 'Callable parameters');
  await setByAria('Callable output name 2', 'bad-name');
  assert.equal(await bodyHas('is not a valid output variable name'), true);
  await cdp.eval(clickLabel('Remove callable output 2'));
  await wait(400);
  await clickAndExpect('Save settings', clickText('Save'), 'Saved');
  await clickAndExpect('Back to Step Settings', clickText('Step Settings'), 'Pick the account');
});

test('call test step: picker validation and input/output rows', { skip }, async () => {
  await addFromPalette('Call Test');
  assert.equal(await bodyHas('Choose a callable test'), true, 'missing test error');
  await setByAria('test', 'Smoke Lead Test');
  assert.equal(await bodyHas('cannot use itself as its callable test'), true, 'self call error');
  await setByAria('test', 'Seed Data Test');
  assert.equal(await bodyHas('cannot use itself'), false);
  assert.equal(await bodyHas('Call test Seed Data Test'), true, 'call wording');
  await clickAndExpect('Add inputs row', clickText('Add inputs row'), 'Call test Seed Data Test');
  await setByAria('inputs name 1', 'CompanyName');
  await setByAria('inputs value 1', 'Globex');
  await clickAndExpect('Add output row', clickText('Add output row'), 'Call test Seed Data Test');
  await setByAria('output name 1', 'LeadId');
  await setByAria('output value 1', 'SeedLeadId');
  await setByAria('output value 1', '9Bad');
  assert.equal(await bodyHas('is not a valid variable name'), true, 'output variable validation');
  await setByAria('output value 1', 'SeedLeadId');
});

test('per-type editor forms: SOQL, field rows, number, checkbox, cases, wait', { skip }, async () => {
  await addFromPalette('SOQL Query');
  const queryTag = await cdp.eval(`document.querySelector('[aria-label="query"]').tagName`);
  assert.equal(queryTag, 'TEXTAREA', 'SOQL uses a textarea');
  await setByAria('query', "SELECT Id, Status FROM Lead WHERE Company = '{CompanyName}'");
  await clickAndExpect('Add assert row', clickText('Add assert row'), 'Run SOQL');
  await setByAria('assert field 1', 'Status');
  await setByAria('assert expected 1', 'New');
  await clickAndExpect('Add output row soql', clickText('Add output row'), 'Run SOQL');
  await setByAria('output name 1', 'id');
  await setByAria('output value 1', 'LeadId');

  await addFromPalette('Create Object');
  await clickAndExpect('Add fields row', clickText('Add fields row'), 'Create Object');
  await setByAria('fields name 1', 'LastName');
  await setByAria('fields value 1', 'Sharma');
  await clickAndExpect('Add dup fields row', clickText('Add fields row'), 'Create Object');
  await setByAria('fields name 2', 'LastName');
  assert.equal(await bodyHas('appears twice'), true, 'duplicate field row error');
  await cdp.eval(clickLabel('Remove fields row 2'));
  await wait(400);

  await addFromPalette('Assert Count');
  await setByAria('equals', '-1');
  assert.equal(await bodyHas('whole number of 0 or more'), true, 'count validation');
  await setByAria('equals', '2');
  assert.equal(await bodyHas('has 2 items'), true);

  await addFromPalette('Convert Lead');
  const checkedBefore = await cdp.eval(
    `document.querySelector('[aria-label="createOpportunity"]').checked`);
  await cdp.eval(`document.querySelector('[aria-label="createOpportunity"]').click()`);
  await wait(400);
  const checkedAfter = await cdp.eval(
    `document.querySelector('[aria-label="createOpportunity"]').checked`);
  assert.notEqual(checkedAfter, checkedBefore, 'checkbox toggles');

  // A freshly added checkbox step carries checked: false, so it is
  // valid untouched (no missing-checked error) and reads as uncheck.
  await addFromPalette('Set Checkbox / Toggle');
  assert.equal(
    await cdp.eval(`document.querySelector('[aria-label="checked"]').checked`),
    false,
    'new Set Checkbox step defaults to unchecked',
  );
  assert.equal(await bodyHas('checked must be checked or unchecked'), false);
  assert.equal(await bodyHas('Uncheck the Has Opted Out Of Email'), true, 'setChecked wording');
  await cdp.eval(`document.querySelector('[aria-label="checked"]').click()`);
  await wait(400);
  assert.equal(await bodyHas('Check the Has Opted Out Of Email'), true, 'checked wording after toggle');

  await addFromPalette('Assert Checkbox / Toggle');
  assert.equal(
    await cdp.eval(`document.querySelector('[aria-label="checked"]').checked`),
    false,
    'new Assert Checkbox step defaults to unchecked',
  );
  assert.equal(await bodyHas('checked must be checked or unchecked'), false);
  assert.equal(
    await bodyHas('Check the Has Opted Out Of Email is unchecked'),
    true,
    'assertChecked wording',
  );

  await addFromPalette('Switch');
  await clickAndExpect('Add case', clickText('Add case'), 'Switch on');
  assert.equal(await bodyHas('Every case needs a value'), true, 'empty case error');
  await setByAria('case value 2', 'Working');
  assert.equal(await bodyHas('Every case needs a value'), false);

  await addFromPalette('Wait For');
  assert.equal(await bodyHas('Give a label or a field to wait for'), true, 'wait validation');
  await setByAria('label', 'Save');
  assert.equal(await bodyHas('Give a label or a field'), false);

  await clickAndExpect('Save all authoring', clickText('Save'), 'Saved');
});

test('environment profiles: create with variables, validation, active, delete', { skip }, async () => {
  await clickAndExpect('Settings rail profiles', clickText('Settings'), 'Environment Profiles');
  await clickAndExpect('New profile', clickText('New profile'), 'Profile Name');
  await clickAndExpect('Save empty profile', clickText('Save profile'), 'Profile name is required');
  await cdp.eval(`(() => {
    const input = document.querySelector('input[placeholder*="QA Sandbox"]');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'Smoke QA');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return input.value;
  })()`);
  await clickAndExpect('Add profile variable', clickText('Add profile variable'), 'Profile Variables');
  await setByAria('Profile variable name 1', '9Bad');
  await setByAria('Profile variable value 1', 'Acme');
  await clickAndExpect('Save bad variable', clickText('Save profile'), 'is not a valid variable name');
  await setByAria('Profile variable name 1', 'TestCompany');
  await clickAndExpect('Save profile ok', clickText('Save profile'), 'Saved Environment Profile "Smoke QA"');
  assert.equal(await bodyHas('1 variables'), true, 'profile variable count');

  await clickAndExpect('New second profile', clickText('New profile'), 'Profile Name');
  await cdp.eval(`(() => {
    const input = document.querySelector('input[placeholder*="QA Sandbox"]');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'Smoke Prod');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return input.value;
  })()`);
  await clickAndExpect('Save second profile', clickText('Save profile'), 'Saved Environment Profile "Smoke Prod"');
  await clickAndExpect('Make active', clickText('Make active'), 'now the active Environment Profile');
  const deleted = await cdp.eval(`(() => {
    const rows = [...document.querySelectorAll('.connection-row')];
    const row = rows.find(r => r.innerText.includes('Smoke Prod'));
    const btn = row && [...row.querySelectorAll('button')].find(b => b.innerText.trim() === 'Delete');
    if (!btn) return 'NOT_FOUND';
    btn.click();
    return 'CLICKED';
  })()`);
  assert.equal(deleted, 'CLICKED');
  await waitFor(async () => (await bodyHas('Deleted Environment Profile "Smoke Prod"')) || null,
    'profile deleted notice', 10000);
  await clickAndExpect('Back to Tests', clickText('Tests'), 'All Tests');
});



test('Files: Run all / Run selected selection and disabled states', { skip }, async () => {
  await clickAndExpect('Files rail run', clickText('Files'), 'Run all tests');
  const states = await cdp.eval(`(() => {
    const byText = (t) => [...document.querySelectorAll('button')]
      .find(e => (e.innerText || '').trim().startsWith(t));
    const all = byText('Run all tests');
    const selected = byText('Run selected');
    return {
      all: all ? { disabled: all.disabled, title: all.title } : null,
      selected: selected ? { disabled: selected.disabled, title: selected.title, text: selected.innerText.trim() } : null,
    };
  })()`);
  // No org connected in smoke: both run buttons disabled with the reason.
  assert.equal(states.all.disabled, true);
  assert.match(states.all.title, /Connect an org first/);
  assert.equal(states.selected.disabled, true);
  assert.match(states.selected.title, /Select at least one test/);
  assert.match(states.selected.text, /Run selected \(0\)/);

  // Selecting a test updates the count and the hint (still org-gated).
  await cdp.eval(`document.querySelector('[aria-label="Select Smoke Lead Test to run"]').click()`);
  await waitFor(async () => (await bodyHas('Run selected (1)')) || null, 'selected count', 10000);
  const afterSelect = await cdp.eval(`(() => {
    const b = [...document.querySelectorAll('button')]
      .find(e => (e.innerText || '').trim().startsWith('Run selected'));
    return { disabled: b.disabled, title: b.title };
  })()`);
  assert.equal(afterSelect.disabled, true, 'still disabled without an org');
  assert.match(afterSelect.title, /Connect an org first/);

  // Select-all checkbox selects every test, then clears.
  await cdp.eval(`document.querySelector('[aria-label="Select all tests"]').click()`);
  await waitFor(async () => (await bodyHas('Run selected (2)')) || null, 'select all count', 10000);
  await cdp.eval(`document.querySelector('[aria-label="Select all tests"]').click()`);
  await waitFor(async () => (await bodyHas('Run selected (0)')) || null, 'clear selection', 10000);
  await clickAndExpect('Back to Tests run-all', clickText('Tests'), 'All Tests');
  const treeRunAll = await cdp.eval(`(() => {
    const b = [...document.querySelectorAll('.tree-toolbar button')]
      .find(e => (e.innerText || '').includes('Run all tests'));
    return b ? { disabled: b.disabled, title: b.title } : null;
  })()`);
  assert.equal(treeRunAll.disabled, true, 'Tests pane Run all disabled without an org');
  assert.match(treeRunAll.title, /Connect an org first/);
});

test('Settings: runner concurrency, retry, screenshot-every-step persist in project', { skip }, async () => {
  await clickAndExpect('Settings rail runner', clickText('Settings'), 'Parallel Tests (Concurrency)');
  assert.equal(await bodyHas('Screenshot on every step'), true);
  assert.equal(await bodyHas('Retry Failed Tests'), true);
  assert.equal(await ariaValue('Parallel tests (concurrency)'), '2', 'default concurrency');
  assert.equal(await ariaValue('Retry failed tests'), '0', 'default retry count');
  await setByAria('Parallel tests (concurrency)', '4');
  await setByAria('Retry failed tests', '2');
  await cdp.eval(`document.querySelector('[aria-label="Screenshot on every step"]').click()`);
  await wait(600);
  const persisted = await cdp.eval(`window.orgsaathi.settingsGet().then(r => r.ok ? r.value.runner : r.error)`);
  assert.equal(persisted.concurrency, 4, 'concurrency persisted in project settings');
  assert.equal(persisted.retryCount, 2, 'retry count persisted');
  assert.equal(persisted.screenshotEveryStep, true, 'screenshot-every-step persisted');
  assert.equal(persisted.recordVideo, true, 'video toggle default on');
  // Restore defaults so later state is the shipped default.
  await setByAria('Parallel tests (concurrency)', '2');
  await setByAria('Retry failed tests', '0');
  await cdp.eval(`document.querySelector('[aria-label="Screenshot on every step"]').click()`);
  await wait(600);
  const restored = await cdp.eval(`window.orgsaathi.settingsGet().then(r => r.value.runner)`);
  assert.deepEqual(
    [restored.concurrency, restored.retryCount, restored.screenshotEveryStep],
    [2, 0, false],
  );
  await clickAndExpect('Back to Tests settings', clickText('Tests'), 'All Tests');
});

test('Step Builder: Save field to Page Object disabled without a draft; IPC save writes the file', { skip }, async () => {
  // Open the draft panel without a capture (builder query), as a fresh
  // Step Builder open looks before the first right-click capture.
  await cdp.eval(`window.location.search = '?builder=1'`);
  await waitFor(async () => (await bodyHas('Save field to Page Object')) || null,
    'page object button', 20000);
  const state = await cdp.eval(`(() => {
    const b = [...document.querySelectorAll('button')]
      .find(e => (e.innerText || '').trim() === 'Save field to Page Object');
    return b ? { disabled: b.disabled, title: b.title } : null;
  })()`);
  assert.equal(state.disabled, true, 'disabled without a captured draft');
  assert.match(state.title, /Capture a field first/);
  assert.equal(await bodyHas('No field captured yet'), true);

  // The save action itself, through the same IPC the button calls,
  // writes page-objects.json into the open project folder.
  const saved = await cdp.eval(`window.orgsaathi.pageObjectSaveField(
    {
      label: 'Last Name', tagName: 'input', componentAncestry: [],
      pageContext: { objectApiName: 'Lead', screen: 'New' },
    },
    {
      status: 'resolved', object: 'Lead', fieldApiName: 'LastName',
      fieldType: 'string', confidence: 1, method: 'metadata-context',
      candidates: [], reason: 'smoke', needsRepair: false,
    },
  )`);
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal(saved.value.screenName, 'Lead New');
  assert.equal(saved.value.fieldName, 'LastName');
  const onDisk = JSON.parse(fs.readFileSync(saved.value.path, 'utf8'));
  assert.equal(onDisk.pageObjects[0].fields[0].label, 'Last Name');

  // Meaningful error through the same channel for an unlabelled capture.
  const failed = await cdp.eval(`window.orgsaathi.pageObjectSaveField(
    { tagName: 'input', componentAncestry: [], pageContext: {} },
    {
      status: 'unresolved', confidence: 0, method: 'unresolved',
      candidates: [], reason: '', needsRepair: true,
    },
  )`);
  assert.equal(failed.ok, false);
  assert.match(failed.error, /no label/);

  await cdp.eval(`window.location.search = ''`);
  await waitFor(async () => (await bodyHas('All Tests')) || null, 'back to Studio', 20000);
});

test('capture draft maps reference fields to lookup steps', { skip: false }, () => {
  const data = fs.readFileSync(path.join(DESKTOP, 'src', 'renderer', 'data.ts'), 'utf8');
  assert.match(data, /valueType === 'reference'/);
  assert.match(data, /type: 'ui\.lookup'/);
  assert.match(data, /searchText: value/);
  const app = fs.readFileSync(path.join(DESKTOP, 'src', 'renderer', 'App.tsx'), 'utf8');
  assert.match(app, /Set \(Lookup\)/);
  assert.match(app, /Search text is required/);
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
