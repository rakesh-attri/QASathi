import { appendFile, mkdir, readFile } from 'node:fs/promises';
import * as path from 'node:path';
import {
  auditEntriesToJsonl,
  parseAuditJsonl,
  queryAuditLog,
  validateAuditEntry,
  type AuditQuery,
} from './team.js';
import type { AuditEntry } from './types.js';

/**
 * Append-only audit log file (JSONL). Entries are only ever appended
 * — there is deliberately no update or delete method — so the file
 * can be committed to the shared project repository and merged by
 * union. Corrupt lines fail loudly with their line number instead of
 * being silently skipped, because a gap in an audit log matters.
 */
export class AuditJsonlLog {
  constructor(private readonly filePath: string) {}

  get path(): string {
    return this.filePath;
  }

  /** Append one or more entries. Invalid entries are rejected whole. */
  async append(entries: AuditEntry | readonly AuditEntry[]): Promise<void> {
    const list = Array.isArray(entries) ? entries : [entries as AuditEntry];
    for (const entry of list) {
      const problems = validateAuditEntry(entry);
      if (problems.length) {
        throw new Error(`Refusing to append an invalid audit entry: ${problems.join('; ')}.`);
      }
    }
    if (list.length === 0) return;
    await mkdir(path.dirname(this.filePath), { recursive: true });
    await appendFile(this.filePath, auditEntriesToJsonl(list), 'utf8');
  }

  /** All entries, oldest first. A missing file reads as empty. */
  async readAll(): Promise<AuditEntry[]> {
    let raw: string;
    try {
      raw = await readFile(this.filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    const { entries, errors } = parseAuditJsonl(raw);
    if (errors.length) {
      const first = errors[0]!;
      throw new Error(
        `Audit log ${this.filePath} is corrupt at line ${first.line}: ${first.message} ` +
          `(${errors.length} bad line(s) total). Fix or restore the file; entries were not guessed.`,
      );
    }
    return entries;
  }

  /** Filtered query over the file, oldest first. */
  async query(query: AuditQuery = {}): Promise<AuditEntry[]> {
    return queryAuditLog(await this.readAll(), query);
  }
}
