import { BrowserWindow, session } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { applyProxyToSession, parseProxyEnv } from './proxy-service';

/**
 * Runner UiDriver backed by an embedded Electron window.
 *
 * The desktop app already ships Chromium, so runs use the same engine
 * (and the same proxy/session handling) as the Step Builder capture
 * view instead of requiring a separate Playwright browser download.
 * Fields are found by accessible label through shadow DOM, matching
 * the metadata-first step format (object + field API name + label).
 * The CLI keeps using the Playwright driver.
 */

export interface ElectronUiDriverOptions {
  baseUrl: string;
  frontDoorUrl: string;
  screenshotDir: string;
  timeoutMs?: number;
}

interface SetFieldStepLike {
  object?: string;
  field?: string;
  label?: string;
  fieldLabel?: string;
  value: string;
}

/** Page-side helpers injected into Lightning; exported for unit tests. */
export const DRIVER_PAGE_SCRIPT = `
function deepAll(root, sel, out) {
  out = out || [];
  out.push.apply(out, root.querySelectorAll(sel));
  var all = root.querySelectorAll('*');
  for (var i = 0; i < all.length; i++) {
    if (all[i].shadowRoot) deepAll(all[i].shadowRoot, sel, out);
  }
  return out;
}
function cleanText(x) { return (x || '').replace(/[*]/g, '').replace(/\\s+/g, ' ').trim(); }
function findByLabel(labels) {
  var labelEls = deepAll(document, 'label');
  for (var li = 0; li < labels.length; li++) {
    for (var i = 0; i < labelEls.length; i++) {
      if (cleanText(labelEls[i].textContent) === labels[li]) {
        var host = labelEls[i].parentElement;
        var input = host ? host.querySelector('input, textarea, select, button') : null;
        if (input) return input;
      }
    }
    var byPlaceholder = deepAll(document, 'input').find(function (i) {
      return (i.placeholder || '') === labels[li];
    });
    if (byPlaceholder) return byPlaceholder;
  }
  return null;
}
function findLabelElement(labels) {
  var labelEls = deepAll(document, 'label, .slds-form-element__label, .test-id__field-label, [data-label]');
  for (var li = 0; li < labels.length; li++) {
    for (var i = 0; i < labelEls.length; i++) {
      if (cleanText(labelEls[i].textContent) === labels[li]) return labelEls[i];
    }
  }
  // Record detail pages render field labels as plain leaf spans/divs.
  var leaves = deepAll(document, 'span, div, dt, th, p, li');
  for (var li2 = 0; li2 < labels.length; li2++) {
    for (var j = 0; j < leaves.length; j++) {
      if (leaves[j].children.length === 0 && cleanText(leaves[j].textContent) === labels[li2]) {
        return leaves[j];
      }
    }
  }
  return null;
}
function readFieldValue(labels) {
  var input = findByLabel(labels);
  if (input) {
    if (input.tagName === 'SELECT') {
      var opt = input.options && input.options[input.selectedIndex];
      return opt ? cleanText(opt.textContent) : (input.value || '');
    }
    if (input.value) return input.value;
    var own = cleanText(input.innerText || input.textContent);
    if (own) return own;
  }
  // Read-only record page: label with a static output value nearby
  // (lightning-output-field, slds-form-element__static, plain text).
  var labelEl = findLabelElement(labels);
  if (!labelEl) return null;
  var node = labelEl;
  for (var depth = 0; depth < 6 && node; depth++) {
    node = node.parentElement;
    if (!node) break;
    var statics = node.querySelectorAll
      ? node.querySelectorAll('lightning-output-field, .slds-form-element__static, [data-output-element-id], lightning-formatted-text, lightning-formatted-email, lightning-formatted-phone, a[href^="mailto:"]')
      : [];
    for (var i = 0; i < statics.length; i++) {
      var text = cleanText(statics[i].innerText || statics[i].textContent);
      if (text && labels.indexOf(text) === -1) return text;
    }
    // Fallback: sibling text of the label inside the same container,
    // only when the container is small enough to be one field row.
    var whole = cleanText(node.innerText || node.textContent);
    if (whole && whole.length < 300) {
      for (var li = 0; li < labels.length; li++) {
        if (whole.indexOf(labels[li]) === 0) {
          var rest = whole.slice(labels[li].length).trim();
          if (rest) return rest;
        }
      }
    }
  }
  return '';
}
function toastText() {
  var sels = '[role="alert"], .slds-notify, .toastMessage, lightning-toast, [data-key="toast"], .forceToastMessage';
  var els = deepAll(document, sels);
  var texts = [];
  for (var i = 0; i < els.length; i++) {
    var t = cleanText(els[i].innerText || els[i].textContent);
    if (t && texts.indexOf(t) === -1) texts.push(t);
  }
  return texts.join(' | ');
}
`;

function labelCandidates(step: SetFieldStepLike): string[] {
  const out: string[] = [];
  const push = (v?: string) => {
    if (v && !out.includes(v)) out.push(v);
  };
  push(step.label);
  push(step.fieldLabel);
  if (step.object && step.field) {
    // "Lead Status" UI label vs bare "Status" metadata label, and
    // humanised API names ("LastName" -> "Last Name").
    const human = step.field
      .replace(/__c$/, '')
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .trim();
    push(`${step.object} ${human}`);
    push(human);
    push(step.field);
  }
  return out;
}

export class ElectronUiDriver {
  readonly #options: ElectronUiDriverOptions;
  #win: BrowserWindow | null = null;
  #shotCount = 0;
  videoWarning: string | undefined =
    'Run video is not recorded by the embedded runner yet; failure screenshots are saved instead.';

  constructor(options: ElectronUiDriverOptions) {
    this.#options = options;
  }

  async #ensureWindow(): Promise<BrowserWindow> {
    if (this.#win && !this.#win.isDestroyed()) return this.#win;
    const proxy = parseProxyEnv(process.env);
    if (proxy) await applyProxyToSession(session.defaultSession, proxy);
    this.#win = new BrowserWindow({
      width: 1280,
      height: 860,
      title: 'OrgSaathi Runner',
      autoHideMenuBar: true,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    return this.#win;
  }

  async #js<T>(code: string): Promise<T> {
    const win = await this.#ensureWindow();
    return win.webContents.executeJavaScript(code) as Promise<T>;
  }

  async #waitFor(predicateJs: string, what: string): Promise<void> {
    const timeout = this.#options.timeoutMs ?? 60_000;
    const started = Date.now();
    for (;;) {
      const ok = await this.#js<boolean>(`(() => { try { return Boolean(${predicateJs}); } catch { return false; } })()`);
      if (ok) return;
      if (Date.now() - started > timeout) {
        throw new Error(`Timed out waiting for ${what} to become ready on the page.`);
      }
      await new Promise((r) => setTimeout(r, 750));
    }
  }

  async connect(_connection: string): Promise<void> {
    const win = await this.#ensureWindow();
    await win.loadURL(this.#options.frontDoorUrl);
    await this.#waitFor(
      `document.body && document.body.innerText.length > 50 && !/login/i.test(document.title)`,
      'the Salesforce session',
    );
  }

  async navigateScreen(
    step: { object?: string; screen?: string; recordId?: string },
    variables: Readonly<Record<string, string>>,
  ): Promise<void> {
    const win = await this.#ensureWindow();
    const base = this.#options.baseUrl.replace(/\/$/, '');
    const object = step.object ?? '';
    const screen = (step.screen ?? '').toLowerCase();
    const recordId = step.recordId
      ? step.recordId.replace(/\{([A-Za-z0-9_]+)\}/g, (m, n: string) => variables[n] ?? m)
      : '';
    const url = recordId
      ? `${base}/lightning/r/${object}/${recordId}/view`
      : screen === 'new'
        ? `${base}/lightning/o/${object}/new`
        : `${base}/lightning/o/${object}/list?filterName=__Recent`;
    await win.loadURL(url);
    await this.#waitFor(
      `document.body && document.body.innerText.length > 50`,
      `${object} ${screen || 'list'} screen`,
    );
    // Lightning renders progressively; give components a beat to mount.
    await new Promise((r) => setTimeout(r, 2500));
  }

  async setField(step: SetFieldStepLike): Promise<void> {
    const labels = labelCandidates(step);
    await this.#waitFor(
      `(() => { ${DRIVER_PAGE_SCRIPT} return Boolean(findByLabel(${JSON.stringify(labels)})); })()`,
      `the ${labels[0] ?? step.field ?? 'field'} field`,
    );
    const result = await this.#js<string>(`(() => { try {
      ${DRIVER_PAGE_SCRIPT}
      var input = findByLabel(${JSON.stringify(labels)});
      if (!input) return 'NOT_FOUND';
      input.focus();
      if (input.tagName === 'SELECT') {
        var opt = [...input.options].find(o => o.text.trim() === ${JSON.stringify(step.value)} || o.value === ${JSON.stringify(step.value)});
        if (!opt) return 'NO_OPTION';
        input.value = opt.value;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return 'SET';
      }
      if (input.getAttribute && input.getAttribute('role') === 'combobox') {
        input.click();
        return 'COMBOBOX_OPEN';
      }
      document.execCommand('selectAll', false, null);
      document.execCommand('insertText', false, ${JSON.stringify(step.value)});
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return 'SET ' + (input.value || '');
    } catch (e) { return 'ERR ' + e.message; } })()`);
    if (result === 'COMBOBOX_OPEN') {
      await new Promise((r) => setTimeout(r, 1200));
      const picked = await this.#js<string>(`(() => { try {
        ${DRIVER_PAGE_SCRIPT}
        var opts = deepAll(document, '[role="option"], lightning-base-combobox-item, [data-value]');
        var opt = opts.find(o => cleanText(o.innerText || o.textContent) === ${JSON.stringify(step.value)});
        if (!opt) return 'NO_OPTION';
        opt.click();
        return 'SET';
      } catch (e) { return 'ERR ' + e.message; } })()`);
      if (!picked.startsWith('SET')) {
        throw new Error(`Could not choose "${step.value}" for ${labels[0]}: ${picked}`);
      }
      return;
    }
    if (!result.startsWith('SET')) {
      throw new Error(`Could not set ${labels[0] ?? step.field} to "${step.value}": ${result}`);
    }
  }

  async click(step: { label: string }): Promise<void> {
    await this.#waitFor(
      `(() => { ${DRIVER_PAGE_SCRIPT} return deepAll(document, 'button, a, [role="button"], [role="menuitem"]').some(e => cleanText(e.innerText || e.textContent) === ${JSON.stringify(step.label)}); })()`,
      `the ${step.label} button`,
    );
    const result = await this.#js<string>(`(() => { try {
      ${DRIVER_PAGE_SCRIPT}
      var els = deepAll(document, 'button, a, [role="button"], [role="menuitem"]');
      var el = els.find(e => cleanText(e.innerText || e.textContent) === ${JSON.stringify(step.label)});
      if (!el) return 'NOT_FOUND';
      el.click();
      return 'CLICKED';
    } catch (e) { return 'ERR ' + e.message; } })()`);
    if (result !== 'CLICKED') throw new Error(`Could not click ${step.label}: ${result}`);
    await new Promise((r) => setTimeout(r, 3000));
  }

  async readField(step: SetFieldStepLike & { expected?: string }): Promise<string> {
    const labels = labelCandidates(step);
    // Wait for the field (input or read-only output) to render, then read.
    await this.#waitFor(
      `(() => { ${DRIVER_PAGE_SCRIPT} return readFieldValue(${JSON.stringify(labels)}) !== null; })()`,
      `the ${labels[0] ?? step.field ?? 'field'} field`,
    ).catch(() => {
      throw new Error(
        `Field "${labels[0] ?? step.field ?? ''}" was not found on the page, so its value could not be checked.`,
      );
    });
    const value = await this.#js<string | null>(`(() => { try {
      ${DRIVER_PAGE_SCRIPT}
      return readFieldValue(${JSON.stringify(labels)});
    } catch { return null; } })()`);
    return value ?? '';
  }

  async readLabel(step: { object?: string; field?: string; expectedLabel?: string }): Promise<string> {
    const labels = labelCandidates({
      ...(step.object ? { object: step.object } : {}),
      ...(step.field ? { field: step.field } : {}),
      ...(step.expectedLabel ? { label: step.expectedLabel } : {}),
      value: '',
    });
    await this.#waitFor(
      `(() => { ${DRIVER_PAGE_SCRIPT} return Boolean(findLabelElement(${JSON.stringify(labels)})); })()`,
      `the ${step.field ?? ''} label`,
    ).catch(() => {
      throw new Error(
        `Label for field "${step.field ?? ''}" was not found on the page (looked for: ${labels.join(', ')}).`,
      );
    });
    return this.#js<string>(`(() => { try {
      ${DRIVER_PAGE_SCRIPT}
      var el = findLabelElement(${JSON.stringify(labels)});
      return el ? cleanText(el.textContent) : '';
    } catch { return ''; } })()`);
  }

  async readMessage(expected?: string): Promise<string> {
    // Toasts appear after save and can vanish; poll briefly for the
    // expected text in a toast/alert first, then anywhere on the page
    // (record header shows the new record name after create).
    const deadline = Date.now() + 15_000;
    for (;;) {
      const toast = await this.#js<string>(`(() => { try {
        ${DRIVER_PAGE_SCRIPT}
        return toastText();
      } catch { return ''; } })()`);
      if (expected && toast.includes(expected)) return toast;
      if (!expected && toast) return toast;
      const body = await this.#js<string>(
        `(() => (document.body ? document.body.innerText : ''))()`,
      );
      if (expected && body.includes(expected)) return toast || expected;
      if (Date.now() > deadline) return toast;
      await new Promise((r) => setTimeout(r, 750));
    }
  }

  async screenshot(): Promise<string> {
    const win = await this.#ensureWindow();
    this.#shotCount += 1;
    fs.mkdirSync(this.#options.screenshotDir, { recursive: true });
    const file = path.join(
      this.#options.screenshotDir,
      `failure-${this.#shotCount}.png`,
    );
    const image = await win.webContents.capturePage();
    fs.writeFileSync(file, image.toPNG());
    return file;
  }

  async close(): Promise<void> {
    if (this.#win && !this.#win.isDestroyed()) this.#win.close();
    this.#win = null;
  }
}
