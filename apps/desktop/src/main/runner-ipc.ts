import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  RunnerService,
  resolveFfmpegPath,
  type DebugMode,
  type DebugSessionState,
  type MultiOrgTargetRequest,
  type ParallelRunOptions,
  type RunRecord,
  type RunRequest,
  type RunnerSession,
} from './services/runner-service';
import { saveFieldToPageObjectFile } from './services/page-object-service';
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
 * Runner IPC: start/start-many/abort/decide, history, HTML report
 * export, and saving a captured field to the project's page object.
 * Progress events stream to the renderer on 'runner:event'.
 * Screenshot paths in results are converted to data URLs for thumbnails
 * so the renderer never needs filesystem access.
 */
export interface RunnerIpcDeps {
  isProjectOpen: () => boolean;
  projectRoot: () => string | null;
  /**
   * Admin-guard enforcement before a normal/parallel run; throws to
   * refuse the run before any org is touched.
   */
  beforeRun?: (requests: RunRequest[]) => Promise<void>;
  /** Audit hook for every finished record (run/debug/multi-org). */
  onRecordFinished?: (
    record: RunRecord,
    kind: 'run' | DebugMode | 'multi-org',
  ) => void | Promise<void>;
  /** Session for one multi-org target persona. */
  sessionForTarget?: (target: MultiOrgTargetRequest) => Promise<RunnerSession | null>;
}

export function registerRunnerIpc(
  salesforce: SalesforceService,
  project: RunnerIpcDeps,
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
    projectRoot: () => project.projectRoot(),
    // Bundled ffmpeg (extraResources) when packaged with one,
    // ORGSAATHI_FFMPEG_PATH override, else ffmpeg on PATH.
    ffmpegPath: resolveFfmpegPath(),
    onEvent: (event) => {
      for (const win of BrowserWindow.getAllWindows()) {
        win.webContents.send('runner:event', withScreenshotData(event));
      }
    },
    onDebugState: (state: DebugSessionState) => {
      for (const win of BrowserWindow.getAllWindows()) {
        win.webContents.send('debug:state', withScreenshotData(state));
      }
    },
    ...(project.onRecordFinished ? { onRecordFinished: project.onRecordFinished } : {}),
    ...(project.sessionForTarget ? { sessionForTarget: project.sessionForTarget } : {}),
  });
  if (process.env.ORGSAATHI_DEMO_RUN === '1') {
    runner.seedDemoRun();
  }

  ipcMain.handle('runner:start', (_event, request: RunRequest) =>
    toResult(async () => {
      if (!project.isProjectOpen()) {
        throw new Error('Open or create a project first. Tests run inside a project.');
      }
      await project.beforeRun?.([request]);
      return withScreenshotData(await runner.start(request));
    }),
  );
  ipcMain.handle(
    'runner:start-many',
    (_event, requests: RunRequest[], options?: ParallelRunOptions) =>
      toResult(async () => {
        if (!project.isProjectOpen()) {
          throw new Error('Open or create a project first. Tests run inside a project.');
        }
        if (!Array.isArray(requests)) {
          throw new Error('No tests were selected to run. Choose at least one test, then run again.');
        }
        await project.beforeRun?.(requests);
        const records = await runner.startMany(requests, options ?? {});
        return records.map((record) => withScreenshotData(record));
      }),
  );
  ipcMain.handle('runner:abort', (_event, runId?: string) =>
    toResult(() => ({ aborted: runner.abort(runId) })),
  );
  ipcMain.handle(
    'runner:decide',
    (_event, decision: 'continue' | 'abort', runId?: string) =>
      toResult(() => ({ decided: runner.decide(decision, runId) })),
  );
  ipcMain.handle(
    'page-objects:save-field',
    (_event, snapshot: unknown, resolution: unknown) =>
      toResult(async () => {
        if (!project.isProjectOpen()) {
          throw new Error(
            'Open or create a project first. Page objects are saved in the project folder.',
          );
        }
        const saved = await saveFieldToPageObjectFile(
          project.projectRoot(),
          snapshot,
          resolution,
        );
        return {
          path: saved.path,
          screenName: saved.screenName,
          fieldName: saved.field.name,
          label: saved.field.label,
        };
      }),
  );
  ipcMain.handle('runner:history', () =>
    toResult(() => runner.history().map((record) => withScreenshotData(record))),
  );
  ipcMain.handle(
    'runner:export-report',
    (_event, runId: string, format?: 'html' | 'pdf') =>
      toResult(async () => {
        const record = runner.history().find((r) => r.id === runId);
        if (!record) throw new Error('That run is no longer in the history.');
        const pdf = format === 'pdf';
        const result = await dialog.showSaveDialog({
          title: pdf ? 'Export PDF report' : 'Export HTML report',
          defaultPath:
            `${record.testName.replace(/[^A-Za-z0-9]+/g, '-').toLowerCase()}-report.` +
            (pdf ? 'pdf' : 'html'),
          filters: [
            pdf
              ? { name: 'PDF report', extensions: ['pdf'] }
              : { name: 'HTML report', extensions: ['html'] },
          ],
        });
        if (result.canceled || !result.filePath) return null;
        if (pdf) fs.writeFileSync(result.filePath, await runner.reportPdf(record));
        else fs.writeFileSync(result.filePath, runner.reportHtml(record));
        return { path: result.filePath };
      }),
  );
  return runner;
}

/** Convert screenshot paths to data URLs and video paths to file URLs for the renderer. */
export function withScreenshotData<T>(value: T): T {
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
