import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

/**
 * Unit tests for the Electron runner driver's page-side script
 * (apps/desktop electron-ui-driver.ts), extracted from source and run
 * against a minimal fake DOM. The desktop test folder is owned by
 * another wave, so the page-script proof lives here.
 */

const source = readFileSync(
  new URL("../../../apps/desktop/src/main/services/electron-ui-driver.ts", import.meta.url),
  "utf8",
);
const match = source.match(/export const DRIVER_PAGE_SCRIPT = `([\s\S]*?)`;/);
assert.ok(match, "DRIVER_PAGE_SCRIPT template found");
const SCRIPT = match[1];

class FakeEvent {
  type: string;
  bubbles?: boolean;
  dataTransfer?: unknown;
  key?: string;
  constructor(type: string, init: Record<string, unknown> = {}) {
    this.type = type;
    Object.assign(this, init);
  }
}
class FakeDataTransfer {
  data = new Map<string, string>();
  setData(format: string, value: string) { this.data.set(format, value); }
  getData(format: string) { return this.data.get(format) ?? ""; }
}

function matchesSimple(el: El, selector: string): boolean {
  const parts = selector.match(/(\[[^\]]+\]|[.#]?[\w-]+|\*)/g) ?? [];
  for (const part of parts) {
    if (part === "*") continue;
    if (part.startsWith(".")) {
      if (!(el.className || "").split(" ").includes(part.slice(1))) return false;
    } else if (part.startsWith("#")) {
      if (el.id !== part.slice(1)) return false;
    } else if (part.startsWith("[")) {
      const inner = part.slice(1, -1);
      const attrMatch = inner.match(/^([\w-]+)(?:(\*?=)"([^"]*)")?$/);
      if (!attrMatch) return false;
      const value = el.getAttribute(attrMatch[1]);
      if (value === null) return false;
      if (attrMatch[2] === "=" && value !== attrMatch[3]) return false;
      if (attrMatch[2] === "*=" && !value.includes(attrMatch[3])) return false;
    } else if (el.tagName.toLowerCase() !== part.toLowerCase()) {
      return false;
    }
  }
  return parts.length > 0;
}

function matchesSelector(el: El, selector: string): boolean {
  return selector.split(",").some((raw) => {
    const chain = raw.trim().split(/\s+/).filter(Boolean);
    if (!matchesSimple(el, chain[chain.length - 1])) return false;
    let ancestor: El | null = el.parentElement;
    for (let i = chain.length - 2; i >= 0; i--) {
      while (ancestor && !matchesSimple(ancestor, chain[i])) ancestor = ancestor.parentElement;
      if (!ancestor) return false;
      ancestor = ancestor.parentElement;
    }
    return true;
  });
}

class El {
  tagName: string;
  ownText: string;
  children: El[] = [];
  parentElement: El | null = null;
  className = "";
  id = "";
  value = "";
  type = "";
  placeholder = "";
  checked = false;
  selected = false;
  options: El[] = [];
  shadowRoot = null;
  clicked = 0;
  events: string[] = [];
  attributes = new Map<string, string>();

  constructor(tag: string, text = "", children: El[] = [], attrs: Record<string, string> = {}) {
    this.tagName = tag.toUpperCase();
    this.ownText = text;
    this.children = children;
    for (const child of children) child.parentElement = this;
    for (const [key, value] of Object.entries(attrs)) this.setAttribute(key, value);
    if (attrs.class) this.className = attrs.class;
    if (attrs.id) this.id = attrs.id;
    if (attrs.type) this.type = attrs.type;
    if (attrs.placeholder) this.placeholder = attrs.placeholder;
    if (tag === "select") this.options = children;
    if (tag === "option") this.value = attrs.value ?? text;
  }

  get textContent(): string {
    return [this.ownText, ...this.children.map((c) => c.textContent)].filter(Boolean).join(" ");
  }
  get innerText(): string { return this.textContent; }
  get all(): El[] { return this.children.flatMap((c) => [c, ...c.all]); }
  get previousElementSibling(): El | null {
    if (!this.parentElement) return null;
    const siblings = this.parentElement.children;
    return siblings[siblings.indexOf(this) - 1] ?? null;
  }
  get nextElementSibling(): El | null {
    if (!this.parentElement) return null;
    const siblings = this.parentElement.children;
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }
  getAttribute(name: string): string | null {
    if (name === "class") return this.className || null;
    if (name === "id") return this.id || null;
    return this.attributes.get(name) ?? null;
  }
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  querySelectorAll(selector: string): El[] {
    return this.all.filter((el) => matchesSelector(el, selector));
  }
  querySelector(selector: string): El | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  closest(selector: string): El | null {
    let node: El | null = this;
    while (node) {
      if (matchesSelector(node, selector)) return node;
      node = node.parentElement;
    }
    return null;
  }
  contains(other: El): boolean {
    return this.all.includes(other);
  }
  click() {
    this.clicked += 1;
    if (this.type === "checkbox" || this.type === "radio") this.checked = !this.checked;
    if (this.getAttribute("role") === "switch") {
      this.setAttribute("aria-checked", this.getAttribute("aria-checked") !== "true" ? "true" : "false");
    }
  }
  focus() { /* recorded by document.activeElement in page() */ }
  dispatchEvent(event: FakeEvent) { this.events.push(event.type); return true; }
  scrollIntoView() { this.events.push("scrollIntoView"); }
  getClientRects() { return [{}]; }
}

function page(bodyChildren: El[], location = { pathname: "/lightning/o/Lead/list", href: "https://example.my.salesforce.com/lightning/o/Lead/list" }) {
  const body = new El("body", "", bodyChildren);
  const document: Record<string, unknown> = {
    body,
    activeElement: null,
    querySelectorAll: (selector: string) => [body, ...body.all].filter((el) => matchesSelector(el, selector)),
    querySelector: (selector: string) => [body, ...body.all].find((el) => matchesSelector(el, selector)) ?? null,
    execCommand: (command: string, _ui: boolean, value: string | null) => {
      const active = document.activeElement as El | null;
      if (command === "insertText" && active && value !== null) active.value = value;
      return true;
    },
  };
  const window: Record<string, unknown> = {
    getComputedStyle: () => ({ display: "block", visibility: "visible" }),
    location,
    $A: undefined,
  };
  const ctx = vm.createContext({
    document, window, location, console,
    Event: FakeEvent, MouseEvent: FakeEvent, KeyboardEvent: FakeEvent,
    DragEvent: FakeEvent, DataTransfer: FakeDataTransfer,
  });
  vm.runInContext(SCRIPT, ctx);
  return { ctx, body, document };
}

function run<T>(ctx: vm.Context, code: string): T {
  return vm.runInContext(code, ctx) as T;
}

test("page script is valid and detects Visualforce and Aura pages", () => {
  const vf = page([new El("div", "Order")], {
    pathname: "/apex/OrderPage",
    href: "https://example--c.vf.force.com/apex/OrderPage",
  });
  const detected = run<{ kind: string; visualforcePage?: string }>(vf.ctx, "detectPage()");
  assert.equal(detected.kind, "visualforce");
  assert.equal(detected.visualforcePage, "OrderPage");

  const aura = page([new El("div", "Home")]);
  run(aura.ctx, "window.$A = {}");
  assert.equal(run<{ kind: string }>(aura.ctx, "detectPage()").kind, "aura");
});

test("findByLabel pairs Visualforce labelCol/dataCol cells", () => {
  const input = new El("input", "", [], { id: "j_id0:order" });
  const row = new El("tr", "", [
    new El("td", "", [new El("label", "Order Number")], { class: "labelCol" }),
    new El("td", "", [input], { class: "dataCol" }),
  ]);
  const { ctx } = page([new El("table", "", [row])]);
  const found = run<boolean>(ctx, `findByLabel(['Order Number']) === document.body.querySelectorAll('input')[0]`);
  assert.equal(found, true);
  assert.equal(run<string>(ctx, "labelFor(document.body.querySelectorAll('input')[0])"), "Order Number");
});

test("lookup options and table/related actions", () => {
  const options = ["Acme Corp", "Acme Ltd", "Beta Inc"].map(
    (text) => new El("li", text, [], { role: "option" }),
  );
  const relatedButton = new El("button", "New");
  const section = new El("section", "", [
    new El("h2", "Contacts (2)"),
    new El("table", "", [
      new El("thead", "", [new El("tr", "", [new El("th", "Name"), new El("th", "Industry")])]),
      new El("tbody", "", [
        new El("tr", "", [new El("td", "Acme Corp"), new El("td", "Banking")]),
        new El("tr", "", [new El("td", "Beta Inc"), new El("td", "Retail")]),
      ]),
    ]),
    relatedButton,
  ], { class: "slds-card" });
  const { ctx } = page([new El("ul", "", options, { role: "listbox" }), section]);

  assert.deepEqual(
    [...run<string[]>(ctx, "lookupOptionTexts()")],
    ["Acme Corp", "Acme Ltd", "Beta Inc"],
  );
  const row = run<{ ok: boolean; visible: boolean; value: string }>(
    ctx, `performAction({ action: 'tableRowAssert', rowText: 'Acme Corp', column: 'Industry' })`,
  );
  assert.equal(row.ok, true);
  assert.equal(row.visible, true);
  assert.equal(row.value, "Banking");

  const related = run<{ visible: boolean }>(
    ctx, `performAction({ action: 'relatedListAssertRow', relatedList: 'Contacts', rowText: 'Beta Inc' })`,
  );
  assert.equal(related.visible, true);
  const action = run<{ ok: boolean }>(
    ctx, `performAction({ action: 'relatedListAction', relatedList: 'Contacts', clickAction: 'New' })`,
  );
  assert.equal(action.ok, true);
  assert.equal(relatedButton.clicked, 1);

  const missing = run<{ ok: boolean; error: string }>(
    ctx, `performAction({ action: 'relatedListAction', relatedList: 'Notes', clickAction: 'New' })`,
  );
  assert.equal(missing.ok, false);
  assert.match(missing.error, /Related list "Notes" was not found/);
});

test("lookup options exclude picklist buttons, inputs, and group headers", () => {
  // Live Lightning Contact New (2026-12-19): closed picklists are
  // combobox buttons carrying data-value="--None--", the lookup input
  // itself carries data-value, and the grouped lookup renders a
  // "Search Results" header. None of those are results.
  const picklist = new El("button", "--None--", [], {
    role: "combobox", "data-value": "--None--", "aria-label": "Salutation",
  });
  const lookupInput = new El("input", "", [], {
    role: "combobox", "data-value": "Wave1A Account", placeholder: "Search Accounts...",
  });
  const header = new El("li", "Search Results", [], {
    role: "presentation", class: "slds-listbox__item",
  });
  const headerInner = new El("div", "Search Results", [], {
    role: "presentation", class: "slds-listbox__option",
  });
  const advanced = new El("lightning-base-combobox-item", 'Search Show more results for "Wave1A Account"', [], {
    role: "option", class: "slds-listbox__option", "data-value": "actionAdvancedSearch",
  });
  const resultInner = new El("div", "Wave1A Account 855077", [], { class: "slds-listbox__option" });
  const result = new El("li", "", [resultInner], { role: "option", class: "slds-listbox__item" });
  const addNew = new El("lightning-base-combobox-item", "Add New Account", [], {
    role: "option", class: "slds-listbox__option",
  });
  const { ctx } = page([picklist, lookupInput, header, headerInner, advanced, result, addNew]);
  assert.deepEqual(
    [...run<string[]>(ctx, "lookupOptionTexts()")],
    [
      'Search Show more results for "Wave1A Account"',
      "Wave1A Account 855077",
      "Add New Account",
    ],
  );
});

test("checkbox, toggle, radio, multi-select, and date actions", () => {
  const checkbox = new El("input", "", [], { type: "checkbox", id: "opted" });
  const toggle = new El("div", "Active Toggle", [], { role: "switch", "aria-checked": "false", "aria-label": "Active Toggle" });
  const radioA = new El("input", "", [], { type: "radio", value: "Customer", "aria-label": "Customer" });
  const radioB = new El("input", "", [], { type: "radio", value: "Partner", "aria-label": "Partner" });
  const multi = new El("select", "", [
    new El("option", "Sports"), new El("option", "Music"), new El("option", "Travel"),
  ], { id: "interests" });
  const date = new El("input", "", [], { type: "date", id: "close" });
  const { ctx, document } = page([
    new El("div", "", [new El("label", "Opted Out", [], { for: "opted" }), checkbox]),
    toggle, radioA, radioB,
    new El("div", "", [new El("label", "Interests", [], { for: "interests" }), multi]),
    new El("div", "", [new El("label", "Close Date", [], { for: "close" }), date]),
  ]);
  document.activeElement = date;

  const set = run<{ ok: boolean; checked: boolean }>(
    ctx, `performAction({ action: 'setChecked', labels: ['Opted Out'], label: 'Opted Out', checked: true })`,
  );
  assert.equal(set.checked, true);
  assert.equal(checkbox.checked, true);

  const toggleSet = run<{ ok: boolean; checked: boolean }>(
    ctx, `performAction({ action: 'setChecked', labels: [], label: 'Active Toggle', checked: true })`,
  );
  assert.equal(toggleSet.checked, true);

  const radio = run<{ ok: boolean }>(ctx, `performAction({ action: 'selectRadio', value: 'Partner' })`);
  assert.equal(radio.ok, true);
  assert.equal(radioB.checked, true);
  const badRadio = run<{ ok: boolean; error: string }>(
    ctx, `performAction({ action: 'selectRadio', value: 'Vendor' })`,
  );
  assert.match(badRadio.error, /Visible options: Customer, Partner/);

  const multiResult = run<{ ok: boolean }>(
    ctx, `performAction({ action: 'multiSelect', labels: ['Interests'], label: 'Interests', values: ['Sports', 'Travel'] })`,
  );
  assert.equal(multiResult.ok, true);
  assert.deepEqual(multi.options.map((o) => o.selected), [true, false, true]);
  const badMulti = run<{ ok: boolean; error: string }>(
    ctx, `performAction({ action: 'multiSelect', labels: ['Interests'], values: ['Chess'] })`,
  );
  assert.match(badMulti.error, /Visible options: Sports, Music, Travel/);

  const badDate = run<{ ok: boolean; error: string }>(
    ctx, `performAction({ action: 'datePicker', labels: ['Close Date'], value: '31/01/2027' })`,
  );
  assert.match(badDate.error, /YYYY-MM-DD/);
  const goodDate = run<{ ok: boolean }>(
    ctx, `performAction({ action: 'datePicker', labels: ['Close Date'], value: '2027-01-31' })`,
  );
  assert.equal(goodDate.ok, true);
  assert.equal(date.value, "2027-01-31");
});

test("text, visibility, drag-drop, search, and unknown actions", () => {
  const source = new El("div", "Card A");
  const target = new El("div", "Done Column");
  const search = new El("input", "", [], { type: "search", placeholder: "Search this list..." });
  const { ctx, document } = page([
    new El("p", "Working"), source, target, search,
    new El("button", "Details", [], { role: "tab" }),
  ]);
  document.activeElement = search;

  assert.equal(run<{ visible: boolean }>(ctx, `performAction({ action: 'waitForText', text: 'Working' })`).visible, true);
  assert.equal(run<{ visible: boolean }>(ctx, `performAction({ action: 'assertVisible', labels: [], label: 'Working' })`).visible, true);
  assert.equal(run<{ visible: boolean }>(ctx, `performAction({ action: 'assertHidden', labels: [], label: 'Nope' })`).visible, false);
  assert.equal(run<{ text: string }>(ctx, `performAction({ action: 'getText', labels: [], label: 'Working' })`).text, "Working");
  assert.match(run<{ url: string }>(ctx, `performAction({ action: 'assertUrl' })`).url, /lightning/);

  const drag = run<{ ok: boolean }>(
    ctx, `performAction({ action: 'dragDrop', sourceLabel: 'Card A', targetLabel: 'Done Column' })`,
  );
  assert.equal(drag.ok, true);
  assert.ok(source.events.includes("dragstart"));
  assert.ok(target.events.includes("drop"));

  const searched = run<{ ok: boolean }>(
    ctx, `performAction({ action: 'listViewSearch', searchText: 'Acme' })`,
  );
  assert.equal(searched.ok, true);
  assert.equal(search.value, "Acme");

  const tab = run<{ ok: boolean }>(ctx, `performAction({ action: 'selectTab', label: 'Details' })`);
  assert.equal(tab.ok, true);

  const unknown = run<{ ok: boolean; error: string }>(ctx, `performAction({ action: 'teleport' })`);
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /not supported by the desktop runner yet/);
});
