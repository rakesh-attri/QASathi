import * as fs from 'node:fs';
import * as path from 'node:path';
import { validateTestCase, type TestCase } from '@orgsaathi/core';
import type { StoredConnection } from './salesforce-service';

/**
 * Studio completion services (P1): project test tree on disk, app
 * settings, Environment Profiles, and connection personas.
 *
 * Everything persists as JSON inside the project folder: project
 * metadata (name, settings, Environment Profiles, connections) lives
 * in orgsaathi.project.json, tests are *.testcase.json files so they
 * stay diff-friendly in git. Persona refresh tokens are stored
 * only through the injected cipher (Electron safeStorage in the app);
 * when encryption is unavailable the token is kept in memory only and
 * the persona is marked accordingly. Tokens never reach the renderer.
 */

export interface AppSettings {
  density: 'comfortable' | 'compact';
  defaultEnvironment: 'production' | 'sandbox';
  defaultConnectionName: string;
  runner: {
    pauseOnError: boolean;
    screenshotOnFailure: boolean;
    recordVideo: boolean;
    /** Screenshot after every UI step, not only on failure. */
    screenshotEveryStep: boolean;
    /** Tests run at once in Run all / Run selected (1-8). */
    concurrency: number;
    /** Extra attempts for a failed test (0-5); a later pass is flaky. */
    retryCount: number;
  };
}

export const DEFAULT_SETTINGS: AppSettings = {
  density: 'comfortable',
  defaultEnvironment: 'sandbox',
  defaultConnectionName: '',
  runner: {
    pauseOnError: true,
    screenshotOnFailure: true,
    recordVideo: true,
    screenshotEveryStep: false,
    concurrency: 2,
    retryCount: 0,
  },
};

export interface EnvironmentProfile {
  id: string;
  name: string;
  /** Persona / connection name this profile runs against. */
  connection: string;
  variables: Record<string, string>;
}

export interface PersonaSummary {
  id: string;
  name: string;
  environment: 'production' | 'sandbox';
  instanceUrl?: string;
  active: boolean;
  tokenStored: 'safe-storage' | 'memory-only' | 'none';
}

interface PersonaRecord {
  id: string;
  name: string;
  environment: 'production' | 'sandbox';
  clientId: string;
  instanceUrl?: string;
  encryptedRefreshToken?: string;
}

export interface TokenCipher {
  available(): boolean;
  encrypt(plain: string): string;
  decrypt(cipher: string): string;
}

export interface ProjectTreeNode {
  /** Path relative to the project root, '' for root-level entries' parent. */
  path: string;
  label: string;
  kind: 'folder' | 'test';
  badge?: string;
  invalid?: boolean;
  children?: ProjectTreeNode[];
}

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** Minimal JSON persistence adapter so services can live in a file or a project-file section. */
export interface JsonStore<T> {
  read(fallback: T): T;
  write(value: T): void;
}

export function fileStore<T>(file: string): JsonStore<T> {
  return {
    read: (fallback) => readJson<T>(file, fallback),
    write: (value) => writeJson(file, value),
  };
}

function asStore<T>(store: string | JsonStore<T>): JsonStore<T> {
  return typeof store === 'string' ? fileStore<T>(store) : store;
}

function slug(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'test-case'
  );
}

function requireName(name: string, what: string): string {
  const trimmed = name.trim();
  if (!trimmed) throw new Error(`Give the ${what} a name first.`);
  if (/[\\/:*?"<>|]/.test(trimmed)) {
    throw new Error(`The ${what} name cannot contain \ / : * ? " < > | characters.`);
  }
  return trimmed;
}

/* ---------------- Settings ---------------- */

export class SettingsService {
  readonly #store: JsonStore<Partial<AppSettings>>;
  #settings: AppSettings;

  constructor(store: string | JsonStore<Partial<AppSettings>>) {
    this.#store = asStore(store);
    this.#settings = mergeSettings(this.#store.read({}));
  }

  get(): AppSettings {
    return structuredClone(this.#settings);
  }

  update(patch: Partial<AppSettings>): AppSettings {
    validateRunnerSettings(patch.runner);
    this.#settings = mergeSettings({ ...this.#settings, ...patch, runner: { ...this.#settings.runner, ...(patch.runner ?? {}) } });
    this.#store.write(this.#settings);
    return this.get();
  }
}

function validConcurrency(value: unknown): boolean {
  return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 8;
}

function validRetryCount(value: unknown): boolean {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 5;
}

/** Reject out-of-range runner settings with a plain-language error. */
function validateRunnerSettings(runner: Partial<AppSettings['runner']> | undefined): void {
  if (!runner) return;
  if (runner.concurrency !== undefined && !validConcurrency(runner.concurrency)) {
    throw new Error(
      `Concurrency must be a whole number between 1 and 8 (got ${runner.concurrency}). ` +
        'Higher values open many browser windows against the same org.',
    );
  }
  if (runner.retryCount !== undefined && !validRetryCount(runner.retryCount)) {
    throw new Error(
      `Retry count must be a whole number between 0 and 5 (got ${runner.retryCount}).`,
    );
  }
}

function mergeSettings(raw: Partial<AppSettings>): AppSettings {
  return {
    density: raw.density === 'compact' ? 'compact' : 'comfortable',
    defaultEnvironment: raw.defaultEnvironment === 'production' ? 'production' : 'sandbox',
    defaultConnectionName:
      typeof raw.defaultConnectionName === 'string'
        ? raw.defaultConnectionName.trim()
        : DEFAULT_SETTINGS.defaultConnectionName,
    runner: {
      pauseOnError: raw.runner?.pauseOnError !== false,
      screenshotOnFailure: raw.runner?.screenshotOnFailure !== false,
      recordVideo: raw.runner?.recordVideo !== false,
      screenshotEveryStep: raw.runner?.screenshotEveryStep === true,
      // A hand-edited project file with an out-of-range value falls
      // back to the default instead of breaking every run.
      concurrency: validConcurrency(raw.runner?.concurrency)
        ? (raw.runner!.concurrency as number)
        : DEFAULT_SETTINGS.runner.concurrency,
      retryCount: validRetryCount(raw.runner?.retryCount)
        ? (raw.runner!.retryCount as number)
        : DEFAULT_SETTINGS.runner.retryCount,
    },
  };
}

/* ---------------- Environment Profiles ---------------- */

interface ProfilesState {
  profiles: EnvironmentProfile[];
  activeId: string | null;
}

export class ProfilesService {
  readonly #store: JsonStore<ProfilesState>;
  #state: ProfilesState;

  constructor(store: string | JsonStore<ProfilesState>) {
    this.#store = asStore(store);
    const raw = this.#store.read({ profiles: [], activeId: null });
    this.#state = {
      profiles: Array.isArray(raw.profiles) ? raw.profiles.map(normalizeProfile) : [],
      activeId: raw.activeId ?? null,
    };
    // No seeded profile: a fresh install has no org connected, so the
    // header must not claim a Sandbox/DemoEnv environment. Demo seeds
    // live behind ORGSAATHI_DEMO_STUDIO in studio-ipc.
    if (!this.#state.profiles.some((p) => p.id === this.#state.activeId)) {
      this.#state.activeId = this.#state.profiles[0]?.id ?? null;
    }
  }

  list(): { profiles: EnvironmentProfile[]; activeId: string | null } {
    return structuredClone(this.#state);
  }

  active(): EnvironmentProfile | null {
    return this.#state.profiles.find((p) => p.id === this.#state.activeId) ?? null;
  }

  save(profile: EnvironmentProfile): { profiles: EnvironmentProfile[]; activeId: string | null } {
    const clean = normalizeProfile(profile);
    requireName(clean.name, 'profile');
    const index = this.#state.profiles.findIndex((p) => p.id === clean.id);
    if (index >= 0) this.#state.profiles[index] = clean;
    else this.#state.profiles.push(clean);
    this.#persist();
    return this.list();
  }

  remove(id: string): { profiles: EnvironmentProfile[]; activeId: string | null } {
    this.#state.profiles = this.#state.profiles.filter((p) => p.id !== id);
    if (this.#state.activeId === id) this.#state.activeId = this.#state.profiles[0]?.id ?? null;
    this.#persist();
    return this.list();
  }

  setActive(id: string): { profiles: EnvironmentProfile[]; activeId: string | null } {
    if (!this.#state.profiles.some((p) => p.id === id)) {
      throw new Error('That Environment Profile no longer exists.');
    }
    this.#state.activeId = id;
    this.#persist();
    return this.list();
  }

  #persist(): void {
    this.#store.write(this.#state);
  }
}

function normalizeProfile(raw: EnvironmentProfile): EnvironmentProfile {
  const variables: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw.variables ?? {})) {
    const name = key.trim();
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) variables[name] = String(value);
  }
  return {
    id: raw.id || `profile-${Date.now()}`,
    name: String(raw.name ?? '').trim(),
    connection: String(raw.connection ?? '').trim(),
    variables,
  };
}

/* ---------------- Personas (multiple connections) ---------------- */

interface PersonasState {
  personas: PersonaRecord[];
  activeId: string | null;
}

export class PersonaService {
  readonly #store: JsonStore<PersonasState>;
  readonly #cipher: TokenCipher;
  #state: PersonasState;
  /** Refresh tokens that could not be encrypted, kept for this session only. */
  #memoryTokens = new Map<string, string>();

  constructor(store: string | JsonStore<PersonasState>, cipher: TokenCipher) {
    this.#store = asStore(store);
    this.#cipher = cipher;
    const raw = this.#store.read({ personas: [], activeId: null });
    this.#state = {
      personas: Array.isArray(raw.personas) ? raw.personas : [],
      activeId: raw.activeId ?? null,
    };
  }

  list(): PersonaSummary[] {
    return this.#state.personas.map((persona) => ({
      id: persona.id,
      name: persona.name,
      environment: persona.environment,
      ...(persona.instanceUrl ? { instanceUrl: persona.instanceUrl } : {}),
      active: persona.id === this.#state.activeId,
      tokenStored: persona.encryptedRefreshToken
        ? 'safe-storage'
        : this.#memoryTokens.has(persona.id)
          ? 'memory-only'
          : 'none',
    }));
  }

  /** Record a successful sign-in as a persona and make it active. */
  upsert(name: string, connection: StoredConnection): PersonaSummary[] {
    const cleanName = requireName(name, 'connection');
    let persona = this.#state.personas.find(
      (p) => p.name.toLowerCase() === cleanName.toLowerCase(),
    );
    if (!persona) {
      persona = {
        id: `persona-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        name: cleanName,
        environment: connection.environment,
        clientId: connection.clientId,
      };
      this.#state.personas.push(persona);
    }
    persona.environment = connection.environment;
    persona.clientId = connection.clientId;
    persona.instanceUrl = connection.instanceUrl;
    if (this.#cipher.available()) {
      persona.encryptedRefreshToken = this.#cipher.encrypt(connection.refreshToken);
      this.#memoryTokens.delete(persona.id);
    } else {
      delete persona.encryptedRefreshToken;
      this.#memoryTokens.set(persona.id, connection.refreshToken);
    }
    this.#state.activeId = persona.id;
    this.#persist();
    return this.list();
  }

  /** Summary for one persona, or undefined when it no longer exists. */
  summary(id: string): PersonaSummary | undefined {
    return this.list().find((persona) => persona.id === id);
  }

  /**
   * Stored connection for a persona without making it active
   * (multi-org runs sign in to several personas at once). Main
   * process only: the result carries the refresh token.
   */
  connectionFor(id: string): StoredConnection {
    const persona = this.#state.personas.find((p) => p.id === id);
    if (!persona) throw new Error('That connection no longer exists.');
    const refreshToken = persona.encryptedRefreshToken
      ? this.#cipher.decrypt(persona.encryptedRefreshToken)
      : this.#memoryTokens.get(persona.id);
    if (!refreshToken || !persona.instanceUrl) {
      throw new Error(
        `${persona.name} has no stored sign-in on this computer. Connect it once to sign in.`,
      );
    }
    return {
      clientId: persona.clientId,
      environment: persona.environment,
      instanceUrl: persona.instanceUrl,
      refreshToken,
    };
  }

  /**
   * Replace a persona's stored sign-in after refresh-token rotation,
   * without changing which persona is active.
   */
  updateConnection(id: string, connection: StoredConnection): void {
    const persona = this.#state.personas.find((p) => p.id === id);
    if (!persona) return;
    persona.environment = connection.environment;
    persona.clientId = connection.clientId;
    persona.instanceUrl = connection.instanceUrl;
    if (this.#cipher.available()) {
      persona.encryptedRefreshToken = this.#cipher.encrypt(connection.refreshToken);
      this.#memoryTokens.delete(persona.id);
    } else {
      delete persona.encryptedRefreshToken;
      this.#memoryTokens.set(persona.id, connection.refreshToken);
    }
    this.#persist();
  }

  /** Make a persona active and return its stored connection for adoption. */
  activate(id: string): StoredConnection {
    const connection = this.connectionFor(id);
    this.#state.activeId = id;
    this.#persist();
    return connection;
  }

  remove(id: string): PersonaSummary[] {
    this.#state.personas = this.#state.personas.filter((p) => p.id !== id);
    this.#memoryTokens.delete(id);
    if (this.#state.activeId === id) this.#state.activeId = this.#state.personas[0]?.id ?? null;
    this.#persist();
    return this.list();
  }

  /** Stored connection for the active persona, if a sign-in is saved. */
  activeConnection(): StoredConnection | null {
    if (!this.#state.activeId) return null;
    try {
      return this.activate(this.#state.activeId);
    } catch {
      return null;
    }
  }

  #persist(): void {
    this.#store.write(this.#state);
  }
}

/* ---------------- Project file + recent projects ---------------- */

export const PROJECT_FILE = 'orgsaathi.project.json';

/**
 * Admin guards as stored in the project file (no secrets): which
 * orgs may run, and the production safety rails. The renderer panel
 * edits exactly this shape.
 */
export interface AdminGuardsState {
  /** Instance URLs the Runner may connect to. Empty = no restriction. */
  allowedOrgs: string[];
  /** Ask for explicit confirmation before touching a production org. */
  prodGuard: boolean;
  /** Block destructive steps (delete) in production orgs. */
  blockDestructiveInProd: boolean;
}

/**
 * Jira configuration as stored in the project file. The API token is
 * present only as OS-encrypted ciphertext (safeStorage); the plain
 * token is never written to project files or returned to the renderer.
 */
export interface JiraStoredConfig {
  baseUrl: string;
  email: string;
  projectKey: string;
  encryptedApiToken?: string;
}

export interface ProjectFileData {
  formatVersion: 1;
  name: string;
  createdAt: string;
  settings?: Partial<AppSettings>;
  profiles?: ProfilesState;
  connections?: PersonasState;
  testManagement?: unknown;
  adminGuards?: AdminGuardsState;
  jira?: JiraStoredConfig;
}

export interface RecentProject {
  name: string;
  path: string;
  lastOpenedAt: string;
}

/**
 * One OrgSaathi project: a folder containing orgsaathi.project.json
 * (name, settings, Environment Profiles, connections, Test
 * Management state) plus *.testcase.json test files. Connections are
 * created inside a project, after the project exists.
 */
export class ProjectStore {
  readonly root: string;
  readonly file: string;
  #data: ProjectFileData;

  private constructor(root: string, data: ProjectFileData) {
    this.root = root;
    this.file = path.join(root, PROJECT_FILE);
    this.#data = data;
  }

  static exists(folder: string): boolean {
    return fs.existsSync(path.join(folder, PROJECT_FILE));
  }

  static create(folder: string, name: string): ProjectStore {
    const cleanName = requireName(name, 'project');
    if (ProjectStore.exists(folder)) {
      throw new Error('That folder already contains an OrgSaathi project. Open it instead.');
    }
    fs.mkdirSync(folder, { recursive: true });
    const store = new ProjectStore(folder, {
      formatVersion: 1,
      name: cleanName,
      createdAt: new Date().toISOString(),
    });
    store.#persist();
    return store;
  }

  static open(folder: string): ProjectStore {
    const file = path.join(folder, PROJECT_FILE);
    if (!fs.existsSync(file)) {
      throw new Error('That folder is not an OrgSaathi project (no orgsaathi.project.json). Create a project there first.');
    }
    let data: ProjectFileData;
    try {
      data = JSON.parse(fs.readFileSync(file, 'utf8')) as ProjectFileData;
    } catch {
      throw new Error('orgsaathi.project.json could not be read; the file may be corrupt.');
    }
    if (!data.name) data.name = path.basename(folder);
    return new ProjectStore(folder, data);
  }

  get name(): string {
    return this.#data.name;
  }

  rename(name: string): string {
    this.#data.name = requireName(name, 'project');
    this.#persist();
    return this.#data.name;
  }

  /** JsonStore view of one section of the project file. */
  section<T>(
    key: 'settings' | 'profiles' | 'connections' | 'testManagement' | 'adminGuards' | 'jira',
  ): JsonStore<T> {
    return {
      read: (fallback) => (this.#data[key] as T | undefined) ?? fallback,
      write: (value) => {
        this.#data = { ...this.#data, [key]: value };
        this.#persist();
      },
    };
  }

  #persist(): void {
    writeJson(this.file, this.#data);
  }
}

/** App-level registry of recently opened projects (paths only). */
export class RecentProjectsService {
  readonly #file: string;
  #recents: RecentProject[];

  constructor(file: string) {
    this.#file = file;
    const raw = readJson<RecentProject[]>(file, []);
    this.#recents = Array.isArray(raw)
      ? raw.filter((r) => r && typeof r.path === 'string' && typeof r.name === 'string')
      : [];
  }

  list(): RecentProject[] {
    return structuredClone(this.#recents);
  }

  touch(name: string, projectPath: string): RecentProject[] {
    this.#recents = [
      { name, path: projectPath, lastOpenedAt: new Date().toISOString() },
      ...this.#recents.filter((r) => r.path !== projectPath),
    ].slice(0, 12);
    writeJson(this.#file, this.#recents);
    return this.list();
  }

  remove(projectPath: string): RecentProject[] {
    this.#recents = this.#recents.filter((r) => r.path !== projectPath);
    writeJson(this.#file, this.#recents);
    return this.list();
  }
}

/* ---------------- Project test tree ---------------- */

export class ProjectTreeService {
  readonly #root: string;

  constructor(root: string) {
    this.#root = root;
    fs.mkdirSync(root, { recursive: true });
  }

  get root(): string {
    return this.#root;
  }

  list(): ProjectTreeNode[] {
    return this.#walk('');
  }

  #walk(rel: string): ProjectTreeNode[] {
    const dir = this.#resolve(rel);
    const entries = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => !e.name.startsWith('.'))
      .sort((a, b) => a.name.localeCompare(b.name));
    const nodes: ProjectTreeNode[] = [];
    for (const entry of entries) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        nodes.push({
          path: childRel,
          label: entry.name,
          kind: 'folder',
          children: this.#walk(childRel),
        });
      } else if (entry.name.endsWith('.testcase.json')) {
        nodes.push(this.#testNode(childRel));
      }
    }
    return nodes;
  }

  #testNode(rel: string): ProjectTreeNode {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.#resolve(rel), 'utf8')) as TestCase;
      const validation = validateTestCase(parsed);
      return {
        path: rel,
        label: parsed.name || rel,
        kind: 'test',
        badge: String(countSteps((parsed.steps ?? []) as unknown as Array<Record<string, unknown>>)),
        ...(validation.valid ? {} : { invalid: true }),
      };
    } catch {
      return { path: rel, label: rel, kind: 'test', invalid: true };
    }
  }

  read(rel: string): { path: string; testCase: TestCase } {
    const raw = fs.readFileSync(this.#resolve(rel), 'utf8');
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error(`${rel} is not valid JSON.`);
    }
    const validation = validateTestCase(parsed);
    if (!validation.valid || !validation.value) {
      throw new Error(
        `This test file has problems:\n${validation.errors.map((e) => `- ${e}`).join('\n')}`,
      );
    }
    return { path: this.#resolve(rel), testCase: validation.value };
  }

  createTest(folderRel: string, name: string, connection: string, salesforceApp = ''): ProjectTreeNode[] {
    const cleanName = requireName(name, 'test case');
    const cleanConnection = connection.trim();
    const testCase: TestCase = {
      formatVersion: 1,
      name: cleanName,
      ...(cleanConnection ? { connection: cleanConnection } : {}),
      ...(salesforceApp.trim() ? { salesforceApp: salesforceApp.trim() } : {}),
      // The format requires at least one step; without a connection
      // yet, start with guidance instead of inventing a connection.
      steps: (cleanConnection
        ? [{ id: 'step-1', type: 'salesforce.connect', connection: cleanConnection }]
        : [
            {
              id: 'step-1',
              type: 'utility.comment',
              text: 'Connect your org, then record steps with the Step Builder.',
            },
          ]) as TestCase['steps'],
    };
    const validation = validateTestCase(testCase);
    if (!validation.valid || !validation.value) {
      throw new Error(`Could not create the test case: ${validation.errors.join('; ')}`);
    }
    const siblings = this.#walk(folderRel);
    if (siblings.some((n) => n.kind === 'test' && n.label.toLowerCase() === cleanName.toLowerCase())) {
      throw new Error(`A test named "${cleanName}" already exists here. Give it a different name.`);
    }
    const file = this.#uniqueFile(folderRel, `${slug(cleanName)}.testcase.json`);
    writeJson(this.#resolve(file), validation.value);
    return this.list();
  }

  createFolder(parentRel: string, name: string): ProjectTreeNode[] {
    const cleanName = requireName(name, 'folder');
    const rel = parentRel ? `${parentRel}/${cleanName}` : cleanName;
    if (fs.existsSync(this.#resolve(rel))) throw new Error(`A folder named "${cleanName}" already exists here. Give it a different name.`);
    fs.mkdirSync(this.#resolve(rel), { recursive: true });
    return this.list();
  }

  rename(rel: string, newName: string): ProjectTreeNode[] {
    const cleanName = requireName(newName, 'name');
    const abs = this.#resolve(rel);
    const parentRel = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
    if (fs.statSync(abs).isDirectory()) {
      const target = parentRel ? `${parentRel}/${cleanName}` : cleanName;
      if (fs.existsSync(this.#resolve(target))) throw new Error(`A folder named "${cleanName}" already exists here. Give it a different name.`);
      fs.renameSync(abs, this.#resolve(target));
    } else {
      const { testCase } = this.read(rel);
      const renamed: TestCase = { ...testCase, name: cleanName };
      const validation = validateTestCase(renamed);
      if (!validation.valid || !validation.value) {
        throw new Error(`Could not rename: ${validation.errors.join('; ')}`);
      }
      const siblings = this.#walk(parentRel);
      if (siblings.some((n) => n.kind === 'test' && n.path !== rel && n.label.toLowerCase() === cleanName.toLowerCase())) {
        throw new Error(`A test named "${cleanName}" already exists here. Give it a different name.`);
      }
      const target = this.#uniqueFile(parentRel, `${slug(cleanName)}.testcase.json`, rel);
      writeJson(this.#resolve(target), validation.value);
      if (target !== rel) fs.rmSync(abs);
    }
    return this.list();
  }

  duplicate(rel: string): ProjectTreeNode[] {
    const { testCase } = this.read(rel);
    const parentRel = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
    const copy: TestCase = { ...testCase, name: `${testCase.name} copy` };
    const validation = validateTestCase(copy);
    if (!validation.valid || !validation.value) {
      throw new Error(`Could not duplicate: ${validation.errors.join('; ')}`);
    }
    const file = this.#uniqueFile(parentRel, `${slug(copy.name)}.testcase.json`);
    writeJson(this.#resolve(file), validation.value);
    return this.list();
  }

  remove(rel: string): ProjectTreeNode[] {
    if (!rel) throw new Error('The project root cannot be deleted.');
    fs.rmSync(this.#resolve(rel), { recursive: true, force: true });
    return this.list();
  }

  #uniqueFile(folderRel: string, fileName: string, exceptRel?: string): string {
    const base = fileName.replace(/\.testcase\.json$/, '');
    let candidate = folderRel ? `${folderRel}/${fileName}` : fileName;
    let counter = 2;
    while (candidate !== exceptRel && fs.existsSync(this.#resolve(candidate))) {
      candidate = folderRel
        ? `${folderRel}/${base}-${counter}.testcase.json`
        : `${base}-${counter}.testcase.json`;
      counter += 1;
    }
    return candidate;
  }

  #resolve(rel: string): string {
    const abs = path.resolve(this.#root, rel);
    if (abs !== this.#root && !abs.startsWith(`${this.#root}${path.sep}`)) {
      throw new Error('That path is outside the project folder.');
    }
    return abs;
  }
}

function countSteps(steps: Array<Record<string, unknown>>): number {
  return steps.reduce(
    (n, s) => n + 1 + (Array.isArray(s.children) ? countSteps(s.children as Array<Record<string, unknown>>) : 0),
    0,
  );
}
