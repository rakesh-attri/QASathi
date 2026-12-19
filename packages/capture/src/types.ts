/** Abstracted inputs for Step Builder capture, testable without a browser. */

export interface MetadataField {
  apiName: string;
  label: string;
  /** Salesforce field type, e.g. string, picklist, boolean, date, reference. */
  type: string;
  picklistValues?: string[];
  /** Target objects for reference (lookup) fields. */
  referenceTo?: string[];
  required?: boolean;
  updateable?: boolean;
}

export interface MetadataObject {
  apiName: string;
  label: string;
  fields: MetadataField[];
}

export interface OrgMetadata {
  objects: MetadataObject[];
}

export interface PageContext {
  /** Object the page is about, when known (e.g. from the URL). */
  objectApiName?: string;
  /** Screen kind: New, Edit, Record Detail, List, Convert, Flow, ... */
  screen?: string;
  modalTitle?: string;
  recordId?: string;
  appName?: string;
  /** Visualforce page name when the element lives in a /apex/ frame. */
  visualforcePage?: string;
  /** True when an Aura runtime ($A) is present on the page. */
  aura?: boolean;
  /** URL of the frame the element was captured in, when framed. */
  frameUrl?: string;
  /** Document title at capture time. */
  title?: string;
  /** Page URL at capture time (no query secrets are added by us). */
  url?: string;
}

/** What a right-click landed on; every kind gets a visible response. */
export type CaptureKind = "field" | "button" | "text" | "empty";

/** Snapshot of one element the user right-clicked in the embedded browser. */
export interface ElementSnapshot {
  /** Classification of the right-click target; absent in old snapshots. */
  captureKind?: CaptureKind;
  label?: string;
  ariaLabel?: string;
  role?: string;
  tagName: string;
  inputType?: string;
  /** Current value shown in the element, when readable. */
  value?: string;
  text?: string;
  nameAttribute?: string;
  placeholder?: string;
  /** Component ancestry, innermost first, piercing shadow roots. */
  componentAncestry: string[];
  pageContext: PageContext;
  disabled?: boolean;
  readOnly?: boolean;
  /** True when captured inside a Visualforce (/apex/) frame or page. */
  isVisualforce?: boolean;
  /** Nearest Aura/Lightning component tag in the ancestry, when known. */
  auraComponent?: string;
  /** Visible options for select-like elements. */
  options?: string[];
  /** field-name attribute of lightning-input-field/output-field: the field API name. */
  fieldNameAttribute?: string;
  /** object-api-name attribute of the enclosing record form, when present. */
  objectApiNameAttribute?: string;
  /** label / alternative-text attribute of the Lightning host component. */
  componentLabel?: string;
  /** data-label attribute of a datatable cell: the column label. */
  dataLabel?: string;
}

export type ResolutionMethod =
  | "field-name-attribute"
  | "metadata-context"
  | "metadata-unique-label"
  | "api-name"
  | "page-object"
  | "unresolved";

/** Page object model (structural mirror of the core JSON format). */
export interface PageObjectFieldLike {
  name: string;
  label: string;
  object?: string;
  field?: string;
  selector?: string;
  frame?: string;
  kind?: string;
}
export interface PageObjectLike {
  name: string;
  object?: string;
  fields: PageObjectFieldLike[];
}
export interface PageObjectFileLike {
  formatVersion: 1;
  pageObjects: PageObjectLike[];
}

export interface FieldCandidate {
  object: string;
  fieldApiName: string;
  label: string;
  type: string;
  confidence: number;
  reason: string;
}

export interface FieldResolution {
  status: "resolved" | "ambiguous" | "unresolved";
  object?: string;
  fieldApiName?: string;
  fieldType?: string;
  /** 0..1 */
  confidence: number;
  method: ResolutionMethod;
  candidates: FieldCandidate[];
  reason: string;
  /** True when a human must confirm or repair this identification. */
  needsRepair: boolean;
  /** Page object the field was resolved from, when method is page-object. */
  pageObject?: string;
  pageObjectField?: string;
  /** Fallback selector/frame from the page object, when present. */
  selector?: string;
  frame?: string;
}
