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
  if (role === "combobox" || input === "select") {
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

  const rawLabel = snapshot.label ?? snapshot.ariaLabel ?? snapshot.placeholder ?? "";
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

  // 1. Match inside the page-object context.
  const contextName = snapshot.pageContext.objectApiName;
  if (contextName) {
    const contextObjects = metadata.objects.filter(
      (o) => o.apiName.toLowerCase() === contextName.toLowerCase(),
    );
    let hits = findHits(contextObjects, label, apiHint);
    const compatible = hits.filter((h) => typeCompatible(snapshot, h.field));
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
