import { test } from "node:test";
import assert from "node:assert/strict";
import {
  resolveField,
  buildDraftStep,
  describeLwcComponent,
  COLLECTOR_SCRIPT,
  type OrgMetadata,
  type ElementSnapshot,
} from "../src/index.js";

/**
 * Fixture DOM descriptors mirroring real Lightning base-component
 * markup: host tag, shadow-inner element, and the host attributes the
 * collector reads (field-name, object-api-name, label, data-label).
 */
const metadata: OrgMetadata = {
  objects: [
    {
      apiName: "Lead",
      label: "Lead",
      fields: [
        { apiName: "LastName", label: "Last Name", type: "string", required: true },
        { apiName: "Company", label: "Company", type: "string", required: true },
        { apiName: "Status", label: "Lead Status", type: "picklist", picklistValues: ["New", "Working"] },
        { apiName: "Details", label: "Details", type: "textarea" },
      ],
    },
    {
      apiName: "Account",
      label: "Account",
      fields: [
        { apiName: "Name", label: "Account Name", type: "string" },
        { apiName: "Company", label: "Company", type: "string" },
        { apiName: "Industry", label: "Industry", type: "picklist", picklistValues: ["Banking"] },
      ],
    },
  ],
};

function snap(partial: Partial<ElementSnapshot>): ElementSnapshot {
  return {
    tagName: "input",
    componentAncestry: ["input"],
    pageContext: {},
    ...partial,
  };
}

test("lightning-input-field resolves by field-name, beating a misleading label", () => {
  // <lightning-record-edit-form object-api-name="Lead">
  //   <lightning-input-field field-name="LastName">
  const s = snap({
    label: "Surname",
    componentAncestry: ["input", "lightning-input-field", "lightning-record-edit-form"],
    fieldNameAttribute: "LastName",
    objectApiNameAttribute: "Lead",
    pageContext: { screen: "New" },
    value: "Sharma",
  });
  const info = describeLwcComponent(s);
  assert.equal(info.kind, "input-field");
  assert.equal(info.fieldName, "LastName");
  assert.equal(info.needsRepair, false);
  const r = resolveField(s, metadata);
  assert.equal(r.status, "resolved");
  assert.equal(r.object, "Lead");
  assert.equal(r.fieldApiName, "LastName");
  assert.equal(r.method, "field-name-attribute");
  assert.ok(r.confidence >= 0.99);
  assert.equal(buildDraftStep(s, r, metadata).step.type, "ui.setField");
});

test("field-name without object context surfaces ambiguity across objects", () => {
  // Company exists on Lead and Account; no form object was captured.
  const s = snap({
    componentAncestry: ["input", "lightning-input-field"],
    fieldNameAttribute: "Company",
  });
  const r = resolveField(s, metadata);
  assert.equal(r.status, "ambiguous");
  assert.equal(r.object, undefined);
  assert.deepEqual(r.candidates.map((c) => c.object).sort(), ["Account", "Lead"]);
  assert.equal(r.needsRepair, true);
  assert.match(r.reason, /field-name="Company" exists on 2 objects/);
  const draft = buildDraftStep(s, r, metadata);
  assert.equal(draft.step.needsRepair, true);
  assert.equal(draft.form.fieldDetails.candidates.length, 2);
});

test("field-name contradicting the page object is ambiguous, never guessed", () => {
  const s = snap({
    componentAncestry: ["input", "lightning-input-field", "lightning-record-edit-form"],
    fieldNameAttribute: "Industry",
    objectApiNameAttribute: "Lead",
    pageContext: { objectApiName: "Lead", screen: "Edit" },
  });
  const r = resolveField(s, metadata);
  assert.equal(r.status, "ambiguous");
  assert.deepEqual(r.candidates.map((c) => c.object), ["Account"]);
  assert.match(r.reason, /not a field on Lead/);
  assert.equal(r.needsRepair, true);
});

test("unknown field-name is unresolved with a refresh-metadata reason", () => {
  const s = snap({
    componentAncestry: ["input", "lightning-input-field"],
    fieldNameAttribute: "Nope__c",
    objectApiNameAttribute: "Lead",
  });
  const r = resolveField(s, metadata);
  assert.equal(r.status, "unresolved");
  assert.match(r.reason, /field-name="Nope__c" does not match any field/);
  assert.equal(r.needsRepair, true);
});

test("lightning-combobox host label resolves as a picklist select", () => {
  // <lightning-combobox label="Lead Status" ...> inner input has no
  // useful label of its own.
  const s = snap({
    componentAncestry: ["input", "lightning-base-combobox", "lightning-combobox"],
    componentLabel: "Lead Status",
    pageContext: { objectApiName: "Lead", screen: "New" },
    value: "New",
  });
  assert.equal(describeLwcComponent(s).kind, "combobox");
  const r = resolveField(s, metadata);
  assert.equal(r.status, "resolved");
  assert.equal(r.fieldApiName, "Status");
  const draft = buildDraftStep(s, r, metadata);
  assert.equal(draft.step.type, "ui.select");
  assert.equal(draft.step.value, "New");
});

test("combobox capture cannot resolve to a plain text field with the same label", () => {
  // "Company" is a string on both objects; a combobox with that label
  // must not silently become a text-field step.
  const s = snap({
    tagName: "lightning-combobox",
    componentAncestry: ["lightning-combobox"],
    componentLabel: "Company",
    pageContext: { objectApiName: "Lead", screen: "New" },
  });
  const r = resolveField(s, metadata);
  assert.equal(r.status, "ambiguous");
  assert.equal(r.needsRepair, true);
  assert.match(r.reason, /cannot edit that field type/);
});

test("lightning-button drafts a click, icon button without text needs repair", () => {
  const save = snap({
    tagName: "button",
    role: "button",
    text: "Save",
    componentAncestry: ["button", "lightning-button"],
    componentLabel: "Save",
    pageContext: { objectApiName: "Lead", screen: "New" },
  });
  assert.equal(describeLwcComponent(save).kind, "button");
  const r = resolveField(save, metadata);
  assert.equal(r.status, "unresolved");
  assert.match(r.reason, /click step, not a field/);
  const draft = buildDraftStep(save, r, metadata);
  assert.equal(draft.step.type, "ui.click");
  assert.equal(draft.step.label, "Save");
  assert.equal(draft.description, "Click the Save button");

  const icon = snap({
    tagName: "button",
    componentAncestry: ["button", "lightning-button-icon"],
    pageContext: { objectApiName: "Lead", screen: "Record Detail" },
  });
  const iconInfo = describeLwcComponent(icon);
  assert.equal(iconInfo.kind, "button");
  assert.equal(iconInfo.needsRepair, true);
  const iconDraft = buildDraftStep(icon, resolveField(icon, metadata), metadata);
  assert.equal(iconDraft.step.type, "ui.click");
  assert.equal(iconDraft.step.needsRepair, true);
  assert.match(iconDraft.description, /label needs confirming/);

  const iconLabelled = snap({
    tagName: "button",
    componentAncestry: ["button", "lightning-button-icon"],
    componentLabel: "Show actions",
  });
  assert.equal(
    buildDraftStep(iconLabelled, resolveField(iconLabelled, metadata), metadata).step.label,
    "Show actions",
  );
});

test("lightning-tab drafts Select Tab even when the label matches a field", () => {
  // Lead.Details is a textarea; a "Details" tab must not become it.
  const s = snap({
    tagName: "a",
    role: "tab",
    text: "Details",
    componentAncestry: ["a", "lightning-tab", "lightning-tabset"],
    componentLabel: "Details",
    pageContext: { objectApiName: "Lead", screen: "Record Detail" },
  });
  assert.equal(describeLwcComponent(s).kind, "tab");
  const r = resolveField(s, metadata);
  assert.equal(r.status, "unresolved");
  assert.match(r.reason, /Select Tab/);
  const draft = buildDraftStep(s, r, metadata);
  assert.equal(draft.step.type, "ui.selectTab");
  assert.equal(draft.step.label, "Details");
  assert.equal(draft.description, "Open the Details tab");
});

test("lightning-datatable cell drafts a table-row check with its column", () => {
  const s = snap({
    tagName: "td",
    role: "gridcell",
    text: "Acme",
    dataLabel: "Company",
    componentAncestry: ["td", "lightning-datatable"],
    pageContext: { objectApiName: "Lead", screen: "List" },
  });
  const info = describeLwcComponent(s);
  assert.equal(info.kind, "datatable");
  assert.equal(info.columnLabel, "Company");
  assert.equal(info.needsRepair, false);
  const r = resolveField(s, metadata);
  assert.equal(r.status, "unresolved");
  const draft = buildDraftStep(s, r, metadata);
  assert.equal(draft.step.type, "ui.tableRowAssert");
  assert.equal(draft.step.rowText, "Acme");
  assert.equal(draft.step.column, "Company");
  assert.equal(draft.step.expected, "Acme");
  assert.equal(draft.step.needsRepair, undefined);
});

test("datatable cell without data-label surfaces the missing column", () => {
  const s = snap({
    tagName: "td",
    role: "gridcell",
    text: "Acme",
    componentAncestry: ["td", "lightning-datatable"],
    pageContext: { objectApiName: "Lead", screen: "List" },
  });
  const info = describeLwcComponent(s);
  assert.equal(info.kind, "datatable");
  assert.equal(info.needsRepair, true);
  assert.match(info.reason, /no column label/);
  const draft = buildDraftStep(s, resolveField(s, metadata), metadata);
  assert.equal(draft.step.type, "ui.tableRowAssert");
  assert.equal(draft.step.column, undefined);
  assert.equal(draft.step.needsRepair, true);
  assert.match(draft.description, /column needs confirming/);
});

test("collector reads Lightning host attributes from the composed path", () => {
  assert.match(COLLECTOR_SCRIPT, /field-name/);
  assert.match(COLLECTOR_SCRIPT, /object-api-name/);
  assert.match(COLLECTOR_SCRIPT, /alternative-text/);
  assert.match(COLLECTOR_SCRIPT, /data-label/);
  assert.match(COLLECTOR_SCRIPT, /gridcell/);
  assert.doesNotThrow(() => new Function(COLLECTOR_SCRIPT));
});
