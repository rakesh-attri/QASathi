import { importEsmPackage } from './dynamic-import';
import type { AdminGuardsState, JsonStore } from './studio-service';

/**
 * Admin guards: safety rails stored in the project's
 * orgsaathi.project.json (adminGuards section) and enforced in the
 * main process before connecting to an org and before every run
 * (single, parallel, debug/builder, multi-org, Add & Do).
 *
 * - allowedOrgs: instance URLs the Runner may touch. Empty means no
 *   restriction. Matching itself is delegated to
 *   @orgsaathi/test-management's checkOrgAllowed (host matching).
 * - prodGuard: production orgs need explicit confirmation. The
 *   renderer may pass confirmProduction after its own confirm UI;
 *   otherwise main asks through the injected confirm callback (a
 *   native dialog in the app). No confirmation means no run — the
 *   guard fails closed, never silently.
 * - blockDestructiveInProd: tests containing delete steps
 *   (api.delete) and data-factory cleanup are refused in production.
 *
 * Defaults match the Admin Guards panel: no org restriction, both
 * production rails on.
 */

export type { AdminGuardsState };

export const DEFAULT_ADMIN_GUARDS: AdminGuardsState = {
  allowedOrgs: [],
  prodGuard: true,
  blockDestructiveInProd: true,
};

export interface GuardTarget {
  /** Connection / persona name, when known. */
  name?: string;
  instanceUrl?: string;
  environment?: 'production' | 'sandbox';
}

export interface GuardEnforceOptions {
  /** Verb phrase for messages, for example "run tests" or "connect". */
  action: string;
  /** True when the user already confirmed production in the UI. */
  confirmProduction?: boolean;
  /** Ask the user to confirm production; resolve false to refuse. */
  confirm?: (target: GuardTarget, action: string) => Promise<boolean>;
  /** True when the action deletes records (delete steps / cleanup). */
  destructive?: boolean;
  /**
   * Skip the production-confirmation rail (allowed-orgs and the
   * destructive block still apply). Used for data-factory generation,
   * where the panel has no confirm step of its own.
   */
  skipProdConfirm?: boolean;
}

interface GuardsModule {
  checkOrgAllowed(
    policy: { allowedOrgs?: string[]; requireConfirmForProduction?: boolean },
    target: { name?: string | undefined; instanceUrl?: string | undefined; isProduction?: boolean },
    options?: { confirmProduction?: boolean; action?: string },
  ): { allowed: true; production: boolean; matchedBy?: string };
  isProductionOrg(
    policy: Record<string, unknown>,
    target: { name?: string | undefined; instanceUrl?: string | undefined; isProduction?: boolean },
  ): boolean;
}

export interface AdminGuardsServiceDeps {
  /** Project-file section store, or a getter returning null with no project. */
  store: () => JsonStore<AdminGuardsState | null> | null;
  /** Injectable guards module for tests; defaults to the package. */
  loadGuards?: () => Promise<GuardsModule>;
}

const NO_PROJECT =
  'Open or create a project first. Admin guards are stored in the project file.';

/** Validate and normalise guards from the renderer; throws readably. */
export function validateAdminGuards(input: AdminGuardsState): AdminGuardsState {
  if (!input || typeof input !== 'object') {
    throw new Error('Admin guards are missing. Open the Admin Guards panel and save again.');
  }
  if (!Array.isArray(input.allowedOrgs)) {
    throw new Error('Allowed orgs must be a list of instance URLs.');
  }
  const allowedOrgs: string[] = [];
  for (const raw of input.allowedOrgs) {
    const org = String(raw ?? '').trim().replace(/\/+$/, '');
    if (!org) continue;
    let parsed: URL;
    try {
      parsed = new URL(org);
    } catch {
      throw new Error(
        `"${org}" is not a valid org instance URL. Use the full URL, ` +
          'for example https://your-org.my.salesforce.com.',
      );
    }
    if (parsed.protocol !== 'https:') {
      throw new Error(`"${org}" must use https so credentials are never sent in plain text.`);
    }
    if (allowedOrgs.some((entry) => entry.toLowerCase() === org.toLowerCase())) {
      throw new Error(`"${org}" is listed twice. Keep one row per org.`);
    }
    allowedOrgs.push(org);
  }
  return {
    allowedOrgs,
    prodGuard: input.prodGuard !== false,
    blockDestructiveInProd: input.blockDestructiveInProd !== false,
  };
}

function hostOf(instanceUrl: string): string {
  try {
    return new URL(instanceUrl).hostname.toLowerCase();
  } catch {
    return instanceUrl.trim().toLowerCase();
  }
}

/** Step types that delete org records. */
const DESTRUCTIVE_STEP_TYPES = new Set(['api.delete']);

/** Labels of destructive steps in a test case (children included). */
export function destructiveSteps(testCase: unknown): string[] {
  const found: string[] = [];
  const walk = (steps: unknown): void => {
    if (!Array.isArray(steps)) return;
    for (const step of steps) {
      if (!step || typeof step !== 'object') continue;
      const record = step as Record<string, unknown>;
      if (typeof record.type === 'string' && DESTRUCTIVE_STEP_TYPES.has(record.type)) {
        const object = typeof record.object === 'string' ? ` ${record.object}` : '';
        found.push(`${record.type}${object}`);
      }
      walk(record.children);
      walk(record.elseChildren);
      walk(record.catchChildren);
      walk(record.defaultChildren);
      if (Array.isArray(record.cases)) {
        for (const branch of record.cases) {
          walk((branch as Record<string, unknown>)?.children);
        }
      }
    }
  };
  walk((testCase as { steps?: unknown } | null)?.steps);
  return found;
}

export class AdminGuardsService {
  readonly #deps: AdminGuardsServiceDeps;
  #guardsModule: Promise<GuardsModule> | undefined;

  constructor(deps: AdminGuardsServiceDeps) {
    this.#deps = deps;
  }

  #store(): JsonStore<AdminGuardsState | null> {
    const store = this.#deps.store();
    if (!store) throw new Error(NO_PROJECT);
    return store;
  }

  /** Current guards; defaults when the project never saved any. */
  get(): AdminGuardsState {
    const raw = this.#store().read(null);
    if (!raw) return { ...DEFAULT_ADMIN_GUARDS, allowedOrgs: [] };
    // A hand-edited project file must not break every run: fall back
    // per field instead of throwing here. Save validates strictly.
    return {
      allowedOrgs: Array.isArray(raw.allowedOrgs)
        ? raw.allowedOrgs.filter((org) => typeof org === 'string' && org.trim())
        : [],
      prodGuard: raw.prodGuard !== false,
      blockDestructiveInProd: raw.blockDestructiveInProd !== false,
    };
  }

  save(input: AdminGuardsState): AdminGuardsState {
    const guards = validateAdminGuards(input);
    this.#store().write(guards);
    return guards;
  }

  async #module(): Promise<GuardsModule> {
    this.#guardsModule ??= this.#deps.loadGuards
      ? this.#deps.loadGuards()
      : (importEsmPackage('@orgsaathi/test-management') as Promise<unknown> as Promise<GuardsModule>);
    return this.#guardsModule;
  }

  /** Whether a target counts as production under the current guards. */
  async isProduction(target: GuardTarget): Promise<boolean> {
    const guards = await this.#module();
    return guards.isProductionOrg(
      {},
      {
        name: target.name,
        instanceUrl: target.instanceUrl,
        // The connection's own environment is authoritative when known
        // (a production org on a sandbox-looking host stays guarded).
        ...(target.environment ? { isProduction: target.environment === 'production' } : {}),
      },
    );
  }

  /**
   * Enforce the guards for one action against one org. Resolves when
   * the action may proceed; throws a plain-language error otherwise.
   * When production confirmation is needed and no confirm callback is
   * available, the action is refused with instructions — never
   * allowed by default.
   */
  async enforce(target: GuardTarget, options: GuardEnforceOptions): Promise<void> {
    const guards = this.get();
    const mod = await this.#module();
    const policy = {
      // The panel stores instance URLs; the guard policy matches hosts.
      allowedOrgs: guards.allowedOrgs.map(hostOf),
      requireConfirmForProduction: false,
    };
    const orgTarget = {
      name: target.name,
      instanceUrl: target.instanceUrl,
      ...(target.environment ? { isProduction: target.environment === 'production' } : {}),
    };
    // Allowed-orgs check (throws OrgGuardError with a readable reason).
    const { production } = mod.checkOrgAllowed(policy, orgTarget, {
      action: options.action,
    });
    if (!production) return;
    if (options.destructive && guards.blockDestructiveInProd) {
      throw new Error(
        `${target.name?.trim() || target.instanceUrl || 'This org'} is a production org, and this ` +
          `project's admin guards block destructive actions (delete) in production, so OrgSaathi ` +
          `will not ${options.action} there. Remove the delete steps, run against a sandbox, or ` +
          'turn off "Block destructive steps in production" in Admin Guards.',
      );
    }
    if (!guards.prodGuard || options.skipProdConfirm || options.confirmProduction) return;
    const confirmed = options.confirm
      ? await options.confirm(target, options.action)
      : false;
    if (!confirmed) {
      throw new Error(
        `${target.name?.trim() || target.instanceUrl || 'This org'} is a production org, and this ` +
          `project's production guard requires explicit confirmation before OrgSaathi will ` +
          `${options.action} against production. Confirm in the dialog, or turn off the ` +
          'production guard in Admin Guards.',
      );
    }
  }
}
