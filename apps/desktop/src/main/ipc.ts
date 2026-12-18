import { BrowserWindow, dialog, ipcMain, safeStorage, shell } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { TestCase } from '@orgsaathi/core';
import { ProjectService } from './services/project-service';
import { registerTestManagementIpc } from './test-management-ipc';
import { registerRunnerIpc } from './runner-ipc';
import { registerStudioIpc } from './studio-ipc';
import { demoMetadataObjects } from './services/demo-metadata';
import { MetadataService, type MetadataStorage } from './services/metadata-service';
import {
  SalesforceService,
  type ConnectOptions,
  type TokenStorage,
} from './services/salesforce-service';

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
 * Refresh-token persistence is project-scoped: the encrypted token is
 * stored with the connection inside the project's
 * orgsaathi.project.json (see PersonaService). The SalesforceService
 * itself therefore keeps no global sign-in — with no project open,
 * nothing is connected.
 */
function createProjectTokenStorage(): TokenStorage {
  return {
    load: () => null,
    // PersonaService persists the OS-encrypted token in the project
    // file right after connect; report safe-storage only when the OS
    // keychain encryption is actually available.
    save: () => safeStorage.isEncryptionAvailable(),
    clear: () => undefined,
  };
}

/** Metadata cache inside the open project (.orgsaathi/metadata-cache). */
function createMetadataStorage(projectRoot: () => string | null): MetadataStorage {
  const fileFor = (key: string): string | null => {
    const root = projectRoot();
    return root
      ? path.join(root, '.orgsaathi', 'metadata-cache', `${Buffer.from(key).toString('base64url')}.json`)
      : null;
  };
  return {
    load(key: string): string | null {
      const file = fileFor(key);
      if (!file) return null;
      try {
        return fs.readFileSync(file, 'utf8');
      } catch {
        return null;
      }
    },
    save(key: string, data: string): void {
      const file = fileFor(key);
      if (!file) return;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, data, { mode: 0o600 });
    },
  };
}

const TEST_CASE_FILTERS = [
  { name: 'OrgSaathi test case', extensions: ['json'] },
  { name: 'All files', extensions: ['*'] },
];

/** Registers the Salesforce and project IPC channels. Call once at startup. */
export function registerServiceIpc(deps?: { startCapture?: (url: string) => Promise<void> }): void {
  let studioRef: ReturnType<typeof registerStudioIpc> | null = null;
  const salesforce = new SalesforceService({
    openExternal: (url) => shell.openExternal(url),
    storage: createProjectTokenStorage(),
    onConnectionChanged: (connection) => {
      const personas = studioRef?.personas();
      const active = personas?.list().find((p) => p.active);
      if (personas && active) personas.upsert(active.name, connection);
      const seedFile = process.env.ORGSAATHI_SEED_REFRESH_TOKEN_FILE;
      if (seedFile) {
        try { fs.writeFileSync(seedFile, connection.refreshToken, { mode: 0o600 }); } catch { /* best effort */ }
      }
    },
  });
  const project = new ProjectService({
    showOpen: async () => {
      const result = await dialog.showOpenDialog({
        title: 'Open test case',
        properties: ['openFile'],
        filters: TEST_CASE_FILTERS,
      });
      return result.canceled ? null : (result.filePaths[0] ?? null);
    },
    showSave: async (defaultFileName) => {
      const result = await dialog.showSaveDialog({
        title: 'Save test case',
        defaultPath: defaultFileName,
        filters: TEST_CASE_FILTERS,
      });
      return result.canceled ? null : (result.filePath ?? null);
    },
  });

  const metadata = new MetadataService({
    provider: salesforce,
    storage: createMetadataStorage(() => studioRef?.projectRoot() ?? null),
    onProgress: (status) => {
      for (const win of BrowserWindow.getAllWindows()) {
        win.webContents.send('metadata:progress', status);
      }
    },
  });
  if (process.env.ORGSAATHI_DEMO_METADATA === '1') {
    metadata.seedDemo(demoMetadataObjects);
  }

  const studio = registerStudioIpc({
    salesforce,
    onPersonaActivated: () => metadata.autoFetch(),
    onProjectOpened: (personas) => {
      // Adopt the project's active connection sign-in, if saved, and
      // fetch its metadata in the background.
      const connection = personas.activeConnection();
      if (connection) {
        salesforce.adoptConnection(connection);
        metadata.autoFetch();
      }
    },
    onProjectClosed: () => {
      salesforce.disconnect();
      metadata.clear();
    },
  });
  studioRef = studio;

  const requireProject = () => {
    if (!studio.isOpen()) {
      throw new Error('Open or create a project first. Connections live inside a project.');
    }
  };

  ipcMain.handle(
    'salesforce:connect',
    (_event, options: ConnectOptions & { name?: string }) =>
    toResult(async () => {
      requireProject();
      const status = await salesforce.connect(options);
      const connection = salesforce.currentConnection();
      if (connection) {
        studio.personas()?.upsert(options.name?.trim() || 'Salesforce Org', connection);
      }
      // Metadata is the heart of capture: fetch it right after login,
      // in the background, with progress streamed to the renderer.
      metadata.autoFetch();
      return status;
    }),
  );
  ipcMain.handle('salesforce:status', () => toResult(() => salesforce.status()));
  ipcMain.handle('salesforce:disconnect', () =>
    toResult(() => {
      const status = salesforce.disconnect();
      metadata.clear();
      return status;
    }),
  );
  ipcMain.handle('metadata:status', () => toResult(() => metadata.status()));
  ipcMain.handle('metadata:get', () => toResult(() => metadata.payload()));
  ipcMain.handle('metadata:refresh', () => toResult(() => { requireProject(); return metadata.refresh(); }));
  ipcMain.handle('salesforce:describe-object', (_event, objectApiName: string) =>
    toResult(() => { requireProject(); return salesforce.describeObject(objectApiName); }),
  );
  ipcMain.handle('project:open', () => toResult(() => { requireProject(); return project.open(); }));
  ipcMain.handle('project:save', (_event, testCase: TestCase, path?: string) =>
    toResult(() => { requireProject(); return project.save(testCase, path); }),
  );
  registerTestManagementIpc({
    load: () => studio.testManagementLoad(),
    save: (state) => studio.testManagementSave(state),
  });
  ipcMain.handle('capture:open-org', (_event, targetPath?: string) =>
    toResult(async () => {
      requireProject();
      const session = await salesforce.runnerSession();
      if (!session) {
        throw new Error('No Salesforce org is connected. Open Connections and sign in before recording.');
      }
      if (!deps?.startCapture) throw new Error('Step Builder is unavailable in this build.');
      // Front-door URL bridges the OAuth session into the embedded
      // browser; it is built and consumed in the main process only.
      const safePath =
        targetPath && targetPath.startsWith('/lightning/') ? targetPath : '/lightning/page/home';
      const url = new URL(session.frontDoorUrl);
      url.searchParams.set('retURL', safePath);
      await deps.startCapture(url.toString());
      return { opened: true };
    }),
  );
  registerRunnerIpc(salesforce, {
    isProjectOpen: () => studio.isOpen(),
    projectRoot: () => studio.projectRoot(),
  });
}
