import { app, ipcMain, safeStorage } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { SalesforceService } from './services/salesforce-service';
import {
  PersonaService,
  ProfilesService,
  ProjectTreeService,
  SettingsService,
  type AppSettings,
  type EnvironmentProfile,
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

export interface StudioServices {
  settings: SettingsService;
  profiles: ProfilesService;
  personas: PersonaService;
  tree: ProjectTreeService;
}

/**
 * Studio IPC (P1 completion): settings, Environment Profiles,
 * connection personas, and the project test tree.
 * `onPersonaActivated` lets the caller refresh metadata after a switch.
 */
export function registerStudioIpc(deps: {
  salesforce: SalesforceService;
  onPersonaActivated: () => void;
}): StudioServices {
  const userData = app.getPath('userData');
  const demo = process.env.ORGSAATHI_DEMO_STUDIO === '1';
  const base = demo ? path.join(userData, 'demo-studio') : userData;
  if (demo) seedDemoPersonasFile(path.join(base, 'personas.json'));
  const settings = new SettingsService(path.join(base, 'settings.json'));
  const profiles = new ProfilesService(path.join(base, 'environment-profiles.json'));
  const personas = new PersonaService(path.join(base, 'personas.json'), {
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (plain) => safeStorage.encryptString(plain).toString('base64'),
    decrypt: (cipher) => safeStorage.decryptString(Buffer.from(cipher, 'base64')),
  });
  const tree = new ProjectTreeService(
    process.env.ORGSAATHI_PROJECT_DIR ?? path.join(base, 'project'),
  );
  if (demo) seedDemo(tree, profiles, settings);

  ipcMain.handle('settings:get', () => toResult(() => settings.get()));
  ipcMain.handle('settings:update', (_event, patch: Partial<AppSettings>) =>
    toResult(() => settings.update(patch)),
  );

  ipcMain.handle('profiles:list', () => toResult(() => profiles.list()));
  ipcMain.handle('profiles:save', (_event, profile: EnvironmentProfile) =>
    toResult(() => profiles.save(profile)),
  );
  ipcMain.handle('profiles:remove', (_event, id: string) =>
    toResult(() => profiles.remove(id)),
  );
  ipcMain.handle('profiles:set-active', (_event, id: string) =>
    toResult(() => profiles.setActive(id)),
  );

  ipcMain.handle('personas:list', () => toResult(() => personas.list()));
  ipcMain.handle('personas:activate', (_event, id: string) =>
    toResult(() => {
      const connection = personas.activate(id);
      const status = deps.salesforce.adoptConnection(connection);
      deps.onPersonaActivated();
      return { personas: personas.list(), status };
    }),
  );
  ipcMain.handle('personas:remove', (_event, id: string) =>
    toResult(() => personas.remove(id)),
  );

  ipcMain.handle('tree:list', () => toResult(() => ({ root: tree.root, nodes: tree.list() })));
  ipcMain.handle('tree:read', (_event, rel: string) => toResult(() => tree.read(rel)));
  ipcMain.handle(
    'tree:create-test',
    (_event, folderRel: string, name: string, connection: string) =>
      toResult(() => tree.createTest(folderRel, name, connection)),
  );
  ipcMain.handle('tree:create-folder', (_event, parentRel: string, name: string) =>
    toResult(() => tree.createFolder(parentRel, name)),
  );
  ipcMain.handle('tree:rename', (_event, rel: string, newName: string) =>
    toResult(() => tree.rename(rel, newName)),
  );
  ipcMain.handle('tree:duplicate', (_event, rel: string) =>
    toResult(() => tree.duplicate(rel)),
  );
  ipcMain.handle('tree:remove', (_event, rel: string) => toResult(() => tree.remove(rel)));

  return { settings, profiles, personas, tree };
}

/** Demo seed for screenshots: realistic tree, profiles, personas, settings. */
function seedDemo(
  tree: ProjectTreeService,
  profiles: ProfilesService,
  settings: SettingsService,
): void {
  if (tree.list().length === 0) {
    tree.createFolder('', 'Sales');
    tree.createFolder('', 'Service');
    tree.createTest('Sales', 'Create and Convert Lead', 'DemoEnv');
    tree.createTest('Sales', 'Opportunity Stage Path', 'DemoEnv');
    tree.createTest('Service', 'Case Escalation Rules', 'QA Org');
  }
  if (profiles.list().profiles.length <= 1) {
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
function seedDemoPersonasFile(file: string): void {
  if (fs.existsSync(file)) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    JSON.stringify(
      {
        personas: [
          { id: 'persona-demo', name: 'DemoEnv', environment: 'sandbox', clientId: 'demo-client', instanceUrl: 'https://demo.my.salesforce.com' },
          { id: 'persona-qa', name: 'QA Org', environment: 'sandbox', clientId: 'demo-client', instanceUrl: 'https://qa.my.salesforce.com' },
          { id: 'persona-sales', name: 'Sales User', environment: 'production', clientId: 'demo-client', instanceUrl: 'https://sales.my.salesforce.com' },
        ],
        activeId: 'persona-demo',
      },
      null,
      2,
    ),
  );
}
