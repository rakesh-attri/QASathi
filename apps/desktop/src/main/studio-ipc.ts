import { app, dialog, ipcMain, safeStorage } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { SalesforceService } from './services/salesforce-service';
import {
  PersonaService,
  ProfilesService,
  ProjectStore,
  ProjectTreeService,
  RecentProjectsService,
  SettingsService,
  type AppSettings,
  type EnvironmentProfile,
  type JsonStore,
  type PersonaSummary,
  type RecentProject,
} from './services/studio-service';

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

export interface WorkspaceState {
  open: { name: string; path: string } | null;
  recents: RecentProject[];
  /** Default parent folder suggested for new projects. */
  defaultProjectsDir: string;
}

interface ProjectContext {
  store: ProjectStore;
  settings: SettingsService;
  profiles: ProfilesService;
  personas: PersonaService;
  tree: ProjectTreeService;
}

export interface StudioServices {
  isOpen(): boolean;
  projectRoot(): string | null;
  personas(): PersonaService | null;
  testManagementLoad(): unknown;
  testManagementSave(state: unknown): void;
  /** Project-file section store, or null when no project is open. */
  section<T>(key: 'adminGuards' | 'jira'): JsonStore<T> | null;
}

const NO_PROJECT = 'Open or create a project first.';

/**
 * Project-first Studio IPC.
 *
 * The app opens on the Projects home with no project open: Studio,
 * Connections, Step Builder and Run stay unavailable until a project
 * is created or opened. All project metadata — name, settings,
 * Environment Profiles and connections — lives in the project
 * folder's orgsaathi.project.json, never in global userData. Only
 * the recent-projects registry (paths) is app-level.
 */
export function registerStudioIpc(deps: {
  salesforce: SalesforceService;
  onPersonaActivated: () => void;
  onProjectOpened: (personas: PersonaService) => void;
  onProjectClosed: () => void;
  /**
   * Admin-guard check before a persona becomes the active connection;
   * throw to refuse the switch. Receives the persona summary.
   */
  onBeforePersonaActivate?: (persona: PersonaSummary) => Promise<void>;
  /** Audit hook for test file changes (create/rename/duplicate/remove). */
  onTestChanged?: (action: string, detail: string, entityId: string) => void;
}): StudioServices {
  const userData = app.getPath('userData');
  const demo = Object.entries(process.env).some(
    ([key, value]) => value === '1' && (key.startsWith('ORGSAATHI_DEMO') || key === 'ORGSAATHI_CAPTURE_DEMO'),
  );
  const recents = new RecentProjectsService(path.join(userData, 'recent-projects.json'));
  const defaultProjectsDir = path.join(userData, 'projects');
  let context: ProjectContext | null = null;

  const cipher = {
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (plain: string) => safeStorage.encryptString(plain).toString('base64'),
    decrypt: (cipherText: string) =>
      safeStorage.decryptString(Buffer.from(cipherText, 'base64')),
  };

  const state = (): WorkspaceState => ({
    open: context ? { name: context.store.name, path: context.store.root } : null,
    recents: recents.list(),
    defaultProjectsDir,
  });

  const openStore = (store: ProjectStore): WorkspaceState => {
    const personas = new PersonaService(store.section('connections'), cipher);
    context = {
      store,
      settings: new SettingsService(store.section('settings')),
      profiles: new ProfilesService(store.section('profiles')),
      personas,
      tree: new ProjectTreeService(store.root),
    };
    recents.touch(store.name, store.root);
    seedConnectionFromEnv(personas);
    deps.onProjectOpened(personas);
    return state();
  };

  const requireContext = (): ProjectContext => {
    if (!context) throw new Error(NO_PROJECT);
    return context;
  };

  // Demo screenshots and explicit dev project dirs open a project at
  // startup; a normal launch stays on the Projects home.
  if (demo) {
    const folder = path.join(userData, 'demo-studio', 'project');
    const store = ProjectStore.exists(folder)
      ? ProjectStore.open(folder)
      : ProjectStore.create(folder, 'Demo Project');
    seedDemoConnections(store);
    openStore(store);
    seedDemo(context!);
  } else if (process.env.ORGSAATHI_PROJECT_DIR) {
    const folder = process.env.ORGSAATHI_PROJECT_DIR;
    const store = ProjectStore.exists(folder)
      ? ProjectStore.open(folder)
      : ProjectStore.create(folder, path.basename(folder) || 'Untitled Project');
    openStore(store);
  }

  ipcMain.handle('workspace:state', () => toResult(() => state()));

  ipcMain.handle(
    'workspace:create',
    (_event, options: { name: string; folder?: string }) =>
      toResult(() => {
        const name = options.name?.trim();
        if (!name) throw new Error('Give the project a name first.');
        let folder = options.folder?.trim();
        if (!folder) {
          const slug =
            name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') ||
            'untitled-project';
          folder = path.join(defaultProjectsDir, slug);
          let suffix = 2;
          while (ProjectStore.exists(folder)) {
            folder = path.join(defaultProjectsDir, `${slug}-${suffix}`);
            suffix += 1;
          }
        }
        return openStore(ProjectStore.create(folder, name));
      }),
  );

  ipcMain.handle('workspace:open', (_event, folder?: string) =>
    toResult(async () => {
      let target = folder?.trim();
      if (!target) {
        const result = await dialog.showOpenDialog({
          title: 'Open OrgSaathi project',
          properties: ['openDirectory'],
        });
        if (result.canceled || !result.filePaths[0]) return state();
        target = result.filePaths[0];
      }
      return openStore(ProjectStore.open(target));
    }),
  );

  ipcMain.handle('workspace:close', () =>
    toResult(() => {
      context = null;
      deps.onProjectClosed();
      return state();
    }),
  );

  ipcMain.handle('workspace:rename', (_event, name: string) =>
    toResult(() => {
      const ctx = requireContext();
      ctx.store.rename(name);
      recents.touch(ctx.store.name, ctx.store.root);
      return state();
    }),
  );

  ipcMain.handle('workspace:remove-recent', (_event, projectPath: string) =>
    toResult(() => {
      recents.remove(projectPath);
      return state();
    }),
  );

  ipcMain.handle('workspace:pick-folder', () =>
    toResult(async () => {
      const result = await dialog.showOpenDialog({
        title: 'Choose project folder',
        properties: ['openDirectory', 'createDirectory'],
      });
      return result.canceled ? null : (result.filePaths[0] ?? null);
    }),
  );

  ipcMain.handle('settings:get', () => toResult(() => requireContext().settings.get()));
  ipcMain.handle('settings:update', (_event, patch: Partial<AppSettings>) =>
    toResult(() => requireContext().settings.update(patch)),
  );

  ipcMain.handle('profiles:list', () => toResult(() => requireContext().profiles.list()));
  ipcMain.handle('profiles:save', (_event, profile: EnvironmentProfile) =>
    toResult(() => requireContext().profiles.save(profile)),
  );
  ipcMain.handle('profiles:remove', (_event, id: string) =>
    toResult(() => requireContext().profiles.remove(id)),
  );
  ipcMain.handle('profiles:set-active', (_event, id: string) =>
    toResult(() => requireContext().profiles.setActive(id)),
  );

  ipcMain.handle('personas:list', () => toResult(() => requireContext().personas.list()));
  ipcMain.handle('personas:activate', (_event, id: string) =>
    toResult(async () => {
      const ctx = requireContext();
      const summary = ctx.personas.summary(id);
      if (!summary) throw new Error('That connection no longer exists.');
      await deps.onBeforePersonaActivate?.(summary);
      const connection = ctx.personas.activate(id);
      const status = deps.salesforce.adoptConnection(connection);
      deps.onPersonaActivated();
      return { personas: ctx.personas.list(), status };
    }),
  );
  ipcMain.handle('personas:remove', (_event, id: string) =>
    toResult(() => requireContext().personas.remove(id)),
  );

  ipcMain.handle('tree:list', () =>
    toResult(() => {
      const ctx = requireContext();
      return { root: ctx.tree.root, nodes: ctx.tree.list() };
    }),
  );
  ipcMain.handle('tree:read', (_event, rel: string) =>
    toResult(() => requireContext().tree.read(rel)),
  );
  ipcMain.handle(
    'tree:create-test',
    (_event, folderRel: string, name: string, connection: string, salesforceApp?: string) =>
      toResult(() => {
        const nodes = requireContext().tree.createTest(folderRel, name, connection, salesforceApp ?? '');
        deps.onTestChanged?.(
          'test.created',
          `Test created: ${name}${folderRel ? ` in ${folderRel}` : ''}.`,
          name,
        );
        return nodes;
      }),
  );
  ipcMain.handle('tree:create-folder', (_event, parentRel: string, name: string) =>
    toResult(() => requireContext().tree.createFolder(parentRel, name)),
  );
  ipcMain.handle('tree:rename', (_event, rel: string, newName: string) =>
    toResult(() => {
      const nodes = requireContext().tree.rename(rel, newName);
      deps.onTestChanged?.('test.renamed', `Test renamed: ${rel} to ${newName}.`, rel);
      return nodes;
    }),
  );
  ipcMain.handle('tree:duplicate', (_event, rel: string) =>
    toResult(() => {
      const nodes = requireContext().tree.duplicate(rel);
      deps.onTestChanged?.('test.duplicated', `Test duplicated: ${rel}.`, rel);
      return nodes;
    }),
  );
  ipcMain.handle('tree:remove', (_event, rel: string) =>
    toResult(() => {
      const nodes = requireContext().tree.remove(rel);
      deps.onTestChanged?.('test.removed', `Test removed: ${rel}.`, rel);
      return nodes;
    }),
  );

  return {
    isOpen: () => context !== null,
    projectRoot: () => context?.store.root ?? null,
    personas: () => context?.personas ?? null,
    testManagementLoad: () => {
      const ctx = requireContext();
      return ctx.store.section<unknown>('testManagement').read(null);
    },
    testManagementSave: (tmState: unknown) => {
      const ctx = requireContext();
      ctx.store.section<unknown>('testManagement').write(tmState);
    },
    section: <T,>(key: 'adminGuards' | 'jira'): JsonStore<T> | null =>
      context ? context.store.section<T>(key) : null,
  };
}

/** Demo seed for screenshots: realistic tree, profiles, personas, settings. */
function seedDemo(ctx: ProjectContext): void {
  const { tree, profiles, settings, store } = ctx;
  if (store.name === 'Demo Project') store.rename('Sales Regression Suite');
  if (tree.list().length === 0) {
    tree.createFolder('', 'Sales');
    tree.createFolder('', 'Service');
    tree.createTest('Sales', 'Create and Convert Lead', 'DemoEnv');
    tree.createTest('Sales', 'Opportunity Stage Path', 'DemoEnv');
    tree.createTest('Service', 'Case Escalation Rules', 'QA Org');
  }
  if (profiles.list().profiles.length === 0) {
    profiles.save({
      id: 'profile-sandbox',
      name: 'Sandbox',
      connection: 'DemoEnv',
      variables: { TestCompany: 'Acme' },
    });
    profiles.setActive('profile-sandbox');
    profiles.save({
      id: 'profile-qa',
      name: 'QA Sandbox',
      connection: 'QA Org',
      variables: { TestCompany: 'Acme QA', LeadStatus: 'New' },
    });
    profiles.save({
      id: 'profile-prod-readonly',
      name: 'Production (read-only checks)',
      connection: 'Prod Org',
      variables: { TestCompany: 'Acme' },
    });
  }
  settings.update({ density: 'comfortable' });
}

/** Demo personas carry no real tokens; activation asks to connect first. */
function seedDemoConnections(store: ProjectStore): void {
  const section = store.section<{ personas: unknown[]; activeId: string }>('connections');
  const current = section.read({ personas: [], activeId: '' });
  if (current.personas.length > 0) return;
  section.write({
    personas: [
      { id: 'persona-demo', name: 'DemoEnv', environment: 'sandbox', clientId: 'demo-client', instanceUrl: 'https://demo.my.salesforce.com' },
      { id: 'persona-qa', name: 'QA Org', environment: 'sandbox', clientId: 'demo-client', instanceUrl: 'https://qa.my.salesforce.com' },
      { id: 'persona-sales', name: 'Sales User', environment: 'production', clientId: 'demo-client', instanceUrl: 'https://sales.my.salesforce.com' },
    ],
    activeId: 'persona-demo',
  });
}

/**
 * Headless/CI seeding: when ORGSAATHI_SEED_REFRESH_TOKEN_FILE points
 * at a file containing a refresh token (with ORGSAATHI_SEED_CLIENT_ID
 * and ORGSAATHI_SEED_INSTANCE_URL), record it as the project's active
 * connection through the normal PersonaService path (OS-encrypted
 * when safeStorage is available, memory-only otherwise). The token
 * is never logged. Normal launches without these vars are unaffected.
 */
function seedConnectionFromEnv(personas: PersonaService): void {
  const tokenFile = process.env.ORGSAATHI_SEED_REFRESH_TOKEN_FILE;
  const clientId = process.env.ORGSAATHI_SEED_CLIENT_ID;
  const instanceUrl = process.env.ORGSAATHI_SEED_INSTANCE_URL;
  if (!tokenFile || !clientId || !instanceUrl) return;
  try {
    const refreshToken = fs.readFileSync(tokenFile, 'utf8').trim();
    if (!refreshToken) return;
    personas.upsert(process.env.ORGSAATHI_SEED_CONNECTION_NAME?.trim() || 'Seeded Org', {
      clientId,
      environment: process.env.ORGSAATHI_SEED_ENVIRONMENT === 'sandbox' ? 'sandbox' : 'production',
      instanceUrl,
      refreshToken,
    });
  } catch {
    // Seeding is best-effort for headless runs; the UI connect flow
    // remains the normal path and reports its own errors.
  }
}
