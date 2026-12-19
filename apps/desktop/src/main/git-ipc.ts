import { ipcMain } from 'electron';
import { GitService } from './services/git-service';

type IpcResult<T> = { ok: true; value: T } | { ok: false; error: string };

function toResult<T>(run: () => Promise<T> | T): Promise<IpcResult<T>> {
  return Promise.resolve()
    .then(run)
    .then((value) => ({ ok: true as const, value }))
    .catch((error: unknown) => ({
      ok: false as const,
      error: error instanceof Error ? error.message : 'Something went wrong.',
    }));
}

/** Git sharing channels for the open project. Call once at startup. */
export function registerGitIpc(deps: { projectRoot: () => string | null }): GitService {
  const git = new GitService(deps);
  ipcMain.handle('git:status', () => toResult(() => git.status()));
  ipcMain.handle('git:init', () => toResult(() => git.init()));
  ipcMain.handle('git:commit', (_event, message: string) =>
    toResult(() => git.commit(typeof message === 'string' ? message : '')),
  );
  ipcMain.handle('git:log', (_event, limit: number) =>
    toResult(() => git.log(typeof limit === 'number' ? limit : 10)),
  );
  ipcMain.handle('git:pull', () => toResult(() => git.pull()));
  ipcMain.handle('git:push', () => toResult(() => git.push()));
  ipcMain.handle('git:add-remote', (_event, url: string) =>
    toResult(() => git.addRemote(typeof url === 'string' ? url : '')),
  );
  return git;
}
