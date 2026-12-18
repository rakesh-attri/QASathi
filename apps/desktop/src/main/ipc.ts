import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } from 'electron';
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
  type StoredConnection,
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
 * Refresh-token persistence backed by Electron safeStorage (OS keychain
 * encryption). When encryption is unavailable we refuse to write
 * anything: save() returns false and the service keeps the token in
 * memory only. Plaintext tokens never touch disk.
 */
function createSafeTokenStorage(): TokenStorage {
  const file = path.join(app.getPath('userData'), 'salesforce-connection.json');
  return {
    load(): StoredConnection | null {
      try {
        if (!safeStorage.isEncryptionAvailable()) return null;
        const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as {
          clientId?: string;
          environment?: StoredConnection['environment'];
          instanceUrl?: string;
          encryptedRefreshToken?: string;
        };
        if (!raw.clientId || !raw.environment || !raw.instanceUrl || !raw.encryptedRefreshToken) {
          return null;
        }
        const refreshToken = safeStorage.decryptString(
          Buffer.from(raw.encryptedRefreshToken, 'base64'),
        );
        return {
          clientId: raw.clientId,
          environment: raw.environment,
          instanceUrl: raw.instanceUrl,
          refreshToken,
        };
      } catch {
        return null;
      }
    },
    save(connection: StoredConnection): boolean {
      if (!safeStorage.isEncryptionAvailable()) return false;
      const encrypted = safeStorage.encryptString(connection.refreshToken);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(
        file,
        JSON.stringify(
          {
            clientId: connection.clientId,
            environment: connection.environment,
            instanceUrl: connection.instanceUrl,
            encryptedRefreshToken: encrypted.toString('base64'),
          },
          null,
          2,
        ),
        { mode: 0o600 },
      );
      return true;
    },
    clear(): void {
      fs.rmSync(file, { force: true });
    },
  };
}

/** Metadata cache JSON files in userData, one per org + API version key. */
function createMetadataStorage(): MetadataStorage {
  const dir = path.join(app.getPath('userData'), 'metadata-cache');
  const fileFor = (key: string) =>
    path.join(dir, `${Buffer.from(key).toString('base64url')}.json`);
  return {
    load(key: string): string | null {
      try {
        return fs.readFileSync(fileFor(key), 'utf8');
      } catch {
        return null;
      }
    },
    save(key: string, data: string): void {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(fileFor(key), data, { mode: 0o600 });
    },
  };
}

const TEST_CASE_FILTERS = [
  { name: 'OrgSaathi test case', extensions: ['json'] },
  { name: 'All files', extensions: ['*'] },
];

/** Registers the Salesforce and project IPC channels. Call once at startup. */
export function registerServiceIpc(): void {
  const salesforce = new SalesforceService({
    openExternal: (url) => shell.openExternal(url),
    storage: createSafeTokenStorage(),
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
    storage: createMetadataStorage(),
    onProgress: (status) => {
      for (const win of BrowserWindow.getAllWindows()) {
        win.webContents.send('metadata:progress', status);
      }
    },
  });
  if (process.env.ORGSAATHI_DEMO_METADATA === '1') {
    metadata.seedDemo(demoMetadataObjects);
  } else if (salesforce.status().connected) {
    // Stored sign-in from a previous run: show cached metadata at once
    // and re-fetch in the background when it is stale.
    metadata.autoFetch();
  }

  const studio = registerStudioIpc({
    salesforce,
    onPersonaActivated: () => metadata.autoFetch(),
  });

  ipcMain.handle(
    'salesforce:connect',
    (_event, options: ConnectOptions & { name?: string }) =>
    toResult(async () => {
      const status = await salesforce.connect(options);
      const connection = salesforce.currentConnection();
      if (connection) {
        studio.personas.upsert(options.name?.trim() || 'Salesforce Org', connection);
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
  ipcMain.handle('metadata:refresh', () => toResult(() => metadata.refresh()));
  ipcMain.handle('salesforce:describe-object', (_event, objectApiName: string) =>
    toResult(() => salesforce.describeObject(objectApiName)),
  );
  ipcMain.handle('project:open', () => toResult(() => project.open()));
  ipcMain.handle('project:save', (_event, testCase: TestCase, path?: string) =>
    toResult(() => project.save(testCase, path)),
  );
  registerTestManagementIpc();
  registerRunnerIpc(salesforce);
}
