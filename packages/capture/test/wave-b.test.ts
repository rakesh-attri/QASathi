import { test } from "node:test";
import assert from "node:assert/strict";
import {
  resolveField,
  buildDraftStep,
  saveFieldToPageObject,
  parsePageObjectFileText,
  screenNameForSnapshot,
  COLLECTOR_SCRIPT,
  type OrgMetadata,
  type ElementSnapshot,
} from "../src/index.js";

const metadata: OrgMetadata = {
  objects: [
    {
      apiName: "Contact",
      label: "Contact",
      fields: [
        { apiName: "LastName", label: "Last Name", type: "string" },
        { apiName: "AccountId", label: "Account Name", type: "reference", referenceTo: ["Account"] },
        { apiName: "Birthdate", label: "Birthdate", type: "date" },
        { apiName: "Interests__c", label: "Interests", type: "multipicklist", picklistValues: ["A", "B"] },
        { apiName: "OptedOut__c", label: "Opted Out", type: "boolean" },
      ],
    },
  ],
};

function snap(partial: Partial<ElementSnapshot>): ElementSnapshot {
  return {
    tagName: "input",
    componentAncestry: ["input", "lightning-input-field"],
    pageContext: { objectApiName: "Contact", screen: "New" },
    ...partial,
  };
}

test("reference field resolves and drafts a lookup step", () => {
  const s = snap({ label: "Account Name", role: "combobox", value: "Acme" });
  const r = resolveField(s, metadata);
  assert.equal(r.status, "resolved");
  assert.equal(r.fieldApiName, "AccountId");
  assert.equal(r.fieldType, "reference");
  const draft = buildDraftStep(s, r, metadata);
  assert.equal(draft.step.type, "ui.lookup");
  assert.equal(draft.step.object, "Contact");
  assert.equal(draft.step.field, "AccountId");
  assert.equal(draft.step.value, "Acme");
  assert.equal(draft.description, "Set the Account Name lookup to Acme");
  assert.equal(draft.form.fieldDetails.valueType, "reference");
});

test("real org labels: 'Account Name' lookup on Contact resolves to AccountId, not Account.Name", () => {
  // Live-org regression (2026-12-19): describe labels Contact.AccountId
  // as "Account ID" and Account.Name as "Account Name"; Lightning
  // shows the lookup as "Account Name". This used to resolve ambiguous
  // (40%, no object/field), so Add & Do added an invalid set-field
  // step that could neither run nor save.
  const realMetadata: OrgMetadata = {
    objects: [
      {
        apiName: "Account",
        label: "Account",
        fields: [
          { apiName: "Name", label: "Account Name", type: "string" },
          { apiName: "ParentId", label: "Parent Account ID", type: "reference", referenceTo: ["Account"] },
        ],
      },
      {
        apiName: "Contact",
        label: "Contact",
        fields: [
          { apiName: "LastName", label: "Last Name", type: "string" },
          { apiName: "AccountId", label: "Account ID", type: "reference", referenceTo: ["Account"] },
          { apiName: "ReportsToId", label: "Reports To ID", type: "reference", referenceTo: ["Contact"] },
        ],
      },
      {
        apiName: "Opportunity",
        label: "Opportunity",
        fields: [
          { apiName: "AccountId", label: "Account ID", type: "reference", referenceTo: ["Account"] },
        ],
      },
    ],
  };
  const s = snap({ label: "Account Name", role: "combobox", placeholder: "Search Accounts...", value: "" });
  const r = resolveField(s, realMetadata);
  assert.equal(r.status, "resolved");
  assert.equal(r.object, "Contact");
  assert.equal(r.fieldApiName, "AccountId");
  assert.equal(r.fieldType, "reference");
  const draft = buildDraftStep(s, r, realMetadata);
  assert.equal(draft.step.type, "ui.lookup");
  assert.equal(draft.step.object, "Contact");
  assert.equal(draft.step.field, "AccountId");
  assert.equal(draft.form.fieldDetails.valueType, "reference");
  // A plain text capture of Account.Name on the Account page still
  // resolves to the name field, not a lookup.
  const nameSnap = snap({
    label: "Account Name",
    pageContext: { objectApiName: "Account", screen: "New" },
  });
  const nameResolution = resolveField(nameSnap, realMetadata);
  assert.equal(nameResolution.object, "Account");
  assert.equal(nameResolution.fieldApiName, "Name");
});

test("date, multi-picklist, and boolean fields draft their own step kinds", () => {
  const date = snap({ label: "Birthdate", inputType: "date", value: "2027-01-31" });
  assert.equal(buildDraftStep(date, resolveField(date, metadata), metadata).step.type, "ui.datePicker");

  const multi = snap({ label: "Interests", role: "combobox", value: "A;B" });
  const multiDraft = buildDraftStep(multi, resolveField(multi, metadata), metadata);
  assert.equal(multiDraft.step.type, "ui.multiSelect");
  assert.deepEqual(multiDraft.step.values, ["A", "B"]);

  const bool = snap({ label: "Opted Out", inputType: "checkbox", value: "true" });
  const boolDraft = buildDraftStep(bool, resolveField(bool, metadata), metadata);
  assert.equal(boolDraft.step.type, "ui.setChecked");
  assert.equal(boolDraft.step.checked, true);
});

test("page object fallback resolves a custom component label", () => {
  const s = snap({ label: "Widget Code", pageContext: { objectApiName: "Contact", screen: "New" } });
  const without = resolveField(s, metadata);
  assert.equal(without.status, "unresolved");
  const withPageObjects = resolveField(s, metadata, {
    formatVersion: 1,
    pageObjects: [
      {
        name: "Contact New",
        object: "Contact",
        fields: [{ name: "WidgetCode", label: "Widget Code", selector: ".widget input" }],
      },
    ],
  });
  assert.equal(withPageObjects.status, "resolved");
  assert.equal(withPageObjects.method, "page-object");
  assert.equal(withPageObjects.pageObject, "Contact New");
  assert.equal(withPageObjects.selector, ".widget input");
  const draft = buildDraftStep(s, withPageObjects, metadata);
  assert.equal(draft.step.pageObject, "Contact New");
  assert.equal(draft.step.pageObjectField, "WidgetCode");
});

test("metadata still wins over a page object with the same label", () => {
  const s = snap({ label: "Last Name" });
  const r = resolveField(s, metadata, [
    { name: "Contact New", fields: [{ name: "Other", label: "Last Name", selector: ".x" }] },
  ]);
  assert.equal(r.method, "metadata-context");
  assert.equal(r.fieldApiName, "LastName");
});

test("saving a captured field creates and updates page-objects.json content", () => {
  const s = snap({ label: "Account Name", role: "combobox" });
  const r = resolveField(s, metadata);
  const first = saveFieldToPageObject(undefined, s, r);
  assert.equal(first.screenName, "Contact New");
  assert.equal(first.field.name, "AccountId");
  const parsed = parsePageObjectFileText(first.json);
  assert.equal(parsed.pageObjects[0].object, "Contact");
  assert.equal(parsed.pageObjects[0].fields[0].field, "AccountId");

  const second = saveFieldToPageObject(first.json, snap({ label: "Last Name" }), resolveField(snap({ label: "Last Name" }), metadata));
  assert.equal(parsePageObjectFileText(second.json).pageObjects[0].fields.length, 2);

  // Saving the same field again replaces it instead of duplicating.
  const again = saveFieldToPageObject(second.json, s, r);
  assert.equal(parsePageObjectFileText(again.json).pageObjects[0].fields.length, 2);

  assert.throws(() => saveFieldToPageObject(undefined, snap({ label: "" }), r), /no label/);
  assert.throws(() => parsePageObjectFileText("{bad"), /not valid JSON/);
});

test("Visualforce screen naming and collector VF/Aura detection", () => {
  const vf = snap({
    label: "Order Number",
    pageContext: { visualforcePage: "OrderPage", screen: "Visualforce", frameUrl: "https://example--c.vf.force.com/apex/OrderPage" },
    isVisualforce: true,
  });
  assert.equal(screenNameForSnapshot(vf), "Visualforce OrderPage");
  assert.match(COLLECTOR_SCRIPT, /apex/);
  assert.match(COLLECTOR_SCRIPT, /visualforcePage/);
  assert.match(COLLECTOR_SCRIPT, /labelCol|previousElementSibling/);
  assert.match(COLLECTOR_SCRIPT, /\$A/);
  assert.match(COLLECTOR_SCRIPT, /frameUrl/);
  assert.doesNotThrow(() => new Function(COLLECTOR_SCRIPT));
});

test("collector captures a Visualforce field with labelCol pairing", async () => {
  const vm = await import("node:vm");
  type FakeEl = Record<string, unknown> & { children: FakeEl[] };
  const makeEl = (tag: string, text: string, children: FakeEl[] = []): FakeEl => {
    const el: FakeEl = {
      tagName: tag.toUpperCase(),
      textContent: text,
      children,
      parentElement: null,
      getAttribute: () => null,
      querySelector: () => null,
      closest: () => null,
    };
    for (const child of children) child.parentElement = el;
    return el;
  };
  const input = makeEl("input", "");
  input.type = "text";
  const labelCell = makeEl("td", "Order Number");
  const dataCell = makeEl("td", "", [input]);
  const row = makeEl("tr", "", [labelCell, dataCell]);
  labelCell.nextElementSibling = dataCell;
  dataCell.previousElementSibling = labelCell;
  input.parentElement = dataCell;

  let handler: ((event: unknown) => void) | undefined;
  let posted: { snapshot?: Record<string, unknown> } | undefined;
  const windowFake: Record<string, unknown> = {
    postMessage: (message: { snapshot?: Record<string, unknown> }) => { posted = message; },
    dispatchEvent: () => true,
    top: null,
    self: null,
  };
  windowFake.top = windowFake;
  windowFake.self = { different: true };
  const documentFake = {
    addEventListener: (_type: string, fn: (event: unknown) => void) => { handler = fn; },
    querySelector: () => null,
  };
  const locationFake = {
    pathname: "/apex/OrderPage",
    href: "https://example--c.vf.force.com/apex/OrderPage",
  };
  class FakeCustomEvent { constructor(public type: string, public init: unknown) {} }
  const ctx = vm.createContext({
    window: windowFake,
    document: documentFake,
    location: locationFake,
    CustomEvent: FakeCustomEvent,
    console,
  });
  vm.runInContext(COLLECTOR_SCRIPT, ctx);
  assert.ok(handler, "contextmenu handler installed");
  handler({ target: input, composedPath: () => [input, dataCell, row] });
  assert.ok(posted?.snapshot, "snapshot posted");
  assert.equal(posted.snapshot.label, "Order Number");
  assert.equal(posted.snapshot.isVisualforce, true);
  const pageContext = posted.snapshot.pageContext as Record<string, unknown>;
  assert.equal(pageContext.visualforcePage, "OrderPage");
  assert.equal(pageContext.frameUrl, "https://example--c.vf.force.com/apex/OrderPage");
});
