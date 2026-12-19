/**
 * Admin guards: which Salesforce orgs a team may run against, and an
 * extra confirmation step before anything touches production.
 *
 * The policy is plain data the host app stores with the project (no
 * secrets in it). Enforcement is a pure check the host calls before a
 * run or a data operation; it throws a readable OrgGuardError instead
 * of letting a run start against the wrong org.
 */

export interface OrgGuardPolicy {
  /**
   * Orgs runs may target, matched case-insensitively against the
   * target's name, org id, or instance host. An entry starting with
   * "*." matches any subdomain, for example "*.sandbox.my.salesforce.com".
   * Empty or omitted means no allow-list restriction.
   */
  allowedOrgs?: string[];
  /**
   * Orgs treated as production even when the host name looks like a
   * sandbox. Same matching rules as allowedOrgs.
   */
  productionOrgs?: string[];
  /**
   * Require an explicit confirm flag for production orgs.
   * Default true.
   */
  requireConfirmForProduction?: boolean;
}

export interface OrgTarget {
  /** Connection / environment name, for example "Sandbox". */
  name?: string;
  /** Salesforce org id (15 or 18 characters), when known. */
  orgId?: string;
  /** Instance URL, for example https://acme--qa.sandbox.my.salesforce.com */
  instanceUrl?: string;
  /** Explicit production flag from the host; overrides host heuristics. */
  isProduction?: boolean;
}

export class OrgGuardError extends Error {
  readonly code: 'not-allowed' | 'production-confirm-required' | 'invalid-policy';
  constructor(code: OrgGuardError['code'], message: string) {
    super(message);
    this.name = 'OrgGuardError';
    this.code = code;
  }
}

/** Validate a guard policy; returns every problem found, in plain words. */
export function validateOrgGuardPolicy(policy: OrgGuardPolicy): string[] {
  const problems: string[] = [];
  for (const [field, list] of [
    ['allowedOrgs', policy.allowedOrgs],
    ['productionOrgs', policy.productionOrgs],
  ] as const) {
    if (list === undefined) continue;
    if (!Array.isArray(list)) {
      problems.push(`${field} must be a list of org names, org ids, or instance hosts.`);
      continue;
    }
    for (const entry of list) {
      if (typeof entry !== 'string' || !entry.trim()) {
        problems.push(`${field} contains an empty entry; remove it or name the org.`);
      } else if (/:\/\//.test(entry) || /\s/.test(entry.trim())) {
        problems.push(
          `${field} entry "${entry}" looks like a URL or contains spaces; ` +
            'use just the org name, org id, or host (for example acme.my.salesforce.com).',
        );
      }
    }
  }
  return problems;
}

function hostOf(instanceUrl: string | undefined): string | undefined {
  if (!instanceUrl?.trim()) return undefined;
  try {
    return new URL(instanceUrl).hostname.toLowerCase();
  } catch {
    return instanceUrl.trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0];
  }
}

function targetKeys(target: OrgTarget): string[] {
  return [target.name, target.orgId, hostOf(target.instanceUrl)]
    .filter((v): v is string => Boolean(v?.trim()))
    .map((v) => v.trim().toLowerCase());
}

function matchesAny(entries: string[] | undefined, target: OrgTarget): string | undefined {
  const keys = targetKeys(target);
  for (const raw of entries ?? []) {
    const entry = raw.trim().toLowerCase();
    if (!entry) continue;
    if (entry.startsWith('*.')) {
      const suffix = entry.slice(1); // ".sandbox.my.salesforce.com"
      if (keys.some((k) => k.endsWith(suffix) && k.length > suffix.length)) return raw;
    } else if (keys.includes(entry)) {
      return raw;
    }
  }
  return undefined;
}

/**
 * Is this target production? Explicit flag wins, then the policy's
 * productionOrgs list, then host heuristics: sandbox and scratch hosts
 * are not production; any other salesforce.com host is treated as
 * production so the guard errs on the safe side. Unknown hosts with no
 * flag are not assumed production (the allow-list still applies).
 */
export function isProductionOrg(policy: OrgGuardPolicy, target: OrgTarget): boolean {
  if (target.isProduction !== undefined) return target.isProduction;
  if (matchesAny(policy.productionOrgs, target)) return true;
  const host = hostOf(target.instanceUrl);
  if (!host) return false;
  if (host.includes('.sandbox.') || host.startsWith('test.') || host.includes('.scratch.')) {
    return false;
  }
  return host.endsWith('.salesforce.com') || host === 'salesforce.com';
}

export interface OrgGuardResult {
  allowed: true;
  production: boolean;
  /** The allow-list entry that matched, when an allow-list is set. */
  matchedBy?: string;
}

function describeTarget(target: OrgTarget): string {
  return target.name?.trim() || hostOf(target.instanceUrl) || target.orgId || 'the selected org';
}

/**
 * Check a target org against the policy before a run. Throws
 * OrgGuardError with a readable reason when the org is not on the
 * allow-list, or when it is production and the caller did not pass
 * the explicit confirm flag (the host sets that only after the user
 * confirms in the UI or passes a CLI flag).
 */
export function checkOrgAllowed(
  policy: OrgGuardPolicy,
  target: OrgTarget,
  options: { confirmProduction?: boolean; action?: string } = {},
): OrgGuardResult {
  const problems = validateOrgGuardPolicy(policy);
  if (problems.length) {
    throw new OrgGuardError('invalid-policy', `Org guard policy is invalid: ${problems.join(' ')}`);
  }
  if (!target.name?.trim() && !target.orgId?.trim() && !target.instanceUrl?.trim()) {
    throw new OrgGuardError(
      'not-allowed',
      'No org was identified (name, org id, and instance URL are all empty), so the guard cannot approve this run.',
    );
  }
  const action = options.action ?? 'run tests';
  let matchedBy: string | undefined;
  if (policy.allowedOrgs && policy.allowedOrgs.length > 0) {
    matchedBy = matchesAny(policy.allowedOrgs, target);
    if (!matchedBy) {
      throw new OrgGuardError(
        'not-allowed',
        `${describeTarget(target)} is not on this project's allowed-orgs list ` +
          `(${policy.allowedOrgs.join(', ')}), so OrgSaathi will not ${action} against it. ` +
          'An admin can add it to the list if this is the right org.',
      );
    }
  }
  const production = isProductionOrg(policy, target);
  if (production && policy.requireConfirmForProduction !== false && !options.confirmProduction) {
    throw new OrgGuardError(
      'production-confirm-required',
      `${describeTarget(target)} is a production org. Confirm explicitly ` +
        `(confirm flag) before OrgSaathi will ${action} against production.`,
    );
  }
  return { allowed: true, production, ...(matchedBy ? { matchedBy } : {}) };
}
