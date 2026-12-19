import { BrowserWindow, dialog, ipcMain, safeStorage, shell } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { TestCase } from '@orgsaathi/core';
import { ProjectService } from './services/project-service';
import { registerTestManagementIpc } from './test-management-ipc';
import { registerGitIpc } from './git-ipc';
import { registerRunnerIpc } from './runner-ipc';
import { registerStudioIpc } from './studio-ipc';
import { demoMetadataObjects } from './services/demo-metadata';
import { MetadataService, type MetadataStorage } from './services/metadata-service';
import {
  SalesforceService,
  type ConnectOptions,
  type TokenStorage,
} from './services/salesforce-service';
import {
  AdminGuardsService,
  type GuardTarget,
} from './services/admin-guards-service';
import { AuditService, defectAuditEntries } from './services/audit-service';
import { DataFactoryService } from './services/data-factory-service';
import { JiraConfigService } from './services/jira-config-service';
import type { AdminGuardsState, JiraStoredConfig } from './services/studio-service';
import { enforceRunGuards, registerWave2aIpc } from './wave2a-ipc';
import { persistSeedRefreshToken } from './services/seed-token';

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
      persistSeedRefreshToken(connection);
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

  /* Wave 2A services: audit log, admin guards, data factory, Jira.
     All project-scoped; getters resolve the open project lazily. */
  const audit = new AuditService({
    projectRoot: () => studioRef?.projectRoot() ?? null,
  });
  const guards = new AdminGuardsService({
    store: () => studioRef?.section<AdminGuardsState | null>('adminGuards') ?? null,
  });
  const dataFactory = new DataFactoryService({
    connection: () => salesforce.dataFactoryApi(),
    projectRoot: () => studioRef?.projectRoot() ?? null,
  });
  const jira = new JiraConfigService({
    store: () => studioRef?.section<JiraStoredConfig | null>('jira') ?? null,
    cipher: {
      available: () => safeStorage.isEncryptionAvailable(),
      encrypt: (plain) => safeStorage.encryptString(plain).toString('base64'),
      decrypt: (cipherText) =>
        safeStorage.decryptString(Buffer.from(cipherText, 'base64')),
    },
  });

  /** Native production-confirmation dialog (admin guards). */
  const confirmProduction = async (
    target: GuardTarget,
    action: string,
  ): Promise<boolean> => {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    const orgLabel = target.name?.trim() || target.instanceUrl || 'this org';
    const options = {
      type: 'warning' as const,
      title: 'Production org guard',
      message: `${orgLabel} is a production org.`,
      detail:
        `This project's admin guards ask before OrgSaathi will ${action} against ` +
        'production. Continue only if this is the org you intend to touch.',
      buttons: ['Cancel', 'Continue'],
      defaultId: 0,
      cancelId: 0,
    };
    const result = win
      ? await dialog.showMessageBox(win, options)
      : await dialog.showMessageBox(options);
    return result.response === 1;
  };

  const activeTarget = (): GuardTarget | null => {
    const status = salesforce.status();
    if (!status.connected) return null;
    const active = studioRef?.personas()?.list().find((persona) => persona.active);
    return {
      ...(active ? { name: active.name } : {}),
      ...(status.instanceUrl ? { instanceUrl: status.instanceUrl } : {}),
      ...(status.environment ? { environment: status.environment } : {}),
    };
  };

  const personaTarget = (personaId: string): GuardTarget => {
    const summary = studioRef?.personas()?.summary(personaId);
    if (!summary) throw new Error('That connection no longer exists.');
    return {
      name: summary.name,
      ...(summary.instanceUrl ? { instanceUrl: summary.instanceUrl } : {}),
      environment: summary.environment,
    };
  };

  const studio = registerStudioIpc({
    salesforce,
    onPersonaActivated: () => {
      metadata.autoFetch();
      const target = activeTarget();
      void audit.appendBestEffort({
        action: 'org.connected',
        detail: `Connected to ${target?.name ?? 'Salesforce org'}${target?.instanceUrl ? ` (${target.instanceUrl})` : ''}.`,
        entityType: 'member',
        entityId: target?.name ?? 'connection',
        ...(target?.instanceUrl ? { org: target.instanceUrl } : {}),
      });
    },
    onBeforePersonaActivate: async (persona) => {
      await guards.enforce(
        {
          name: persona.name,
          ...(persona.instanceUrl ? { instanceUrl: persona.instanceUrl } : {}),
          environment: persona.environment,
        },
        { action: 'connect', confirm: confirmProduction },
      );
    },
    onTestChanged: (action, detail, entityId) => {
      void audit.appendBestEffort({ action, detail, entityType: 'suite', entityId });
    },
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
    (_event, options: ConnectOptions & { name?: string; confirmProduction?: boolean }) =>
    toResult(async () => {
      requireProject();
      const connectionName = options.name?.trim() || 'Salesforce Org';
      // Production guard first: confirm before the browser opens.
      // The allowed-orgs list can only be checked after sign-in,
      // when the instance URL is known.
      await guards.enforce(
        { name: connectionName, environment: options.environment },
        {
          action: 'connect',
          ...(options.confirmProduction ? { confirmProduction: true } : {}),
          confirm: confirmProduction,
        },
      );
      const status = await salesforce.connect(options);
      try {
        await guards.enforce(
          {
            name: connectionName,
            ...(status.instanceUrl ? { instanceUrl: status.instanceUrl } : {}),
            ...(status.environment ? { environment: status.environment } : {}),
          },
          { action: 'connect', skipProdConfirm: true },
        );
      } catch (error) {
        // Not an allowed org: drop the session, save nothing.
        salesforce.disconnect();
        metadata.clear();
        throw error;
      }
      const connection = salesforce.currentConnection();
      if (connection) {
        studio.personas()?.upsert(connectionName, connection);
      }
      await audit.appendBestEffort({
        action: 'org.connected',
        detail: `Connected to ${connectionName}${status.instanceUrl ? ` (${status.instanceUrl})` : ''}.`,
        entityType: 'member',
        entityId: connectionName,
        ...(status.instanceUrl ? { org: status.instanceUrl } : {}),
      });
      // Metadata is the heart of capture: fetch it right after login,
      // in the background, with progress streamed to the renderer.
      metadata.autoFetch();
      return status;
    }),
  );
  ipcMain.handle('salesforce:status', () => toResult(() => salesforce.status()));
  // Closing the Connections panel cancels any in-flight sign-in so
  // the callback port is released for the next attempt.
  ipcMain.handle('salesforce:cancel-connect', () =>
    toResult(async () => {
      await salesforce.cancelConnect();
      return salesforce.status();
    }),
  );
  ipcMain.handle('salesforce:disconnect', () =>
    toResult(async () => {
      const target = activeTarget();
      const status = salesforce.disconnect();
      metadata.clear();
      if (target) {
        await audit.appendBestEffort({
          action: 'org.disconnected',
          detail: `Disconnected from ${target.name ?? 'Salesforce org'}${target.instanceUrl ? ` (${target.instanceUrl})` : ''}.`,
          entityType: 'member',
          entityId: target.name ?? 'connection',
          ...(target.instanceUrl ? { org: target.instanceUrl } : {}),
        });
      }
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
  ipcMain.handle('project:save', (_event, testCase: TestCase, savePath?: string) =>
    toResult(async () => {
      requireProject();
      const saved = await project.save(testCase, savePath);
      if (saved) {
        await audit.appendBestEffort({
          action: 'test.saved',
          detail: `Test saved: ${testCase.name} (${saved.path}).`,
          entityType: 'suite',
          entityId: testCase.name,
        });
      }
      return saved;
    }),
  );
  registerTestManagementIpc({
    load: () => studio.testManagementLoad(),
    save: (state) => studio.testManagementSave(state),
    onSave: (before, after) => {
      for (const entry of defectAuditEntries(before, after)) {
        void audit.appendBestEffort(entry);
      }
    },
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
  const runner = registerRunnerIpc(salesforce, {
    isProjectOpen: () => studio.isOpen(),
    projectRoot: () => studio.projectRoot(),
    beforeRun: (requests) =>
      enforceRunGuards(
        { guards, activeTarget, confirmProduction },
        requests.map((request) => request.testCase),
        {
          ...(requests.some((request) => request.confirmProduction)
            ? { confirmProduction: true }
            : {}),
        },
      ),
    onRecordFinished: async (record, kind) => {
      await audit.appendBestEffort({
        action: 'run.finished',
        detail:
          `${kind === 'run' ? 'Run' : kind === 'multi-org' ? 'Multi-org run' : `${kind} session`} ` +
          `of "${record.testName}" ${record.status}: ${record.summary.passed} passed, ` +
          `${record.summary.failed} failed, ${record.summary.skipped} skipped` +
          `${record.connection ? ` on ${record.connection}` : ''}.`,
        entityType: 'run',
        entityId: record.id,
        ...(record.instanceUrl ? { org: record.instanceUrl } : {}),
      });
    },
    sessionForTarget: async (target) => {
      if (!target.personaId) return salesforce.runnerSession();
      const personas = studio.personas();
      if (!personas) return null;
      const connection = personas.connectionFor(target.personaId);
      return salesforce.sessionForConnection(connection, (rotated) => {
        personas.updateConnection(target.personaId as string, rotated);
        // Rotation on the per-persona Runner path must also reach
        // the seed file, or the next seeded launch is dead.
        persistSeedRefreshToken(rotated);
      });
    },
  });
  registerWave2aIpc({
    isProjectOpen: () => studio.isOpen(),
    guards,
    audit,
    dataFactory,
    jira,
    runner,
    activeTarget,
    personaTarget,
    confirmProduction,
  });
  registerGitIpc({ projectRoot: () => studio.projectRoot() });
}
