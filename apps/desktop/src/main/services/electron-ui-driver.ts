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
  selector?: string;
  value: string;
}

/** Electron key codes for the keyboard step. */
const ELECTRON_KEY_CODES: Record<string, string> = {
  Enter: 'Return', Tab: 'Tab', Escape: 'Escape', Backspace: 'Backspace',
  Delete: 'Delete', ArrowDown: 'Down', ArrowUp: 'Up', ArrowLeft: 'Left',
  ArrowRight: 'Right', Home: 'Home', End: 'End', PageDown: 'PageDown',
  PageUp: 'PageUp', Space: 'Space',
};

/**
 * Pick a lookup result: exact match first, then a single contains
 * match. Ambiguity and misses return a plain-language error listing
 * the visible options. Exported for unit tests.
 */
export function chooseLookupOption(
  texts: string[],
  value: string,
  match?: string,
): { ok: true; index: number } | { ok: false; error: string } {
  const firstLine = (text: string) => text.split(/\s{2,}|\n/)[0].trim();
  const exact = texts.findIndex((text) => text === value || firstLine(text) === value);
  if (exact >= 0) return { ok: true, index: exact };
  const contains = texts
    .map((text, index) => ({ text, index }))
    .filter(({ text }) => text.toLowerCase().includes(value.toLowerCase()));
  if (contains.length === 1) return { ok: true, index: contains[0].index };
  if (contains.length > 1 && match === 'contains') {
    return {
      ok: false,
      error: `Lookup value "${value}" matches ${contains.length} results (${contains.map((c) => `"${c.text}"`).join(', ')}). Use the full exact record name to pick one.`,
    };
  }
  return {
    ok: false,
    error: `Lookup result "${value}" was not found. Visible options: ${texts.map((t) => `"${t}"`).join(', ') || '(none)'}.`,
  };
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
  var labelEls = deepAll(document, 'label, .labelCol, .slds-form-element__label');
  for (var li = 0; li < labels.length; li++) {
    for (var i = 0; i < labelEls.length; i++) {
      if (cleanText(labelEls[i].textContent) === labels[li]) {
        var forId = labelEls[i].getAttribute && labelEls[i].getAttribute('for');
        if (forId) {
          var byId = deepAll(document, 'input, textarea, select').find(function (el) { return el.id === forId; });
          if (byId) return byId;
        }
        // Visualforce labelCol/dataCol table pairing.
        var cell = labelEls[i].tagName === 'TD' ? labelEls[i] : labelEls[i].closest ? labelEls[i].closest('td') : null;
        if (cell && cell.nextElementSibling) {
          var cellInput = cell.nextElementSibling.querySelector('input, textarea, select');
          if (cellInput) return cellInput;
        }
        // LWC labels can be direct shadow-root children: parentElement
        // is null there, but the shadow root itself is queryable.
        var host = labelEls[i].parentElement ||
          (labelEls[i].getRootNode ? labelEls[i].getRootNode() : null);
        var input = host && host.querySelector
          ? host.querySelector('input, textarea, select, button[role="combobox"], [role="combobox"]')
          : null;
        if (input) return input;
        if (host && host.querySelector) {
          var byAria = host.querySelector('[aria-label="' + labels[li] + '"]');
          if (byAria) return byAria;
        }
        var row = labelEls[i].closest ? labelEls[i].closest('tr, .slds-form-element') : null;
        if (row) {
          var rowInput = row.querySelector('input, textarea, select');
          if (rowInput) return rowInput;
        }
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
    node = node.parentElement || node.parentNode;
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

function labelFor(el) {
  if (!el) return '';
  var aria = el.getAttribute && el.getAttribute('aria-label');
  if (aria) return aria.trim();
  if (el.id) {
    var root = el.getRootNode ? el.getRootNode() : document;
    var lab = root.querySelector && root.querySelector('label[for="' + el.id + '"]');
    if (lab) return cleanText(lab.textContent);
  }
  var cell = el;
  for (var c = 0; c < 5 && cell; c++) {
    if (cell.tagName === 'TD' && cell.previousElementSibling) {
      var prevText = cleanText(cell.previousElementSibling.textContent);
      if (prevText) return prevText;
    }
    cell = cell.parentElement;
  }
  return '';
}
function isVisibleEl(el) {
  if (!el) return false;
  try {
    var style = window.getComputedStyle ? window.getComputedStyle(el) : null;
    if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
    return !el.getClientRects || el.getClientRects().length > 0;
  } catch (e) { return true; }
}
function detectPage() {
  var vfPart = location.pathname.split('/apex/')[1];
  var vfPage = vfPart ? vfPart.split('/')[0].replace(/[^A-Za-z0-9_]/g, '') : '';
  return {
    kind: vfPage ? 'visualforce' : (window.$A ? 'aura' : (location.pathname.indexOf('/lightning/') >= 0 ? 'lightning' : 'unknown')),
    visualforcePage: vfPage || undefined,
    aura: Boolean(window.$A),
    url: location.href
  };
}
function findByText(text, selectors, exact) {
  var els = deepAll(document, selectors || 'button, a, [role="button"], [role="tab"], [role="option"], [role="menuitem"], span, div, li, td, p, h1, h2, h3, label');
  var matches = els.filter(function (el) {
    var t = cleanText(el.innerText || el.textContent);
    return exact === false ? t.indexOf(text) >= 0 : t === text;
  });
  matches.sort(function (a, b) {
    return cleanText(a.innerText || a.textContent).length - cleanText(b.innerText || b.textContent).length;
  });
  return matches[0] || null;
}
function findTarget(req) {
  if (req.selector) {
    var bySelector = deepAll(document, req.selector).filter(isVisibleEl)[0];
    if (bySelector) return bySelector;
  }
  var labels = req.labels || [];
  if (labels.length) {
    var byLabel = findByLabel(labels);
    if (byLabel) return byLabel;
  }
  if (req.label) {
    var byText = findByText(req.label, null, true) || findByText(req.label, null, false);
    if (byText) return byText;
  }
  if (labels.length) return findLabelElement(labels);
  return null;
}
function lookupOptionElements() {
  return deepAll(document, '[role="option"], lightning-base-combobox-item, .slds-listbox__option, [role="listbox"] li')
    .filter(function (el) { return isVisibleEl(el) && cleanText(el.innerText || el.textContent); });
}
function lookupOptionTexts() {
  return lookupOptionElements().map(function (el) { return cleanText(el.innerText || el.textContent); });
}
function rowsContaining(text, scope) {
  var rows = deepAll(scope || document, 'table tbody tr, [role="row"], tr');
  return rows.filter(function (row) {
    return cleanText(row.innerText || row.textContent).indexOf(text) >= 0;
  });
}
function relatedContainer(name) {
  var headings = deepAll(document, 'h1, h2, h3, .slds-card__header-title, .slds-text-heading_small');
  for (var i = 0; i < headings.length; i++) {
    if (cleanText(headings[i].innerText || headings[i].textContent).indexOf(name) >= 0) {
      var node = headings[i];
      for (var depth = 0; depth < 6 && node; depth++) {
        node = node.parentElement;
        if (!node) break;
        var cls = String(node.className || '');
        if (node.tagName === 'SECTION' || node.tagName === 'ARTICLE' || cls.indexOf('slds-card') >= 0) return node;
      }
      return headings[i].parentElement;
    }
  }
  return null;
}
function checkedState(el) {
  if (!el) return null;
  if (el.getAttribute && el.getAttribute('aria-checked') !== null) {
    return el.getAttribute('aria-checked') === 'true';
  }
  if (typeof el.checked === 'boolean') return el.checked;
  var input = el.querySelector ? el.querySelector('input[type="checkbox"], input[type="radio"]') : null;
  return input ? Boolean(input.checked) : null;
}
function setInputValue(input, value) {
  input.focus();
  if (input.tagName === 'SELECT') {
    var opt = Array.prototype.slice.call(input.options || []).find(function (o) {
      return cleanText(o.textContent) === value || o.value === value;
    });
    if (!opt) return false;
    input.value = opt.value;
  } else {
    try {
      document.execCommand('selectAll', false, null);
      document.execCommand('insertText', false, value);
    } catch (e) { /* fall through */ }
    if (input.value !== value) input.value = value;
  }
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
}
function fail(message) { return { ok: false, error: message }; }
function performAction(req) {
  try {
    var labels = req.labels || [];
    var targetLabel = req.label || labels[0] || req.field || 'element';
    switch (req.action) {
      case 'relatedListAction': case 'relatedListAssertRow': {
        var container = relatedContainer(req.relatedList);
        if (!container) return fail('Related list "' + req.relatedList + '" was not found on this record page. Check the heading text and that the list is on the page layout.');
        var containerText = cleanText(container.innerText || container.textContent);
        if (req.action === 'relatedListAssertRow') {
          return { ok: true, visible: containerText.indexOf(req.rowText) >= 0, text: containerText.slice(0, 500) };
        }
        var scope = container;
        if (req.rowText) {
          var row = rowsContaining(req.rowText, container)[0];
          if (!row) return fail('Row "' + req.rowText + '" was not found in the ' + req.relatedList + ' related list. Visible content: ' + containerText.slice(0, 300));
          scope = row;
        }
        var buttons = deepAll(scope, 'button, a, [role="button"], [role="menuitem"]');
        var button = buttons.find(function (el) {
          return cleanText(el.innerText || el.textContent) === req.clickAction ||
            (el.getAttribute && el.getAttribute('aria-label') === req.clickAction);
        });
        if (!button) return fail('Action "' + req.clickAction + '" was not found in the ' + req.relatedList + ' related list. It may need a row menu (Show actions) first.');
        button.click();
        return { ok: true };
      }
      case 'listViewSelect': {
        var direct = findByText(req.listView, 'button, a, [role="option"], [role="menuitem"]', true);
        if (direct) { direct.click(); return { ok: true }; }
        var picker = deepAll(document, 'button[title="Select List View"], button[aria-label*="Select List View"]')[0];
        if (picker) { picker.click(); return { ok: false, error: 'PICKER_OPEN' }; }
        return fail('List view "' + req.listView + '" was not found. Open the list view picker and check the exact name.');
      }
      case 'listViewSearch': {
        var searchInput = deepAll(document, 'input[placeholder*="Search this list"], input[aria-label*="Search this list"], input[type="search"]')
          .filter(isVisibleEl)[0];
        if (!searchInput) return fail('The list view search box was not found on this page. Open an object list view first.');
        setInputValue(searchInput, req.searchText || '');
        searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        searchInput.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }));
        return { ok: true };
      }
      case 'tableRowClick': case 'tableRowAssert': {
        var foundRows = rowsContaining(req.rowText);
        var foundRow = foundRows[0];
        if (req.action === 'tableRowClick') {
          if (!foundRow) return fail('Table row containing "' + req.rowText + '" was not found. It may be on another page of the table or filtered out.');
          var link = foundRow.querySelector ? foundRow.querySelector('a') : null;
          (link || foundRow).click();
          return { ok: true };
        }
        var result = { ok: true, visible: Boolean(foundRow), text: foundRow ? cleanText(foundRow.innerText || foundRow.textContent) : '' };
        if (foundRow && req.column) {
          var headers = deepAll(document, 'th, [role="columnheader"]').map(function (h) { return cleanText(h.innerText || h.textContent); });
          var colIndex = headers.findIndex(function (h) { return h.toLowerCase() === String(req.column).toLowerCase(); });
          if (colIndex < 0) return fail('Column "' + req.column + '" was not found in the table. Visible columns: ' + headers.filter(Boolean).join(', '));
          var cells = deepAll(foundRow, 'td, th, [role="gridcell"], [role="cell"]');
          result.value = cells[colIndex] ? cleanText(cells[colIndex].innerText || cells[colIndex].textContent) : '';
        }
        return result;
      }
      case 'dragDrop': {
        var source = findByText(req.sourceLabel, null, true) || findByText(req.sourceLabel, null, false);
        var dropTarget = findByText(req.targetLabel, null, true) || findByText(req.targetLabel, null, false);
        if (!source) return fail('Drag source "' + req.sourceLabel + '" was not found on this page.');
        if (!dropTarget) return fail('Drop target "' + req.targetLabel + '" was not found on this page.');
        var transfer = null;
        try { transfer = new DataTransfer(); } catch (e) { transfer = null; }
        function dragEvent(type, el) {
          var event;
          try { event = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }); }
          catch (e) { event = new Event(type, { bubbles: true, cancelable: true }); event.dataTransfer = transfer; }
          el.dispatchEvent(event);
        }
        source.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        dragEvent('dragstart', source);
        dragEvent('dragenter', dropTarget);
        dragEvent('dragover', dropTarget);
        dragEvent('drop', dropTarget);
        dragEvent('dragend', source);
        dropTarget.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
        dropTarget.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        return { ok: true };
      }
      case 'datePicker': {
        if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}/.test(req.value || '')) {
          return fail('Date value "' + req.value + '" is not in YYYY-MM-DD form. Use an ISO date, for example 2027-01-31.');
        }
        var dateInput = findTarget(req);
        if (!dateInput) return fail('Date field "' + targetLabel + '" was not found on this screen.');
        if (!setInputValue(dateInput, req.value)) return fail('Could not set the ' + targetLabel + ' date to ' + req.value + '.');
        return { ok: true };
      }
      case 'multiSelect': {
        var values = req.values || [];
        if (!values.length) return fail('Multi-select step needs at least one value.');
        var multi = findTarget(req);
        if (!multi) return fail('Multi-select field "' + targetLabel + '" was not found on this screen.');
        if (multi.tagName === 'SELECT') {
          var available = Array.prototype.slice.call(multi.options || []).map(function (o) { return cleanText(o.textContent); });
          for (var vi = 0; vi < values.length; vi++) {
            var matchOpt = Array.prototype.slice.call(multi.options).find(function (o) {
              return cleanText(o.textContent) === values[vi] || o.value === values[vi];
            });
            if (!matchOpt) return fail('Multi-select value "' + values[vi] + '" was not found in ' + targetLabel + '. Visible options: ' + available.join(', ') + '.');
            matchOpt.selected = true;
          }
          multi.dispatchEvent(new Event('change', { bubbles: true }));
          return { ok: true };
        }
        multi.click();
        return { ok: false, error: 'MULTI_OPEN' };
      }
      case 'multiSelectPick': {
        var option = lookupOptionElements().find(function (el) {
          return cleanText(el.innerText || el.textContent) === req.value;
        }) || findByText(req.value, '[role="option"], li, span', true);
        if (!option) {
          return fail('Multi-select value "' + req.value + '" was not found. Visible options: ' + lookupOptionTexts().join(', ') + '.');
        }
        option.click();
        var move = findByText('Move selection to Chosen', 'button', false);
        if (move) move.click();
        return { ok: true };
      }
      case 'setChecked': case 'assertChecked': {
        var checkTarget = findTarget(req);
        if (!checkTarget) return fail('Checkbox or toggle "' + targetLabel + '" was not found on this screen.');
        var state = checkedState(checkTarget);
        if (state === null) {
          var inner = checkTarget.querySelector ? checkTarget.querySelector('input[type="checkbox"]') : null;
          if (inner) { checkTarget = inner; state = Boolean(inner.checked); }
        }
        if (req.action === 'assertChecked') return { ok: true, checked: state };
        if (state !== Boolean(req.checked)) {
          checkTarget.click();
          state = checkedState(checkTarget);
        }
        if (state !== Boolean(req.checked)) {
          return fail('Could not ' + (req.checked ? 'check' : 'uncheck') + ' ' + targetLabel + '; it is still ' + (state ? 'checked' : 'unchecked') + '. The field may be read-only.');
        }
        return { ok: true, checked: state };
      }
      case 'selectRadio': {
        var radios = deepAll(document, 'input[type="radio"], [role="radio"]');
        var radioLabels = radios.map(function (radio) {
          return radio.getAttribute('aria-label') || labelFor(radio) || radio.value || '';
        });
        var radioIndex = radioLabels.findIndex(function (text) {
          return cleanText(text) === req.value || cleanText(text).indexOf(req.value) >= 0;
        });
        if (radioIndex < 0) {
          return fail('Radio option "' + req.value + '" was not found' + (targetLabel ? ' in ' + targetLabel : '') + '. Visible options: ' + radioLabels.filter(Boolean).join(', ') + '.');
        }
        radios[radioIndex].click();
        return { ok: true };
      }
      case 'hover': case 'scrollTo': case 'doubleClick': case 'rightClick': {
        var el = findTarget(req);
        if (!el) return fail('Element "' + targetLabel + '" was not found on this screen.');
        if (el.scrollIntoView) el.scrollIntoView({ block: 'center' });
        if (req.action === 'hover') {
          el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
          el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
          el.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
        } else if (req.action === 'doubleClick') {
          el.click();
          el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        } else if (req.action === 'rightClick') {
          el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, button: 2 }));
        }
        return { ok: true };
      }
      case 'keyboard': {
        if (req.label || labels.length) {
          var focusTarget = findTarget(req);
          if (!focusTarget) return fail('Element "' + targetLabel + '" was not found, so the key press has nowhere to go.');
          if (focusTarget.focus) focusTarget.focus();
          else focusTarget.click();
        }
        return { ok: true };
      }
      case 'waitForText': case 'assertText': {
        var bodyText = document.body ? cleanText(document.body.innerText || document.body.textContent) : '';
        var foundText = bodyText.indexOf(req.text || '') >= 0;
        return { ok: true, visible: foundText, text: foundText ? req.text : '' };
      }
      case 'waitForElement': case 'assertVisible': case 'assertHidden': {
        var visibleTarget = findTarget(req);
        return { ok: true, visible: Boolean(visibleTarget && isVisibleEl(visibleTarget)) };
      }
      case 'assertUrl':
        return { ok: true, url: location.href };
      case 'getText': {
        var textTarget = findTarget(req);
        if (!textTarget) return fail('Element "' + targetLabel + '" was not found, so its text cannot be read.');
        var textValue = textTarget.value != null && textTarget.value !== ''
          ? String(textTarget.value)
          : cleanText(textTarget.innerText || textTarget.textContent);
        if (!textValue && labels.length) textValue = readFieldValue(labels) || '';
        return { ok: true, text: textValue, value: textValue };
      }
      case 'clearField': case 'typeText': {
        var fieldInput = findTarget(req);
        if (!fieldInput) return fail('Field "' + targetLabel + '" was not found on this screen.');
        if (req.action === 'clearField') setInputValue(fieldInput, '');
        else {
          fieldInput.focus();
          var typed = false;
          try { typed = document.execCommand('insertText', false, req.value || ''); } catch (e) { typed = false; }
          if (!typed) {
            fieldInput.value = String(fieldInput.value || '') + String(req.value || '');
            fieldInput.dispatchEvent(new Event('input', { bubbles: true }));
          }
        }
        return { ok: true };
      }
      case 'selectTab': {
        var tab = findByText(req.label, '[role="tab"], a, button, span', true);
        if (!tab) return fail('Tab "' + req.label + '" was not found on this page.');
        tab.click();
        return { ok: true };
      }
      case 'globalSearch': {
        var globalInput = deepAll(document, 'input[type="search"], input[placeholder*="Search"], input[aria-label*="Search"]')
          .filter(isVisibleEl)[0];
        if (!globalInput) return fail('The Salesforce global search box was not found. Connect and open the app first.');
        setInputValue(globalInput, req.searchText || '');
        globalInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        globalInput.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }));
        return { ok: true };
      }
      case 'openApp': {
        var appLink = findByText(req.appName, 'a, [role="option"], [role="menuitem"]', true);
        if (appLink) { appLink.click(); return { ok: true }; }
        var appSearch = deepAll(document, 'input[placeholder*="Search apps"]').filter(isVisibleEl)[0];
        if (appSearch) {
          setInputValue(appSearch, req.appName || '');
          return { ok: false, error: 'APP_SEARCHING' };
        }
        var launcher = deepAll(document, 'button[title="App Launcher"], button[aria-label*="App Launcher"], .slds-icon-waffle')[0];
        if (!launcher) return fail('The App Launcher button was not found. Connect and open Lightning first.');
        launcher.click();
        return { ok: false, error: 'APP_LAUNCHER_OPEN' };
      }
      default:
        return fail('UI action "' + req.action + '" is not supported by the desktop runner yet.');
    }
  } catch (e) {
    return fail('UI action "' + req.action + '" failed: ' + (e && e.message ? e.message : String(e)));
  }
}
`;

function labelCandidates(step: SetFieldStepLike): string[] {
  const out: string[] = [];
  const push = (v?: string) => {
    // Captured labels can carry the required marker ("*Last Name").
    const clean = v?.replace(/^\*\s*/, '').trim();
    if (clean && !out.includes(clean)) out.push(clean);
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
    // Reference fields render as "<Target> Name", not "<Target> Id"
    // (Contact.AccountId shows as "Account Name").
    if (/ Id$/.test(human)) {
      push(`${human.slice(0, -3)} Name`);
      push(human.slice(0, -3));
    }
    push(step.field);
  }
  return out;
}

export class ElectronUiDriver {
  readonly #options: ElectronUiDriverOptions;
  #win: BrowserWindow | null = null;
  #frameMatch: string | undefined;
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
    if (this.#frameMatch) {
      const frame = win.webContents.mainFrame.framesInSubtree.find(
        (f) => f !== win.webContents.mainFrame &&
          (f.name === this.#frameMatch || f.url.includes(this.#frameMatch!)),
      );
      if (!frame) {
        const available = win.webContents.mainFrame.framesInSubtree
          .filter((f) => f !== win.webContents.mainFrame)
          .map((f) => `"${f.name || f.url}"`).join(', ');
        throw new Error(
          `Frame "${this.#frameMatch}" is no longer on this page. Available frames: ${available || '(none)'}. Switch frames again after navigation.`,
        );
      }
      return frame.executeJavaScript(code) as Promise<T>;
    }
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
    this.#frameMatch = undefined;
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
    this.#frameMatch = undefined;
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
      `(() => { ${DRIVER_PAGE_SCRIPT} return Boolean(findTarget({ labels: ${JSON.stringify(labels)}, selector: ${JSON.stringify(step.selector ?? null)} })); })()`,
      `the ${labels[0] ?? step.field ?? 'field'} field`,
    );
    const result = await this.#js<string>(`(() => { try {
      ${DRIVER_PAGE_SCRIPT}
      var input = findTarget({ labels: ${JSON.stringify(labels)}, selector: ${JSON.stringify(step.selector ?? null)} });
      if (!input) return 'NOT_FOUND';
      if (input.tagName === 'LABEL') return 'LABEL_ONLY';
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


  /**
   * Lookup search-and-select: type into the lookup combobox, wait for
   * results, click the exact (or single contains) match. Errors list
   * the visible options so the user can fix the step value.
   */
  async lookup(step: SetFieldStepLike & { searchText?: string; match?: string }): Promise<void> {
    const labels = labelCandidates(step);
    const value = String(step.value ?? '');
    const searchText = String(step.searchText ?? value);
    if (!value) throw new Error('Lookup step needs a value (the record name to select).');
    await this.#waitFor(
      `(() => { ${DRIVER_PAGE_SCRIPT} return Boolean(findTarget({ labels: ${JSON.stringify(labels)}, selector: ${JSON.stringify(step.selector ?? null)} })); })()`,
      `the ${labels[0] ?? step.field ?? 'lookup'} field`,
    );
    const typed = await this.#js<string>(`(() => { try {
      ${DRIVER_PAGE_SCRIPT}
      var input = findTarget({ labels: ${JSON.stringify(labels)}, selector: ${JSON.stringify(step.selector ?? null)} });
      if (!input || input.tagName === 'LABEL') return 'NOT_FOUND';
      input.focus();
      input.click();
      setInputValue(input, ${JSON.stringify(searchText)});
      return 'TYPED';
    } catch (e) { return 'ERR ' + e.message; } })()`);
    if (typed !== 'TYPED') {
      throw new Error(
        `Lookup field "${labels[0] ?? step.field ?? ''}" was found by label but has no editable input on this screen (${typed}).`,
      );
    }
    const timeout = this.#options.timeoutMs ?? 60_000;
    const deadline = Date.now() + Math.min(timeout, 30_000);
    let texts: string[] = [];
    for (;;) {
      texts = await this.#js<string[]>(`(() => { ${DRIVER_PAGE_SCRIPT} return lookupOptionTexts(); })()`)
        .catch(() => [] as string[]);
      if (texts.length > 0) break;
      if (Date.now() > deadline) {
        throw new Error(
          `Lookup "${labels[0] ?? step.field ?? ''}" showed no results for "${searchText}". ` +
            'Check the spelling, or that a matching record exists and is visible to this user.',
        );
      }
      await new Promise((r) => setTimeout(r, 400));
    }
    const choice = chooseLookupOption(texts, value, step.match);
    if (!choice.ok) throw new Error(choice.error);
    const clicked = await this.#js<string>(`(() => { try {
      ${DRIVER_PAGE_SCRIPT}
      var options = lookupOptionElements();
      var option = options[${choice.index}];
      if (!option) return 'GONE';
      option.click();
      return 'CLICKED';
    } catch (e) { return 'ERR ' + e.message; } })()`);
    if (clicked !== 'CLICKED') {
      throw new Error(`Lookup result "${value}" disappeared before it could be selected. Visible options were: ${texts.join(', ')}.`);
    }
    await new Promise((r) => setTimeout(r, 800));
  }

  /** Generic handler for the extended UI steps (tables, frames, drag, ...). */
  async performUiAction(
    request: Record<string, unknown>,
  ): Promise<{ text?: string; value?: string; visible?: boolean; checked?: boolean; url?: string }> {
    const action = String(request.action ?? '');
    const labels = labelCandidates({
      ...(typeof request.object === 'string' ? { object: request.object } : {}),
      ...(typeof request.field === 'string' ? { field: request.field } : {}),
      ...(typeof request.label === 'string' ? { label: request.label } : {}),
      ...(typeof request.fieldLabel === 'string' ? { fieldLabel: request.fieldLabel } : {}),
      value: '',
    });
    const req = { ...request, labels };

    if (action === 'lookup') {
      await this.lookup(request as never);
      return {};
    }
    if (action === 'frameSwitch') {
      const frame = String(request.frame ?? '');
      if (!frame || frame === 'main') {
        this.#frameMatch = undefined;
        return {};
      }
      const win = await this.#ensureWindow();
      const deadline = Date.now() + 10_000;
      for (;;) {
        const frames = win.webContents.mainFrame.framesInSubtree.filter(
          (f) => f !== win.webContents.mainFrame,
        );
        const match = frames.find(
          (f) => f.name === frame || f.url.includes(frame),
        );
        if (match) {
          this.#frameMatch = frame;
          return { url: match.url };
        }
        if (Date.now() > deadline) {
          const available = frames.map((f) => `"${f.name || f.url}"`).join(', ');
          throw new Error(
            `Frame "${frame}" was not found on this page. Available frames: ${available || '(none)'}. ` +
              'For a Visualforce page, switch after the page has loaded, using part of its /apex/ URL.',
          );
        }
        await new Promise((r) => setTimeout(r, 400));
      }
    }
    if (action === 'refreshPage' || action === 'goBack') {
      const win = await this.#ensureWindow();
      this.#frameMatch = undefined;
      if (action === 'refreshPage') win.webContents.reload();
      else {
        if (!win.webContents.navigationHistory.canGoBack()) {
          throw new Error('There is no previous page to go back to in this run.');
        }
        win.webContents.navigationHistory.goBack();
      }
      await new Promise((r) => setTimeout(r, 2500));
      return {};
    }
    if (action === 'fileUpload') {
      return this.#uploadFile(request, labels);
    }
    if (action === 'keyboard') {
      const key = String(request.key ?? '');
      if (!key) throw new Error('Keyboard step needs a key name, for example Enter or Tab.');
      await this.#performInPage(req);
      const win = await this.#ensureWindow();
      const keyCode = ELECTRON_KEY_CODES[key] ?? key;
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode });
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode });
      await new Promise((r) => setTimeout(r, 600));
      return {};
    }
    if (action === 'assertUrl') {
      const win = await this.#ensureWindow();
      return { url: win.webContents.getURL() };
    }
    if (action === 'waitForText' || action === 'waitForElement' || action === 'assertVisible') {
      const timeoutMs = Number(request.timeoutMs ?? (action === 'assertVisible' ? 5000 : 15000));
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const result = await this.#performInPage(req).catch(() => ({ visible: false }));
        if (result.visible) return result;
        if (Date.now() > deadline) {
          if (action === 'assertVisible') return { visible: false };
          throw new Error(
            action === 'waitForText'
              ? `Timed out after ${timeoutMs} ms waiting for the text "${String(request.text ?? '')}" to appear.`
              : `Timed out after ${timeoutMs} ms waiting for ${labels[0] ?? 'the element'} to appear.`,
          );
        }
        await new Promise((r) => setTimeout(r, 400));
      }
    }
    if (action === 'multiSelect') {
      const first = await this.#performInPageRaw(req);
      if (first.ok) return first;
      if (first.error !== 'MULTI_OPEN') throw new Error(first.error ?? 'Multi-select failed.');
      const values = (request.values as unknown[] | undefined)?.map(String) ?? [];
      for (const value of values) {
        await new Promise((r) => setTimeout(r, 600));
        await this.#performInPage({ ...req, action: 'multiSelectPick', value });
      }
      return {};
    }
    if (action === 'listViewSelect' || action === 'openApp') {
      // These open a picker first, then the choice appears; retry briefly.
      const deadline = Date.now() + 12_000;
      for (;;) {
        const result = await this.#performInPageRaw(req);
        if (result.ok) {
          await new Promise((r) => setTimeout(r, 1200));
          return result;
        }
        const retryable = ['PICKER_OPEN', 'APP_SEARCHING', 'APP_LAUNCHER_OPEN'].includes(result.error ?? '');
        if (!retryable && Date.now() > deadline - 8000) throw new Error(result.error ?? `${action} failed.`);
        if (Date.now() > deadline) {
          throw new Error(
            action === 'openApp'
              ? `App "${String(request.appName ?? '')}" was not found in the App Launcher. Check the exact app name and that this user can access it.`
              : (result.error ?? `List view "${String(request.listView ?? '')}" was not found.`),
          );
        }
        await new Promise((r) => setTimeout(r, 700));
      }
    }
    const result = await this.#performInPage(req);
    await new Promise((r) => setTimeout(r, 600));
    return result;
  }

  async #performInPageRaw(
    req: Record<string, unknown>,
  ): Promise<{ ok: boolean; error?: string; text?: string; value?: string; visible?: boolean; checked?: boolean; url?: string }> {
    return this.#js(
      `(() => { ${DRIVER_PAGE_SCRIPT} return performAction(${JSON.stringify(req)}); })()`,
    );
  }

  async #performInPage(
    req: Record<string, unknown>,
  ): Promise<{ text?: string; value?: string; visible?: boolean; checked?: boolean; url?: string }> {
    const result = await this.#performInPageRaw(req);
    if (!result.ok) throw new Error(result.error ?? `UI action "${String(req.action)}" failed.`);
    return result;
  }

  async #uploadFile(
    request: Record<string, unknown>,
    labels: string[],
  ): Promise<Record<string, never>> {
    const filePath = String(request.path ?? '');
    if (!filePath) throw new Error('Upload step needs a file path.');
    let data: Buffer;
    try {
      data = fs.readFileSync(path.resolve(filePath));
    } catch {
      throw new Error(`Upload file "${filePath}" could not be read. Check the path relative to the project folder.`);
    }
    if (data.length > 25 * 1024 * 1024) {
      throw new Error(`Upload file "${filePath}" is larger than 25 MB, which this runner does not upload.`);
    }
    const fileName = path.basename(filePath);
    const result = await this.#js<string>(`(() => { try {
      ${DRIVER_PAGE_SCRIPT}
      var input = findTarget({ labels: ${JSON.stringify(labels)}, selector: ${JSON.stringify(request.selector ?? null)} });
      if (!input || input.type !== 'file') {
        input = deepAll(document, 'input[type="file"]')[0];
      }
      if (!input) return 'NO_INPUT';
      var binary = atob(${JSON.stringify(data.toString('base64'))});
      var bytes = new Uint8Array(binary.length);
      for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      var file = new File([bytes], ${JSON.stringify(fileName)});
      var transfer = new DataTransfer();
      transfer.items.add(file);
      input.files = transfer.files;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return 'SET ' + input.files.length;
    } catch (e) { return 'ERR ' + e.message; } })()`);
    if (result === 'NO_INPUT') {
      throw new Error(`No file upload field was found for "${labels[0] ?? 'file'}". Open the upload dialog or Files related list first.`);
    }
    if (!result.startsWith('SET')) {
      throw new Error(`Could not upload "${filePath}": ${result}`);
    }
    await new Promise((r) => setTimeout(r, 1200));
    return {};
  }

  async close(): Promise<void> {
    if (this.#win && !this.#win.isDestroyed()) this.#win.close();
    this.#win = null;
  }
}
