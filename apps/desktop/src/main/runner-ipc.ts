import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { RunnerService, type RunRecord, type RunRequest } from './services/runner-service';
import type { SalesforceService } from './services/salesforce-service';

export type IpcResult<T> = { ok: true; value: T } | { ok: false; error: string };

function toResult<T>(run: () => Promise<T> | T): Promise<IpcResult<T>> {
  return Promise.resolve()
    .then(run)
    .then((value) => ({ ok: true as const, value }))
    .catch((error: unknown) => ({
      ok: false as const,
      error: error instanceof Error ? error.message : 'Something went wrong.',
    }));
}

/**
 * Runner IPC: start/abort/decide, history, HTML report export.
 * Progress events stream to the renderer on 'runner:event'.
 * Screenshot paths in results are converted to data URLs for thumbnails
 * so the renderer never needs filesystem access.
 */
export function registerRunnerIpc(
  salesforce: SalesforceService,
  project: { isProjectOpen: () => boolean; projectRoot: () => string | null },
): RunnerService {
  const runsDir = () => {
    const root = project.projectRoot();
    return root
      ? path.join(root, '.orgsaathi', 'runs')
      : path.join(app.getPath('userData'), 'runs');
  };
  const runner = new RunnerService({
    session: () => salesforce.runnerSession(),
    runsDir,
    onEvent: (event) => {
      for (const win of BrowserWindow.getAllWindows()) {
        win.webContents.send('runner:event', withScreenshotData(event));
      }
    },
  });
  if (process.env.ORGSAATHI_DEMO_RUN === '1') {
    runner.seedDemoRun();
  }

  ipcMain.handle('runner:start', (_event, request: RunRequest) =>
    toResult(async () => {
      if (!project.isProjectOpen()) {
        throw new Error('Open or create a project first. Tests run inside a project.');
      }
      return withScreenshotData(await runner.start(request));
    }),
  );
  ipcMain.handle('runner:abort', () => toResult(() => ({ aborted: runner.abort() })));
  ipcMain.handle('runner:decide', (_event, decision: 'continue' | 'abort') =>
    toResult(() => ({ decided: runner.decide(decision) })),
  );
  ipcMain.handle('runner:history', () =>
    toResult(() => runner.history().map((record) => withScreenshotData(record))),
  );
  ipcMain.handle('runner:export-report', (_event, runId: string) =>
    toResult(async () => {
      const record = runner.history().find((r) => r.id === runId);
      if (!record) throw new Error('That run is no longer in the history.');
      const result = await dialog.showSaveDialog({
        title: 'Export HTML report',
        defaultPath: `${record.testName.replace(/[^A-Za-z0-9]+/g, '-').toLowerCase()}-report.html`,
        filters: [{ name: 'HTML report', extensions: ['html'] }],
      });
      if (result.canceled || !result.filePath) return null;
      fs.writeFileSync(result.filePath, runner.reportHtml(record));
      return { path: result.filePath };
    }),
  );
  return runner;
}

function withScreenshotData<T>(value: T): T {
  const clone = JSON.parse(JSON.stringify(value)) as unknown;
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(visit);
    } else if (node && typeof node === 'object') {
      const record = node as Record<string, unknown>;
      if (typeof record.videoPath === 'string' && record.videoPath) {
        // Player source for Executions; the file itself stays on disk.
        record.videoFileUrl = pathToFileURL(record.videoPath).toString();
      }
      if (typeof record.screenshot === 'string' && record.screenshot) {
        try {
          const data = fs.readFileSync(record.screenshot);
          record.screenshotDataUrl = `data:image/png;base64,${data.toString('base64')}`;
        } catch {
          // Screenshot file gone; thumbnail simply will not render.
        }
      }
      Object.values(record).forEach(visit);
    }
  };
  visit(clone);
  return clone as T;
}

export type { RunRecord };
