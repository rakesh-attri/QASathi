import * as fs from 'node:fs';
import * as path from 'node:path';
import { validateTestCase, type TestCase } from '@orgsaathi/core';
import type { StoredConnection } from './salesforce-service';

/**
 * Studio completion services (P1): project test tree on disk, app
 * settings, Environment Profiles, and connection personas.
 *
 * Everything persists as JSON. Settings/profiles/personas live in
 * userData; tests live in the project folder as *.testcase.json files
 * so they stay diff-friendly in git. Persona refresh tokens are stored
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
  };
}

export const DEFAULT_SETTINGS: AppSettings = {
  density: 'comfortable',
  defaultEnvironment: 'sandbox',
  defaultConnectionName: 'DemoEnv',
  runner: { pauseOnError: true, screenshotOnFailure: true, recordVideo: true },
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
  if (/[\\/]/.test(trimmed)) throw new Error(`The ${what} name cannot contain slashes.`);
  return trimmed;
}

/* ---------------- Settings ---------------- */

export class SettingsService {
  readonly #file: string;
  #settings: AppSettings;

  constructor(file: string) {
    this.#file = file;
    this.#settings = mergeSettings(readJson<Partial<AppSettings>>(file, {}));
  }

  get(): AppSettings {
    return structuredClone(this.#settings);
  }

  update(patch: Partial<AppSettings>): AppSettings {
    this.#settings = mergeSettings({ ...this.#settings, ...patch, runner: { ...this.#settings.runner, ...(patch.runner ?? {}) } });
    writeJson(this.#file, this.#settings);
    return this.get();
  }
}

function mergeSettings(raw: Partial<AppSettings>): AppSettings {
  return {
    density: raw.density === 'compact' ? 'compact' : 'comfortable',
    defaultEnvironment: raw.defaultEnvironment === 'production' ? 'production' : 'sandbox',
    defaultConnectionName:
      typeof raw.defaultConnectionName === 'string' && raw.defaultConnectionName.trim()
        ? raw.defaultConnectionName.trim()
        : DEFAULT_SETTINGS.defaultConnectionName,
    runner: {
      pauseOnError: raw.runner?.pauseOnError !== false,
      screenshotOnFailure: raw.runner?.screenshotOnFailure !== false,
      recordVideo: raw.runner?.recordVideo !== false,
    },
  };
}

/* ---------------- Environment Profiles ---------------- */

interface ProfilesState {
  profiles: EnvironmentProfile[];
  activeId: string | null;
}

export class ProfilesService {
  readonly #file: string;
  #state: ProfilesState;

  constructor(file: string) {
    this.#file = file;
    const raw = readJson<ProfilesState>(file, { profiles: [], activeId: null });
    this.#state = {
      profiles: Array.isArray(raw.profiles) ? raw.profiles.map(normalizeProfile) : [],
      activeId: raw.activeId ?? null,
    };
    if (this.#state.profiles.length === 0) {
      this.#state.profiles = [
        { id: 'profile-sandbox', name: 'Sandbox', connection: 'DemoEnv', variables: { TestCompany: 'Acme' } },
      ];
      this.#state.activeId = 'profile-sandbox';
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
    writeJson(this.#file, this.#state);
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
  readonly #file: string;
  readonly #cipher: TokenCipher;
  #state: PersonasState;
  /** Refresh tokens that could not be encrypted, kept for this session only. */
  #memoryTokens = new Map<string, string>();

  constructor(file: string, cipher: TokenCipher) {
    this.#file = file;
    this.#cipher = cipher;
    const raw = readJson<PersonasState>(file, { personas: [], activeId: null });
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

  /** Make a persona active and return its stored connection for adoption. */
  activate(id: string): StoredConnection {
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
    this.#state.activeId = persona.id;
    this.#persist();
    return {
      clientId: persona.clientId,
      environment: persona.environment,
      instanceUrl: persona.instanceUrl,
      refreshToken,
    };
  }

  remove(id: string): PersonaSummary[] {
    this.#state.personas = this.#state.personas.filter((p) => p.id !== id);
    this.#memoryTokens.delete(id);
    if (this.#state.activeId === id) this.#state.activeId = this.#state.personas[0]?.id ?? null;
    this.#persist();
    return this.list();
  }

  #persist(): void {
    writeJson(this.#file, this.#state);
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

  createTest(folderRel: string, name: string, connection: string): ProjectTreeNode[] {
    const cleanName = requireName(name, 'test case');
    const testCase: TestCase = {
      formatVersion: 1,
      name: cleanName,
      connection: connection || 'DemoEnv',
      steps: [
        { id: 'step-1', type: 'salesforce.connect', connection: connection || 'DemoEnv' },
      ] as TestCase['steps'],
    };
    const validation = validateTestCase(testCase);
    if (!validation.valid || !validation.value) {
      throw new Error(`Could not create the test case: ${validation.errors.join('; ')}`);
    }
    const file = this.#uniqueFile(folderRel, `${slug(cleanName)}.testcase.json`);
    writeJson(this.#resolve(file), validation.value);
    return this.list();
  }

  createFolder(parentRel: string, name: string): ProjectTreeNode[] {
    const cleanName = requireName(name, 'folder');
    const rel = parentRel ? `${parentRel}/${cleanName}` : cleanName;
    if (fs.existsSync(this.#resolve(rel))) throw new Error(`A folder named ${cleanName} already exists here.`);
    fs.mkdirSync(this.#resolve(rel), { recursive: true });
    return this.list();
  }

  rename(rel: string, newName: string): ProjectTreeNode[] {
    const cleanName = requireName(newName, 'name');
    const abs = this.#resolve(rel);
    const parentRel = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
    if (fs.statSync(abs).isDirectory()) {
      const target = parentRel ? `${parentRel}/${cleanName}` : cleanName;
      if (fs.existsSync(this.#resolve(target))) throw new Error(`A folder named ${cleanName} already exists here.`);
      fs.renameSync(abs, this.#resolve(target));
    } else {
      const { testCase } = this.read(rel);
      const renamed: TestCase = { ...testCase, name: cleanName };
      const validation = validateTestCase(renamed);
      if (!validation.valid || !validation.value) {
        throw new Error(`Could not rename: ${validation.errors.join('; ')}`);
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
