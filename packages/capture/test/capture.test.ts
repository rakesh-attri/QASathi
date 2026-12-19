import { test } from "node:test";
import assert from "node:assert/strict";
import {
  resolveField,
  buildDraftStep,
  COLLECTOR_SCRIPT,
  COLLECTOR_MESSAGE_TYPE,
  type OrgMetadata,
  type ElementSnapshot,
} from "../src/index.js";

const metadata: OrgMetadata = {
  objects: [
    {
      apiName: "Lead",
      label: "Lead",
      fields: [
        { apiName: "LastName", label: "Last Name", type: "string", required: true },
        { apiName: "Company", label: "Company", type: "string", required: true },
        { apiName: "Status", label: "Lead Status", type: "picklist", picklistValues: ["New", "Working", "Closed"] },
        { apiName: "Email", label: "Email", type: "email" },
        { apiName: "Data_Quality__c", label: "Data Quality", type: "double" },
      ],
    },
    {
      apiName: "Account",
      label: "Account",
      fields: [
        { apiName: "Name", label: "Account Name", type: "string" },
        { apiName: "Company", label: "Company", type: "string" },
        { apiName: "Industry", label: "Industry", type: "picklist", picklistValues: ["Banking", "Retail"] },
      ],
    },
  ],
};

function snap(partial: Partial<ElementSnapshot>): ElementSnapshot {
  return {
    tagName: "input",
    componentAncestry: ["input", "lightning-input-field", "records-record-layout-item"],
    pageContext: { objectApiName: "Lead", screen: "New" },
    ...partial,
  };
}

test("exact label in page-object context resolves with high confidence", () => {
  const r = resolveField(snap({ label: "*Last Name" }), metadata);
  assert.equal(r.status, "resolved");
  assert.equal(r.object, "Lead");
  assert.equal(r.fieldApiName, "LastName");
  assert.equal(r.method, "metadata-context");
  assert.ok(r.confidence >= 0.95);
  assert.equal(r.needsRepair, false);
});

test("context disambiguates a label that exists on two objects", () => {
  const r = resolveField(snap({ label: "Company" }), metadata);
  assert.equal(r.status, "resolved");
  assert.equal(r.object, "Lead");
});

test("ambiguous label without context returns candidates, never guesses", () => {
  const r = resolveField(
    snap({ label: "Company", pageContext: { screen: "New" } }),
    metadata,
  );
  assert.equal(r.status, "ambiguous");
  assert.equal(r.object, undefined);
  assert.equal(r.candidates.length, 2);
  assert.deepEqual(r.candidates.map((c) => c.object).sort(), ["Account", "Lead"]);
  assert.equal(r.needsRepair, true);
});

test("unique label without context resolves via unique-label method", () => {
  const r = resolveField(
    snap({ label: "Industry", tagName: "select", inputType: "select", pageContext: {} }),
    metadata,
  );
  assert.equal(r.status, "resolved");
  assert.equal(r.object, "Account");
  assert.equal(r.fieldApiName, "Industry");
  assert.equal(r.method, "metadata-unique-label");
});

test("API-name-like label resolves, including custom field suffix", () => {
  const r = resolveField(snap({ label: "Data Quality (Data_Quality__c)" }), metadata);
  assert.equal(r.status, "resolved");
  assert.equal(r.fieldApiName, "Data_Quality__c");
});

test("unknown label is unresolved with a plain reason", () => {
  const r = resolveField(snap({ label: "Favourite Colour" }), metadata);
  assert.equal(r.status, "unresolved");
  assert.equal(r.candidates.length, 0);
  assert.match(r.reason, /No metadata field matches/);
  assert.equal(r.needsRepair, true);
});

test("button capture resolves as click, not a field", () => {
  const s = snap({ label: "Save", tagName: "button", role: "button", text: "Save" });
  const r = resolveField(s, metadata);
  assert.equal(r.status, "unresolved");
  const draft = buildDraftStep(s, r, metadata);
  assert.equal(draft.step.type, "ui.click");
  assert.equal(draft.step.label, "Save");
  assert.equal(draft.description, "Click the Save button");
});

test("picklist draft step carries values and form data", () => {
  const s = snap({
    label: "Lead Status",
    tagName: "select",
    inputType: "select",
    role: "combobox",
    value: "New",
    options: ["New", "Working", "Closed"],
  });
  const r = resolveField(s, metadata);
  assert.equal(r.fieldApiName, "Status");
  const draft = buildDraftStep(s, r, metadata);
  assert.equal(draft.step.type, "ui.select");
  assert.equal(draft.step.object, "Lead");
  assert.equal(draft.step.field, "Status");
  assert.equal(draft.step.value, "New");
  assert.equal(draft.form.fieldDetails.valueType, "picklist");
  assert.deepEqual(draft.form.fieldDetails.picklistValues, ["New", "Working", "Closed"]);
  assert.equal(draft.form.pageStructure.mainPage, "Lead");
  assert.deepEqual(draft.form.interaction.options, ["set", "clear", "assert"]);
  assert.equal(draft.description, "Select New in the Lead Status field");
});

test("read-only field drafts an assert step", () => {
  const s = snap({ label: "Data Quality", value: "3", readOnly: true });
  const draft = buildDraftStep(s, resolveField(s, metadata), metadata);
  assert.equal(draft.step.type, "ui.assert");
  assert.equal(draft.step.expected, "3");
});

test("ambiguous draft is flagged needsRepair with candidates in form", () => {
  const s = snap({ label: "Company", pageContext: {} });
  const draft = buildDraftStep(s, resolveField(s, metadata), metadata);
  assert.equal(draft.step.needsRepair, true);
  assert.equal(draft.form.options.needsRepair, true);
  assert.equal(draft.form.fieldDetails.candidates.length, 2);
});

test("collector script is valid JS with the expected shape", () => {
  assert.equal(typeof COLLECTOR_SCRIPT, "string");
  assert.ok(COLLECTOR_SCRIPT.length > 500);
  assert.doesNotThrow(() => new Function(COLLECTOR_SCRIPT));
  assert.match(COLLECTOR_SCRIPT, /contextmenu/);
  assert.match(COLLECTOR_SCRIPT, /composedPath/);
  assert.match(COLLECTOR_SCRIPT, /postMessage/);
  assert.ok(COLLECTOR_SCRIPT.includes(COLLECTOR_MESSAGE_TYPE));
  assert.match(COLLECTOR_SCRIPT, /pageContext/);
  assert.match(COLLECTOR_SCRIPT, /componentAncestry/);
});

test("object-prefixed UI label resolves to bare metadata label", () => {
  const metadata: OrgMetadata = {
    objects: [
      {
        apiName: "Lead",
        label: "Lead",
        fields: [
          { apiName: "Status", label: "Status", type: "picklist", picklistValues: ["New"] },
          { apiName: "LastName", label: "Last Name", type: "string" },
        ],
      },
    ],
  };
  const result = resolveField(
    { label: "Lead Status", role: "combobox", tagName: "input", componentAncestry: [], pageContext: { objectApiName: "Lead", screen: "New" } },
    metadata,
  );
  assert.equal(result.status, "resolved");
  assert.equal(result.fieldApiName, "Status");
});

test("collector suppresses native menu and classifies every right-click", () => {
  assert.match(COLLECTOR_SCRIPT, /preventDefault/);
  assert.match(COLLECTOR_SCRIPT, /stopImmediatePropagation/);
  assert.match(COLLECTOR_SCRIPT, /captureKind/);
  assert.match(COLLECTOR_SCRIPT, /orgsaathi:record-click/);
  assert.match(COLLECTOR_SCRIPT, /orgsaathi:page-context/);
});

test("text right-click drafts an assert-message step", () => {
  const s = snap({
    captureKind: "text", tagName: "span", label: "Acme Corp", text: "Acme Corp",
  });
  const draft = buildDraftStep(s, resolveField(s, metadata), metadata);
  assert.equal(draft.step.type, "assert.message");
  assert.equal(draft.step.expected, "Acme Corp");
  assert.equal(draft.form.interaction.type, "assert");
  assert.match(draft.description, /Check the text "Acme Corp" is shown/);
});
