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

test('no project: footer Git disabled with tooltip, no Cloud Runner label, clone guidance', { skip }, async () => {
  assert.equal(await bodyHas('Cloud Runner'), false, 'Cloud Runner scope dropped: no label anywhere');
  assert.equal(await bodyHas('git clone'), true, 'clone guidance on Projects home');
  const footerGit = await cdp.eval(`(() => {
    const b = document.querySelector('.status-git');
    return b ? { disabled: b.disabled, title: b.title, text: b.innerText.trim() } : null;
  })()`);
  assert.ok(footerGit, 'footer git button exists');
  assert.equal(footerGit.disabled, true, 'git disabled with no project open');
  assert.match(footerGit.title, /Open or create a project first/);
  assert.match(footerGit.text, /Git: no project/);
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

test('git sharing: init, commit, remote, push, pull click-verified with state logic', { skip }, async () => {
  const { execFileSync } = require('node:child_process');
  // Footer git button is live now and opens the Git view.
  const footerGit = await cdp.eval(`(() => {
    const b = document.querySelector('.status-git');
    return b ? { disabled: b.disabled, text: b.innerText.trim() } : null;
  })()`);
  assert.equal(footerGit.disabled, false);
  assert.match(footerGit.text, /not a repository/);
  await cdp.eval(`document.querySelector('.status-git').click()`);
  await waitFor(async () => (await bodyHas('Git sharing')) || null, 'Git view', 15000);
  await waitFor(async () => (await bodyHas('not a git repository yet')) || null,
    'git status loaded', 15000);
  assert.equal(await bodyHas('Joining a shared project (clone)'), true, 'clone guidance in Git view');
  assert.equal(await bodyHas('Cloud Runner'), false);

  // State logic before init: commit/pull/push/remote disabled with reasons.
  const states = await cdp.eval(`(() => {
    const byText = (t) => [...document.querySelectorAll('.git-view button')]
      .find(e => (e.innerText || '').trim() === t);
    const info = (t) => { const b = byText(t); return b ? { disabled: b.disabled, title: b.title } : null; };
    return { commit: info('Commit all changes'), pull: info('Pull'), push: info('Push'), remote: info('Add remote') };
  })()`);
  for (const [name, state] of Object.entries(states)) {
    assert.equal(state.disabled, true, `${name} disabled before init`);
    assert.match(state.title, /Initialise git sharing/, `${name} tooltip`);
  }

  await clickAndExpect('Initialise git sharing', clickText('Initialise git sharing'),
    'Git repository initialised on branch main');
  assert.equal(await bodyHas('Changed files'), true);
  assert.equal(await bodyHas('.gitignore'), true, 'changed files list shows .gitignore');

  // Commit needs a message first.
  const commitState = await cdp.eval(`(() => {
    const b = [...document.querySelectorAll('.git-view button')]
      .find(e => (e.innerText || '').trim() === 'Commit all changes');
    return { disabled: b.disabled, title: b.title };
  })()`);
  assert.equal(commitState.disabled, true);
  assert.match(commitState.title, /Enter a commit message first/);

  // Repo-local identity, as a user machine would have configured.
  const workspace = await cdp.eval(`window.orgsaathi.workspaceState().then(r => r.ok ? r.value : null)`);
  execFileSync('git', ['-C', workspace.open.path, 'config', 'user.name', 'Smoke Tester']);
  execFileSync('git', ['-C', workspace.open.path, 'config', 'user.email', 'smoke@example.com']);

  await setByAria('Commit message', 'Initial project');
  await clickAndExpect('Commit all changes', clickText('Commit all changes'), 'Committed');
  assert.equal(await bodyHas('Clean'), true, 'working tree clean after commit');
  assert.equal(await bodyHas('No changes. Everything is committed.'), true);

  // No remote yet: pull/push disabled with the reason.
  const syncStates = await cdp.eval(`(() => {
    const byText = (t) => [...document.querySelectorAll('.git-view button')]
      .find(e => (e.innerText || '').trim() === t);
    const info = (t) => { const b = byText(t); return { disabled: b.disabled, title: b.title }; };
    return { pull: info('Pull'), push: info('Push') };
  })()`);
  assert.equal(syncStates.pull.disabled, true);
  assert.match(syncStates.pull.title, /No remote is configured yet/);
  assert.equal(syncStates.push.disabled, true);
  assert.match(syncStates.push.title, /No remote is configured yet/);

  // Add a local bare remote and push/pull for real (no network).
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'orgsaathi-smoke-remote-'));
  execFileSync('git', ['init', '--bare', '-b', 'main', bare], { stdio: 'pipe' });
  await setByAria('Git remote URL', bare);
  await clickAndExpect('Add remote', clickText('Add remote'), 'Remote saved');
  await clickAndExpect('Push', clickText('Push'), 'Pushed branch main');
  await clickAndExpect('Pull', clickText('Pull'), 'Already up to date');
  await clickAndExpect('Refresh git status', clickText('Refresh git status'), 'Repository');
  const footerAfter = await cdp.eval(`document.querySelector('.status-git').innerText.trim()`);
  assert.match(footerAfter, /main/, 'footer shows the real branch');
  fs.rmSync(bare, { recursive: true, force: true });
  await clickAndExpect('Back to Tests git', clickText('Tests'), 'All Tests');
});

test('analytics empty state: no invented numbers, guidance and disabled trend toggle', { skip }, async () => {
  await clickAndExpect('Plans rail analytics', clickText('Plans'), 'Run analytics');
  assert.equal(await bodyHas('No run history yet'), true);
  assert.equal(await bodyHas('actual executions'), true);
  const toggle = await cdp.eval(`(() => {
    const b = [...document.querySelectorAll('.tm-bucket-toggle button')]
      .find(e => (e.innerText || '').trim() === 'By week');
    return b ? { disabled: b.disabled, title: b.title } : null;
  })()`);
  assert.equal(toggle.disabled, true, 'trend toggle disabled with no runs');
  assert.match(toggle.title, /Run a test first/);
  await clickAndExpect('Open Executions from analytics', clickText('Open Executions'), 'Run history');
  await clickAndExpect('Back to Tests analytics', clickText('Tests'), 'All Tests');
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
  // Dialog asks folder + Salesforce app; choose Sales.
  const dialogFields = await cdp.eval(`(() => {
    const folder = document.querySelector('.name-dialog select[aria-label="Folder"]');
    const app = document.querySelector('.name-dialog select[aria-label="Salesforce app"]');
    if (!folder || !app) return null;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
    setter.call(app, 'standard__Sales');
    app.dispatchEvent(new Event('change', { bubbles: true }));
    return { folderOptions: [...folder.options].map(o => o.textContent),
             appOptions: [...app.options].map(o => o.textContent), appValue: app.value };
  })()`);
  assert.ok(dialogFields, 'create dialog has Folder and Salesforce app selects');
  assert.ok(dialogFields.folderOptions.includes('Project root'));
  assert.ok(dialogFields.appOptions.includes('Sales'));
  assert.ok(dialogFields.appOptions.includes('Service'));
  assert.equal(dialogFields.appValue, 'standard__Sales');
  await clickAndExpect('Create test submit', clickText('Create test'), 'Smoke Lead Test');
  await waitFor(async () => (await cdp.eval(`!document.querySelector('.name-dialog')`)) || null,
    'create dialog to close', 15000);
  const dialogGone = await cdp.eval(`!document.querySelector('.name-dialog')`);
  assert.equal(dialogGone, true, 'dialog closes after create');
  // Chosen app is stored on the test and shown in Test Settings.
  await waitFor(async () => {
    await cdp.eval(`(() => {
      const tab = [...document.querySelectorAll('button.tab')]
        .find(e => (e.innerText || '').trim() === 'Test Settings');
      if (tab) tab.click();
      return Boolean(tab);
    })()`);
    return (await bodyHas('Salesforce App')) || null;
  }, 'Test Settings app field', 20000);
  const storedApp = await cdp.eval(
    `document.querySelector('select[aria-label="Salesforce app"]')?.value`);
  assert.equal(storedApp, 'standard__Sales', 'Sales app stored on created test');
  await clickAndExpect('Step Settings tab back', clickText('Step Settings'), 'Smoke Lead Test');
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

/* ---- Wave 1B: palette completeness, drag-and-drop, grouping ---- */

async function fastWait(fn, what, timeoutMs = 15000) {
  const start = Date.now();
  for (;;) {
    try {
      const value = await fn();
      if (value) return value;
    } catch { /* retry */ }
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${what}`);
    await wait(60);
  }
}

test('all palette step types: add, editor params, edit a field, delete', { skip }, async () => {
  const { pathToFileURL } = require('node:url');
  const palettePath = path.join(DESKTOP, '..', '..', 'packages', 'palette', 'dist', 'src', 'index.js');
  const { STEP_TYPES } = await import(pathToFileURL(palettePath).href);
  assert.ok(STEP_TYPES.length >= 102, `palette catalogue holds ${STEP_TYPES.length} step types`);
  assert.equal(new Set(STEP_TYPES.map((t) => t.id)).size, STEP_TYPES.length, 'palette step type ids are unique');

  const rowsBefore = await cdp.eval(`document.querySelectorAll('.step-row').length`);
  let edited = 0;
  for (const definition of STEP_TYPES) {
    // Open the palette and click this type's tile (by stable id, since
    // some labels repeat across categories).
    await cdp.eval(`(() => {
      const btn = [...document.querySelectorAll('button')]
        .find(e => (e.innerText || '').trim() === 'Palette');
      btn.click();
      return true;
    })()`);
    await fastWait(
      () => cdp.eval(`Boolean(document.querySelector('.palette-tile[data-step-type="${definition.id}"]'))`),
      `palette tile ${definition.id}`,
    );
    await cdp.eval(`document.querySelector('.palette-tile[data-step-type="${definition.id}"]').click()`);
    await fastWait(
      () => cdp.eval(`document.querySelector('.step-editor')?.dataset.stepType === ${JSON.stringify(definition.id)}`),
      `editor for ${definition.id}`,
    );

    // Every palette parameter must render a control or a labelled
    // section in the editor form.
    const missing = await cdp.eval(`(() => {
      const editor = document.querySelector('.editor-card');
      // Field labels are CSS-capitalized, so compare case-insensitively.
      const text = editor.innerText.toLowerCase();
      return ${JSON.stringify(definition.parameters.map((p) => p.name))}
        .filter(name => !editor.querySelector('[aria-label="' + name + '"]')
          && !text.includes(name.toLowerCase()));
    })()`);
    assert.deepEqual(missing, [], `${definition.id}: editor is missing parameters ${missing}`);

    // Edit one field where the type has a scalar parameter; otherwise
    // exercise its row/child add button, or rename the step.
    const scalar = definition.parameters.find(
      (p) => ['string', 'value', 'number', 'boolean'].includes(p.type),
    );
    if (scalar) {
      const probe = await cdp.eval(`(() => {
        const el = document.querySelector('.editor-card [aria-label=${JSON.stringify(scalar.name)}]');
        if (!el) return { error: 'control not found' };
        if (el.type === 'checkbox') {
          const before = el.checked;
          el.click();
          return { before, after: el.checked };
        }
        if (el.tagName === 'SELECT') {
          const before = el.value;
          const option = [...el.options].find(o => o.value && o.value !== before);
          if (!option) return { before, after: before, note: 'no other option' };
          Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')
            .set.call(el, option.value);
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return { before, after: el.value };
        }
        const before = el.value;
        el.focus();
        el.select();
        document.execCommand('insertText', false,
          ${JSON.stringify(scalar.type === 'number' ? '7' : 'Probe123')});
        return { before, after: el.value };
      })()`);
      assert.equal(probe.error, undefined, `${definition.id}.${scalar.name}: ${probe.error}`);
      assert.notEqual(
        String(probe.after), String(probe.before),
        `${definition.id}.${scalar.name}: edit did not change the field (${JSON.stringify(probe)})`,
      );
      edited += 1;
    } else {
      const acted = await cdp.eval(`(() => {
        const editor = document.querySelector('.editor-card');
        const addBtn = [...editor.querySelectorAll('button')]
          .find(b => /^Add (.* row|request|case|comment as child step)$/.test(b.innerText.trim()));
        if (addBtn) { addBtn.click(); return 'added-row'; }
        const nameInput = editor.querySelector('[aria-label="Step name"]');
        nameInput.focus();
        nameInput.select();
        document.execCommand('insertText', false, ${JSON.stringify(`Probe ${definition.id}`)});
        return 'renamed';
      })()`);
      assert.ok(['added-row', 'renamed'].includes(acted), `${definition.id}: fallback edit`);
      await wait(200);
      edited += 1;
    }

    // Delete the step again through the checklist toolbar.
    const stepId = await cdp.eval(
      `document.querySelector('.step-row.selected')?.dataset.stepId`,
    );
    assert.ok(stepId, `${definition.id}: added step is selected`);
    await cdp.eval(`(() => {
      const btn = [...document.querySelectorAll('.checklist-toolbar button')]
        .find(e => (e.innerText || '').trim() === 'Delete');
      btn.click();
      return true;
    })()`);
    await fastWait(
      () => cdp.eval(`!document.querySelector('.step-row[data-step-id="${stepId}"]')`),
      `delete ${definition.id}`,
    );
  }
  assert.equal(edited, STEP_TYPES.length, 'every step type had a field edited');
  const rowsAfter = await cdp.eval(`document.querySelectorAll('.step-row').length`);
  assert.equal(rowsAfter, rowsBefore, 'checklist back to its previous size');
});

test('palette drag-and-drop onto the checklist with drop indicator', { skip }, async () => {
  const dragOnto = async (typeId, rowSelector, where) => {
    // Keep one DataTransfer across the phases, as a real drag does,
    // and let React render the drop indicator between events.
    await cdp.eval(`(() => {
      const tile = document.querySelector('.palette-tile[data-step-type="${typeId}"]');
      window.__smokeDrag = new DataTransfer();
      tile.dispatchEvent(new DragEvent('dragstart', {
        bubbles: true, dataTransfer: window.__smokeDrag,
      }));
      return true;
    })()`);
    await cdp.eval(`(() => {
      const row = document.querySelector(${JSON.stringify(rowSelector)});
      const rect = row.getBoundingClientRect();
      const clientY = ${JSON.stringify(where)} === 'before' ? rect.top + 1 : rect.bottom - 1;
      row.dispatchEvent(new DragEvent('dragover', {
        bubbles: true, cancelable: true, dataTransfer: window.__smokeDrag, clientY,
      }));
      return true;
    })()`);
    await fastWait(
      () => cdp.eval(`document.querySelector(${JSON.stringify(rowSelector)}).className.includes('drop-')`),
      'drop indicator render',
    );
    const indicator = await cdp.eval(
      `document.querySelector(${JSON.stringify(rowSelector)}).className`,
    );
    await cdp.eval(`(() => {
      const row = document.querySelector(${JSON.stringify(rowSelector)});
      const rect = row.getBoundingClientRect();
      const clientY = ${JSON.stringify(where)} === 'before' ? rect.top + 1 : rect.bottom - 1;
      row.dispatchEvent(new DragEvent('drop', {
        bubbles: true, cancelable: true, dataTransfer: window.__smokeDrag, clientY,
      }));
      return true;
    })()`);
    return indicator;
  };

  await clickAndExpect('Palette for drag', clickText('Palette'), 'Step Palette');
  const firstRowId = await cdp.eval(
    `document.querySelector('.step-row').dataset.stepId`,
  );
  const indicator = await dragOnto('ui.click', '.step-row', 'before');
  assert.match(indicator, /drop-before/, 'drop indicator shows before the target row');
  await fastWait(async () => (await bodyHas('Added step before')) || null, 'drop notice');
  const order = await cdp.eval(
    `[...document.querySelectorAll('.step-row')].slice(0, 2).map(r => r.dataset.stepType)`,
  );
  assert.equal(order[0], 'ui.click', 'dropped step inserted before the first row');
  const droppedId = await cdp.eval(
    `document.querySelector('.step-row.selected').dataset.stepId`,
  );
  assert.notEqual(droppedId, firstRowId);

  // Drop onto the checklist panel itself appends at the end; the
  // palette stays open for another drag.
  const appended = await cdp.eval(`(() => {
    const tile = document.querySelector('.palette-tile[data-step-type="utility.comment"]');
    const panel = document.querySelector('.checklist');
    if (!tile || !panel) return 'NOT_FOUND';
    const dt = new DataTransfer();
    tile.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
    panel.dispatchEvent(new DragEvent('dragover', {
      bubbles: true, cancelable: true, dataTransfer: dt,
    }));
    panel.dispatchEvent(new DragEvent('drop', {
      bubbles: true, cancelable: true, dataTransfer: dt,
    }));
    return 'DROPPED';
  })()`);
  assert.equal(appended, 'DROPPED');
  await fastWait(async () => (await bodyHas('Added step at the end')) || null, 'append notice');
  const lastType = await cdp.eval(`(() => {
    const rows = [...document.querySelectorAll('.step-row')];
    return rows[rows.length - 1].dataset.stepType;
  })()`);
  assert.equal(lastType, 'utility.comment', 'panel drop appends at the end');
  await cdp.eval(clickLabel('Close palette'));
  await wait(400);

  // Clean up both dropped steps.
  for (const id of [droppedId]) {
    await cdp.eval(`document.querySelector('.step-row[data-step-id="${id}"]').click()`);
    await wait(300);
    await clickAndExpect('Delete dropped', clickText('Delete'), 'Deleted step');
  }
  await cdp.eval(`(() => {
    const rows = [...document.querySelectorAll('.step-row')];
    rows[rows.length - 1].click();
    return true;
  })()`);
  await wait(300);
  await clickAndExpect('Delete appended', clickText('Delete'), 'Deleted step');
});

test('group authoring: select steps, group, rename group, ungroup', { skip }, async () => {
  // Group starts disabled with the reason in its tooltip.
  const groupState = () => cdp.eval(`(() => {
    const btn = [...document.querySelectorAll('.checklist-toolbar button')]
      .find(e => (e.innerText || '').trim().startsWith('Group'));
    return btn ? { disabled: btn.disabled, title: btn.title, text: btn.innerText.trim() } : null;
  })()`);
  assert.equal((await groupState()).disabled, true, 'Group disabled with nothing selected');
  assert.match((await groupState()).title, /at least two steps/);

  // Two fresh comment steps at the same level.
  await clickAndExpect('Add comment one', clickText('Add comment'), 'Comment step added');
  const firstId = await cdp.eval(`document.querySelector('.step-row.selected').dataset.stepId`);
  await clickAndExpect('Add comment two', clickText('Add comment'), 'Comment step added');
  const secondId = await cdp.eval(`document.querySelector('.step-row.selected').dataset.stepId`);
  assert.notEqual(firstId, secondId);

  await cdp.eval(`document.querySelector('[data-group-check="${firstId}"]').click()`);
  await wait(300);
  assert.equal((await groupState()).disabled, true, 'Group still disabled with one step');
  await cdp.eval(`document.querySelector('[data-group-check="${secondId}"]').click()`);
  await wait(300);
  const ready = await groupState();
  assert.equal(ready.disabled, false, 'Group enabled with two steps');
  assert.match(ready.text, /Group \(2\)/);

  await clickAndExpect('Group button', clickText('Group (2)'), 'Group Name');
  await cdp.eval(`(() => {
    const input = document.querySelector('.name-dialog input');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'Smoke group');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return input.value;
  })()`);
  await clickAndExpect('Group submit', clickText('Group steps'), 'Grouped 2 steps into "Smoke group"');
  const groupRow = await cdp.eval(`(() => {
    const row = document.querySelector('.step-row[data-step-type="control.group"]');
    return row ? { id: row.dataset.stepId, label: row.innerText } : null;
  })()`);
  assert.ok(groupRow, 'group row in checklist');
  assert.match(groupRow.label, /Smoke group/);
  assert.equal(
    await cdp.eval(`Boolean(document.querySelector('.step-row[data-step-id="${firstId}"]'))`),
    true,
    'grouped children still in the checklist',
  );

  // Rename the group through its editor form.
  await setByAria('groupName', 'Renamed group');
  assert.equal(
    (await stepLabels()).some((label) => label.includes('Renamed group')),
    true,
    'group label follows groupName',
  );

  // Ungroup puts the children back and removes the group row.
  await clickAndExpect('Ungroup button', clickText('Ungroup'), 'Ungrouped "Renamed group"');
  assert.equal(
    await cdp.eval(`Boolean(document.querySelector('.step-row[data-step-type="control.group"]'))`),
    false,
    'group row gone after ungroup',
  );
  for (const id of [firstId, secondId]) {
    await cdp.eval(`document.querySelector('.step-row[data-step-id="${id}"]').click()`);
    await wait(300);
    await clickAndExpect('Delete grouped comment', clickText('Delete'), 'Deleted step');
  }
});

test('data factory panel: validation, generate and cleanup messages', { skip }, async () => {
  await clickAndExpect('Data Factory tab', clickText('Data Factory'), 'Generate records');
  assert.equal(await bodyHas('Generated records'), true);
  await setByAria('Data factory count', '0');
  await clickAndExpect('Generate bad count', clickText('Generate records'),
    'Count must be a whole number between 1 and 200');
  await setByAria('Data factory count', '2');
  await setByAria('Data factory object', '');
  await clickAndExpect('Generate bad object', clickText('Generate records'),
    'Object is required');
  await setByAria('Data factory object', 'Lead');
  await cdp.eval(clickText('Generate records'));
  await fastWait(
    () => cdp.eval(`(() => {
      const msg = document.querySelector('.data-factory-panel .panel-message');
      return msg && msg.innerText.trim().length > 0 ? msg.innerText : null;
    })()`),
    'generate result or error message',
  );
  const generateMessage = await cdp.eval(
    `document.querySelector('.data-factory-panel .panel-message').innerText`,
  );
  assert.match(
    generateMessage,
    /Generated \d+|Connect an org first|No Salesforce org is connected/,
    'generate shows a real result or a plain error, never silence',
  );
  await cdp.eval(clickText('Clean up tagged records'));
  await fastWait(
    () => cdp.eval(`(() => {
      const msg = document.querySelector('.data-factory-panel .panel-message');
      return msg && /Cleaned up|No Salesforce org is connected/.test(msg.innerText)
        ? msg.innerText : null;
    })()`),
    'cleanup result or error message',
  );
  await clickAndExpect('Back to Step Settings df', clickText('Step Settings'), 'Smoke Lead Test');
});

test('settings panels: admin guards, Jira config, audit log', { skip }, async () => {
  await clickAndExpect('Settings rail panels', clickText('Settings'), 'Admin Guards');
  assert.equal(await bodyHas('Jira Base URL'), true);
  assert.equal(await bodyHas('Audit Log'), true);

  // Admin guards: invalid org URL is rejected in plain words.
  await clickAndExpect('Add allowed org', clickText('Add allowed org'), 'Allowed Orgs');
  await setByAria('Allowed org 1', 'notaurl');
  await clickAndExpect('Save bad guards', clickText('Save admin guards'),
    'is not a valid org instance URL');
  await setByAria('Allowed org 1', 'https://smoke.my.salesforce.com');
  const prodGuardBefore = await cdp.eval(
    `document.querySelector('[aria-label="Production guard"]').checked`,
  );
  await cdp.eval(`document.querySelector('[aria-label="Production guard"]').click()`);
  await wait(300);
  assert.notEqual(
    await cdp.eval(`document.querySelector('[aria-label="Production guard"]').checked`),
    prodGuardBefore,
    'prod guard toggle flips',
  );
  await cdp.eval(`document.querySelector('[aria-label="Production guard"]').click()`);
  await cdp.eval(clickText('Save admin guards'));
  await fastWait(
    () => cdp.eval(`(() => {
      const msg = document.querySelector('.admin-guards-panel .panel-message');
      return msg && msg.innerText.trim().length > 0 ? msg.innerText : null;
    })()`),
    'admin guards save message',
  );
  assert.match(
    await cdp.eval(`document.querySelector('.admin-guards-panel .panel-message').innerText`),
    /Admin guards saved/,
  );

  // Jira: validation first, then a real save/test message.
  await clickAndExpect('Save empty Jira', clickText('Save Jira configuration'),
    'Jira base URL is required');
  await setByAria('Jira base URL', 'https://smoke-team.atlassian.net');
  await setByAria('Jira account email', 'qa@example.com');
  await setByAria('Jira project key', 'QA');
  await setByAria('Jira API token', 'smoke-token');
  await cdp.eval(clickText('Test Jira connection'));
  await fastWait(
    () => cdp.eval(`(() => {
      const msg = document.querySelector('.jira-config-panel .panel-message');
      return msg && msg.innerText.trim().length > 0 ? msg.innerText : null;
    })()`),
    'Jira test message',
  );
  assert.match(
    await cdp.eval(`document.querySelector('.jira-config-panel .panel-message').innerText`),
    /Connected to Jira|Could not reach Jira|Jira request failed/,
  );
  await cdp.eval(clickText('Save Jira configuration'));
  await fastWait(
    () => cdp.eval(`(() => {
      const msg = document.querySelector('.jira-config-panel .panel-message');
      return msg && /Jira configuration saved|Secure storage is unavailable/.test(msg.innerText)
        ? msg.innerText : null;
    })()`),
    'Jira save message',
  );

  // Audit log: refresh produces entries, an empty state, or the
  // plain not-wired error; the filter input accepts text.
  await cdp.eval(clickText('Refresh audit log'));
  await fastWait(
    () => cdp.eval(`(() => {
      const panel = document.querySelector('.audit-log-panel');
      const msg = panel.querySelector('.panel-message');
      return (msg && msg.innerText.trim().length > 0) ||
        panel.innerText.includes('No audit entries yet') ? true : null;
    })()`),
    'audit log message',
  );
  await setByAria('Filter audit log', 'run');
  assert.equal(await ariaValue('Filter audit log'), 'run');
  await clickAndExpect('Back to Tests panels', clickText('Tests'), 'All Tests');
});

test('Add & Do and Run step state logic without a capture or org', { skip }, async () => {
  const runStep = await cdp.eval(`(() => {
    const btn = [...document.querySelectorAll('.checklist-toolbar button')]
      .find(e => (e.innerText || '').trim() === 'Run step');
    return btn ? { disabled: btn.disabled, title: btn.title } : null;
  })()`);
  assert.ok(runStep, 'Run step button exists in the checklist toolbar');
  assert.equal(runStep.disabled, true, 'Run step disabled without a connected org');
  assert.match(runStep.title, /Connect an org first/);

  await cdp.eval(`window.location.search = '?builder=1'`);
  await waitFor(async () => (await bodyHas('Add & Do')) || null, 'Step Builder', 20000);
  const buttons = await cdp.eval(`(() => {
    const byText = (t) => [...document.querySelectorAll('.builder-foot button')]
      .find(e => (e.innerText || '').trim() === t);
    const add = byText('Add to test');
    const addAndDo = byText('Add & Do');
    return {
      add: add ? { disabled: add.disabled, title: add.title } : null,
      addAndDo: addAndDo ? { disabled: addAndDo.disabled, title: addAndDo.title } : null,
    };
  })()`);
  assert.ok(buttons.addAndDo, 'Add & Do button exists');
  assert.equal(buttons.addAndDo.disabled, true, 'Add & Do disabled without a capture');
  assert.match(buttons.addAndDo.title, /Capture a field first/);
  assert.equal(buttons.add.disabled, true, 'Add disabled without a capture');
  assert.match(buttons.add.title, /Capture a field first/);

  await cdp.eval(`window.location.search = ''`);
  // Wait for the reloaded Studio shell (rail + tree), not just any
  // matching text from the pre-reload DOM.
  await fastWait(
    () => cdp.eval(`(() => {
      const rail = [...document.querySelectorAll('.rail-item')]
        .some(e => (e.innerText || '').trim() === 'Settings');
      return rail && document.body.innerText.includes('All Tests') ? true : null;
    })()`),
    'back to Studio after reload',
    30000,
  );
  await wait(800);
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


test('run mode selector, debug controls, breakpoint toggle, multi-org state logic', { skip }, async () => {
  await clickAndExpect('Back to Tests run mode', clickText('Tests'), 'Run across connections');
  const clickMode = async (label) => {
    const clicked = await cdp.eval(`(() => {
      const b = [...document.querySelectorAll('.run-mode-selector button')]
        .find(e => (e.innerText || '').trim() === ${JSON.stringify('LABEL')});
      if (!b) return 'NOT_FOUND'; b.click(); return 'CLICKED';
    })()`.replace('LABEL', label));
    assert.equal(clicked, 'CLICKED', `mode ${label} not found`);
    await wait(400);
  };
  // Debug mode: header start label + hint change; controls disabled
  // with a meaningful tooltip until a session exists.
  await clickMode('Debug');
  assert.equal(await bodyHas('Start debug'), true, 'header offers Start debug');
  assert.equal(await bodyHas('Pause before each step'), true, 'debug hint shown');
  assert.equal(await bodyHas('No debug session yet'), true);
  const debugStates = await cdp.eval(`(() => {
    const byText = (t) => [...document.querySelectorAll('.debug-controls button')]
      .find(e => (e.innerText || '').trim() === t);
    return ['Step back', 'Step forward', 'Pause', 'Resume', 'Abort'].map((t) => {
      const b = byText(t);
      return b ? { t, disabled: b.disabled, title: b.title } : { t, missing: true };
    });
  })()`);
  for (const entry of debugStates) {
    assert.equal(entry.disabled, true, `${entry.t} disabled without a session`);
    assert.match(entry.title, /Start a Debug or Builder session first/, `${entry.t} tooltip`);
  }
  // Builder mode, then back to Run.
  await clickMode('Builder');
  assert.equal(await bodyHas('Start builder'), true, 'header offers Start builder');
  assert.equal(await bodyHas('screenshot after every step'), true, 'builder hint shown');
  await clickMode('Run');
  assert.equal(await bodyHas('Run test'), true, 'header back to Run test');

  // Breakpoint toggle on the selected step (Step Settings checkbox).
  // Reopen the test from the tree first: earlier tests may leave the
  // welcome screen up with no test open in the editor.
  await clickAndExpect('Reopen smoke test breakpoint', clickText('Smoke Lead Test'), 'Step Settings');
  await clickAndExpect('Step Settings tab breakpoint', clickText('Step Settings'), 'Breakpoint');
  const breakpoint = await cdp.eval(`(() => {
    const box = document.querySelector('[aria-label="Breakpoint"]');
    if (!box) return null;
    const before = box.checked;
    box.click();
    return { before, after: box.checked, title: box.title };
  })()`);
  assert.ok(breakpoint, 'breakpoint checkbox present in Step Settings');
  assert.equal(breakpoint.after, !breakpoint.before, 'breakpoint toggles');
  assert.match(breakpoint.title, /Pause a Debug\/Builder session/);
  await cdp.eval(`document.querySelector('[aria-label="Breakpoint"]').click()`);
  await wait(300);

  // Multi-org: no personas in smoke, button disabled with the reason.
  assert.equal(await bodyHas('No personas yet'), true, 'multi-org empty state');
  const multi = await cdp.eval(`(() => {
    const b = [...document.querySelectorAll('.multi-org button')]
      .find(e => (e.innerText || '').trim() === 'Run across connections');
    return b ? { disabled: b.disabled, title: b.title } : null;
  })()`);
  assert.equal(multi.disabled, true, 'Run across connections disabled without personas');
  assert.match(multi.title, /at least two signed-in personas/);
});

test('Executions: Export PDF report button and screenshotError on a failure without a thumbnail', { skip }, async () => {
  // Write a finished-run record into this temp project's run history
  // (the same file the Runner writes), then reload so Executions
  // reads it through the normal history IPC.
  const workspace = await cdp.eval(`window.orgsaathi.workspaceState().then(r => r.ok ? r.value : null)`);
  assert.ok(workspace && workspace.open, 'project open for history fixture');
  const runsDir = path.join(workspace.open.path, '.orgsaathi', 'runs');
  fs.mkdirSync(runsDir, { recursive: true });
  const now = new Date().toISOString();
  fs.writeFileSync(path.join(runsDir, 'run-history.json'), JSON.stringify([{
    id: 'smoke-run-1',
    testName: 'Smoke Lead Test',
    status: 'failed',
    startedAt: now,
    finishedAt: now,
    durationMs: 1200,
    summary: { total: 1, passed: 0, failed: 1, skipped: 0 },
    results: [{
      stepId: 'step-1', path: '1', type: 'ui.click', label: 'Click Save',
      status: 'failed', durationMs: 1200,
      error: 'Save button was not found.',
      screenshotError: 'the org window was already closed',
    }],
  }]));
  await cdp.eval(`window.location.search = ''`);
  await waitFor(async () => (await bodyHas('All Tests')) || null, 'Studio after reload', 20000);
  await clickAndExpect('Executions rail PDF', clickText('Executions'), 'Run history');
  await waitFor(async () => (await bodyHas('Export PDF report')) || null,
    'Export PDF report button', 20000);
  assert.equal(await bodyHas('Export HTML report'), true, 'HTML export still offered');
  assert.equal(
    await bodyHas('No screenshot: the org window was already closed'),
    true,
    'screenshotError shown for the failure without a thumbnail',
  );
  const pdfButton = await cdp.eval(`(() => {
    const b = [...document.querySelectorAll('button')]
      .find(e => (e.innerText || '').trim() === 'Export PDF report');
    return b ? { disabled: b.disabled, title: b.title } : null;
  })()`);
  assert.equal(pdfButton.disabled, false, 'Export PDF report enabled for a history run');
  assert.match(pdfButton.title, /PDF/);
  // The button calls runnerExportPdfReport, which opens a native
  // save dialog; drive the same IPC with an unknown run id to prove
  // the channel answers with a meaningful error instead of hanging.
  const missing = await cdp.eval(`window.orgsaathi.runnerExportPdfReport('no-such-run')`);
  assert.equal(missing.ok, false);
  assert.match(missing.error, /no longer in the history/);
  await cdp.eval(`window.location.search = ''`);
  await waitFor(async () => (await bodyHas('All Tests')) || null, 'back to Studio', 20000);
});

test('analytics from real run history: trend, flaky, duration, recent runs', { skip }, async () => {
  // Seed the project's Runner history file (the same file the Runner
  // writes) with finished executions, then reload so the dashboard
  // reads them through the normal history IPC. No org involved.
  const workspace = await cdp.eval(`window.orgsaathi.workspaceState().then(r => r.ok ? r.value : null)`);
  const runsDir = path.join(workspace.open.path, '.orgsaathi', 'runs');
  fs.mkdirSync(runsDir, { recursive: true });
  const day = 24 * 60 * 60 * 1000;
  const at = (offsetMs) => new Date(Date.now() - offsetMs).toISOString();
  const record = (id, testName, status, offsetMs, durationMs, extra = {}) => ({
    id, testName, status,
    startedAt: at(offsetMs + durationMs), finishedAt: at(offsetMs), durationMs,
    summary: { total: 1, passed: status === 'passed' ? 1 : 0, failed: status === 'failed' ? 1 : 0, skipped: 0 },
    results: [], ...extra,
  });
  fs.writeFileSync(path.join(runsDir, 'run-history.json'), JSON.stringify([
    record('analytics-1', 'Smoke Lead Test', 'failed', day, 2000),
    record('analytics-2', 'Smoke Lead Test', 'passed', 60_000, 4000, { flaky: true, attempts: 2 }),
    record('analytics-3', 'Seed Data Test', 'passed', 30_000, 1000),
  ]));
  await cdp.eval(`window.location.search = ''`);
  await waitFor(async () => (await bodyHas('All Tests')) || null, 'Studio after reload', 20000);
  await clickAndExpect('Plans rail analytics data', clickText('Plans'), 'Pass rate trend');
  assert.equal(await bodyHas('From 3 actual executions'), true);
  assert.equal(await bodyHas('100% pass'), true, 'today bucket all passed');
  assert.equal(await bodyHas('0% pass'), true, 'yesterday bucket failed');
  assert.equal(await bodyHas('Flaky tests'), true);
  assert.equal(await bodyHas('passed after retry 1 time'), true, 'flaky retry run listed');
  assert.equal(await bodyHas('Average 2.3 s'), true, 'duration average from real runs');
  assert.equal(await bodyHas('Recent runs'), true);
  assert.equal(await bodyHas('Seed Data Test'), true, 'recent runs list');
  // Bucket toggle really regroups, refresh really re-reads history.
  await clickAndExpect('By week toggle', clickText('By week'), 'Pass rate trend (by week)');
  await clickAndExpect('By day toggle', clickText('By day'), 'Pass rate trend (by day)');
  await clickAndExpect('Refresh run history', clickText('Refresh run history'), 'From 3 actual executions');
  await clickAndExpect('Back to Tests analytics data', clickText('Tests'), 'All Tests');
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


test('Step Builder: right-click field/button/text/empty, assertion, record clicks', { skip }, async () => {
  const dispatch = (snapshot) => cdp.eval(
    `window.dispatchEvent(new CustomEvent('orgsaathi:capture-snapshot', { detail: ${JSON.stringify(snapshot)} })); 'sent'`);
  const base = { componentAncestry: [], pageContext: { objectApiName: 'Account', screen: 'List' } };
  // Empty area: visible notice, never silent.
  await dispatch({ ...base, captureKind: 'empty', tagName: 'div' });
  await waitFor(async () => (await bodyHas('Right-click a field, button, or text')) || null,
    'empty right-click notice', 15000);
  assert.equal(await bodyHas('1 Navigate'), true, 'guidance strip');
  assert.equal(await bodyHas('Record clicks'), true, 'record toggle');
  // Button: click draft.
  await dispatch({ ...base, captureKind: 'button', tagName: 'button', label: 'New', text: 'New' });
  await waitFor(async () => (await bodyHas('Click the New button')) || null, 'button draft', 15000);
  // Text: assert-message draft with expected text.
  await dispatch({ ...base, captureKind: 'text', tagName: 'span', label: 'Acme Corp', text: 'Acme Corp' });
  await waitFor(async () => (await bodyHas('Check the text "Acme Corp" is shown')) || null,
    'text assert draft', 15000);
  // Field: set value, then Read & Assert shows Expected + Equals/Contains.
  await dispatch({ ...base, captureKind: 'field', tagName: 'input', label: 'Account Name',
    pageContext: { objectApiName: 'Account', screen: 'New' } });
  await waitFor(async () => (await bodyHas('Account Name')) || null, 'field draft', 15000);
  await cdp.eval(`(() => {
    const sel = document.querySelector('.builder select[aria-label="Action"]');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
    setter.call(sel, 'assert');
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return sel.value;
  })()`);
  await waitFor(async () => (await bodyHas('Expected value')) || null, 'expected value label', 15000);
  assert.equal(await bodyHas('Equals'), true);
  assert.equal(await bodyHas('Contains'), true);
  assert.equal(await bodyHas('Assertion:'), true, 'assertion explained');
  assert.equal(await bodyHas('Add to test'), true);
  assert.equal(await bodyHas('Add & Do'), true);
  // Record mode: toggle on, recorded click becomes a step with notice.
  await clickAndExpect('Record clicks on', clickText('Record clicks'), 'Recording clicks');
  await cdp.eval(
    `window.dispatchEvent(new CustomEvent('orgsaathi:record-click', { detail: { label: 'Accounts' } })); 'sent'`);
  await waitFor(async () => (await bodyHas('Recorded step: Click "Accounts"')) || null,
    'recorded click notice', 15000);
  await cdp.eval(clickText('Recording (1)'));
  await wait(600);
  await cdp.eval(clickLabel('Close Step Builder'));
  await wait(600);
});

test('capture draft maps reference fields to lookup steps', { skip: false }, () => {
  const data = fs.readFileSync(path.join(DESKTOP, 'src', 'renderer', 'data.ts'), 'utf8');
  assert.match(data, /valueType === 'reference'/);
  assert.match(data, /type: 'ui\.lookup'/);
  assert.match(data, /searchText: value/);
  const app = fs.readFileSync(path.join(DESKTOP, 'src', 'renderer', 'App.tsx'), 'utf8');
  assert.match(app, /Set value \(lookup search\)/);
  assert.match(app, /Search text is required/);
});

test('Step Builder opens the test Salesforce app, never Leads by default', { skip: false }, () => {
  const app = fs.readFileSync(path.join(DESKTOP, 'src', 'renderer', 'App.tsx'), 'utf8');
  assert.match(app, /salesforceAppTargetPath\(currentTest\?\.salesforceApp\)/);
  assert.doesNotMatch(app, /openCaptureOrg\('\/lightning\/o\/Lead/);
  const apps = fs.readFileSync(path.join(DESKTOP, 'src', 'renderer', 'salesforce-apps.ts'), 'utf8');
  assert.match(apps, /standard__Sales/);
  assert.match(apps, /\/lightning\/page\/home/);
});

test('Add & Do runs one step through runner IPC, never fakes a pass', { skip: false }, () => {
  const app = fs.readFileSync(path.join(DESKTOP, 'src', 'renderer', 'App.tsx'), 'utf8');
  // One-step test case over the same runner:start IPC as a full run,
  // wrapped in its screen context, status taken from the run record.
  assert.match(app, /single step/);
  assert.match(app, /runnerStart\(\{\s*testCase: singleStepCase/);
  assert.match(app, /Add & Do passed/);
  assert.match(app, /Add & Do failed/);
  assert.match(app, /step added but not run — no Salesforce org is connected/);
  assert.doesNotMatch(app, /onAdd\(value, true/, 'no fake passed flag');
  assert.doesNotMatch(app, /mark it done/, 'Add & Do must run, not just mark done');
});

test('palette drag-and-drop and group authoring are wired in the renderer', { skip: false }, () => {
  const app = fs.readFileSync(path.join(DESKTOP, 'src', 'renderer', 'App.tsx'), 'utf8');
  assert.match(app, /text\/orgsaathi-step-type/);
  assert.match(app, /draggable/);
  assert.match(app, /drop-before|DropTarget/);
  assert.match(app, /groupSteps\(steps, validCheckedIds, name\)/);
  assert.match(app, /ungroupStep\(steps, selected\.id\)/);
  const authoring = fs.readFileSync(
    path.join(DESKTOP, 'src', 'renderer', 'authoring.ts'), 'utf8',
  );
  assert.match(authoring, /export function groupSteps/);
  assert.match(authoring, /export function ungroupStep/);
  assert.match(authoring, /not all at the same checklist level|same parent/);
});

test('no dummy data in normal launch paths', { skip: false }, () => {
  const data = fs.readFileSync(path.join(DESKTOP, 'src', 'renderer', 'data.ts'), 'utf8');
  assert.doesNotMatch(data, /demoInitialSteps|demoTestCase|demoConnections|leadMetadata/);
  const app = fs.readFileSync(path.join(DESKTOP, 'src', 'renderer', 'App.tsx'), 'utf8');
  assert.doesNotMatch(app, /bundled demo metadata/);
});

test('wave 3 wiring: debug/builder, multi-org, PDF export, draft mapping, palette defaults', { skip: false }, () => {
  const app = fs.readFileSync(path.join(DESKTOP, 'src', 'renderer', 'App.tsx'), 'utf8');
  assert.match(app, /debugStart\(/);
  assert.match(app, /builderStart\(/);
  assert.match(app, /debugStepForward\(sessionId\)/);
  assert.match(app, /debugStepBack\(sessionId\)/);
  assert.match(app, /debugPause\(sessionId\)/);
  assert.match(app, /debugResume\(sessionId\)/);
  assert.match(app, /debugAbort\(sessionId\)/);
  assert.match(app, /onDebugState\(/);
  assert.match(app, /runnerRunAcrossConnections\(/);
  assert.match(app, /runnerExportPdfReport\(runId\)/);
  const panel = fs.readFileSync(path.join(DESKTOP, 'src', 'renderer', 'RunModePanel.tsx'), 'utf8');
  assert.match(panel, /Run across connections/);
  assert.match(panel, /Step forward/);
  assert.match(panel, /pauseReason/);
  assert.match(panel, /currentStep/);
  const executions = fs.readFileSync(path.join(DESKTOP, 'src', 'renderer', 'ExecutionsView.tsx'), 'utf8');
  assert.match(executions, /Export PDF report/);
  assert.match(executions, /screenshotError/);
  const data = fs.readFileSync(path.join(DESKTOP, 'src', 'renderer', 'data.ts'), 'utf8');
  assert.match(data, /step\.type === 'ui\.selectTab'/);
  assert.match(data, /step\.type === 'ui\.tableRowAssert'/);
  assert.match(data, /rowText: step\.rowText/);
  assert.match(data, /https:\/\/example\.com\/health/);
  assert.match(data, /subjectContains = 'Welcome'/);
  assert.doesNotMatch(
    data,
    /Convert a captured draft step into a checklist step\. \*\/\nexport type CaptureInteraction/,
    'stale duplicate comment removed',
  );
});

test('git + analytics wiring, Cloud Runner removed from desktop UI', { skip: false }, () => {
  const app = fs.readFileSync(path.join(DESKTOP, 'src', 'renderer', 'App.tsx'), 'utf8');
  assert.doesNotMatch(app, /Cloud Runner/);
  assert.match(app, /<GitView/);
  assert.match(app, /history=\{runHistory\}/);
  const gitView = fs.readFileSync(path.join(DESKTOP, 'src', 'renderer', 'GitView.tsx'), 'utf8');
  assert.doesNotMatch(gitView, /Cloud Runner/);
  for (const label of ['Initialise git sharing', 'Commit all changes', 'Add remote', 'Pull', 'Push', 'Refresh git status']) {
    assert.ok(gitView.includes(label), `Git view has ${label}`);
  }
  const tm = fs.readFileSync(path.join(DESKTOP, 'src', 'renderer', 'TestManagementView.tsx'), 'utf8');
  assert.doesNotMatch(tm, /Cloud Runner/);
  assert.match(tm, /passRateTrendFromRuns/);
  assert.match(tm, /flakyTests/);
  assert.match(tm, /durationStats/);
  assert.match(tm, /recentRuns/);
  assert.match(tm, /No run history yet/);
  const preload = fs.readFileSync(path.join(DESKTOP, 'src', 'main', 'preload.ts'), 'utf8');
  for (const channel of ['git:status', 'git:init', 'git:commit', 'git:pull', 'git:push', 'git:add-remote']) {
    assert.ok(preload.includes(channel), `preload exposes ${channel}`);
  }
});
