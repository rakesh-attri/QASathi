/** Accessible-label candidates for a metadata-identified field. */

/** "Lead_Status__c" -> "Lead Status"; "LastName" -> "Last Name". */
export function humanizeFieldName(apiName: string): string {
  return apiName
    .replace(/__c$/i, "")
    .replace(/_/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Label variants to try, most specific first. Lightning often prefixes the
 * object name in the UI label while metadata is bare ("Lead Status" on
 * screen for Lead.Status), so both forms are candidates either way.
 */
export function labelCandidates(step: {
  object?: string;
  field?: string;
  label?: string;
  fieldLabel?: string;
}): string[] {
  const out: string[] = [];
  const add = (value?: string) => {
    // Captured labels can carry the required marker ("*Last Name").
    const v = value?.replace(/^\*\s*/, "").trim();
    if (v && !out.some((x) => x.toLowerCase() === v.toLowerCase())) out.push(v);
  };
  add(step.label);
  // The metadata label captured with the step ("Account Name" for
  // Contact.AccountId) is the most reliable on-screen text.
  add(step.fieldLabel);
  if (step.field) {
    const human = humanizeFieldName(step.field);
    if (step.object) add(`${humanizeFieldName(step.object)} ${human}`);
    add(human);
    // Reference fields render as "<Target> Name", not "<Target> Id".
    if (/ Id$/.test(human)) {
      add(`${human.slice(0, -3)} Name`);
      add(human.slice(0, -3));
    }
    add(step.field);
  }
  if (step.label && step.object) {
    const prefix = `${humanizeFieldName(step.object)} `;
    if (step.label.toLowerCase().startsWith(prefix.toLowerCase())) {
      add(step.label.slice(prefix.length));
    } else {
      add(prefix + step.label);
    }
  }
  return out;
}

export type PageKind = "visualforce" | "aura" | "lightning" | "classic" | "unknown";

/**
 * Classify a Salesforce page from its URL (and optionally HTML) so
 * drivers can pick frame/label strategies: Visualforce lives under
 * /apex/ (usually iframed), Aura apps expose $A, Lightning is /lightning/.
 */
export function detectPageKind(url: string, html = ""): PageKind {
  if (/\/apex\//.test(url)) return "visualforce";
  if (/\/lightning\//.test(url)) return html.includes("$A") || /aura/i.test(html) ? "aura" : "lightning";
  if (/\$A\.|aura:component|lightning-/.test(html)) return "aura";
  if (/\.salesforce\.com\/[A-Za-z0-9]{3}/.test(url)) return "classic";
  return "unknown";
}

/** Visualforce page name from a /apex/<page> URL, when present. */
export function visualforcePageName(url: string): string | undefined {
  return url.match(/\/apex\/([A-Za-z0-9_]+)/)?.[1];
}
