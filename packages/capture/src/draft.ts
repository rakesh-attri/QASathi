import type { ElementSnapshot, FieldResolution, OrgMetadata } from "./types.js";
import { describeLwcComponent } from "./lwc.js";

export type InteractionType = "set" | "clear" | "click" | "assert";

export interface DraftStep {
  type:
    | "ui.setField" | "ui.click" | "ui.assert" | "ui.lookup" | "ui.select"
    | "ui.multiSelect" | "ui.datePicker" | "ui.setChecked" | "ui.fileUpload"
    | "ui.selectTab" | "ui.tableRowAssert" | "assert.message";
  object?: string;
  field?: string;
  label?: string;
  value?: string;
  values?: string[];
  checked?: boolean;
  path?: string;
  expected?: string;
  pageObject?: string;
  pageObjectField?: string;
  /** Datatable captures: row text identifying the row. */
  rowText?: string;
  /** Datatable captures: column label from data-label. */
  column?: string;
  /** Visible fallback flag: identification needs human confirmation. */
  needsRepair?: boolean;
}

export interface DraftFormData {
  pageStructure: {
    mainPage?: string;
    screen?: string;
    modalTitle?: string;
    componentAncestry: string[];
  };
  fieldDetails: {
    label?: string;
    objectApiName?: string;
    fieldApiName?: string;
    fieldType?: string;
    valueType: "text" | "picklist" | "boolean" | "date" | "number" | "reference";
    picklistValues?: string[];
    candidates: FieldResolution["candidates"];
  };
  interaction: {
    type: InteractionType;
    options: InteractionType[];
    value: string;
  };
  waits: { waitForReady: boolean; timeoutMs: number };
  options: { screenshotAfter: boolean; needsRepair: boolean };
}

export interface DraftResult {
  step: DraftStep;
  form: DraftFormData;
  resolution: FieldResolution;
  /** Plain-English checklist wording for the step. */
  description: string;
}

function valueTypeOf(fieldType: string | undefined, snapshot: ElementSnapshot): DraftFormData["fieldDetails"]["valueType"] {
  const t = (fieldType ?? "").toLowerCase();
  if (t === "picklist" || t === "multipicklist") return "picklist";
  if (t === "boolean") return "boolean";
  if (t === "date" || t === "datetime") return "date";
  if (["int", "double", "currency", "percent", "long"].includes(t)) return "number";
  if (t === "reference") return "reference";
  if ((snapshot.inputType ?? "").toLowerCase() === "checkbox") return "boolean";
  return "text";
}

function isClickable(snapshot: ElementSnapshot): boolean {
  const role = (snapshot.role ?? "").toLowerCase();
  const tag = snapshot.tagName.toLowerCase();
  const kind = describeLwcComponent(snapshot).kind;
  return (
    role === "button" || role === "link" || tag === "button" || tag === "a" ||
    kind === "button" || kind === "tab"
  );
}

/**
 * Build a draft step plus the Step Builder form data from a capture.
 * Unresolved or ambiguous captures still produce a draft, flagged
 * needsRepair with candidates attached, so the user can confirm.
 */
export function buildDraftStep(
  snapshot: ElementSnapshot,
  resolution: FieldResolution,
  metadata?: OrgMetadata,
  opts: { interaction?: InteractionType; value?: string; expected?: string } = {},
): DraftResult {
  const lwc = describeLwcComponent(snapshot);
  const label =
    lwc.label ?? snapshot.label ?? snapshot.ariaLabel ?? snapshot.text ?? "";
  const clickable = isClickable(snapshot);
  const interaction: InteractionType =
    opts.interaction ??
    (snapshot.captureKind === "text" || lwc.kind === "datatable"
      ? "assert"
      : clickable
        ? "click"
        : snapshot.readOnly
          ? "assert"
          : "set");
  const value = opts.value ?? snapshot.value ?? (snapshot.captureKind === "text" ? (snapshot.text ?? snapshot.label ?? "") : "");

  let picklistValues: string[] | undefined;
  if (metadata && resolution.object && resolution.fieldApiName) {
    const field = metadata.objects
      .find((o) => o.apiName === resolution.object)
      ?.fields.find((f) => f.apiName === resolution.fieldApiName);
    picklistValues = field?.picklistValues ?? snapshot.options;
  } else {
    picklistValues = snapshot.options;
  }

  let step: DraftStep;
  let description: string;
  if (snapshot.captureKind === "text") {
    const text = (snapshot.text ?? snapshot.label ?? "").trim();
    step = {
      type: "assert.message",
      label: text || undefined,
      expected: opts.expected ?? text,
      needsRepair: !text || undefined,
    };
    description = text
      ? `Check the text "${text}" is shown`
      : "Check text is shown (text needs confirming)";
  } else
  if (lwc.kind === "tab") {
    step = {
      type: "ui.selectTab",
      label: label || undefined,
      needsRepair: lwc.needsRepair || undefined,
    };
    description = label
      ? `Open the ${label} tab`
      : "Open a tab (label needs confirming)";
  } else if (lwc.kind === "datatable") {
    const cellText = (snapshot.text ?? snapshot.value ?? "").trim();
    step = {
      type: "ui.tableRowAssert",
      rowText: cellText || undefined,
      column: lwc.columnLabel,
      expected: cellText || undefined,
      needsRepair: lwc.needsRepair || !cellText || undefined,
    };
    description = lwc.columnLabel
      ? `Check the table row with "${cellText}" in the ${lwc.columnLabel} column`
      : `Check the table row with "${cellText}" (column needs confirming)`;
  } else if (interaction === "click") {
    step = {
      type: "ui.click",
      label: label || snapshot.text || "",
      needsRepair: lwc.needsRepair || undefined,
    };
    description = step.label
      ? `Click the ${step.label} button`
      : "Click a button (label needs confirming)";
  } else if (interaction === "assert") {
    step = {
      type: "ui.assert",
      object: resolution.object,
      field: resolution.fieldApiName,
      label: label || undefined,
      expected: opts.expected ?? value,
      needsRepair: resolution.needsRepair || undefined,
    };
    description = `Check the ${label} field equals "${step.expected}"`;
  } else {
    // Metadata field type decides the step kind: reference fields become
    // lookup steps, picklists select steps, and so on.
    const fieldType = (resolution.fieldType ?? "").toLowerCase();
    const inputType = (snapshot.inputType ?? "").toLowerCase();
    const base = {
      object: resolution.object,
      field: resolution.fieldApiName,
      label: label || undefined,
      ...(resolution.pageObject ? { pageObject: resolution.pageObject } : {}),
      ...(resolution.pageObjectField ? { pageObjectField: resolution.pageObjectField } : {}),
      needsRepair: resolution.needsRepair || undefined,
    };
    const effectiveValue = interaction === "clear" ? "" : value;
    if (fieldType === "reference") {
      step = { ...base, type: "ui.lookup", value: effectiveValue };
      description = `Set the ${label} lookup to ${effectiveValue || "(empty)"}`;
    } else if (fieldType === "multipicklist") {
      const values = effectiveValue ? effectiveValue.split(";").map((v) => v.trim()).filter(Boolean) : [];
      step = { ...base, type: "ui.multiSelect", values };
      description = `Select ${values.join(", ") || "(nothing)"} in the ${label} field`;
    } else if (fieldType === "picklist" || fieldType === "combobox") {
      step = { ...base, type: "ui.select", value: effectiveValue };
      description = `Select ${effectiveValue || "(empty)"} in the ${label} field`;
    } else if (fieldType === "boolean" || inputType === "checkbox" || (snapshot.role ?? "").toLowerCase() === "switch") {
      const checked = /^(true|yes|checked|1)$/i.test(effectiveValue);
      step = { ...base, type: "ui.setChecked", checked };
      description = `${checked ? "Check" : "Uncheck"} the ${label}`;
    } else if (fieldType === "date" || fieldType === "datetime" || inputType === "date") {
      step = { ...base, type: "ui.datePicker", value: effectiveValue };
      description = `Set the ${label} date to ${effectiveValue || "(empty)"}`;
    } else if (inputType === "file") {
      step = { ...base, type: "ui.fileUpload", path: effectiveValue };
      description = `Upload file ${effectiveValue || "(choose a file)"} to the ${label} field`;
    } else {
      step = { ...base, type: "ui.setField", value: effectiveValue };
      description =
        interaction === "clear"
          ? `Clear the ${label} field`
          : `Set the ${label} field to ${value || "(empty)"}`;
    }
  }

  const form: DraftFormData = {
    pageStructure: {
      mainPage: snapshot.pageContext.objectApiName,
      screen: snapshot.pageContext.screen,
      modalTitle: snapshot.pageContext.modalTitle,
      componentAncestry: snapshot.componentAncestry,
    },
    fieldDetails: {
      label: label || undefined,
      objectApiName: resolution.object,
      fieldApiName: resolution.fieldApiName,
      fieldType: resolution.fieldType,
      valueType: valueTypeOf(resolution.fieldType, snapshot),
      picklistValues,
      candidates: resolution.candidates,
    },
    interaction: {
      type: interaction,
      options:
        snapshot.captureKind === "text"
          ? ["assert"]
          : lwc.kind === "datatable"
          ? ["assert"]
          : clickable
            ? ["click"]
            : ["set", "clear", "assert"],
      value,
    },
    waits: { waitForReady: true, timeoutMs: 30000 },
    options: { screenshotAfter: false, needsRepair: resolution.needsRepair },
  };

  return { step, form, resolution, description };
}
