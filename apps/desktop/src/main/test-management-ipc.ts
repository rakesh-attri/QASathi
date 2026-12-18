import { app, ipcMain } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * Test Management persistence: one JSON file in userData, written
 * atomically (temp file + rename). The domain shape is owned by
 * @orgsaathi/test-management in the renderer; main only stores bytes,
 * so no ESM domain code is needed in the CommonJS main process.
 */
function stateFile(): string {
  return path.join(app.getPath('userData'), 'test-management.json');
}

const EMPTY_STATE = {
  version: 1,
  plans: [],
  suites: [],
  cycles: [],
  items: [],
  defects: [],
  runs: [],
};

type IpcResult<T> = { ok: true; value: T } | { ok: false; error: string };

function toResult<T>(run: () => T): IpcResult<T> {
  try {
    return { ok: true, value: run() };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Something went wrong.' };
  }
}

export function registerTestManagementIpc(): void {
  ipcMain.handle('test-management:load', () =>
    toResult(() => {
      try {
        return JSON.parse(fs.readFileSync(stateFile(), 'utf8')) as unknown;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return EMPTY_STATE;
        throw new Error('Test Management data could not be read; the file may be corrupt.');
      }
    }),
  );
  ipcMain.handle('test-management:save', (_event, state: unknown) =>
    toResult(() => {
      const file = stateFile();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const temp = `${file}.tmp`;
      fs.writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
      fs.renameSync(temp, file);
      return { saved: true };
    }),
  );
}
