import type {
  ElementSnapshot,
  FieldResolution,
  PageObjectFieldLike,
  PageObjectFileLike,
} from "./types.js";

/**
 * Saving captured fields to a page object file (page-objects.json).
 * Pure functions over JSON text so the desktop app owns file IO and
 * tests stay in memory. Format mirrors the core page object model:
 * { "formatVersion": 1, "pageObjects": [{ "name": "Lead New",
 *   "object": "Lead", "fields": [{ "name": "LastName",
 *   "label": "Last Name", "object": "Lead", "field": "LastName" }] }] }
 */

export function emptyPageObjectFile(): PageObjectFileLike {
  return { formatVersion: 1, pageObjects: [] };
}

/** Parse page-object JSON; empty/undefined text means a new file. */
export function parsePageObjectFileText(json: string | undefined): PageObjectFileLike {
  if (!json || !json.trim()) return emptyPageObjectFile();
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (error) {
    throw new Error(
      `Page object file is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const file = parsed as PageObjectFileLike;
  if (!file || file.formatVersion !== 1 || !Array.isArray(file.pageObjects)) {
    throw new Error(
      'Page object file must look like { "formatVersion": 1, "pageObjects": [...] }.',
    );
  }
  for (const pageObject of file.pageObjects) {
    if (!pageObject.name || !Array.isArray(pageObject.fields)) {
      throw new Error("Each page object needs a screen name and a fields array.");
    }
    for (const field of pageObject.fields) {
      if (!field.name || !field.label) {
        throw new Error(
          `Page object "${pageObject.name}" has a field without a name or label. Fix page-objects.json and try again.`,
        );
      }
    }
  }
  return file;
}

export function serializePageObjectFileText(file: PageObjectFileLike): string {
  return JSON.stringify(file, null, 2) + "\n";
}

/** Screen name for a capture: "Lead New", a modal title, or a VF page. */
export function screenNameForSnapshot(snapshot: ElementSnapshot): string {
  const ctx = snapshot.pageContext;
  if (ctx.visualforcePage) return `Visualforce ${ctx.visualforcePage}`;
  if (ctx.objectApiName && ctx.screen) return `${ctx.objectApiName} ${ctx.screen}`;
  if (ctx.modalTitle) return ctx.modalTitle;
  if (ctx.objectApiName) return ctx.objectApiName;
  return "Captured Screen";
}

export interface SaveFieldResult {
  file: PageObjectFileLike;
  /** Updated page-objects.json content to write back. */
  json: string;
  screenName: string;
  field: PageObjectFieldLike;
}

/**
 * Save one captured field into a page object file, creating the screen
 * entry when needed and replacing a field with the same name. The
 * metadata identification (object + field API name) is stored when the
 * capture resolved; a selector is never invented here.
 */
export function saveFieldToPageObject(
  existingJson: string | undefined,
  snapshot: ElementSnapshot,
  resolution: FieldResolution,
  options: { screenName?: string; fieldName?: string; selector?: string } = {},
): SaveFieldResult {
  const label = snapshot.label ?? snapshot.ariaLabel ?? snapshot.text ?? "";
  if (!label.trim()) {
    throw new Error("This capture has no label, so it cannot be saved to a page object. Capture a labelled field first.");
  }
  const file = parsePageObjectFileText(existingJson);
  const screenName = options.screenName ?? screenNameForSnapshot(snapshot);
  const fieldName =
    options.fieldName ?? resolution.fieldApiName ?? label.replace(/[^A-Za-z0-9]+/g, "");
  if (!fieldName) {
    throw new Error(`Could not derive a field name from label "${label}". Give the field a name and save again.`);
  }
  const field: PageObjectFieldLike = {
    name: fieldName,
    label: label.trim(),
    ...(resolution.object ? { object: resolution.object } : {}),
    ...(resolution.fieldApiName ? { field: resolution.fieldApiName } : {}),
    ...(options.selector ?? resolution.selector
      ? { selector: options.selector ?? resolution.selector }
      : {}),
    ...(snapshot.pageContext.frameUrl ? { frame: snapshot.pageContext.frameUrl } : {}),
    ...(resolution.fieldType ? { kind: resolution.fieldType } : {}),
  };
  let pageObject = file.pageObjects.find((entry) => entry.name === screenName);
  if (!pageObject) {
    pageObject = {
      name: screenName,
      ...(resolution.object ?? snapshot.pageContext.objectApiName
        ? { object: resolution.object ?? snapshot.pageContext.objectApiName }
        : {}),
      fields: [],
    };
    file.pageObjects.push(pageObject);
  }
  const existing = pageObject.fields.findIndex((entry) => entry.name === field.name);
  if (existing >= 0) pageObject.fields[existing] = field;
  else pageObject.fields.push(field);
  return { file, json: serializePageObjectFileText(file), screenName, field };
}
