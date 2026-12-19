import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { parseState } from './store.js';
import { emptyState, type TestManagementState, type TestManagementStore } from './types.js';

export * from './index.js';
export * from './git-project.js';
export * from './audit-jsonl.js';

/**
 * JSON file store. Writes are atomic (temp file + rename) so a crash
 * mid-save cannot corrupt the previous state. A missing file loads as
 * an empty state; a corrupt file throws instead of silently wiping data.
 */
export class JsonFileStore implements TestManagementStore {
  constructor(private readonly filePath: string) {}

  async load(): Promise<TestManagementState> {
    let raw: string;
    try {
      raw = await readFile(this.filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyState();
      throw error;
    }
    return parseState(JSON.parse(raw) as unknown);
  }

  async save(state: TestManagementState): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    const temp = `${this.filePath}.tmp`;
    await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
    await rename(temp, this.filePath);
  }
}
