import type {
  ElementSnapshot,
  PageObjectFileLike,
  PageObjectLike,
  FieldCandidate,
  FieldResolution,
  MetadataField,
  MetadataObject,
  OrgMetadata,
} from "./types.js";
import { describeLwcComponent } from "./lwc.js";

/** Normalise a label for comparison: case, spacing, required markers. */
export function normalizeLabel(raw: string): string {
  return raw
    .replace(/[*:\u200b]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** "Lead Status (Status)" -> { label: "Lead Status", apiName: "Status" } */
export function splitLabelAndApiName(raw: string): { label: string; apiName?: string } {
  const m = raw.match(/^(.*?)\s*\(([A-Za-z][A-Za-z0-9_]*)\)\s*$/);
  if (m) return { label: m[1].trim(), apiName: m[2] };
  return { label: raw.trim() };
}

function apiNameKey(name: string): string {
  return name.replace(/__c$/i, "").replace(/_/g, "").toLowerCase();
}

const NUMERIC = new Set(["int", "double", "currency", "percent", "long"]);

function typeCompatible(snapshot: ElementSnapshot, field: MetadataField): boolean {
  const t = field.type.toLowerCase();
  const input = (snapshot.inputType ?? "").toLowerCase();
  const role = (snapshot.role ?? "").toLowerCase();
  if (role === "combobox" || input === "select" || describeLwcComponent(snapshot).kind === "combobox") {
    // Reference fields render as search comboboxes in Lightning.
    return t === "picklist" || t === "multipicklist" || t === "combobox" || t === "reference";
  }
  if (t === "reference") {
    // Lookup inputs are text-like search boxes, often with a Search placeholder.
    return input === "" || input === "text" || input === "search" || role === "textbox";
  }
  if (input === "checkbox" || role === "checkbox") return t === "boolean";
  if (input === "date") return t === "date" || t === "datetime";
  if (input === "number") return NUMERIC.has(t);
  if (snapshot.tagName.toLowerCase() === "textarea") {
    return t === "textarea" || t === "string";
  }
  return true;
}

/**
 * Element kinds whose control type is unambiguous: a combobox cannot
 * be a plain text field, a checkbox cannot be a picklist, and so on.
 * When label hits exist but none is type-compatible, the capture is
 * surfaced for repair instead of resolving confidently to a field
 * the control cannot edit.
 */
function hasStrongTypeSignal(snapshot: ElementSnapshot): boolean {
  const input = (snapshot.inputType ?? "").toLowerCase();
  const role = (snapshot.role ?? "").toLowerCase();
  return (
    describeLwcComponent(snapshot).kind === "combobox" ||
    role === "combobox" ||
    role === "checkbox" ||
    role === "switch" ||
    input === "select" ||
    input === "checkbox" ||
    input === "date" ||
    snapshot.tagName.toLowerCase() === "textarea"
  );
}

interface Hit {
  object: MetadataObject;
  field: MetadataField;
  matchedBy: "label" | "apiName";
}

function findHits(
  objects: MetadataObject[],
  label: string,
  apiNameHint: string | undefined,
): Hit[] {
  const wantLabel = normalizeLabel(label);
  const wantApi = apiNameHint ? apiNameKey(apiNameHint) : apiNameKey(label.replace(/\s+/g, ""));
  const hits: Hit[] = [];
  for (const object of objects) {
    // Lightning often prefixes the object name in the UI label while the
    // metadata label is bare: "Lead Status" on screen, "Status" in describe.
    const objectPrefixes = [normalizeLabel(object.label), normalizeLabel(object.apiName)];
    let strippedLabel = wantLabel;
    for (const prefix of objectPrefixes) {
      if (prefix && wantLabel.startsWith(prefix + " ")) {
        strippedLabel = wantLabel.slice(prefix.length + 1);
        break;
      }
    }
    for (const field of object.fields) {
      if (normalizeLabel(field.label) === wantLabel || normalizeLabel(field.label) === strippedLabel) {
        hits.push({ object, field, matchedBy: "label" });
      } else if (apiNameKey(field.apiName) === wantApi && wantApi.length > 1) {
        hits.push({ object, field, matchedBy: "apiName" });
      }
    }
  }
  return hits;
}

function toCandidates(hits: Hit[], confidence: number, reason: string): FieldCandidate[] {
  return hits.map((h) => ({
    object: h.object.apiName,
    fieldApiName: h.field.apiName,
    label: h.field.label,
    type: h.field.type,
    confidence,
    reason,
  }));
}

function resolved(hit: Hit, confidence: number, method: FieldResolution["method"], reason: string): FieldResolution {
  return {
    status: "resolved",
    object: hit.object.apiName,
    fieldApiName: hit.field.apiName,
    fieldType: hit.field.type,
    confidence,
    method,
    candidates: toCandidates([hit], confidence, reason),
    reason,
    needsRepair: confidence < 0.8,
  };
}

function ambiguous(hits: Hit[], reason: string): FieldResolution {
  return {
    status: "ambiguous",
    confidence: 0.4,
    method: "unresolved",
    candidates: toCandidates(hits, 0.4, reason),
    reason,
    needsRepair: true,
  };
}


/**
 * Page-object fallback: a previously captured field with the same label
 * (or name) identifies the element when metadata cannot. Metadata always
 * wins first; this only runs on ambiguous/unresolved metadata results.
 */
function pageObjectFallback(
  snapshot: ElementSnapshot,
  label: string,
  pageObjects: PageObjectLike[] | PageObjectFileLike | undefined,
): FieldResolution | undefined {
  if (!pageObjects) return undefined;
  const list = Array.isArray(pageObjects) ? pageObjects : pageObjects.pageObjects;
  const want = normalizeLabel(label);
  const screen = snapshot.pageContext.screen;
  const objectName = snapshot.pageContext.objectApiName;
  const matches: Array<{ pageObject: PageObjectLike; field: PageObjectLike["fields"][number] }> = [];
  for (const pageObject of list) {
    for (const field of pageObject.fields) {
      if (normalizeLabel(field.label) === want || normalizeLabel(field.name) === want) {
        matches.push({ pageObject, field });
      }
    }
  }
  if (matches.length === 0) return undefined;
  // Prefer the page object for this screen/object when several match.
  const preferred = matches.filter(
    (m) => (screen && m.pageObject.name.toLowerCase().includes(screen.toLowerCase())) ||
      (objectName && (m.pageObject.object === objectName || m.field.object === objectName)),
  );
  const chosen = preferred.length === 1 ? preferred[0] : matches.length === 1 ? matches[0] : undefined;
  if (!chosen) return undefined;
  const { pageObject, field } = chosen;
  const metadataBacked = Boolean(field.object && field.field);
  return {
    status: "resolved",
    object: field.object ?? pageObject.object,
    fieldApiName: field.field,
    fieldType: field.kind,
    confidence: metadataBacked ? 0.9 : 0.75,
    method: "page-object",
    candidates: field.object && field.field
      ? [{ object: field.object, fieldApiName: field.field, label: field.label, type: field.kind ?? "string", confidence: 0.9, reason: `Saved page object "${pageObject.name}" field "${field.name}".` }]
      : [],
    reason: `Label "${label}" matches saved page object "${pageObject.name}" field "${field.name}".`,
    needsRepair: !metadataBacked,
    pageObject: pageObject.name,
    pageObjectField: field.name,
    selector: field.selector,
    frame: field.frame,
  };
}

/**
 * Resolve a captured element to {object, fieldApiName} using the
 * fallback ladder: label match inside the page-object context first,
 * then a globally unique label match, then an API-name-like label.
 * Ambiguity returns candidates; it never guesses silently.
 */
export function resolveField(
  snapshot: ElementSnapshot,
  metadata: OrgMetadata,
  pageObjects?: PageObjectLike[] | PageObjectFileLike,
): FieldResolution {
  const role = (snapshot.role ?? "").toLowerCase();
  const tag = snapshot.tagName.toLowerCase();
  const lwc = describeLwcComponent(snapshot);
  // Lightning button / tab / datatable captures are not fields, even
  // when their label also matches a field label. Surface the right
  // step kind instead of misresolving them as fields.
  if (lwc.kind === "button" || lwc.kind === "tab" || lwc.kind === "datatable") {
    return {
      status: "unresolved",
      confidence: 0,
      method: "unresolved",
      candidates: [],
      reason: lwc.reason,
      needsRepair: lwc.needsRepair,
    };
  }
  if (role === "button" || role === "link" || tag === "button" || tag === "a") {
    return {
      status: "unresolved",
      confidence: 0,
      method: "unresolved",
      candidates: [],
      reason: "Element is a button or link, not a field; capture it as a click step.",
      needsRepair: false,
    };
  }

  // lightning-input-field / lightning-output-field carry the field API
  // name in field-name, and the enclosing form carries the object in
  // object-api-name. That identity beats any label matching; when it
  // points at several objects (or contradicts the page context) the
  // ambiguity is surfaced with candidates, never guessed.
  const contextObjectName =
    snapshot.pageContext.objectApiName ?? lwc.objectApiName;
  if (lwc.fieldName) {
    const fieldName = lwc.fieldName;
    const globalHits: Hit[] = [];
    for (const object of metadata.objects) {
      const field = object.fields.find(
        (f) => f.apiName.toLowerCase() === fieldName.toLowerCase(),
      );
      if (field) globalHits.push({ object, field, matchedBy: "apiName" });
    }
    const contextHit = contextObjectName
      ? globalHits.find(
          (h) => h.object.apiName.toLowerCase() === contextObjectName.toLowerCase(),
        )
      : undefined;
    if (contextHit) {
      return resolved(
        contextHit,
        0.99,
        "field-name-attribute",
        `field-name="${fieldName}" on ${contextHit.object.apiName} identifies this field directly.`,
      );
    }
    if (contextObjectName && globalHits.length > 0) {
      return ambiguous(
        globalHits,
        `field-name="${fieldName}" is not a field on ${contextObjectName} in the loaded metadata, ` +
          `but exists on ${globalHits.map((h) => h.object.apiName).join(", ")}. ` +
          "Refresh metadata or pick the right object.",
      );
    }
    if (globalHits.length === 1) {
      return resolved(
        globalHits[0],
        0.95,
        "field-name-attribute",
        `field-name="${fieldName}" uniquely identifies ${globalHits[0].object.apiName}.${globalHits[0].field.apiName}.`,
      );
    }
    if (globalHits.length > 1) {
      return ambiguous(
        globalHits,
        `field-name="${fieldName}" exists on ${globalHits.length} objects ` +
          `(${globalHits.map((h) => h.object.apiName).join(", ")}) and no object context was captured; pick the right one.`,
      );
    }
    return {
      status: "unresolved",
      confidence: 0,
      method: "unresolved",
      candidates: [],
      reason:
        `field-name="${fieldName}" does not match any field in the loaded metadata. ` +
        "Refresh metadata, or confirm the field manually.",
      needsRepair: true,
    };
  }

  // The host label attribute is authoritative for base field
  // components; for anything else (for example a wrapping accordion
  // section label) the captured inner label wins.
  const hostLabel =
    lwc.kind === "combobox" || lwc.kind === "field" || lwc.kind === "input-field"
      ? snapshot.componentLabel
      : undefined;
  const rawLabel =
    hostLabel ?? snapshot.label ?? snapshot.ariaLabel ?? snapshot.placeholder ?? "";
  if (!rawLabel.trim()) {
    return {
      status: "unresolved",
      confidence: 0,
      method: "unresolved",
      candidates: [],
      reason: "No label was captured for this element, so it cannot be matched to metadata.",
      needsRepair: true,
    };
  }
  const { label, apiName: apiHint } = splitLabelAndApiName(rawLabel);

  // 1. Match inside the page-object context (page URL object, or the
  // object-api-name of the enclosing record form).
  const contextName = contextObjectName;
  if (contextName) {
    // Lightning lookup labels use the relationship name, not the
    // describe label: on Contact the AccountId field (describe label
    // "Account ID") is shown as "Account Name", which otherwise
    // matches Account.Name globally and resolves ambiguous with no
    // object/field. A search/combobox control labelled "<X> Name"
    // (or "<X>") on this object, where exactly one reference field
    // points at X (by referenceTo, API-name stem, or label stem),
    // is that lookup field.
    const looksLikeLookup =
      role === "combobox" ||
      (snapshot.placeholder ?? "").toLowerCase().startsWith("search") ||
      describeLwcComponent(snapshot).kind === "combobox";
    const labelStem = normalizeLabel(label).replace(/\s+(name|id)$/, "");
    if (looksLikeLookup && labelStem && labelStem !== normalizeLabel(label)) {
      const stemOf = (raw: string) =>
        normalizeLabel(raw.replace(/__c$/i, "").replace(/([a-z0-9])([A-Z])/g, "$1 $2"))
          .replace(/\s+(name|id)$/, "");
      const lookupHits: Hit[] = [];
      for (const object of metadata.objects) {
        if (object.apiName.toLowerCase() !== contextName.toLowerCase()) continue;
        for (const field of object.fields) {
          if (field.type.toLowerCase() !== "reference") continue;
          const stems = new Set([
            stemOf(field.apiName.replace(/Id$/, "")),
            stemOf(field.label),
            ...(field.referenceTo ?? []).map((target) => stemOf(target)),
          ]);
          if (stems.has(labelStem)) {
            lookupHits.push({ object, field, matchedBy: "label" });
          }
        }
      }
      if (lookupHits.length === 1) {
        return resolved(
          lookupHits[0],
          0.97,
          "metadata-context",
          `Lookup label "${label}" on ${contextName} is the relationship label for ` +
            `${lookupHits[0].object.apiName}.${lookupHits[0].field.apiName} ` +
            `(describe label "${lookupHits[0].field.label}").`,
        );
      }
    }
    const contextObjects = metadata.objects.filter(
      (o) => o.apiName.toLowerCase() === contextName.toLowerCase(),
    );
    let hits = findHits(contextObjects, label, apiHint);
    const compatible = hits.filter((h) => typeCompatible(snapshot, h.field));
    if (hits.length > 0 && compatible.length === 0 && hasStrongTypeSignal(snapshot)) {
      return pageObjectFallback(snapshot, label, pageObjects) ?? ambiguous(
        hits,
        `Label "${label}" matches ${hits.map((h) => `${h.object.apiName}.${h.field.apiName} (${h.field.type})`).join(", ")} ` +
          `on ${contextName}, but this ${describeLwcComponent(snapshot).kind} control cannot edit that field type. ` +
          "Confirm the field manually or refresh metadata.",
      );
    }
    if (compatible.length > 0) hits = compatible;
    if (hits.length === 1) {
      const byApi = hits[0].matchedBy === "apiName";
      return resolved(
        hits[0],
        byApi ? 0.95 : 0.98,
        byApi ? "api-name" : "metadata-context",
        byApi
          ? `Label "${rawLabel}" matches the API name of ${hits[0].object.apiName}.${hits[0].field.apiName} on this page.`
          : `Label "${label}" matches ${hits[0].object.apiName}.${hits[0].field.apiName} on this page.`,
      );
    }
    if (hits.length > 1) {
      return pageObjectFallback(snapshot, label, pageObjects) ?? ambiguous(
        hits,
        `Label "${label}" matches ${hits.length} fields on ${contextName}; pick the right one.`,
      );
    }
  }

  // 2. Globally unique label match, then API-name-like label.
  let hits = findHits(metadata.objects, label, apiHint);
  const compatible = hits.filter((h) => typeCompatible(snapshot, h.field));
  if (hits.length > 0 && compatible.length === 0 && hasStrongTypeSignal(snapshot)) {
    return pageObjectFallback(snapshot, label, pageObjects) ?? ambiguous(
      hits,
      `Label "${label}" matches ${hits.map((h) => `${h.object.apiName}.${h.field.apiName} (${h.field.type})`).join(", ")}, ` +
        `but this ${describeLwcComponent(snapshot).kind} control cannot edit that field type. ` +
        "Confirm the field manually or refresh metadata.",
    );
  }
  if (compatible.length > 0) hits = compatible;
  if (hits.length === 1) {
    const byApi = hits[0].matchedBy === "apiName";
    return resolved(
      hits[0],
      byApi ? 0.8 : 0.85,
      byApi ? "api-name" : "metadata-unique-label",
      byApi
        ? `Label "${rawLabel}" matches the API name of ${hits[0].object.apiName}.${hits[0].field.apiName}.`
        : `Label "${label}" uniquely matches ${hits[0].object.apiName}.${hits[0].field.apiName}.`,
    );
  }
  if (hits.length > 1) {
    return pageObjectFallback(snapshot, label, pageObjects) ?? ambiguous(
      hits,
      `Label "${label}" matches fields on ${hits.length} objects and the page context did not narrow it down; pick the right one.`,
    );
  }

  const fromPageObject = pageObjectFallback(snapshot, label, pageObjects);
  if (fromPageObject) return fromPageObject;

  return {
    status: "unresolved",
    confidence: 0,
    method: "unresolved",
    candidates: [],
    reason: `No metadata field matches the label "${label}". It may be a custom component; confirm it manually or refresh metadata.`,
    needsRepair: true,
  };
}
