import type { ElementSnapshot } from "./types.js";

/**
 * Lightning Web Component locator layer for capture.
 *
 * Salesforce base components carry their identity in host attributes
 * that a plain label snapshot loses:
 * - lightning-input-field / lightning-output-field: `field-name` is
 *   the field API name itself, inside a form with `object-api-name`.
 * - lightning-combobox / lightning-input / lightning-dual-listbox /
 *   lightning-radio-group / lightning-checkbox-group: `label` on the
 *   host is the authoritative field label.
 * - lightning-button / lightning-button-icon: `label` /
 *   `alternative-text` is the click target, never a field.
 * - lightning-datatable: cells carry `data-label` (the column label);
 *   a cell capture is a table-row check, not a field.
 * - lightning-tabset / lightning-tab: a tab capture is a Select Tab
 *   step, even when the tab label also matches a field label.
 *
 * describeLwcComponent classifies a snapshot (a fixture DOM descriptor
 * in tests, a collector snapshot in the app) so the resolver and the
 * draft builder can use that identity. Anything it cannot pin down is
 * reported through `needsRepair` with a reason, never guessed.
 */

export type LwcComponentKind =
  | "input-field"
  | "combobox"
  | "button"
  | "datatable"
  | "tab"
  | "field"
  | "unknown";

export interface LwcComponentInfo {
  kind: LwcComponentKind;
  /** Innermost lightning-* tag found, when any. */
  component?: string;
  /** field-name attribute: the field API name, when present. */
  fieldName?: string;
  /** object-api-name attribute from the enclosing form, when present. */
  objectApiName?: string;
  /** Host label / alternative-text attribute, when present. */
  label?: string;
  /** Datatable column label from data-label, when present. */
  columnLabel?: string;
  /** True when a human must confirm this identification. */
  needsRepair: boolean;
  reason: string;
}

const BUTTON_TAGS = new Set([
  "lightning-button",
  "lightning-button-icon",
  "lightning-button-icon-stateful",
  "lightning-button-menu",
  "lightning-button-stateful",
]);

const COMBOBOX_TAGS = new Set([
  "lightning-combobox",
  "lightning-base-combobox",
  "lightning-dual-listbox",
  "lightning-radio-group",
  "lightning-checkbox-group",
]);

const FIELD_TAGS = new Set([
  "lightning-input",
  "lightning-textarea",
  "lightning-input-rich-text",
  "lightning-slider",
  "lightning-toggle",
]);

const INPUT_FIELD_TAGS = new Set([
  "lightning-input-field",
  "lightning-output-field",
]);

function ancestry(snapshot: ElementSnapshot): string[] {
  const tags = snapshot.componentAncestry.map((tag) => tag.toLowerCase());
  const own = snapshot.tagName.toLowerCase();
  return tags[0] === own ? tags : [own, ...tags];
}

function firstTag(tags: string[], wanted: Set<string>): string | undefined {
  return tags.find((tag) => wanted.has(tag));
}

/** Classify a captured element by its Lightning component ancestry. */
export function describeLwcComponent(
  snapshot: ElementSnapshot,
): LwcComponentInfo {
  const tags = ancestry(snapshot);
  const component = tags.find((tag) => tag.startsWith("lightning-"));
  const role = (snapshot.role ?? "").toLowerCase();
  const label =
    snapshot.componentLabel?.trim() ||
    snapshot.label?.trim() ||
    snapshot.ariaLabel?.trim() ||
    undefined;
  const base = {
    component,
    fieldName: snapshot.fieldNameAttribute?.trim() || undefined,
    objectApiName: snapshot.objectApiNameAttribute?.trim() || undefined,
    label,
    columnLabel: snapshot.dataLabel?.trim() || undefined,
  };

  // Tab first: a tab label can equal a field label ("Details"), and a
  // tab capture must never resolve as that field.
  const tabTag = firstTag(tags, new Set(["lightning-tab", "lightning-tabset"]));
  if (role === "tab" || tabTag) {
    return {
      ...base,
      kind: "tab",
      component: tabTag ?? component,
      needsRepair: !label,
      reason: label
        ? `Tab "${label}" inside a tabset; capture it as a Select Tab step.`
        : "Tab inside a tabset has no label, so the Select Tab step needs one confirmed.",
    };
  }

  const datatableTag = firstTag(tags, new Set(["lightning-datatable"]));
  if (
    datatableTag &&
    (role === "gridcell" || role === "cell" || role === "row" ||
      tags[0] === "td" || tags[0] === "th" || base.columnLabel)
  ) {
    return {
      ...base,
      kind: "datatable",
      component: datatableTag,
      needsRepair: !base.columnLabel,
      reason: base.columnLabel
        ? `Datatable cell in column "${base.columnLabel}"; capture it as a table-row check.`
        : "Datatable cell has no column label (data-label), so the table-row check needs the column confirmed.",
    };
  }

  const buttonTag = firstTag(tags, BUTTON_TAGS);
  if (buttonTag) {
    const buttonLabel = label ?? snapshot.text?.trim() ?? undefined;
    return {
      ...base,
      kind: "button",
      component: buttonTag,
      label: buttonLabel,
      needsRepair: !buttonLabel,
      reason: buttonLabel
        ? `Button "${buttonLabel}" (${buttonTag}); capture it as a click step, not a field.`
        : `Icon button (${buttonTag}) has no label or alternative text, so the click step needs one confirmed.`,
    };
  }

  const inputFieldTag = firstTag(tags, INPUT_FIELD_TAGS);
  if (inputFieldTag || base.fieldName) {
    return {
      ...base,
      kind: "input-field",
      component: inputFieldTag ?? component,
      needsRepair: !base.fieldName,
      reason: base.fieldName
        ? `${inputFieldTag ?? "Field component"} carries field-name="${base.fieldName}", the field API name itself.`
        : `${inputFieldTag} was captured without its field-name attribute, so it can only be matched by label.`,
    };
  }

  const comboboxTag = firstTag(tags, COMBOBOX_TAGS);
  if (comboboxTag || role === "combobox") {
    return {
      ...base,
      kind: "combobox",
      component: comboboxTag ?? component,
      needsRepair: !label,
      reason: label
        ? `Combobox "${label}" (${comboboxTag ?? "role=combobox"}); it can only be a picklist, multi-picklist, or lookup field.`
        : "Combobox has no host label, so it cannot be matched to metadata.",
    };
  }

  const fieldTag = firstTag(tags, FIELD_TAGS);
  if (fieldTag) {
    return {
      ...base,
      kind: "field",
      component: fieldTag,
      needsRepair: !label,
      reason: label
        ? `Field "${label}" (${fieldTag}), matched by its host label.`
        : `Field component (${fieldTag}) has no host label, so it cannot be matched to metadata.`,
    };
  }

  return {
    ...base,
    kind: "unknown",
    needsRepair: false,
    reason: component
      ? `Inside ${component}, which is not a known base component; matched by label only.`
      : "No Lightning base component in the ancestry; matched by label only.",
  };
}
