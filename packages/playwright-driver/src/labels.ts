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
}): string[] {
  const out: string[] = [];
  const add = (value?: string) => {
    const v = value?.trim();
    if (v && !out.some((x) => x.toLowerCase() === v.toLowerCase())) out.push(v);
  };
  add(step.label);
  if (step.field) {
    const human = humanizeFieldName(step.field);
    if (step.object) add(`${humanizeFieldName(step.object)} ${human}`);
    add(human);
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
