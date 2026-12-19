import * as os from 'node:os';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { importEsmPackage } from './dynamic-import';

/**
 * Project audit log: append-only JSONL at <project>/.orgsaathi/audit.jsonl,
 * written through @orgsaathi/test-management's AuditJsonlLog so the
 * format matches the team/git sharing story (one entry per line,
 * merge-by-union, corrupt lines reported with their line number).
 *
 * Entries use the test-management AuditEntry shape; the org instance
 * URL rides along as an extra `org` field (the JSONL validator
 * ignores unknown fields) so the Audit Log panel can show it.
 * Secrets are never written here: callers pass human-readable detail
 * text only — no tokens, no front-door URLs, no credentials.
 */

export type AuditEntityType =
  | 'plan'
  | 'suite'
  | 'cycle'
  | 'cycleItem'
  | 'defect'
  | 'run'
  | 'schedule'
  | 'member';

export interface AuditAppendInput {
  /** Dotted action id, for example "run.finished" or "org.connected". */
  action: string;
  /** Human-readable detail shown in the Audit Log panel. */
  detail: string;
  entityType: AuditEntityType;
  entityId: string;
  /** Org instance URL the action touched, when relevant. */
  org?: string;
}

/** Renderer-facing audit entry (see vite-env.d.ts AuditLogEntry). */
export interface AuditLogEntryView {
  id: string;
  at: string;
  actor: string;
  action: string;
  detail: string;
  org?: string;
}

interface StoredAuditEntry {
  id: string;
  at: string;
  actorId: string;
  actorName: string;
  actorRole: 'admin' | 'editor' | 'viewer';
  action: string;
  entityType: AuditEntityType;
  entityId: string;
  detail?: string;
  org?: string;
}

interface AuditJsonlLogLike {
  append(entries: StoredAuditEntry | readonly StoredAuditEntry[]): Promise<void>;
  readAll(): Promise<StoredAuditEntry[]>;
}

export interface AuditServiceDeps {
  /** Open project root, or null when no project is open. */
  projectRoot: () => string | null;
  /** Injectable clock/actor for tests. */
  now?: () => Date;
  actorName?: () => string;
  /** Injectable log factory for tests; defaults to AuditJsonlLog. */
  createLog?: (filePath: string) => Promise<AuditJsonlLogLike> | AuditJsonlLogLike;
}

const NO_PROJECT =
  'Open or create a project first. The audit log lives inside the project folder.';

function defaultActorName(): string {
  try {
    return os.userInfo().username || 'Local user';
  } catch {
    return 'Local user';
  }
}

export class AuditService {
  readonly #deps: AuditServiceDeps;

  constructor(deps: AuditServiceDeps) {
    this.#deps = deps;
  }

  /** Audit file for the open project, or null when none is open. */
  filePath(): string | null {
    const root = this.#deps.projectRoot();
    return root ? path.join(root, '.orgsaathi', 'audit.jsonl') : null;
  }

  async #log(): Promise<AuditJsonlLogLike> {
    const file = this.filePath();
    if (!file) throw new Error(NO_PROJECT);
    if (this.#deps.createLog) return this.#deps.createLog(file);
    const mod = await importEsmPackage('@orgsaathi/test-management/node');
    const AuditJsonlLog = mod.AuditJsonlLog as new (filePath: string) => AuditJsonlLogLike;
    return new AuditJsonlLog(file);
  }

  /** Append one entry. Throws when no project is open or the write fails. */
  async append(input: AuditAppendInput): Promise<AuditLogEntryView> {
    const actor = (this.#deps.actorName ?? defaultActorName)();
    const entry: StoredAuditEntry = {
      id: `audit-${randomUUID()}`,
      at: (this.#deps.now ?? (() => new Date()))().toISOString(),
      actorId: actor,
      actorName: actor,
      actorRole: 'admin',
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId || input.action,
      detail: input.detail,
      ...(input.org ? { org: input.org } : {}),
    };
    const log = await this.#log();
    await log.append(entry);
    return toView(entry);
  }

  /**
   * Best-effort append for actions that already succeeded (a finished
   * run must not turn into an error because the audit write failed).
   * The failure is reported on the main-process console without any
   * entry content beyond the action id.
   */
  async appendBestEffort(input: AuditAppendInput): Promise<void> {
    try {
      await this.append(input);
    } catch (error) {
      console.error(
        `OrgSaathi: could not write audit entry "${input.action}": ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /** Newest first, capped at `limit` (default 200, max 1000). */
  async list(options: { limit?: number } = {}): Promise<AuditLogEntryView[]> {
    const limit = options.limit ?? 200;
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
      throw new Error(
        `Audit log limit must be a whole number between 1 and 1000 (got ${options.limit}).`,
      );
    }
    const log = await this.#log();
    const entries = await log.readAll();
    return entries.slice(-limit).reverse().map(toView);
  }
}

function toView(entry: StoredAuditEntry): AuditLogEntryView {
  return {
    id: entry.id,
    at: entry.at,
    actor: entry.actorName || entry.actorId || 'Local user',
    action: entry.action,
    detail: entry.detail?.trim() || `${entry.action} ${entry.entityId}`,
    ...(entry.org ? { org: entry.org } : {}),
  };
}

/**
 * Diff two Test Management states and describe defect changes as
 * audit inputs (created / status changed / removed). The renderer
 * saves the whole state on every edit, so main compares defect lists
 * instead of trusting the renderer to report what changed. Capped so
 * a bulk import cannot flood the log.
 */
export function defectAuditEntries(
  before: unknown,
  after: unknown,
): AuditAppendInput[] {
  const defectsOf = (state: unknown): Map<string, Record<string, unknown>> => {
    const list = (state as { defects?: unknown } | null)?.defects;
    const map = new Map<string, Record<string, unknown>>();
    if (Array.isArray(list)) {
      for (const defect of list) {
        if (defect && typeof defect === 'object') {
          const record = defect as Record<string, unknown>;
          if (typeof record.id === 'string' && record.id) map.set(record.id, record);
        }
      }
    }
    return map;
  };
  const oldDefects = defectsOf(before);
  const newDefects = defectsOf(after);
  const entries: AuditAppendInput[] = [];
  const titleOf = (defect: Record<string, unknown>): string =>
    typeof defect.title === 'string' && defect.title.trim()
      ? defect.title.trim()
      : String(defect.id);
  for (const [id, defect] of newDefects) {
    const previous = oldDefects.get(id);
    if (!previous) {
      entries.push({
        action: 'defect.created',
        detail: `Defect created: ${titleOf(defect)} (${String(defect.severity ?? 'major')}, ${String(defect.status ?? 'open')}).`,
        entityType: 'defect',
        entityId: id,
      });
    } else if (previous.status !== defect.status) {
      entries.push({
        action: 'defect.statusChanged',
        detail: `Defect "${titleOf(defect)}" moved from ${String(previous.status)} to ${String(defect.status)}.`,
        entityType: 'defect',
        entityId: id,
      });
    }
  }
  for (const [id, defect] of oldDefects) {
    if (!newDefects.has(id)) {
      entries.push({
        action: 'defect.removed',
        detail: `Defect removed: ${titleOf(defect)}.`,
        entityType: 'defect',
        entityId: id,
      });
    }
  }
  return entries.slice(0, 50);
}
