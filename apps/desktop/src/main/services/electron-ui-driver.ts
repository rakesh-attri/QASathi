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

/**
 * Search terms to try for a lookup, in order. Searching the full
 * record name intermittently returns no rows for names with numeric
 * suffixes (live proof 2026-12-19: full name, dropdown closed, no
 * results; prefix, result row at once), so search a prefix first and
 * select the exact value. A digit-bearing token goes first when the
 * name has one, because a plain prefix can match too many records to
 * show the exact one; the full name is the last resort. An explicit searchText different
 * from the value is respected as-is. Exported for unit tests.
 */
export function lookupSearchTexts(value: string, searchText?: string): string[] {
  const raw = String(searchText ?? value);
  if (raw !== value) return [raw];
  const out: string[] = [];
  const push = (text: string) => {
    const clean = text.trim();
    if (clean && !out.includes(clean)) out.push(clean);
  };
  const tokens = raw.split(/\s+/).filter((t) => t.length >= 3);
  // A digit-bearing token (a record number, a date stamp) is the most
  // distinctive part of the name: a plain prefix can match so many
  // records that the exact one is not in the first results shown
  // (live proof 2026-12-19: five other "Wave1A Account …" rows).
  // Search it with the token before it ("Account 855077"): the digit
  // token alone can return no rows for a freshly created record.
  const digitIndex = tokens
    .map((t, i) => ({ t, i, digits: (t.match(/\d/g) ?? []).length }))
    .filter((x) => x.digits > 0)
    .sort((a, b) => b.digits - a.digits)[0]?.i;
  if (digitIndex !== undefined && digitIndex > 0) {
    push(`${tokens[digitIndex - 1]} ${tokens[digitIndex]}`);
  } else if (digitIndex !== undefined) {
    push(tokens[digitIndex]);
  }
  if (raw.length > 14) push(raw.slice(0, 14));
  if (tokens.length > 1) {
    push([...tokens].sort((a, b) => b.length - a.length)[0]);
  }
  push(raw);
  return out;
}

/**
 * Format an ISO date (YYYY-MM-DD) the way the org's date field
 * expects, from the format hint rendered near the field
 * ("Format: 31/12/2024" is day-first, "12/31/2024" month-first).
 * Typing the ISO value into a day-first field is rejected on save
 * (live proof 2026-12-19). No hint means ISO, which Lightning date
 * inputs also accept in some locales. Exported for unit tests.
 */
export function formatDateForField(iso: string, hint: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!match) return iso;
  const [, year, month, day] = match;
  if (/31\/12\/|dd\/mm|d\/m\/y/i.test(hint)) return `${day}/${month}/${year}`;
  if (/12\/31\/|mm\/dd|m\/d\/y/i.test(hint)) return `${month}/${day}/${year}`;
  if (/31-12-|dd-mm/i.test(hint)) return `${day}-${month}-${year}`;
  if (/12-31-|mm-dd/i.test(hint)) return `${month}-${day}-${year}`;
  return iso;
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
        // Combobox/picklist controls live in nested shadow roots
        // (lightning-combobox), so search deep and climb a few
        // ancestors when the immediate host has no control.
        for (var climb = 0; climb < 5 && host; climb++) {
          if (host.querySelectorAll) {
            var deep = deepAll(host, 'input, textarea, select, button[role="combobox"], [role="combobox"]')
              .filter(function (el) { return el !== labelEls[i]; });
            if (deep.length === 1) return deep[0];
            if (deep.length > 1 && climb > 0) {
              var ariaMatch = deep.find(function (el) {
                return (el.getAttribute && (el.getAttribute('aria-label') || '')).indexOf(labels[li]) >= 0;
              });
              if (ariaMatch) return ariaMatch;
              break;
            }
            var byAria = deepAll(host, '[aria-label]').find(function (el) {
              return el.getAttribute('aria-label') === labels[li];
            });
            if (byAria) return byAria;
          }
          host = host.parentElement || (host.parentNode && host.parentNode.host) ||
            (host.host ? host.host.parentElement : null);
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
  // Only real result rows: picklist/lookup combobox buttons and inputs
  // carry data-value too (the closed picklists showed up as the only
  // "--None--" options in live proof 2026-12-19), and the grouped
  // lookup renders a "Search Results" header row that is not a result.
  var all = deepAll(document, '[role="option"], lightning-base-combobox-item, .slds-listbox__option')
    .filter(function (el) {
      if (el.tagName === 'INPUT' || el.tagName === 'BUTTON') return false;
      if (el.getAttribute && el.getAttribute('role') === 'presentation') return false;
      var text = cleanText(el.innerText || el.textContent);
      return Boolean(text) && text !== 'Search Results';
    });
  // Nested matches (item host wrapping its option div, li wrapping
  // both) report the same row several times; keep the deepest only.
  all = all.filter(function (el) {
    return !all.some(function (other) {
      return other !== el && el.contains && el.contains(other);
    });
  });
  var visible = all.filter(isVisibleEl);
  // Shadow-DOM option hosts can report no client rects while plainly
  // on screen (live proof 2026-12-19: result visible, none found).
  return visible.length > 0 ? visible : all;
}
function lookupOptionTexts() {
  return lookupOptionElements().map(function (el) { return cleanText(el.innerText || el.textContent); });
}
function rowsContaining(text, scope) {
  var rows = deepAll(scope || document, 'table tbody tr, [role="row"], tr, li, [role="listitem"]')
    .filter(function (row) {
      return cleanText(row.innerText || row.textContent).indexOf(text) >= 0;
    });
  // A lookup/list option with the same text must not shadow the real
  // table row (column reads need its cells).
  return rows.filter(function (row) { return row.tagName === 'TR' || (row.getAttribute && row.getAttribute('role') === 'row'); })
    .concat(rows.filter(function (row) { return !(row.tagName === 'TR' || (row.getAttribute && row.getAttribute('role') === 'row')); }));
}
function relatedContainer(name) {
  var headings = deepAll(document, 'h1, h2, h3, .slds-card__header-title, .slds-text-heading_small');
  for (var i = 0; i < headings.length; i++) {
    if (cleanText(headings[i].innerText || headings[i].textContent).indexOf(name) >= 0) {
      // The heading card alone does not contain the rows (live proof
      // 2026-12-19: container text was just "Contacts (1)"). Climb
      // to the ancestor that actually contains rows/links, stopping
      // before an ancestor that also contains another related list.
      var node = headings[i];
      var best = headings[i].parentElement;
      for (var depth = 0; depth < 12 && node; depth++) {
        node = node.parentElement || (node.parentNode && node.parentNode.host);
        if (!node) break;
        var rows = deepAll(node, 'table tbody tr, [role="row"], ul li, .slds-listbox__option');
        var links = deepAll(node, 'a');
        if (rows.length > 0 || links.length > 2) best = node;
        var otherHeadings = deepAll(node, 'h2, h3, .slds-card__header-title')
          .filter(function (h) { return cleanText(h.innerText || h.textContent).indexOf(name) < 0; });
        if (otherHeadings.length > 0 && depth > 2) break;
      }
      return best;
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
        if (container.scrollIntoView) container.scrollIntoView({ block: 'center' });
        // Rows live in shadow DOM: innerText of the card can miss
        // them, so also collect deep text from links/cells.
        var deepText = deepAll(container, 'a, td, th, span, div')
          .map(function (el) { return cleanText(el.innerText || el.textContent); })
          .filter(Boolean).join(' | ');
        var containerText = cleanText(container.innerText || container.textContent) + ' | ' + deepText;
        if (req.action === 'relatedListAssertRow') {
          return { ok: true, visible: containerText.indexOf(req.rowText) >= 0, text: containerText.slice(0, 500) };
        }
        var scope = container;
        if (req.rowText) {
          var row = rowsContaining(req.rowText, container)[0];
          if (!row) return fail('Row "' + req.rowText + '" was not found in the ' + req.relatedList + ' related list. Visible content: ' + containerText.slice(0, 300));
          scope = row;
        }
        var buttons = deepAll(scope, 'button, a, [role="button"], [role="menuitem"], [role="tab"]');
        var button = buttons.find(function (el) {
          return cleanText(el.innerText || el.textContent) === req.clickAction ||
            (el.getAttribute && el.getAttribute('aria-label') === req.clickAction);
        });
        if (!button) return fail('Action "' + req.clickAction + '" was not found in the ' + req.relatedList + ' related list. It may need a row menu (Show actions) first.');
        button.click();
        return { ok: true };
      }
      case 'listViewSelect': {
        var direct = findByText(req.listView, 'button, a, [role="option"], [role="menuitem"], li, span, div', true);
        if (direct && isVisibleEl(direct)) {
          var clickTarget = direct.closest ? (direct.closest('button, a, [role="option"], [role="menuitem"], li') || direct) : direct;
          clickTarget.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, composed: true }));
          clickTarget.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, composed: true }));
          clickTarget.click();
          return { ok: true };
        }
        var picker = deepAll(document, 'button[title*="List View" i], button[aria-label*="List View" i], [title*="List View" i], lightning-button-icon[title*="List View" i], button[aria-label*="Select a List View" i]')
          .filter(isVisibleEl)[0];
        if (picker) {
          picker.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, composed: true }));
          picker.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, composed: true }));
          picker.click();
          return { ok: false, error: 'PICKER_OPEN' };
        }
        var visibleItems = deepAll(document, '[role="menuitem"], [role="option"], .slds-dropdown__item, li a')
          .filter(isVisibleEl)
          .map(function (el) { return cleanText(el.innerText || el.textContent); })
          .filter(Boolean).slice(0, 15);
        return fail('List view "' + req.listView + '" was not found. Visible menu items: ' + (visibleItems.join(', ') || '(none)') + '. Open the list view picker and check the exact name.');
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
        if (!foundRow) {
          // Related lists render entries as links/cards, not table
          // rows; a visible link with the row text is the entry.
          var linkRow = deepAll(document, 'a, [role="listitem"], .slds-media, article, section')
            .filter(isVisibleEl)
            .find(function (el) { return cleanText(el.innerText || el.textContent).indexOf(req.rowText) >= 0; });
          if (linkRow) foundRow = linkRow;
        }
        if (req.action === 'tableRowClick') {
          if (!foundRow) return fail('Table row containing "' + req.rowText + '" was not found. It may be on another page of the table or filtered out.');
          var links = deepAll(foundRow, 'a');
          var link = links.find(function (a) { return cleanText(a.innerText || a.textContent).indexOf(req.rowText) >= 0; }) || links[0];
          var clickEl = link || foundRow;
          clickEl.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, composed: true }));
          clickEl.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, composed: true }));
          clickEl.click();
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

  /** loadURL with a hard timeout: a stuck page load must fail the
   * step with a clear error, never hang the run (Add & Do included). */
  async #load(url: string, what: string): Promise<void> {
    const win = await this.#ensureWindow();
    const timeout = this.#options.timeoutMs ?? 60_000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        // One retry on transient load failures (ERR_FAILED /
        // ERR_ABORTED during Lightning redirects).
        win.loadURL(url).catch(async (error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          if (!/ERR_FAILED|ERR_ABORTED|ERR_TIMED_OUT/.test(message)) throw error;
          await new Promise((r) => setTimeout(r, 1500));
          return win.loadURL(url);
        }),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new Error(
                  `Timed out after ${Math.round(timeout / 1000)} seconds loading ${what}. ` +
                    'Check the org connection and network, then run again.',
                ),
              ),
            timeout,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async connect(_connection: string): Promise<void> {
    this.#frameMatch = undefined;
    await this.#load(this.#options.frontDoorUrl, 'the Salesforce session');
    // Fail fast on the login page (expired/invalidated session)
    // instead of waiting out the full ready timeout.
    const timeout = this.#options.timeoutMs ?? 60_000;
    const started = Date.now();
    for (;;) {
      const state = await this.#js<string>(`(() => {
        var text = document.body ? document.body.innerText : '';
        if (/login/i.test(document.title) || /\\/login|secur\\/frontdoor/.test(location.pathname) && text.length < 500) return 'LOGIN';
        if (document.querySelector('input[type="password"]')) return 'LOGIN';
        return text.length > 50 ? 'READY' : 'PENDING';
      })()`).catch(() => 'PENDING');
      if (state === 'READY') return;
      if (state === 'LOGIN' && Date.now() - started > 3000) {
        throw new Error(
          'Salesforce showed the login page instead of the org, so the session is no longer valid. ' +
            'Reconnect the org in Connections, then run again.',
        );
      }
      if (Date.now() - started > timeout) {
        throw new Error('Timed out waiting for the Salesforce session to become ready on the page.');
      }
      await new Promise((r) => setTimeout(r, 750));
    }
  }

  async navigateScreen(
    step: { object?: string; screen?: string; recordId?: string },
    variables: Readonly<Record<string, string>>,
  ): Promise<void> {
    this.#frameMatch = undefined;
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
    await this.#load(url, `the ${object} ${screen || 'list'} screen`);
    await this.#waitFor(
      `document.body && document.body.innerText.length > 50`,
      `${object} ${screen || 'list'} screen`,
    );
    // Lightning renders progressively; give components a beat to mount.
    await new Promise((r) => setTimeout(r, 2500));
  }

  /**
   * Type into a field with real input events (mouse click to focus,
   * Ctrl+A, Backspace, trusted text insertion via the debugger
   * protocol). Synthetic execCommand/input events set the DOM value
   * in the runner window without updating the Lightning component
   * state, so the value vanished on save (live proof 2026-12-19:
   * Last Name and Product Name empty at save). Returns true only
   * when the field value afterwards equals the typed text.
   */
  async #trustedType(
    labels: string[],
    selector: string | undefined,
    text: string,
  ): Promise<boolean> {
    const rect = await this.#js<{ x: number; y: number } | null>(`(() => { try {
      ${DRIVER_PAGE_SCRIPT}
      var input = findTarget({ labels: ${JSON.stringify(labels)}, selector: ${JSON.stringify(selector ?? null)} });
      if (!input || input.tagName === 'LABEL') return null;
      if (input.scrollIntoView) input.scrollIntoView({ block: 'center' });
      input.focus();
      var r = input.getBoundingClientRect ? input.getBoundingClientRect() : null;
      return r && r.width > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
    } catch { return null; } })()`).catch(() => null);
    if (!rect) return false;
    try {
      const win = await this.#ensureWindow();
      win.focus();
      win.webContents.focus();
      const x = Math.round(rect.x);
      const y = Math.round(rect.y);
      win.webContents.sendInputEvent({ type: 'mouseMove', x, y });
      win.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
      win.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
      if (!win.webContents.debugger.isAttached()) win.webContents.debugger.attach('1.3');
      const key = async (type: string, keyName: string, code: string, vk: number, modifiers = 0) =>
        win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
          type, key: keyName, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers,
        });
      await key('keyDown', 'a', 'KeyA', 65, 2);
      await key('keyUp', 'a', 'KeyA', 65, 2);
      await key('keyDown', 'Backspace', 'Backspace', 8);
      await key('keyUp', 'Backspace', 'Backspace', 8);
      await win.webContents.debugger.sendCommand('Input.insertText', { text });
      // Tab out like a user: compound fields (lightning-input-name)
      // commit their value on blur, and a synthetic Save click right
      // after typing otherwise saves with the field still empty
      // (live proof 2026-12-19: Last Name present, save said missing).
      await key('keyDown', 'Tab', 'Tab', 9);
      await key('keyUp', 'Tab', 'Tab', 9);
      await new Promise((r) => setTimeout(r, 250));
      const landed = await this.#js<string>(`(() => { try {
        ${DRIVER_PAGE_SCRIPT}
        var input = findTarget({ labels: ${JSON.stringify(labels)}, selector: ${JSON.stringify(selector ?? null)} });
        return input ? String(input.value || '') : '';
      } catch { return ''; } })()`).catch(() => '');
      return landed === text;
    } catch {
      return false;
    }
  }

  async setField(step: SetFieldStepLike): Promise<void> {
    const labels = labelCandidates(step);
    await this.#waitFor(
      `(() => { ${DRIVER_PAGE_SCRIPT} return Boolean(findTarget({ labels: ${JSON.stringify(labels)}, selector: ${JSON.stringify(step.selector ?? null)} })); })()`,
      `the ${labels[0] ?? step.field ?? 'field'} field`,
    );
    const kind = await this.#js<string>(`(() => { try {
      ${DRIVER_PAGE_SCRIPT}
      var input = findTarget({ labels: ${JSON.stringify(labels)}, selector: ${JSON.stringify(step.selector ?? null)} });
      if (!input) return 'NOT_FOUND';
      if (input.tagName === 'LABEL') return 'LABEL_ONLY';
      if (input.tagName === 'SELECT') return 'SELECT';
      if (input.getAttribute && input.getAttribute('role') === 'combobox') return 'COMBOBOX';
      return 'TEXT';
    } catch (e) { return 'ERR ' + e.message; } })()`);
    if (kind === 'TEXT' && await this.#trustedType(labels, step.selector, String(step.value))) {
      return;
    }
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
    if (kind === 'TEXT' && result !== `SET ${step.value}`) {
      throw new Error(
        `Set ${labels[0] ?? step.field} to "${step.value}" but the field shows "${result.slice(4)}". ` +
          'The field may be read-only or reformatting the value.',
      );
    }
  }

  async click(step: { label: string }): Promise<void> {
    await this.#waitFor(
      `(() => { ${DRIVER_PAGE_SCRIPT} return deepAll(document, 'button, a, [role="button"], [role="menuitem"], [role="tab"]').some(e => cleanText(e.innerText || e.textContent).startsWith(${JSON.stringify(step.label)}) || cleanText(e.getAttribute && e.getAttribute('aria-label')) === ${JSON.stringify(step.label)}); })()`,
      `the ${step.label} button`,
    );
    const rect = await this.#js<{ x: number; y: number } | null>(`(() => { try {
      ${DRIVER_PAGE_SCRIPT}
      var els = deepAll(document, 'button, a, [role="button"], [role="menuitem"], [role="tab"]');
      var el = els.find(e => cleanText(e.innerText || e.textContent) === ${JSON.stringify(step.label)})
        || els.find(e => cleanText(e.getAttribute && e.getAttribute('aria-label')) === ${JSON.stringify(step.label)})
        || els.find(e => cleanText(e.innerText || e.textContent).startsWith(${JSON.stringify(step.label)}));
      if (!el) return null;
      if (el.scrollIntoView) el.scrollIntoView({ block: 'center' });
      var r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
      return r && r.width > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
    } catch { return null; } })()`).catch(() => null);
    let result = 'NOT_FOUND';
    if (rect) {
      try {
        const win = await this.#ensureWindow();
        win.focus();
        win.webContents.focus();
        const x = Math.round(rect.x);
        const y = Math.round(rect.y);
        win.webContents.sendInputEvent({ type: 'mouseMove', x, y });
        win.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
        win.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
        result = 'CLICKED';
      } catch {
        result = 'NOT_FOUND';
      }
    }
    if (result !== 'CLICKED') {
      result = await this.#js<string>(`(() => { try {
        ${DRIVER_PAGE_SCRIPT}
        var els = deepAll(document, 'button, a, [role="button"], [role="menuitem"], [role="tab"]');
        var el = els.find(e => cleanText(e.innerText || e.textContent) === ${JSON.stringify(step.label)})
        || els.find(e => cleanText(e.getAttribute && e.getAttribute('aria-label')) === ${JSON.stringify(step.label)})
        || els.find(e => cleanText(e.innerText || e.textContent).startsWith(${JSON.stringify(step.label)}));
        if (!el) return 'NOT_FOUND';
        el.click();
        return 'CLICKED';
      } catch (e) { return 'ERR ' + e.message; } })()`);
    }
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
    if (!value) throw new Error('Lookup step needs a value (the record name to select).');
    const searchTexts = lookupSearchTexts(value, step.searchText);
    let searchText = searchTexts[0];
    await this.#waitFor(
      `(() => { ${DRIVER_PAGE_SCRIPT} return Boolean(findTarget({ labels: ${JSON.stringify(labels)}, selector: ${JSON.stringify(step.selector ?? null)} })); })()`,
      `the ${labels[0] ?? step.field ?? 'lookup'} field`,
    );
    const typeSearch = async (): Promise<void> => {
      if (await this.#trustedType(labels, step.selector, searchText)) return;
      const typed = await this.#js<string>(`(async () => { try {
        ${DRIVER_PAGE_SCRIPT}
        var input = findTarget({ labels: ${JSON.stringify(labels)}, selector: ${JSON.stringify(step.selector ?? null)} });
        if (!input || input.tagName === 'LABEL') return 'NOT_FOUND';
        input.focus();
        input.click();
        document.execCommand('selectAll', false, null);
        document.execCommand('delete', false, null);
        // Type like a user: the combobox search is driven by input
        // events per keystroke; setting the value in one shot can
        // leave the component searching a partial term.
        var text = ${JSON.stringify(searchText)};
        for (var i = 0; i < text.length; i++) {
          document.execCommand('insertText', false, text[i]);
          input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
          await new Promise(function (r) { setTimeout(r, 25); });
        }
        if (input.value !== text) setInputValue(input, text);
        return 'TYPED ' + input.value;
      } catch (e) { return 'ERR ' + e.message; } })()`);
      // typed is "TYPED <value>" on success
      if (!typed.startsWith('TYPED')) {
        throw new Error(
          `Lookup field "${labels[0] ?? step.field ?? ''}" was found by label but has no editable input on this screen (${typed}).`,
        );
      }
    };
    const timeout = this.#options.timeoutMs ?? 60_000;
    // Find-and-click must be atomic in one page evaluation: the
    // result list re-renders while searching ("Search Results"
    // placeholders come and go), so an index captured from an
    // earlier snapshot points at a vanished element (live proof
    // 2026-12-19). Poll until the exact result is present, click it
    // in the same evaluation, then verify the selection landed.
    // Lightning lookup items select on mousedown, not click alone.
    const maxAttempts = Math.max(3, searchTexts.length);
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      // Retype on retry with the next search term: a search typed
      // before the combobox finished mounting (or before search
      // indexing caught up) shows no results at all, and one term
      // can match too many records to show the exact one while
      // another finds it at once (live proof 2026-12-19).
      searchText = searchTexts[Math.min(attempt - 1, searchTexts.length - 1)];
      await typeSearch();
      const deadline = Date.now() + Math.min(timeout, 20_000);
      let lastTexts: string[] = [];
      let clicked = '';
      for (;;) {
        const result = await this.#js<{ clicked: boolean; texts: string[]; x?: number; y?: number }>(`(() => { try {
          ${DRIVER_PAGE_SCRIPT}
          var options = lookupOptionElements();
          var texts = options.map(function (el) { return cleanText(el.innerText || el.textContent); });
          var value = ${JSON.stringify(value)};
          var firstLine = function (t) { return t.split(/\\s{2,}/)[0].trim(); };
          var index = texts.findIndex(function (t) { return t === value || firstLine(t) === value; });
          if (index < 0 && ${JSON.stringify(step.match ?? '')} === 'contains') {
            var contains = texts.map(function (t, i) { return { t: t, i: i }; })
              .filter(function (x) { return x.t.toLowerCase().indexOf(value.toLowerCase()) >= 0; });
            if (contains.length === 1) index = contains[0].i;
          }
          if (index < 0) return { clicked: false, texts: texts };
          // Click the deepest exact-match element: the combobox item
          // host ignores synthetic clicks, its inner option div
          // selects (live proof 2026-12-19).
          var exact = options.filter(function (el, i) { return texts[i] === value || firstLine(texts[i]) === value; });
          var option = exact[exact.length - 1] || options[index];
          var inner = deepAll(option, 'div, span, li').filter(function (el) {
            return cleanText(el.innerText || el.textContent) === value;
          });
          if (inner.length) option = inner[inner.length - 1];
          // Synthetic sequence on every exact-match element (host and
          // inner): some Lightning builds select on host mousedown.
          exact.forEach(function (el) {
            el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, composed: true, cancelable: true }));
            el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, composed: true, cancelable: true }));
            if (el.click) el.click();
          });
          if (option.scrollIntoView) option.scrollIntoView({ block: 'center' });
          var rect = option.getBoundingClientRect ? option.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
          // Synthetic clicks do not select Lightning lookup items;
          // the driver sends a real mouse event at these coordinates.
          return { clicked: true, texts: texts, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        } catch (e) { return { clicked: false, texts: ['ERR ' + e.message] }; } })()`)
          .catch(() => ({ clicked: false, texts: [] as string[], x: 0, y: 0 }));
        lastTexts = result.texts;
        if (result.clicked) {
          const win = await this.#ensureWindow();
          const x = Math.round(result.x ?? 0);
          const y = Math.round(result.y ?? 0);
          // Zero-size option hosts report 0,0; clicking there blurs
          // the combobox and closes the list.
          if (x > 0 && y > 0) {
            win.webContents.sendInputEvent({ type: 'mouseMove', x, y });
            win.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
            win.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
          }
          clicked = 'CLICKED';
          break;
        }
        if (Date.now() > deadline) {
          if (attempt < maxAttempts) break;
          const choice = chooseLookupOption(lastTexts, value, step.match);
          throw new Error(
            choice.ok
              ? `Lookup result "${value}" disappeared before it could be selected. Visible options were: ${lastTexts.join(', ')}.`
              : lastTexts.length === 0
                ? `Lookup "${labels[0] ?? step.field ?? ''}" showed no results for "${searchText}". Check the spelling, or that a matching record exists and is visible to this user.`
                : choice.error,
          );
        }
        await new Promise((r) => setTimeout(r, 400));
      }
      if (!clicked) continue;
      const verifyDeadline = Date.now() + 9000;
      let keyboardTried = false;
      for (;;) {
        const state = await this.#js<string>(`(() => { try {
          ${DRIVER_PAGE_SCRIPT}
          var pills = deepAll(document, '.slds-pill, lightning-pill, .slds-pill__label, [data-pill]');
          var pillText = pills.map(function (p) { return cleanText(p.innerText || p.textContent); }).join(' | ');
          if (pillText.indexOf(${JSON.stringify(value)}) >= 0) return 'SELECTED_PILL';
          var input = findTarget({ labels: ${JSON.stringify(labels)}, selector: ${JSON.stringify(step.selector ?? null)} });
          var bodyText = document.body ? document.body.innerText : '';
          if (/Select an option from the picklist/.test(bodyText)) return 'UNSELECTED_ERROR';
          var openOptions = lookupOptionTexts().length;
          // The selected pill renders as the combobox input holding
          // the record name with a clear-selection button; the pill
          // text itself is not reliably readable through shadow DOM,
          // and the closed dropdown's options stay in the DOM
          // (live proof 2026-12-19: pill visibly selected, verify
          // still PENDING).
          var clearButton = deepAll(document, 'button, [role="button"]').find(function (b) {
            var label = (b.getAttribute && b.getAttribute('aria-label')) || '';
            return /^Clear .* Selection$/.test(label) &&
              ${JSON.stringify(labels)}.some(function (l) { return label.indexOf(l) >= 0; });
          });
          if (input && input.value === ${JSON.stringify(value)} && clearButton) return 'SELECTED_PILL';
          var expanded = input && input.getAttribute ? input.getAttribute('aria-expanded') : null;
          if (input && input.value === ${JSON.stringify(value)} && expanded !== 'true' &&
              ${JSON.stringify(searchText)} !== ${JSON.stringify(value)}) return 'SELECTED_VALUE';
          if (input && input.value === ${JSON.stringify(value)} && openOptions === 0) return 'SELECTED_VALUE';
          return 'PENDING pill=' + pillText.slice(0, 80) + ' input=' + (input ? String(input.value || '') : '?') + ' openOptions=' + openOptions;
        } catch (e) { return 'ERR ' + e.message; } })()`).catch((e) => `ERR ${String(e).slice(0, 100)}`);
        if (state.startsWith('SELECTED')) return;
        if (false && !keyboardTried && Date.now() > verifyDeadline - 6500) {
          // Option hosts report zero-size rects, so coordinate clicks
          // can miss entirely; keyboard selection is the reliable
          // path (live proof 2026-12-19: ArrowDown, ArrowDown, Enter
          // selects the exact result).
          keyboardTried = true;
          await this.#js(`(() => { try {
            ${'${DRIVER_PAGE_SCRIPT}'}
            var input = findTarget({ labels: ${'${JSON.stringify(labels)}'}, selector: ${'${JSON.stringify(step.selector ?? null)}'} });
            if (input && input.focus) input.focus();
            return 'FOCUSED';
          } catch (e) { return 'ERR ' + e.message; } })()`).catch(() => 'ERR');
          const win = await this.#ensureWindow();
          win.focus();
          win.webContents.focus();
          // sendInputEvent keys do not reach the combobox when the
          // runner window is not the OS-focused window; the debugger
          // protocol input path does (live proof 2026-12-19).
          try {
            if (!win.webContents.debugger.isAttached()) win.webContents.debugger.attach('1.3');
            for (const key of ['ArrowDown', 'ArrowDown', 'Enter']) {
              const vk = key === 'Enter' ? 13 : 40;
              await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
                type: 'keyDown', key, code: key, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk,
              });
              await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
                type: 'keyUp', key, code: key, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk,
              });
              await new Promise((r) => setTimeout(r, 350));
            }
          } catch {
            for (const keyCode of ['Down', 'Down', 'Return']) {
              win.webContents.sendInputEvent({ type: 'keyDown', keyCode });
              win.webContents.sendInputEvent({ type: 'keyUp', keyCode });
              await new Promise((r) => setTimeout(r, 350));
            }
          }
        }
        if (Date.now() > verifyDeadline) {
          if (attempt === maxAttempts) {
            throw new Error(
              `Lookup "${labels[0] ?? step.field ?? ''}" did not select "${value}" (${state}). ` +
                'The result was clicked but no selection landed; check that the record is selectable on this screen.',
            );
          }
          break;
        }
        await new Promise((r) => setTimeout(r, 500));
      }
    }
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

    if (action === 'datePicker') {
      const iso = String(request.value ?? '');
      if (!/^\d{4}-\d{2}-\d{2}/.test(iso)) {
        throw new Error(`Date value "${iso}" is not in YYYY-MM-DD form. Use an ISO date, for example 2027-01-31.`);
      }
      await this.#waitFor(
        `(() => { ${DRIVER_PAGE_SCRIPT} return Boolean(findTarget({ labels: ${JSON.stringify(labels)}, selector: ${JSON.stringify(request.selector ?? null)} })); })()`,
        `the ${labels[0] ?? 'date'} field`,
      );
      const hint = await this.#js<string>(`(() => { try {
        ${DRIVER_PAGE_SCRIPT}
        var input = findTarget({ labels: ${JSON.stringify(labels)}, selector: ${JSON.stringify(request.selector ?? null)} });
        var parts = [];
        if (input) {
          parts.push(input.placeholder || '');
          var node = input;
          for (var i = 0; i < 6 && node; i++) {
            node = node.parentElement || (node.parentNode && node.parentNode.host);
            if (node && node.innerText) parts.push(node.innerText.slice(0, 400));
          }
        }
        return parts.join(' | ');
      } catch { return ''; } })()`).catch(() => '');
      const formatted = formatDateForField(iso, hint);
      if (await this.#trustedType(labels, request.selector as string | undefined, formatted)) {
        return { value: formatted };
      }
      throw new Error(
        `Could not set the ${labels[0] ?? 'date'} date to ${formatted}. ` +
          'Check the field is editable on this screen.',
      );
    }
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
    // Related lists and tables lazy-load after the tab/screen opens:
    // poll assert-style actions instead of a single shot that reads
    // an empty card (live proof 2026-12-19: "Visible rows: Contacts").
    if (action === 'setChecked' || action === 'assertChecked') {
      // Fields below the modal fold may not render until scrolled.
      const deadline = Date.now() + 20_000;
      for (;;) {
        const result = await this.#performInPageRaw(req);
        if (result.ok) return result;
        if (Date.now() > deadline) throw new Error(result.error ?? `${action} failed.`);
        await this.#js(`(() => {
          var scrollers = [...document.querySelectorAll('.slds-modal__content, .slds-scrollable_y, [class*="scrollable"]')];
          scrollers.forEach(function (el) { el.scrollTop += 600; el.dispatchEvent(new Event('scroll', { bubbles: true })); });
          window.scrollBy(0, 600);
          return true;
        })()`).catch(() => undefined);
        // Real wheel input: virtualized modal fields render on
        // genuine scroll, not scrollTop assignment alone.
        try {
          const win = await this.#ensureWindow();
          if (!win.webContents.debugger.isAttached()) win.webContents.debugger.attach('1.3');
          const [w, h] = win.getContentSize();
          await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
            type: 'mouseWheel', x: Math.round(w / 2), y: Math.round(h / 2), deltaX: 0, deltaY: 700,
          });
        } catch { /* scrollTop path already tried */ }
        await new Promise((r) => setTimeout(r, 700));
      }
    }
    if (
      action === 'relatedListAssertRow' ||
      action === 'tableRowAssert' ||
      action === 'relatedListAction' ||
      action === 'tableRowClick'
    ) {
      const deadline = Date.now() + 20_000;
      for (;;) {
        const result = await this.#performInPageRaw(req);
        if (result.ok && result.visible !== false) {
          await new Promise((r) => setTimeout(r, 600));
          if (action === 'tableRowClick' || action === 'relatedListAction') {
            // Navigation/modal opens asynchronously; give it a beat
            // so the next assert sees the new page.
            await new Promise((r) => setTimeout(r, 3000));
          }
          return result;
        }
        if (Date.now() > deadline) {
          if (result.ok) return result; // visible:false is the honest failure
          throw new Error(result.error ?? `${action} failed.`);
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
