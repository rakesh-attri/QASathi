import { ipcMain } from 'electron';

/**
 * Test Management persistence: stored in the open project's
 * orgsaathi.project.json (testManagement section). The domain shape
 * is owned by @orgsaathi/test-management in the renderer; main only
 * stores the JSON value, so no ESM domain code is needed here.
 */
export interface TestManagementStore {
  load(): unknown;
  save(state: unknown): void;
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

export function registerTestManagementIpc(store: TestManagementStore): void {
  ipcMain.handle('test-management:load', () =>
    toResult(() => {
      return store.load() ?? EMPTY_STATE;
    }),
  );
  ipcMain.handle('test-management:save', (_event, state: unknown) =>
    toResult(() => {
      store.save(state);
      return { saved: true };
    }),
  );
}
