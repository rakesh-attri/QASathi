import type { Actor, AuditEntry, TeamRole } from './types.js';

/**
 * Team layer foundations: roles, permission checks, and audit queries.
 *
 * OrgSaathi is local-first, so identity comes from the host (desktop
 * profile, CLI flags, or a shared project file), not from a server.
 * The service enforces these permissions on every mutation when an
 * actor is supplied; with no actor it behaves as the single local
 * user (admin), which keeps existing single-user flows unchanged.
 * See docs/team-and-git.md for how teams share a project via git.
 */

export type Permission =
  | 'content.read'
  | 'content.edit' // plans, suites, cycles, items, runs, defects, schedules
  | 'team.manage'; // add members, change roles

export const ROLE_PERMISSIONS: Record<TeamRole, readonly Permission[]> = {
  viewer: ['content.read'],
  editor: ['content.read', 'content.edit'],
  admin: ['content.read', 'content.edit', 'team.manage'],
};

export const TEAM_ROLES: readonly TeamRole[] = ['admin', 'editor', 'viewer'];

export function isTeamRole(value: unknown): value is TeamRole {
  return value === 'admin' || value === 'editor' || value === 'viewer';
}

export function hasPermission(actor: Actor, permission: Permission): boolean {
  return ROLE_PERMISSIONS[actor.role]?.includes(permission) ?? false;
}

/** Thrown when an actor attempts a mutation their role does not allow. */
export class PermissionError extends Error {
  readonly actor: Actor;
  readonly permission: Permission;
  constructor(actor: Actor, permission: Permission, action: string) {
    super(
      `${actor.name} (role: ${actor.role}) cannot ${action}. ` +
        (permission === 'team.manage'
          ? 'Only an admin can manage team members and roles.'
          : 'Viewers are read-only; ask an editor or admin to make this change.'),
    );
    this.name = 'PermissionError';
    this.actor = actor;
    this.permission = permission;
  }
}

export function requirePermission(
  actor: Actor,
  permission: Permission,
  action: string,
): void {
  if (!hasPermission(actor, permission)) {
    throw new PermissionError(actor, permission, action);
  }
}

/** The implicit single-user actor used when the host supplies none. */
export const LOCAL_ACTOR: Actor = { id: 'local', name: 'Local user', role: 'admin' };

export interface AuditQuery {
  actorId?: string;
  action?: string;
  entityType?: AuditEntry['entityType'];
  entityId?: string;
  /** ISO timestamp; only entries at or after this time. */
  since?: string;
  /** ISO timestamp; only entries at or before this time. */
  until?: string;
  /** Maximum entries returned, newest last. Default: all matches. */
  limit?: number;
}

/** Filter an audit log. Entries are returned oldest first. */
export function queryAuditLog(
  entries: readonly AuditEntry[],
  query: AuditQuery = {},
): AuditEntry[] {
  const matches = entries.filter((entry) => {
    if (query.actorId && entry.actorId !== query.actorId) return false;
    if (query.action && entry.action !== query.action) return false;
    if (query.entityType && entry.entityType !== query.entityType) return false;
    if (query.entityId && entry.entityId !== query.entityId) return false;
    if (query.since && entry.at < query.since) return false;
    if (query.until && entry.at > query.until) return false;
    return true;
  });
  if (query.limit !== undefined) {
    if (!Number.isInteger(query.limit) || query.limit < 0) {
      throw new Error('Audit query limit must be a non-negative whole number.');
    }
    return matches.slice(matches.length - query.limit);
  }
  return matches;
}

/* ---------------- audit log as JSONL ---------------- */

/**
 * The audit log also travels as append-only JSONL (one entry per
 * line) so it can live next to the project in git, merge by union,
 * and be tailed/grepped without loading the whole state. The file
 * side lives in the node entry point (AuditJsonlLog).
 */

const AUDIT_ENTITY_TYPES: ReadonlySet<string> = new Set([
  'plan', 'suite', 'cycle', 'cycleItem', 'defect', 'run', 'schedule', 'member',
]);

/** Validate one audit entry; returns every problem found. */
export function validateAuditEntry(entry: Partial<AuditEntry>): string[] {
  const problems: string[] = [];
  if (!entry.id?.trim()) problems.push('id is required');
  if (!entry.at?.trim() || Number.isNaN(Date.parse(entry.at))) {
    problems.push('at must be an ISO timestamp');
  }
  if (!entry.actorId?.trim()) problems.push('actorId is required');
  if (!entry.actorName?.trim()) problems.push('actorName is required');
  if (!isTeamRole(entry.actorRole)) problems.push('actorRole must be admin, editor, or viewer');
  if (!entry.action?.trim()) problems.push('action is required');
  if (!entry.entityType || !AUDIT_ENTITY_TYPES.has(entry.entityType)) {
    problems.push('entityType is not a known entity type');
  }
  if (!entry.entityId?.trim()) problems.push('entityId is required');
  return problems;
}

/** Serialise entries as JSONL (trailing newline, one entry per line). */
export function auditEntriesToJsonl(entries: readonly AuditEntry[]): string {
  return entries.map((entry) => `${JSON.stringify(entry)}\n`).join('');
}

export interface AuditJsonlParseResult {
  entries: AuditEntry[];
  /** Corrupt lines, reported with 1-based line numbers, never dropped silently. */
  errors: Array<{ line: number; message: string }>;
}

/** Parse JSONL audit text. Blank lines are ignored; bad lines are reported. */
export function parseAuditJsonl(text: string): AuditJsonlParseResult {
  const entries: AuditEntry[] = [];
  const errors: AuditJsonlParseResult['errors'] = [];
  text.split('\n').forEach((line, index) => {
    if (!line.trim()) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      errors.push({ line: index + 1, message: 'Line is not valid JSON.' });
      return;
    }
    const problems = validateAuditEntry((parsed ?? {}) as Partial<AuditEntry>);
    if (problems.length) {
      errors.push({ line: index + 1, message: `Invalid audit entry: ${problems.join('; ')}.` });
      return;
    }
    entries.push(parsed as AuditEntry);
  });
  return { entries, errors };
}
