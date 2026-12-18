/** Abstracted inputs for Step Builder capture, testable without a browser. */

export interface MetadataField {
  apiName: string;
  label: string;
  /** Salesforce field type, e.g. string, picklist, boolean, date, reference. */
  type: string;
  picklistValues?: string[];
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
}

/** Snapshot of one element the user right-clicked in the embedded browser. */
export interface ElementSnapshot {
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
  /** Visible options for select-like elements. */
  options?: string[];
}

export type ResolutionMethod =
  | "metadata-context"
  | "metadata-unique-label"
  | "api-name"
  | "unresolved";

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
}
